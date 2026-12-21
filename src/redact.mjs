// Redact credentials and auth headers from text that may surface in error messages.
// Provider replies are kept as evidence; only plugin-generated copy and summaries pass here.

const REDACT_RULES = [
  [/\b(cookie\s*[:=]\s*)[^\r\n]+/gi, "$1[REDACTED]"],
  [/\b(Basic\s+)[A-Za-z0-9+/=]{8,}/gi, "$1[REDACTED]"],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g, "[REDACTED]"],
  [
    /("?(?:x-csrf-token|csrf[_-]?token|csrf|authorization|access[_-]?token|refresh[_-]?token|accessToken|refreshToken|token|password|secret|api[_-]?key|apikey)"?\s*[:=]\s*"?)(?:(?:Bearer|Basic)\s+)?[^"\s,;}]+/gi,
    "$1[REDACTED]",
  ],
  [/\b(?:sk|key)[-_][A-Za-z0-9_-]{12,}\b/gi, "[REDACTED]"],
  [/(1[3-9]\d)\d{4}(\d{4})/g, "$1****$2"],
]

const SECRET_HEADER_NAME = /authorization|cookie|token|csrf|secret|password|apikey|api-key/i

function headerEntriesOf(headers) {
  if (!headers) return []
  if (typeof headers.forEach === "function" && !Array.isArray(headers)) {
    const collected = []
    headers.forEach((value, key) => collected.push([key, value]))
    return collected
  }
  if (Array.isArray(headers)) return headers.map((entry) => [entry[0], entry[1]])
  return Object.entries(headers)
}

export function redactText(value) {
  let output = typeof value === "string" ? value : String(value ?? "")
  for (const [pattern, replacement] of REDACT_RULES) output = output.replace(pattern, replacement)
  return output
}

export function redactSummary(value, maxLength = 300) {
  const cleaned = redactText(value).replace(/\s+/g, " ").trim()
  const limit = Number(maxLength) > 0 ? Number(maxLength) : 300
  return cleaned.length > limit ? `${cleaned.slice(0, limit)}…` : cleaned
}

export function redactHeaders(headers = {}) {
  const output = {}
  for (const [key, value] of headerEntriesOf(headers)) {
    const name = String(key)
    output[name] = SECRET_HEADER_NAME.test(name) ? "[REDACTED]" : redactText(value)
  }
  return output
}
