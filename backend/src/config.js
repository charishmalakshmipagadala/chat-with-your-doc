// All settings in one place, read from process.env (loaded from .env by
// `node --env-file=.env`). Other files import from here instead of reading
// process.env directly, so a missing setting is caught once, at startup.
import { fileURLToPath } from 'node:url'

function required(name) {
  const value = process.env[name]?.trim()
  if (!value) {
    console.error(`\n❌ Missing ${name}. Add it to backend/.env (see .env.example).\n`)
    process.exit(1)
  }
  return value
}

// ---- Which AI writes the answers ----------------------------------------------
//   LLM_PROVIDER=groq    Groq (has a free tier)
//   LLM_PROVIDER=claude  Anthropic Claude (paid)
//   LLM_PROVIDER=fake    no AI: fake streamed replies (free, offline, no key)
// Older setting, still supported: FAKE_LLM=true means "fake", otherwise "claude".
const PROVIDERS = ['groq', 'claude', 'fake']

function chooseProvider() {
  const chosen = process.env.LLM_PROVIDER?.trim().toLowerCase()
  if (!chosen) return process.env.FAKE_LLM === 'true' ? 'fake' : 'claude'
  if (!PROVIDERS.includes(chosen)) {
    console.error(`\n❌ LLM_PROVIDER must be one of: ${PROVIDERS.join(', ')} (got "${chosen}").\n`)
    process.exit(1)
  }
  return chosen
}

const llmProvider = chooseProvider()

// A common mistake: pasting only part of a key, or the wrong one. Warn early
// instead of failing on the first chat.
function warnIfKeyLooksWrong(name, prefix) {
  const key = process.env[name]?.trim()
  if (key && !key.startsWith(prefix)) {
    console.warn(`⚠️  ${name} does not look right (it should start with "${prefix}").`)
  }
}
if (llmProvider === 'claude') warnIfKeyLooksWrong('ANTHROPIC_API_KEY', 'sk-ant-')
if (llmProvider === 'groq') warnIfKeyLooksWrong('GROQ_API_KEY', 'gsk_')

export const config = {
  port: Number(process.env.PORT) || 3001,
  // Uploaded PDFs go in backend/uploads/ (git-ignored), wherever you start the server from.
  uploadDir: fileURLToPath(new URL('../uploads/', import.meta.url)),
  // Downloaded AI model files for embeddings (git-ignored).
  modelCacheDir: fileURLToPath(new URL('../.cache/models/', import.meta.url)),
  databaseUrl: required('DATABASE_URL'),

  llmProvider,
  fakeLlm: llmProvider === 'fake',

  // Each key is only required when that provider is chosen.
  anthropicApiKey: llmProvider === 'claude' ? required('ANTHROPIC_API_KEY') : null,
  claudeModel: process.env.CLAUDE_MODEL || 'claude-sonnet-5-5',

  groqApiKey: llmProvider === 'groq' ? required('GROQ_API_KEY') : null,
  groqModel: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
}
