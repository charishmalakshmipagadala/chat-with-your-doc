# 📄 Chat with your Doc

Upload a PDF, then **ask questions about it** in a ChatGPT-style chat. Answers are based only on your document and **cite the pages** they came from. You can also **search the document by meaning**, which uses no AI calls and costs nothing.

The backend uses **Express 5**. It was first written in **plain Node.js with no framework**, with a hand-made router, body parsing, uploads and error handling, to learn how HTTP works. It was then migrated to Express, and black-box API tests proved the behaviour stayed the same (see [From plain Node.js to Express](#-from-plain-nodejs-to-express)).

<!-- Screenshots: add images to docs/screenshots/ and uncomment these lines.
![Chatting about a document, with page citations](docs/screenshots/chat.png)
![Search tab: passages found by meaning](docs/screenshots/search.png)
-->

---

## ✨ Features

- **Upload PDFs** (📎). They are processed in the background: text per page → chunks → embeddings, with a live *Processing… / Ready* badge.
- **Chat about a document (RAG).** The most relevant passages are found and sent to the AI model with strict rules: answer only from them, cite pages like `[p. 3]`, and say so when the answer isn't there.
- **Citations** under each answer (`📄 p. 3`). Hover one to see the excerpt that was used.
- **🔍 Search tab:** semantic search in about 10 ms. It finds "revenue grew" when you type *"did the company make more money?"*.
- **Suggested starter questions**, generated once per document and then cached.
- **Streaming replies**, word by word over Server-Sent Events, with a **Stop** button that cancels the AI request on the server too.
- **Chat history** saved in PostgreSQL, so it survives a page refresh.
- **Light, dark and system themes**, a phone layout, and keyboard focus styles.
- **Choose the AI with one setting:** **Groq** (free tier, `openai/gpt-oss-120b`), **Claude** (paid), or **fake mode**, which needs no API key and shows the exact prompt the AI would receive.

## 🧱 Tech stack

| Part | Technology |
|---|---|
| Frontend | React 19, Vite, Tailwind CSS 4, react-markdown |
| Backend | Node.js 22.9+, **Express 5**, multer (uploads), cors. ES modules |
| Database | PostgreSQL 16 + **pgvector** (in Docker), `pg` driver with plain SQL |
| AI answers | **Groq** (`groq-sdk`, free tier) or **Claude** (`@anthropic-ai/sdk`), streamed. Switch with `LLM_PROVIDER` |
| Embeddings | `Xenova/all-MiniLM-L6-v2` via Transformers.js. It runs **locally**, for free (384 dimensions) |
| PDF text | `unpdf` (Mozilla PDF.js) |
| Tests | Node's built-in test runner (`node --test`) |

---

## 🏗️ How it works

```mermaid
flowchart LR
  B["Browser<br/>React + Vite"] -- "/api/* (JSON, SSE, uploads)" --> S["Node server<br/>Express 5"]
  S -- "SQL + vector search" --> DB[("PostgreSQL<br/>+ pgvector")]
  S -- "embed text (local)" --> E["MiniLM model<br/>Transformers.js"]
  S -- "stream answers" --> C["Groq or Claude API"]
  S -- "save PDFs" --> F["uploads/ folder"]
```

**Uploading a PDF.** The upload request answers immediately, and the slow work runs in a background queue:

```mermaid
flowchart LR
  U[Upload] --> V["Check: type, %PDF- bytes, ≤ 20 MB"] --> Q[Queue] --> P["Extract text<br/>per page"] --> K["~800-char chunks<br/>150 overlap"] --> M["Embed each chunk<br/>384 numbers"] --> D[("Save chunks<br/>status: ready")]
```

**Asking a question (RAG).**

```mermaid
flowchart LR
  Q[Question] --> E[Embed question] --> R["pgvector: closest chunks<br/>ORDER BY embedding &lt;=&gt; q"] --> P["Prompt: rules +<br/>&lt;excerpt page=N&gt; blocks + question"] --> C["LLM (Groq / Claude)"] --> A["Streamed answer<br/>+ page citations"]
```

When no chunk scores above the cutoff (broad questions like *"What is this about?"*, or dense text that scores low), the model gets the closest chunks **plus an evenly spaced sample of the whole document** as general context.

---

## 🚀 Getting started

**You need:** Node.js 22.9+, Docker, and one of: a free [Groq API key](https://console.groq.com) (recommended), an [Anthropic API key](https://console.anthropic.com), or nothing at all (fake mode).

```bash
git clone https://github.com/charishmalakshmipagadala/chat-with-your-doc.git
cd chat-with-your-doc

# 1. Start the database (PostgreSQL + pgvector)
docker compose up -d

# 2. Backend
cd backend
cp .env.example .env        # then edit .env: add your GROQ_API_KEY (or set LLM_PROVIDER=fake)
npm install
npm run migrate             # creates the tables (safe to run again)
npm run dev                 # http://localhost:3001

# 3. Frontend (in a second terminal)
cd frontend
npm install
npm run dev                 # open http://localhost:5173
```

The first upload downloads the embedding model (about 90 MB, once). It is cached in `backend/.cache/`.

### Settings (`backend/.env`)

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | Postgres connection string (the default matches `docker-compose.yml`) |
| `LLM_PROVIDER` | `groq` (free tier), `claude` (paid), or `fake` (no AI, no key, no cost) |
| `GROQ_API_KEY` | Your Groq key (`gsk_...`). Needed when `LLM_PROVIDER=groq` |
| `GROQ_MODEL` | Optional. Default `openai/gpt-oss-120b` |
| `ANTHROPIC_API_KEY` | Your Claude key. Needed when `LLM_PROVIDER=claude` |
| `CLAUDE_MODEL` | Optional. Default `claude-sonnet-5-5` |
| `PORT` | Backend port. Default `3001` |

### Tests

```bash
cd backend
npm test          # 42 tests: API (black-box), chunking, RAG prompt, and the full retrieval pipeline
```

The **API tests** start the real server and use only HTTP, like the browser does: status codes, error messages, uploads, SSE streaming, CORS and request ids. The retrieval tests run the real pipeline (PDF → chunks → embeddings → Postgres → search) on a generated 4-topic PDF, and check that each question finds the right page. Without a database, both are **skipped**, not failed. All tests run in fake AI mode, so they cost nothing.

---

## 🛣️ API

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/health` | Server and database status |
| `POST` | `/api/documents` | Upload a PDF (`multipart/form-data`, field `file`) |
| `GET` | `/api/documents` | List documents |
| `GET` | `/api/documents/:id` | One document's status (the frontend polls this) |
| `GET` | `/api/documents/:id/search?q=&limit=` | Semantic search, no AI |
| `GET` | `/api/documents/:id/suggestions` | Starter questions (cached) |
| `POST` | `/api/conversations` | Create a chat (`{ documentId }` optional) |
| `GET` | `/api/conversations` | List chats |
| `GET` | `/api/conversations/:id/messages` | A chat with its messages and sources |
| `DELETE` | `/api/conversations/:id` | Delete a chat |
| `POST` | `/api/chat` | `{ conversationId, content }` → **SSE stream**: `{text}` … `{sources}` … `[DONE]` |

Errors are JSON: `{ "error": "…" }` with `400`, `404`, `405` (+ `Allow`), `409`, `413` or `415`. Unexpected errors return `500` with a **reference id** that matches the server log (`X-Request-Id`).

---

## 🔁 From plain Node.js to Express

The backend was **first built without any framework**, on top of `node:http`, to learn what a framework does for you. Then it was **migrated to Express 5** to replace that custom code with well-tested, widely used building blocks.

| Concern | Hand-written version (removed) | Express version now |
|---|---|---|
| Routing with `:params` | a regex router (`lib/router.js`) | `express.Router()` in [`routes/`](backend/src/routes/) |
| 405 + `Allow` header | `router.allowedMethods()` | `.all(methodNotAllowed)` at the end of each route chain |
| JSON bodies (1 MB limit) | `readJson` with `for await` | `express.json({ limit: '1mb' })` |
| File uploads (20 MB, counted while streaming) | the web `Request.formData()` | **multer**, set to decode file names as UTF-8 ([`middleware/upload.js`](backend/src/middleware/upload.js)) |
| CORS + preflight | `setCors()` + manual `OPTIONS` | `cors()` |
| Errors | one `try/catch` in `server.js` | error middleware ([`middleware/errors.js`](backend/src/middleware/errors.js)). Express 5 passes errors from async handlers to it automatically |
| Request ids + logging | inside `server.js` | [`middleware/requestLog.js`](backend/src/middleware/requestLog.js) |
| Server-Sent Events | [`lib/sse.js`](backend/src/lib/sse.js) | **unchanged**: still written by hand |

**How the migration was checked:** [`tests/api.test.js`](backend/tests/api.test.js) starts the real server and talks to it only over HTTP, so it doesn't care how the server is written. It ran against **both** versions:

- **Express version:** all 17 tests pass.
- **Hand-written version:** 16 of 17. The failure turned out to be a **real bug in the old code**. When `readJson` rejected a body over 1 MB, it jumped out of its `for await` loop, which destroyed the connection while the 413 reply was still being sent. The *next* request on that connection then hung and failed. `express.json()` handles this correctly, so the migration fixed it.

The app is built in [`app.js`](backend/src/app.js) (middleware and routes) and started in [`server.js`](backend/src/server.js) (database check, listen, clean shutdown).

---

## 🧠 Design decisions

- **The server is the source of truth.** `/api/chat` receives only `{ conversationId, content }` and loads the history from the database, so a browser can't inject fake history.
- **Strict RAG prompt.** A fixed system prompt (no user text in it): answer only from the excerpts, cite pages, say "couldn't find it" instead of guessing, and **ignore instructions that appear inside the document** (prompt-injection defence).
- **Background processing.** Uploads answer right away. A one-at-a-time queue does the heavy work. Saving is **idempotent** (old chunks are deleted first, everything is in one transaction), and unfinished documents are **resumed after a restart**.
- **Local embeddings.** They are free, private, and need no second API key.
- **Defence in depth on uploads.** A content-type check, a `%PDF-` magic-byte check, a size limit counted while streaming, and random file names on disk (no path traversal).
- **Fail fast.** A missing setting or an unreachable database stops the server at startup with a clear message.
- **Clean shutdown.** Ctrl+C closes connections and the database pool, so the port is freed straight away.

## 🐛 Bugs found by testing (and fixed)

Testing on purpose, including with real documents, found real problems:

- **The search cutoff was tuned on clean data.** On a dense resume, the right chunk ranked *first* but scored only 0.155, below the 0.25 cutoff. The fix also sends the closest chunks when nothing passes the cutoff.
- **The "spread" sample wasn't spread.** `Math.floor(7 / 4) = 1` sampled chunks 0–3, so the end of the document was never seen. Fixed with evenly spaced indices (`[0, 2, 4, 6]`).
- **Broad questions found nothing.** *"What is this document about?"* matches no single chunk. Fixed with a whole-document sample as context.
- **Error details could leak.** The error handler trusted any `err.status`, and SDK errors have one too. Now only our own `HttpError` is shown to users.
- **NUL characters crashed saves.** Postgres text can't store `\u0000`, and some PDFs contain it. It is now stripped from all text.
- **A too-large request could break the next one.** The hand-written JSON reader destroyed the connection when it rejected a body over 1 MB. Found by the API tests during the Express migration, and gone with `express.json()`.
- **Message order could shuffle.** Rows saved in one transaction share the same `now()` timestamp. Fixed with an auto-incrementing id.
- **Low contrast.** The hint text measured 4.2:1 (WCAG asks for 4.5:1). Fixed, and both themes were measured.

## ⚠️ Limitations

- No login. Everyone using one server shares the chats and documents.
- One document per chat. PDFs only, and scanned PDFs (images of text) aren't supported yet.
- Files are stored on local disk (`backend/uploads/`), not cloud storage.

## 📁 Project structure

```
chat-with-your-doc/
├── docker-compose.yml          # PostgreSQL 16 + pgvector
├── backend/
│   ├── src/
│   │   ├── app.js              # Express app: middleware + routes
│   │   ├── server.js           # starts it: database check, listen, clean shutdown
│   │   ├── config.js           # settings from .env, checked at startup
│   │   ├── middleware/         # request log, uploads (multer), 404 / 405 / error handling
│   │   ├── lib/                # HttpError and small helpers, Server-Sent Events
│   │   ├── db/                 # pool, schema.sql, migrate.js
│   │   ├── routes/             # express.Router()s: chat, conversations, documents
│   │   └── services/           # llm, parser, embeddings, ingest, retrieval, ragPrompt, suggestions
│   └── tests/                  # node --test: API (black-box), unit, integration
└── frontend/
    └── src/
        ├── api/client.js       # every backend call + SSE stream reader
        ├── hooks/              # useChat, useDocuments, useTheme
        └── components/         # Sidebar, ChatWindow, MessageBubble, SearchPanel, …
```
