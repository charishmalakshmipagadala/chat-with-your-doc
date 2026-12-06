// What happens when a request doesn't go to plan: unknown routes, wrong
// methods, and errors thrown by route handlers.
import multer from 'multer'
import { HttpError } from '../lib/http.js'
import { MAX_UPLOAD_BYTES } from './upload.js'

/** Last in line: no route matched → JSON 404 (Express's default is an HTML page). */
export function notFound(req, res) {
  res.status(404).json({ error: `No route for ${req.method} ${req.path}` })
}

/**
 * Put at the end of a route chain with .all(): the path exists, but not with
 * this method → 405, and an Allow header listing the methods that DO work.
 *   router.route('/').get(list).post(create).all(methodNotAllowed)
 */
export function methodNotAllowed(req, res) {
  const allowed = Object.keys(req.route.methods)
    .filter((m) => m !== '_all')
    .map((m) => m.toUpperCase())
  res.setHeader('Allow', [...allowed, 'OPTIONS'].join(', '))
  res.status(405).json({ error: `${req.method} is not allowed here. Use: ${allowed.join(', ')}` })
}

/**
 * Turn an error into the message the user may see. Only errors we created on
 * purpose (HttpError) or recognise (bad JSON, upload limits) are shown as-is.
 * Anything else — a bug, a database error, an error from the AI SDK (which also
 * has a .status!) — may contain internal details, so it becomes a generic 500.
 */
function describe(err) {
  if (err instanceof HttpError) return { status: err.status, message: err.message }

  // From express.json()
  if (err.type === 'entity.parse.failed') return { status: 400, message: 'Invalid JSON' }
  if (err.type === 'entity.too.large') return { status: 413, message: 'Request body too large' }

  // From multer
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return { status: 413, message: `File too large (max ${MAX_UPLOAD_BYTES / 1024 / 1024} MB)` }
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE') {
      return { status: 400, message: 'Attach the PDF in a form field named "file"' }
    }
    return { status: 400, message: 'Could not read the uploaded form data' }
  }

  return null // unexpected
}

/**
 * Express's error handler: any error thrown in a route (or passed to next(err))
 * ends up here. Express recognises an error handler by its 4 parameters, so
 * `next` must stay in the list even though it isn't used.
 */
export function errorHandler(err, req, res, next) {
  const requestId = res.locals.requestId
  const known = describe(err)
  if (!known) console.error(`[${requestId}] Unexpected error:`, err)

  if (res.headersSent) {
    res.end() // already started replying (e.g. streaming) — just close
    return
  }
  const { status, message } = known ?? {
    status: 500,
    message: `Internal server error (reference: ${requestId})`,
  }
  res.status(status).json({ error: message })
}
