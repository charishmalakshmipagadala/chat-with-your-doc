// Endpoints for uploaded documents (PDFs).
// Mounted at /api/documents (see app.js), so paths here are relative:
//
//   POST /api/documents        upload a PDF (form field "file")
//   GET  /api/documents        list documents, newest first
//   GET  /api/documents/:id    one document (the frontend polls this for status)
//   GET  /api/documents/:id/search?q=...&limit=5   find passages (no AI involved)
//   GET  /api/documents/:id/suggestions   starter questions (generated once, cached)
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile, unlink } from 'node:fs/promises'
import path from 'node:path'
import { Router } from 'express'
import { pool } from '../db/pool.js'
import { config } from '../config.js'
import { HttpError, assertUuid, stripNul, firstValue } from '../lib/http.js'
import { uploadPdf } from '../middleware/upload.js'
import { methodNotAllowed } from '../middleware/errors.js'
import { enqueueIngest } from '../services/ingest.js'
import { findRelevantChunks, MIN_SCORE } from '../services/retrieval.js'
import { getSuggestedQuestions } from '../services/suggestions.js'

const MAX_QUERY_LENGTH = 500
const DEFAULT_SEARCH_LIMIT = 5
const MAX_SEARCH_LIMIT = 20

const MAX_FILENAME_LENGTH = 255

// Never send file_path to the browser: it's an internal detail of the server.
const DOCUMENT_COLUMNS = `
  id, filename, status, error, created_at AS "createdAt"`

// The same, plus how many chunks the document has (for the "Ready" badge).
const DOCUMENT_COLUMNS_WITH_COUNT = `${DOCUMENT_COLUMNS},
  (SELECT count(*)::int FROM chunks WHERE document_id = documents.id) AS "chunkCount"`

// Runs after the uploadPdf middleware (multer), which has already read the
// form and put the file on req.file — or rejected it for being too large.
async function uploadDocument(req, res) {
  // multer quietly skips requests that aren't forms, so check that first.
  if (!req.is('multipart/form-data')) {
    throw new HttpError(400, 'Send the file as multipart/form-data')
  }
  const file = req.file // { originalname, mimetype, size, buffer }
  if (!file) throw new HttpError(400, 'Attach the PDF in a form field named "file"')
  if (file.size === 0) throw new HttpError(400, 'The file is empty')

  // The browser's type label is easy to fake, so we also check the content:
  // every PDF starts with the bytes "%PDF-".
  if (file.mimetype !== 'application/pdf') {
    throw new HttpError(415, 'Only PDF files are supported') // 415 Unsupported Media Type
  }
  const data = file.buffer
  if (data.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new HttpError(415, 'This file is not a valid PDF')
  }

  // Store it under a random name. The user's file name is only kept in the
  // database for display — using it on disk could overwrite files or escape
  // the folder (e.g. a name like "../../server.js").
  const id = randomUUID()
  const filePath = path.join(config.uploadDir, `${id}.pdf`)
  const filename = path
    .basename(stripNul(file.originalname || '').trim() || 'document.pdf')
    .slice(0, MAX_FILENAME_LENGTH)

  await mkdir(config.uploadDir, { recursive: true })
  await writeFile(filePath, data)

  try {
    const { rows } = await pool.query(
      `INSERT INTO documents (id, filename, file_path) VALUES ($1, $2, $3)
       RETURNING ${DOCUMENT_COLUMNS}`,
      [id, filename, filePath],
    )
    // Answer right away (status 'processing'). The slow part — reading the
    // text and creating embeddings — runs in the background. The browser
    // polls GET /api/documents/:id to see when it's 'ready'.
    res.status(201).json(rows[0])
    enqueueIngest(id) // no await: we don't wait for it
  } catch (err) {
    await unlink(filePath).catch(() => {}) // don't leave an orphan file behind
    throw err
  }
}

async function listDocuments(req, res) {
  const { rows } = await pool.query(
    `SELECT ${DOCUMENT_COLUMNS_WITH_COUNT} FROM documents ORDER BY created_at DESC LIMIT 100`,
  )
  res.json(rows)
}

async function getDocument(req, res) {
  assertUuid(req.params.id, 'Document')
  const { rows } = await pool.query(
    `SELECT ${DOCUMENT_COLUMNS_WITH_COUNT} FROM documents WHERE id = $1`,
    [req.params.id],
  )
  if (rows.length === 0) throw new HttpError(404, 'Document not found')
  res.json(rows[0])
}

// Search one document by meaning — the same retrieval that powers chat, but
// the matching passages are returned directly instead of going to the AI model.
// Free and instant: only the local embedding model and the database are used.
async function searchDocument(req, res) {
  assertUuid(req.params.id, 'Document')

  // Query-string values: /search?q=whale%20food&limit=3
  // Express decodes them into req.query (%20 → space, etc.).
  const rawQuery = firstValue(req.query.q)
  const query = (typeof rawQuery === 'string' ? rawQuery : '').trim()
  if (!query) throw new HttpError(400, 'Add a search query, e.g. ?q=your+question')
  if (query.length > MAX_QUERY_LENGTH) {
    throw new HttpError(400, `Search query too long (max ${MAX_QUERY_LENGTH} characters)`)
  }

  const limitParam = firstValue(req.query.limit)
  let limit = DEFAULT_SEARCH_LIMIT
  if (limitParam !== undefined) {
    limit = Number(limitParam)
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SEARCH_LIMIT) {
      throw new HttpError(400, `"limit" must be a whole number from 1 to ${MAX_SEARCH_LIMIT}`)
    }
  }

  const { rows } = await pool.query(`SELECT status FROM documents WHERE id = $1`, [req.params.id])
  if (rows.length === 0) throw new HttpError(404, 'Document not found')
  if (rows[0].status !== 'ready') {
    throw new HttpError(409, 'This document is not ready to search yet')
  }

  const chunks = await findRelevantChunks(req.params.id, query, {
    topK: limit,
    minScore: MIN_SCORE,
  })
  res.json({
    query,
    results: chunks.map((c) => ({
      pageNumber: c.pageNumber,
      chunkIndex: c.chunkIndex,
      score: Number(c.score.toFixed(3)),
      text: c.text,
    })),
  })
}

// Starter questions for an empty document chat (generated once, then cached).
async function getDocumentSuggestions(req, res) {
  assertUuid(req.params.id, 'Document')
  const { rows } = await pool.query(
    `SELECT id, filename, status, suggested_questions FROM documents WHERE id = $1`,
    [req.params.id],
  )
  if (rows.length === 0) throw new HttpError(404, 'Document not found')
  if (rows[0].status !== 'ready') throw new HttpError(409, 'This document is not ready yet')

  res.json({ questions: await getSuggestedQuestions(rows[0]) })
}

// uploadPdf (multer) runs first and fills req.file; then uploadDocument.
export const documentsRouter = Router()
documentsRouter
  .route('/')
  .get(listDocuments)
  .post(uploadPdf, uploadDocument)
  .all(methodNotAllowed)
documentsRouter.route('/:id').get(getDocument).all(methodNotAllowed)
documentsRouter.route('/:id/search').get(searchDocument).all(methodNotAllowed)
documentsRouter.route('/:id/suggestions').get(getDocumentSuggestions).all(methodNotAllowed)
