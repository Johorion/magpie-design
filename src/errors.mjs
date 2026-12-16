const AUTH_CODE = /401|LOGIN|TOKEN|SESSION|UNAUTHORIZED|INVALID_CREDENTIAL|WRONG_PASSWORD/i
const LOGIN_EXPIRED_TEXT = /登录(?:已)?失效|登录态(?:已)?过期|未登录|请重新登录|请先登录|session[\s_-]?expired|token[\s_-]?expired|invalid[\s_-]+token|invalid[\s_-]+credential/i
const RATE_CODE = /429|RATE|TOO_MANY|FREQUENT|THROTTL/i
const QUOTA_CODE = /402|QUOTA|CREDIT|BALANCE|INSUFFICIENT|NO_QUOTA|POINT|余额|积分|堆豆|额度|欠费/i
const FORBIDDEN_CODE = /403|FORBIDDEN|NO_PERMISSION|PERMISSION_DENIED|无权限|禁止/i
const NOT_FOUND_CODE = /404|NOT_FOUND|NOT_FOUND_ERROR|不存在/i
const BAD_REQUEST_CODE = /400|BAD_REQUEST|INVALID|VALIDATION|参数/i

export class UpstreamError extends Error {
  constructor(message, { status = 0, upstreamStatus = 0, code = "", rawBody, upstreamHeaders, authEvidence = false } = {}) {
    super(String(message ?? ""))
    this.name = "UpstreamError"
    if (status) this.status = status
    if (upstreamStatus) this.upstreamStatus = upstreamStatus
    if (code !== "") this.code = code
    if (rawBody !== undefined) this.rawBody = rawBody
    if (upstreamHeaders) this.upstreamHeaders = upstreamHeaders
    this.authEvidence = authEvidence === true
  }
}

export function payloadCode(payload) {
  if (!payload || typeof payload !== "object") return ""
  const code = payload.code ?? payload.error_code ?? payload.error?.code ?? ""
  return code === null || code === undefined ? "" : String(code)
}

export function payloadMessage(payload, fallbackText = "") {
  if (payload && typeof payload === "object") {
    for (const key of ["detailMessage", "message", "msg", "error_msg", "error_description"]) {
      const value = payload[key]
      if (typeof value === "string" && value.trim()) return value.trim()
    }
    if (typeof payload.error === "string" && payload.error.trim()) return payload.error.trim()
    if (typeof payload.error?.message === "string" && payload.error.message.trim()) return payload.error.message.trim()
    if (typeof payload.detail === "string" && payload.detail.trim()) return payload.detail.trim()
  }
  if (typeof fallbackText === "string" && fallbackText.trim()) return fallbackText.trim().slice(0, 4096)
  if (typeof payload === "string" && payload.trim()) return payload.trim().slice(0, 4096)
  return ""
}

export function isAuthCode(code) {
  const numeric = Number(code)
  if (numeric === 401 || numeric === 5001) return true
  return AUTH_CODE.test(String(code ?? ""))
}

function statusOfCode(code) {
  const numeric = Number(code)
  if (numeric >= 400 && numeric <= 599) return numeric
  if (numeric === 5001) return 401
  const text = String(code ?? "")
  if (!text) return 0
  if (isAuthCode(text)) return 401
  if (RATE_CODE.test(text)) return 429
  if (QUOTA_CODE.test(text)) return 402
  if (FORBIDDEN_CODE.test(text)) return 403
  if (NOT_FOUND_CODE.test(text)) return 404
  if (BAD_REQUEST_CODE.test(text)) return 400
  return 0
}

export function statusOfBusiness(code, message = "") {
  const byCode = statusOfCode(code)
  if (byCode) return byCode
  if (LOGIN_EXPIRED_TEXT.test(message)) return 401
  if (RATE_CODE.test(message)) return 429
  if (QUOTA_CODE.test(message)) return 402
  if (FORBIDDEN_CODE.test(message)) return 403
  if (NOT_FOUND_CODE.test(message)) return 404
  if (BAD_REQUEST_CODE.test(message)) return 400
  return 502
}

export function isAuthEvidence(error) {
  if (error?.authEvidence === true) return true
  if (error?.sessionExpired === true) return true
  const code = error?.code ?? error?.upstreamCode ?? ""
  if (code !== "" && code !== null && code !== undefined && isAuthCode(code)) return true
  return LOGIN_EXPIRED_TEXT.test(String(error?.message ?? ""))
}

export function signInHeaders(error) {
  const status = Number(error?.status) || 0
  if (status === 402) return { "X-Magpie-Sign-In": "kept" }
  if (status === 401 && isAuthEvidence(error)) return { "X-Magpie-Sign-In": "expired" }
  return {}
}

export function responseHeadersOf(headers) {
  if (!headers) return {}
  const out = {}
  const entries = typeof headers.entries === "function" ? headers.entries() : Object.entries(headers)
  for (const [key, value] of entries) {
    const lower = String(key).toLowerCase()
    if (["content-length", "content-encoding", "transfer-encoding", "connection", "set-cookie", "set-cookie2"].includes(lower)) continue
    out[key] = value
  }
  return out
}

export function isBusinessFailure(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false
  if (payload.success === false) return true
  const code = payloadCode(payload)
  if (!code || code === "0") return false
  if (payload.success === true) return isAuthCode(code)
  return isAuthCode(code) || !("data" in payload)
}

export function errorFromResponse(response, text, payload) {
  const code = payloadCode(payload)
  const message = payloadMessage(payload, text) || `HTTP ${response.status}`
  return new UpstreamError(message, {
    status: response.status,
    upstreamStatus: response.status,
    code,
    rawBody: text,
    upstreamHeaders: responseHeadersOf(response.headers),
    authEvidence: response.status === 401 && (isAuthCode(code) || LOGIN_EXPIRED_TEXT.test(message)),
  })
}

export function businessErrorFromPayload(payload, text, response) {
  const code = payloadCode(payload)
  const message = payloadMessage(payload, text) || (code || "upstream error")
  return new UpstreamError(message, {
    status: statusOfBusiness(code, message),
    upstreamStatus: response?.status ?? 0,
    code,
    rawBody: text,
    upstreamHeaders: responseHeadersOf(response?.headers),
    authEvidence: isAuthCode(code) || LOGIN_EXPIRED_TEXT.test(message),
  })
}

export function errorResponseOf(error, fallbackStatus = 502) {
  const status = Number(error?.status) || fallbackStatus
  const signIn = signInHeaders(error)
  if (error?.rawBody !== undefined && status >= 400) {
    const headers = new Headers(error.upstreamHeaders || {})
    if (!headers.has("content-type")) headers.set("content-type", "application/json; charset=utf-8")
    for (const [key, value] of Object.entries(signIn)) headers.set(key, value)
    return new Response(error.rawBody, { status, headers })
  }
  const type = status === 401 ? "authentication_error" : status === 404 ? "not_found_error" : status >= 500 ? "upstream_error" : "invalid_request_error"
  return new Response(JSON.stringify({
    error: {
      message: String(error?.message ?? error),
      type,
      ...(error?.code !== undefined && error?.code !== "" ? { code: error.code } : {}),
      status,
    },
  }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...signIn },
  })
}

export function usageErrorOf(error) {
  const sign = signInHeaders(error)["X-Magpie-Sign-In"]
  return {
    error: String(error?.message ?? error),
    ...(sign === "expired" ? { signIn: "expired" } : sign === "kept" ? { signIn: "kept" } : {}),
  }
}
