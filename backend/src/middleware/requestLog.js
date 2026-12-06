// Gives every request a short id and logs one line when it ends:
//   GET /api/documents 200 12ms [a1b2c3d4]
// The id is also sent to the browser (X-Request-Id header, and inside 500
// errors), so a user's error report can be matched to the server log.
import { randomUUID } from 'node:crypto'

export function requestLog(req, res, next) {
  const requestId = randomUUID().slice(0, 8) // short id is enough to find a log line
  const started = Date.now()
  res.locals.requestId = requestId // for the error handler
  res.setHeader('X-Request-Id', requestId)

  res.on('close', () => {
    const ms = Date.now() - started
    // 'close' fires even when the browser leaves early (e.g. Stop); then the
    // response never finished normally.
    const outcome = res.writableFinished ? res.statusCode : `${res.statusCode} (client left)`
    // The document status polling runs every 2 s; skip successful ones to keep the log readable.
    const isPoll = req.method === 'GET' && /^\/api\/documents\/[^/?]+$/.test(req.originalUrl)
    if (isPoll && res.statusCode === 200) return
    console.log(`${req.method} ${req.originalUrl} ${outcome} ${ms}ms [${requestId}]`)
  })

  next()
}
