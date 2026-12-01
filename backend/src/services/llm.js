// Everything that talks to an AI model lives here. The rest of the app only
// uses two functions — streamReply() and suggestQuestions() — and never knows
// which provider answered: Groq, Claude, or the free fake mode.
// Pick one with LLM_PROVIDER in .env (see config.js).
import Anthropic from '@anthropic-ai/sdk'
import Groq from 'groq-sdk'
import { setTimeout as sleep } from 'node:timers/promises'
import { config } from '../config.js'

const SYSTEM_PROMPT =
  'You are a helpful assistant in a "Chat with your Doc" app. Answer clearly and concisely. Use Markdown when it helps.'

// The shape suggested questions must come back in: { "questions": ["...", ...] }
const QUESTIONS_SCHEMA = {
  type: 'object',
  properties: { questions: { type: 'array', items: { type: 'string' } } },
  required: ['questions'],
  additionalProperties: false,
}

// Clients are created only when first needed, so a provider's key is only
// required if that provider is actually used.
let anthropic, groq
const getAnthropic = () => (anthropic ??= new Anthropic({ apiKey: config.anthropicApiKey }))
const getGroq = () => (groq ??= new Groq({ apiKey: config.groqApiKey }))

/**
 * Stream a reply, one piece of text at a time.
 *
 * It's an async generator (`async function*`): the caller loops over it with
 * `for await (const text of streamReply(...))` and gets each piece as soon as
 * it's produced. Every provider yields the same kind of pieces, so the rest of
 * the app can't tell them apart.
 *
 * @param {{ role: 'user' | 'assistant', content: string }[]} messages  the whole conversation so far
 * @param {{ signal?: AbortSignal, system?: string }} options
 *   signal: abort this to stop mid-reply
 *   system: instructions for the model (default: a general assistant)
 */
export function streamReply(messages, options = {}) {
  switch (config.llmProvider) {
    case 'groq':
      return streamGroqReply(messages, options)
    case 'claude':
      return streamClaudeReply(messages, options)
    default:
      return streamFakeReply(messages, options)
  }
}

/**
 * Ask the model for starter questions about a document, as structured JSON
 * ({ "questions": [...] }), so we can JSON.parse the reply safely instead of
 * hoping free text is formatted the way we want.
 *
 * @param {string} prompt  instructions + document excerpts
 * @returns {Promise<string[]>}
 */
export async function suggestQuestions(prompt) {
  const questions =
    config.llmProvider === 'groq'
      ? await suggestQuestionsGroq(prompt)
      : await suggestQuestionsClaude(prompt)
  return Array.isArray(questions) ? questions : []
}

// ---- Groq ---------------------------------------------------------------------
// Groq's API follows the OpenAI "chat completions" format: the system prompt is
// simply the first message, and each streamed chunk carries a small `delta`.

async function* streamGroqReply(messages, { signal, system = SYSTEM_PROMPT } = {}) {
  const stream = await getGroq().chat.completions.create(
    {
      model: config.groqModel,
      messages: [{ role: 'system', content: system }, ...messages],
      stream: true,
      // Room for the answer. gpt-oss models also "think" first, and those
      // hidden reasoning tokens count towards this limit too.
      max_completion_tokens: 8192,
    },
    { signal }, // Stop button → cancel the request to Groq
  )

  let finishReason = null
  for await (const chunk of stream) {
    const choice = chunk.choices[0]
    // delta.content = the answer. (gpt-oss models also send delta.reasoning —
    // their thinking — which we don't show.)
    if (choice?.delta?.content) yield choice.delta.content
    if (choice?.finish_reason) finishReason = choice.finish_reason
  }

  if (finishReason === 'length') {
    yield '\n\n_(The answer was cut off because it got too long.)_'
  }
}

async function suggestQuestionsGroq(prompt) {
  const response = await getGroq().chat.completions.create({
    model: config.groqModel,
    messages: [{ role: 'user', content: prompt }],
    // strict: Groq guarantees the reply matches the schema (supported by the
    // openai/gpt-oss models). Note: Groq can't stream with a schema — fine here.
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'suggested_questions', strict: true, schema: QUESTIONS_SCHEMA },
    },
    reasoning_effort: 'low', // a simple task: no need to think hard
    max_completion_tokens: 4096,
  })
  const { questions } = JSON.parse(response.choices[0]?.message?.content ?? '{}')
  return questions
}

// ---- Claude -------------------------------------------------------------------

async function* streamClaudeReply(messages, { signal, system = SYSTEM_PROMPT } = {}) {
  const stream = getAnthropic().beta.messages.stream(
    {
      model: config.claudeModel,
      max_tokens: 64000,
      system,
      messages,
      // How hard Claude thinks before answering: low | medium | high | xhigh | max
      output_config: { effort: 'medium' },
      // If a safety check declines a request, the API retries it on a suitable
      // fallback model in the same call instead of just stopping.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    },
    { signal },
  )

  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      yield event.delta.text
    }
  }

  // The whole fallback chain declined: tell the user instead of ending silently.
  const final = await stream.finalMessage()
  if (final.stop_reason === 'refusal') {
    yield "\n\n_Sorry, I can't help with that request._"
  }
}

async function suggestQuestionsClaude(prompt) {
  const response = await getAnthropic().beta.messages.create({
    model: config.claudeModel,
    max_tokens: 16000,
    messages: [{ role: 'user', content: prompt }],
    output_config: {
      effort: 'low', // a simple task: no need to think hard
      format: { type: 'json_schema', schema: QUESTIONS_SCHEMA },
    },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
  })

  if (response.stop_reason === 'refusal') return []
  const text = response.content.find((b) => b.type === 'text')?.text ?? '{}'
  return JSON.parse(text).questions
}

// ---- Fake mode (no AI) ------------------------------------------------------------

const FAKE_WORD_DELAY_MS = 40

// Pretends to be an AI: streams a canned Markdown reply word by word.
// With a custom system prompt (document chats), it shows the exact prompt
// the model would have received — handy for seeing how RAG works.
async function* streamFakeReply(messages, { signal, system } = {}) {
  const lastMessage = messages.at(-1).content
  const reply = system
    ? `🧪 **Fake mode**: no AI was called. Here is exactly what the AI would receive.\n\n` +
      `**System prompt:**\n\n\`\`\`text\n${system}\n\`\`\`\n\n` +
      `**Conversation:** ${messages.length} message(s). The last one:\n\n` +
      `\`\`\`text\n${lastMessage}\n\`\`\`\n\n` +
      `Set \`LLM_PROVIDER=groq\` (free tier) or \`claude\` in \`.env\` to get real answers.`
    : `🧪 **Fake mode**: no AI was called (\`LLM_PROVIDER=fake\` in \`.env\`).\n\n` +
      `You asked: _"${lastMessage.slice(0, 200)}"_\n\n` +
      `This reply is streamed **word by word**, just like a real one:\n\n` +
      `- the server sends each piece as an SSE event\n` +
      `- the browser adds it to the message as it arrives\n` +
      `- pressing **Stop** cancels the stream\n\n` +
      `Set \`LLM_PROVIDER=groq\` (free tier) or \`claude\` in \`.env\` to get real answers.`

  // Split into words but keep the spaces/newlines, so Markdown stays intact.
  for (const piece of reply.split(/(?<=\s)/)) {
    await sleep(FAKE_WORD_DELAY_MS, undefined, { signal }) // throws if aborted
    yield piece
  }
}
