// Small helpers shared by the routes.

// An error that carries an HTTP status code. Handlers can
// `throw new HttpError(400, '...')`, and the error middleware
// (middleware/errors.js) turns it into a JSON response with that status.
export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

// Postgres text columns can't store the NUL character (\u0000) — trying to
// throws "invalid byte sequence". It's invisible and never meaningful, so
// remove it from any text before it goes into the database.
export function stripNul(text) {
  return text.replaceAll('\u0000', '')
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// IDs in URLs come from the user. If one isn't a valid UUID, no row can have
// it — answer 404 right away instead of letting Postgres throw a type error (500).
export function assertUuid(id, what = 'Item') {
  if (!UUID_RE.test(id)) throw new HttpError(404, `${what} not found`)
}

// Query-string values can be repeated (?q=a&q=b), and Express then gives an
// array. Use the first value, like URLSearchParams.get() does.
export function firstValue(value) {
  return Array.isArray(value) ? value[0] : value
}
