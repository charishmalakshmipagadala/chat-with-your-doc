// The Express app: middleware and routes. server.js starts it.
//
// A request passes through these steps in order:
//   requestLog → cors → express.json → the matching router → notFound / errorHandler
import express from 'express'
import cors from 'cors'
import { pool } from './db/pool.js'
import { requestLog } from './middleware/requestLog.js'
import { notFound, errorHandler } from './middleware/errors.js'
import { chatRouter } from './routes/chat.js'
import { conversationsRouter } from './routes/conversations.js'
import { documentsRouter } from './routes/documents.js'

export function createApp() {
  const app = express()
  app.disable('x-powered-by') // don't advertise "Express" in every response

  // 1. Request id + one log line per request
  app.use(requestLog)

  // 2. CORS: lets a web page on another origin (e.g. localhost:5173) call this
  //    API, and answers the browser's OPTIONS "preflight" checks (204).
  app.use(cors({ methods: ['GET', 'POST', 'DELETE'], allowedHeaders: ['Content-Type'] }))

  // 3. JSON bodies → req.body (only for Content-Type: application/json).
  //    Broken JSON or a body over 1 MB becomes an error → errorHandler.
  app.use(express.json({ limit: '1mb' }))

  // 4. Routes
  app.get('/api/health', async (req, res) => {
    try {
      await pool.query('SELECT 1')
      res.json({ ok: true, db: 'up' })
    } catch {
      res.status(503).json({ ok: false, db: 'down' })
    }
  })
  app.use('/api/chat', chatRouter)
  app.use('/api/conversations', conversationsRouter)
  app.use('/api/documents', documentsRouter)

  // 5. Nothing matched → 404. Any error thrown above → errorHandler.
  app.use(notFound)
  app.use(errorHandler)

  return app
}
