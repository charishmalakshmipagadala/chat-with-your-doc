// Starts the server: checks the database, then listens for requests.
// The app itself (middleware and routes) is built in app.js.
import { config } from './config.js' // checks required settings at startup
import { createApp } from './app.js'
import { pool, initDb } from './db/pool.js'
import { warmUpEmbeddings } from './services/embeddings.js'
import { resumePendingIngests } from './services/ingest.js'

// ---- Errors outside any request ---------------------------------------------
// A promise that fails with nobody handling it (e.g. a background job bug).
// Log it loudly instead of letting it pass silently.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason)
})
// A thrown error nothing caught: the process may be in a broken state, so log
// it and exit. (`npm run dev` restarts on the next file change.)
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception — shutting down:', err)
  process.exit(1)
})

// Make sure the database is reachable before we accept any requests.
try {
  await initDb()
} catch (err) {
  console.error(`\n❌ Can't use the database: ${err.message}`)
  console.error('   Is it running? Try: docker compose up -d   (then: npm run migrate)\n')
  process.exit(1)
}

const server = createApp().listen(config.port, () => {
  console.log(`Server running at http://localhost:${config.port}`)
  const aiMessages = {
    fake: '🧪 LLM_PROVIDER=fake: replies are fake (no AI calls, no cost)',
    groq: `⚡ Using Groq model ${config.groqModel}`,
    claude: `🤖 Using Claude model ${config.claudeModel}`,
  }
  console.log(aiMessages[config.llmProvider])
  warmUpEmbeddings() // load the embedding model in the background
  resumePendingIngests().catch((err) => console.error('Could not resume processing:', err.message))
})

// ---- Clean shutdown (Ctrl+C) -------------------------------------------------
// Stop accepting requests, close database connections, then exit. This frees
// port 3001 straight away (no more "EADDRINUSE: address already in use").
let shuttingDown = false
function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`\n${signal} received — shutting down…`)
  server.close() // stop accepting new connections
  server.closeAllConnections() // end open ones too (e.g. a streaming reply)
  pool.end().finally(() => process.exit(0))
  setTimeout(() => process.exit(0), 3000).unref() // never hang longer than 3 s
}
process.on('SIGINT', () => shutdown('SIGINT')) // Ctrl+C
process.on('SIGTERM', () => shutdown('SIGTERM')) // e.g. `kill`, Docker stop
