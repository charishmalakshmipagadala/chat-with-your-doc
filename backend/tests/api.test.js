// Black-box API tests: start the real server as a separate process and talk to
// it over HTTP, exactly like the browser does. Because they only use HTTP, they
// don't care HOW the server is written — so they prove that a rewrite (for
// example, moving to Express) keeps the same behaviour.
//
// Needs the database (docker compose up -d). Runs in fake AI mode, so no API
// key is used and nothing costs money. Without DATABASE_URL the tests are skipped.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { makePdf } from './helpers/makePdf.js'

const PORT = 3197
const BASE = `http://localhost:${PORT}/api`
const skip = !process.env.DATABASE_URL && 'DATABASE_URL not set (start the database and use npm test)'

process.env.LLM_PROVIDER = 'fake' // for the database helper imported below
let server, db
const created = { conversations: [], documents: [] } // cleaned up afterwards

before(async () => {
  if (skip) return
  db = await import('../src/db/pool.js')

  // Start the server; its own .env is loaded, but these values win.
  server = spawn(process.execPath, ['--env-file-if-exists=.env', 'src/server.js'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, PORT: String(PORT), LLM_PROVIDER: 'fake' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  server.stderr.on('data', (d) => (output += d))
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start:\n${output}`)), 30_000)
    server.stdout.on('data', (d) => {
      output += d
      if (output.includes('Server running')) {
        clearTimeout(timer)
        resolve()
      }
    })
    // 'close' (not 'exit') waits until all of the server's output has arrived,
    // so the error message explains WHY it stopped.
    server.on('close', (code) => reject(new Error(`server exited (${code}):\n${output}`)))
  })
})

after(async () => {
  if (skip) return
  server.kill('SIGTERM')
  for (const id of created.conversations) {
    await db.pool.query('DELETE FROM conversations WHERE id = $1', [id])
  }
  for (const doc of created.documents) {
    const { rows } = await db.pool.query('DELETE FROM documents WHERE id = $1 RETURNING file_path', [
      doc,
    ])
    if (rows[0]) await rm(rows[0].file_path, { force: true })
  }
  await db.pool.end()
})

// ---- helpers --------------------------------------------------------------------

const json = (body) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
})

async function expectError(res, status, messagePattern) {
  assert.equal(res.status, status)
  assert.match(res.headers.get('content-type') ?? '', /application\/json/)
  const body = await res.json()
  assert.match(body.error, messagePattern)
}

async function newConversation(body = {}) {
  const res = await fetch(`${BASE}/conversations`, json(body))
  assert.equal(res.status, 201)
  const conv = await res.json()
  created.conversations.push(conv.id)
  return conv
}

async function upload(file, field = 'file') {
  const form = new FormData()
  form.append(field, file)
  return fetch(`${BASE}/documents`, { method: 'POST', body: form })
}

// Read an SSE response: { text, sources, error, done }
async function readStream(res) {
  const raw = await res.text()
  const result = { text: '', sources: null, error: null, done: false }
  for (const event of raw.split('\n\n')) {
    if (event === 'data: [DONE]') result.done = true
    else if (event.startsWith('data: ')) {
      const data = JSON.parse(event.slice(6))
      if (data.text) result.text += data.text
      if (data.sources) result.sources = data.sources
      if (data.error) result.error = data.error
    }
  }
  return result
}

const TOPICS = [
  'Domestic cats sleep between twelve and sixteen hours a day. They are most active at dawn and dusk.',
  'Blue whales are the largest animals ever known. They feed almost entirely on krill and can eat up to four tonnes of krill in a single day.',
]
const pdfFile = (name = 'topics.pdf') =>
  new File([makePdf(TOPICS)], name, { type: 'application/pdf' })

let readyDocumentId // set by the upload test, used by search / chat tests

// ---- server basics ----------------------------------------------------------------

test('health: server and database are up', { skip }, async () => {
  const res = await fetch(`${BASE}/health`)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, db: 'up' })
})

test('every response has a short X-Request-Id', { skip }, async () => {
  const res = await fetch(`${BASE}/health`)
  assert.match(res.headers.get('x-request-id') ?? '', /^[0-9a-f]{8}$/)
})

test('CORS: responses allow other origins; preflight answers 204', { skip }, async () => {
  const res = await fetch(`${BASE}/health`, { headers: { Origin: 'http://example.com' } })
  assert.equal(res.headers.get('access-control-allow-origin'), '*')

  const preflight = await fetch(`${BASE}/conversations`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://example.com',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  })
  assert.equal(preflight.status, 204)
  assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /POST/)
})

test('unknown route → 404 JSON', { skip }, async () => {
  await expectError(await fetch(`${BASE}/nope`), 404, /No route for GET \/api\/nope/)
})

test('wrong method on a real path → 405 with an Allow header', { skip }, async () => {
  const res = await fetch(`${BASE}/documents`, { method: 'DELETE' })
  const allow = res.headers.get('allow') ?? ''
  assert.match(allow, /GET/)
  assert.match(allow, /POST/)
  await expectError(res, 405, /DELETE is not allowed here/)
})

test('broken JSON → 400; body over 1 MB → 413', { skip }, async () => {
  await expectError(await fetch(`${BASE}/conversations`, json('{oops')), 400, /Invalid JSON/)
  const big = JSON.stringify({ title: 'x'.repeat(1.1 * 1024 * 1024) })
  await expectError(await fetch(`${BASE}/conversations`, json(big)), 413, /too large/i)
})

// ---- conversations ----------------------------------------------------------------

test('conversations: create, list, open, delete', { skip }, async () => {
  const plain = await newConversation()
  assert.equal(plain.title, 'New chat')
  assert.equal(plain.documentId, null)

  const titled = await newConversation({ title: '   My   title  ' })
  assert.equal(titled.title, 'My   title')

  const list = await (await fetch(`${BASE}/conversations`)).json()
  assert.ok(list.some((c) => c.id === titled.id))

  const opened = await (await fetch(`${BASE}/conversations/${titled.id}/messages`)).json()
  assert.equal(opened.conversation.id, titled.id)
  assert.deepEqual(opened.messages, [])

  const del = await fetch(`${BASE}/conversations/${plain.id}`, { method: 'DELETE' })
  assert.equal(del.status, 204)
  await expectError(
    await fetch(`${BASE}/conversations/${plain.id}`, { method: 'DELETE' }),
    404,
    /Conversation not found/,
  )
})

test('conversations: bad input', { skip }, async () => {
  await expectError(await fetch(`${BASE}/conversations`, json({ title: 42 })), 400, /title/)
  await expectError(await fetch(`${BASE}/conversations/abc/messages`), 404, /not found/)
  await expectError(
    await fetch(`${BASE}/conversations/00000000-0000-0000-0000-000000000000/messages`),
    404,
    /not found/,
  )
  await expectError(
    await fetch(`${BASE}/conversations`, json({ documentId: '00000000-0000-0000-0000-000000000000' })),
    404,
    /Document not found/,
  )
})

// ---- chat ------------------------------------------------------------------------

test('chat: validation errors come back as JSON before streaming', { skip }, async () => {
  const conv = await newConversation()
  await expectError(await fetch(`${BASE}/chat`, json({ content: 'hi' })), 400, /conversationId/)
  await expectError(
    await fetch(`${BASE}/chat`, json({ conversationId: conv.id, content: '   ' })),
    400,
    /content/,
  )
  await expectError(
    await fetch(
      `${BASE}/chat`,
      json({ conversationId: '00000000-0000-0000-0000-000000000000', content: 'hi' }),
    ),
    404,
    /Conversation not found/,
  )
})

test('chat: streams a reply over SSE and saves both messages', { skip }, async () => {
  const conv = await newConversation()
  const res = await fetch(`${BASE}/chat`, json({ conversationId: conv.id, content: 'Hello\u0000 there' }))
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)

  const stream = await readStream(res)
  assert.ok(stream.text.length > 0)
  assert.ok(stream.done, 'stream must end with [DONE]')
  assert.equal(stream.error, null)

  const { conversation, messages } = await (
    await fetch(`${BASE}/conversations/${conv.id}/messages`)
  ).json()
  assert.deepEqual(
    messages.map((m) => m.role),
    ['user', 'assistant'],
  )
  assert.equal(messages[0].content, 'Hello there') // NUL character removed
  assert.equal(conversation.title, 'Hello there')
})

// ---- documents ---------------------------------------------------------------------

test('upload: rejects anything that is not a proper PDF', { skip }, async () => {
  const notMultipart = await fetch(`${BASE}/documents`, json({}))
  await expectError(notMultipart, 400, /multipart\/form-data/)

  await expectError(
    await upload(new File(['hello'], 'notes.txt', { type: 'text/plain' })),
    415,
    /Only PDF files/,
  )
  await expectError(
    await upload(new File(['not really a pdf'], 'fake.pdf', { type: 'application/pdf' })),
    415,
    /not a valid PDF/,
  )
  await expectError(await upload(new File([], 'empty.pdf', { type: 'application/pdf' })), 400, /empty/)
  await expectError(await upload(pdfFile(), 'document'), 400, /form field named "file"/)

  const huge = new File([Buffer.alloc(21 * 1024 * 1024)], 'huge.pdf', { type: 'application/pdf' })
  await expectError(await upload(huge), 413, /too large/i)
})

test('upload: a real PDF is processed in the background until ready', { skip }, async () => {
  const res = await upload(pdfFile('../../sneaky.pdf'))
  assert.equal(res.status, 201)
  const doc = await res.json()
  created.documents.push(doc.id)
  assert.equal(doc.status, 'processing')
  assert.equal(doc.filename, 'sneaky.pdf') // path parts removed
  assert.equal(doc.file_path, undefined) // never sent to the browser

  let current
  for (let i = 0; i < 100; i++) {
    current = await (await fetch(`${BASE}/documents/${doc.id}`)).json()
    if (current.status !== 'processing') break
    await new Promise((r) => setTimeout(r, 200))
  }
  assert.equal(current.status, 'ready')
  assert.equal(current.chunkCount, 2)

  const list = await (await fetch(`${BASE}/documents`)).json()
  assert.ok(list.some((d) => d.id === doc.id))
  readyDocumentId = doc.id
})

test('upload: non-English file names are kept exactly', { skip }, async () => {
  const res = await upload(pdfFile('résumé – Café ✓.pdf'))
  assert.equal(res.status, 201)
  const doc = await res.json()
  created.documents.push(doc.id)
  assert.equal(doc.filename, 'résumé – Café ✓.pdf')
})

test('documents: bad ids → 404', { skip }, async () => {
  await expectError(await fetch(`${BASE}/documents/nope`), 404, /Document not found/)
  await expectError(await fetch(`${BASE}/documents/nope/search?q=x`), 404, /Document not found/)
})

test('search: finds the right page, validates q and limit', { skip }, async () => {
  assert.ok(readyDocumentId, 'needs the upload test')
  const url = (qs) => `${BASE}/documents/${readyDocumentId}/search?${qs}`

  const res = await fetch(url(new URLSearchParams({ q: 'What do whales eat?', limit: '1' })))
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.query, 'What do whales eat?')
  assert.equal(body.results.length, 1)
  assert.equal(body.results[0].pageNumber, 2)

  // Repeated ?q= uses the first value (as URLSearchParams.get does)
  const repeated = await (await fetch(url('q=whales&q=cats'))).json()
  assert.equal(repeated.query, 'whales')

  await expectError(await fetch(url('')), 400, /search query/)
  await expectError(await fetch(url('q=x&limit=0')), 400, /limit/)
  await expectError(await fetch(url('q=x&limit=abc')), 400, /limit/)
  await expectError(await fetch(url(`q=${'a'.repeat(501)}`)), 400, /too long/)
})

test('suggestions: four starter questions (fake mode)', { skip }, async () => {
  assert.ok(readyDocumentId, 'needs the upload test')
  const res = await fetch(`${BASE}/documents/${readyDocumentId}/suggestions`)
  assert.equal(res.status, 200)
  const { questions } = await res.json()
  assert.equal(questions.length, 4)
})

test('document chat: RAG prompt and a sources event', { skip }, async () => {
  assert.ok(readyDocumentId, 'needs the upload test')
  const conv = await newConversation({ documentId: readyDocumentId })
  assert.equal(conv.documentId, readyDocumentId)

  const stream = await readStream(
    await fetch(`${BASE}/chat`, json({ conversationId: conv.id, content: 'How much do whales eat?' })),
  )
  assert.ok(stream.done)
  assert.match(stream.text, /<excerpt page="2">/) // fake mode shows the prompt
  assert.deepEqual(
    stream.sources.map((s) => s.pageNumber),
    [2],
  )
})
