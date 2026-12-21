import { PROVIDER_NAME } from "./context.mjs"
import { isAbortError, isTimeoutError } from "./http.mjs"
import { redactText } from "./redact.mjs"

const AUTH_CODE = /401|LOGIN|TOKEN|SESSION|UNAUTHORIZED|INVALID_CREDENTIAL|WRONG_PASSWORD/i
const LOGIN_EXPIRED_TEXT = /登录(?:已)?失效|登录态(?:已)?过期|未登录|请重新登录|请先登录|session[\s_-]?expired|token[\s_-]?expired|invalid[\s_-]+token|invalid[\s_-]+credential/i
const RATE_CODE = /429|RATE|TOO_MANY|FREQUENT|THROTTL/i
const QUOTA_CODE = /402|QUOTA|CREDIT|BALANCE|INSUFFICIENT|NO_QUOTA|POINT|余额|积分|堆豆|额度|欠费/i
const FORBIDDEN_CODE = /403|FORBIDDEN|NO_PERMISSION|PERMISSION_DENIED|无权限|禁止/i
const NOT_FOUND_CODE = /404|NOT_FOUND|NOT_FOUND_ERROR|不存在/i
const BAD_REQUEST_CODE = /400|BAD_REQUEST|INVALID|VALIDATION|参数/i

const RISK_FORBIDDEN_TEXT = /风控|风险(?:拦截|控制)|访问(?:过于)?频繁|操作(?:过于)?频繁|请求(?:过于)?频繁|频率(?:过快|过高)|限流|人机验证|验证码|滑块|环境异常|账号异常|异常(?:请求|操作|流量)|risk[ _-]?(?:control|blocked)|too[ _-]?many|rate[ _-]?limit|frequent/i
const CONTENT_FORBIDDEN_TEXT = /内容(?:审核|安全|违规|过滤|不合规|不适当)|审核未通过|违规内容|敏感(?:词|内容)|不合规|content[ _-]?(?:filter|policy|moderation)|sensitive|moderation|inappropriate|unsafe|policy[ _-]?violation/i

const ERROR_HEADER_ALLOWLIST = Object.freeze([
  "retry-after",
  "retry-after-ms",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "request-id",
  "x-request-id",
])

export const FORBIDDEN_KIND = Object.freeze({
  riskControl: "risk_control",
  contentFiltered: "content_filtered",
  permissionDenied: "permission_denied",
})

export class UpstreamError extends Error {
  constructor(
    message,
    { status = 0, upstreamStatus = 0, code = "", rawBody, upstreamHeaders, authEvidence = false, retryAfterMs = 0, forbiddenKind = "", hint = "" } = {},
  ) {
    super(String(message ?? ""))
    this.name = "UpstreamError"
    if (status) this.status = status
    if (upstreamStatus) this.upstreamStatus = upstreamStatus
    if (code !== "") this.code = code
    if (rawBody !== undefined) this.rawBody = rawBody
    if (upstreamHeaders) this.upstreamHeaders = upstreamHeaders
    if (Number(retryAfterMs) > 0) this.retryAfterMs = Number(retryAfterMs)
    if (forbiddenKind) this.forbiddenKind = forbiddenKind
    if (hint) this.hint = hint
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

export function parseRetryAfter(value, now = Date.now()) {
  if (value === undefined || value === null) return 0
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? Math.ceil(value * 1000) : 0
  const text = String(value).trim()
  if (!text) return 0
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const seconds = Number(text)
    return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds * 1000) : 0
  }
  const timestamp = Date.parse(text)
  if (Number.isNaN(timestamp)) return 0
  const delta = timestamp - now
  return delta > 0 ? delta : 0
}

function headerValueOf(headers, wantedName) {
  if (!headers) return ""
  const wanted = String(wantedName).toLowerCase()
  if (typeof headers.get === "function") {
    const value = headers.get(wanted)
    return value === null || value === undefined ? "" : String(value).trim()
  }
  const entries = Array.isArray(headers) ? headers : Object.entries(headers)
  for (const [key, value] of entries) {
    if (String(key).toLowerCase() === wanted) return value === undefined || value === null ? "" : String(value).trim()
  }
  return ""
}

export function retryAfterMsOf(headers, now = Date.now()) {
  const millisecondHeader = headerValueOf(headers, "retry-after-ms")
  if (/^\d+(?:\.\d+)?$/.test(millisecondHeader)) return Math.max(0, Math.ceil(Number(millisecondHeader)))
  return parseRetryAfter(headerValueOf(headers, "retry-after"), now)
}

export function classifyForbidden(text = "") {
  const sample = String(text ?? "")
  if (CONTENT_FORBIDDEN_TEXT.test(sample)) return FORBIDDEN_KIND.contentFiltered
  if (RISK_FORBIDDEN_TEXT.test(sample)) return FORBIDDEN_KIND.riskControl
  return FORBIDDEN_KIND.permissionDenied
}

export function forbiddenHint(kind) {
  if (kind === FORBIDDEN_KIND.riskControl) {
    return "上游风控拦截（不是登录失效）：请降低并发、等待冷却结束再试，不要连续重试；必要时稍后再来"
  }
  if (kind === FORBIDDEN_KIND.contentFiltered) {
    return "上游内容审核未通过：请修改提示词或附件里的敏感内容后重试"
  }
  return `${PROVIDER_NAME} 账号当前没有该模型或功能的权限：请确认账号已开通、堆豆充足，或换一个模型/账号再试`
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
  const message = redactText(payloadMessage(payload, text) || `HTTP ${response.status}`)
  const status = response.status
  const forbiddenKind = status === 403 ? classifyForbidden(`${message} ${code}`) : ""
  return new UpstreamError(message, {
    status,
    upstreamStatus: status,
    code,
    rawBody: text,
    upstreamHeaders: responseHeadersOf(response.headers),
    authEvidence: status === 401 && (isAuthCode(code) || LOGIN_EXPIRED_TEXT.test(message)),
    retryAfterMs: retryAfterMsOf(response.headers),
    forbiddenKind,
    hint: forbiddenKind ? forbiddenHint(forbiddenKind) : "",
  })
}

export function businessErrorFromPayload(payload, text, response) {
  const code = payloadCode(payload)
  const message = redactText(payloadMessage(payload, text) || (code || "upstream error"))
  const status = statusOfBusiness(code, message)
  const forbiddenKind = status === 403 ? classifyForbidden(`${message} ${code}`) : ""
  return new UpstreamError(message, {
    status,
    upstreamStatus: response?.status ?? 0,
    code,
    rawBody: text,
    upstreamHeaders: responseHeadersOf(response?.headers),
    authEvidence: isAuthCode(code) || LOGIN_EXPIRED_TEXT.test(message),
    retryAfterMs: retryAfterMsOf(response?.headers),
    forbiddenKind,
    hint: forbiddenKind ? forbiddenHint(forbiddenKind) : "",
  })
}

function jsonErrorResponse(status, { message, type, code, hint, retryAfterMs, upstreamHeaders, signIn } = {}) {
  const headers = new Headers({ "content-type": "application/json; charset=utf-8" })
  for (const name of ERROR_HEADER_ALLOWLIST) {
    const value = headerValueOf(upstreamHeaders, name)
    if (value) headers.set(name, value)
  }
  if (status === 429 && Number(retryAfterMs) > 0) headers.set("retry-after", String(Math.max(1, Math.ceil(Number(retryAfterMs) / 1000))))
  if (signIn) headers.set("X-Magpie-Sign-In", signIn)
  const body = { message: redactText(message), type }
  if (code) body.code = code
  body.status = status
  if (hint) body.hint = hint
  return new Response(JSON.stringify({ error: body }), { status, headers })
}

export function errorResponseOf(error, fallbackStatus = 502) {
  if (isAbortError(error)) {
    return jsonErrorResponse(499, { message: "请求已取消（客户端中断或超时中止）", type: "invalid_request_error", code: "request_aborted" })
  }
  if (isTimeoutError(error)) {
    const raw = String(error?.message ?? "")
    const message = /[一-鿿]/.test(raw) ? raw : "上游响应超时，请稍后重试"
    return jsonErrorResponse(504, { message, type: "upstream_error", code: "upstream_timeout" })
  }
  const status = Number(error?.status) || fallbackStatus
  const signIn = signInHeaders(error)["X-Magpie-Sign-In"]
  if (status === 403) {
    const kind = error?.forbiddenKind || classifyForbidden(`${error?.message ?? ""} ${error?.code ?? ""}`)
    const hint = error?.hint || forbiddenHint(kind)
    const rawMessage = String(error?.message ?? (typeof error === "string" ? error : "") ?? "").trim()
    return jsonErrorResponse(403, {
      message: rawMessage ? `${rawMessage}（${hint}）` : hint,
      type: "permission_error",
      code: kind,
      hint,
      upstreamHeaders: error?.upstreamHeaders,
    })
  }
  if (error?.rawBody !== undefined && status >= 400) {
    const headers = new Headers(error.upstreamHeaders || {})
    if (!headers.has("content-type")) headers.set("content-type", "application/json; charset=utf-8")
    if (signIn) headers.set("X-Magpie-Sign-In", signIn)
    return new Response(error.rawBody, { status, headers })
  }
  const type = status === 401 ? "authentication_error" : status === 402 ? "insufficient_quota" : status === 429 ? "rate_limit_error" : status === 404 ? "not_found_error" : status >= 500 ? "upstream_error" : "invalid_request_error"
  return jsonErrorResponse(status, {
    message: String(error?.message ?? error),
    type,
    code: error?.code,
    retryAfterMs: error?.retryAfterMs,
    upstreamHeaders: error?.upstreamHeaders,
    signIn,
  })
}

export function usageErrorOf(error) {
  const sign = signInHeaders(error)["X-Magpie-Sign-In"]
  const message = isTimeoutError(error)
    ? "上游响应超时，请稍后重试"
    : isAbortError(error)
      ? "请求已取消"
      : redactText(String(error?.message ?? error))
  return {
    error: message,
    ...(sign === "expired" ? { signIn: "expired" } : sign === "kept" ? { signIn: "kept" } : {}),
  }
}

export { isAbortError, isTimeoutError }
