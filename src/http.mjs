// Timeout, abort and body-stream helpers shared by chat, media and points requests.

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
export const DEFAULT_FIRST_PACKET_TIMEOUT_MS = 60_000
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 120_000

export function envNumber(name, fallback, { min = 0 } = {}) {
  const raw = process.env[name]
  if (raw === undefined || raw === "") return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value >= min ? Math.floor(value) : fallback
}

export function timeoutError(message = "上游响应超时") {
  const error = new Error(message)
  error.name = "TimeoutError"
  error.status = 504
  return error
}

export function abortError(message = "请求已取消（客户端中断或超时中止）") {
  const error = new Error(message)
  error.name = "AbortError"
  error.status = 499
  return error
}

export function isAbortError(error) {
  if (!error || typeof error !== "object") return false
  return error.name === "AbortError" || error.code === 20 || error.code === "ABORT_ERR"
}

export function isTimeoutError(error) {
  if (!error || typeof error !== "object") return false
  return (
    error.name === "TimeoutError" ||
    error.code === 23 ||
    error.code === "UND_ERR_HEADERS_TIMEOUT" ||
    error.code === "UND_ERR_BODY_TIMEOUT" ||
    error.code === "ETIMEDOUT"
  )
}

export function isRetryableFetchError(error) {
  if (!error) return false
  if (isAbortError(error)) return false
  if (isTimeoutError(error)) return true
  if (error instanceof TypeError) return true
  return /fetch failed|ECONNRESET|EPIPE|ECONNREFUSED|socket hang up|terminated/i.test(String(error?.message ?? ""))
}

export function startTimeoutAbort({ signal, timeoutMs, message } = {}) {
  const controller = new AbortController()
  const numeric = Number(timeoutMs)
  let timer = null
  const onAbort = () => controller.abort(signal?.reason ?? abortError())
  if (signal) {
    if (signal.aborted) onAbort()
    else signal.addEventListener("abort", onAbort, { once: true })
  }
  if (Number.isFinite(numeric) && numeric > 0) {
    const seconds = Math.max(1, Math.round(numeric / 1000))
    timer = setTimeout(() => controller.abort(timeoutError(message || `上游响应超时：${seconds} 秒没有返回响应`)), numeric)
  }
  return {
    signal: controller.signal,
    clear() {
      if (timer) clearTimeout(timer)
      timer = null
      if (signal) signal.removeEventListener("abort", onAbort)
    },
  }
}

/** Fetch that aborts with a TimeoutError when the response headers do not arrive in time. */
export async function fetchWithTimeout(url, init = {}, { timeoutMs = 0, signal, fetchImpl = globalThis.fetch } = {}) {
  const timeout = startTimeoutAbort({ signal, timeoutMs, message: `上游响应超时：${Math.max(1, Math.round(Number(timeoutMs) / 1000))} 秒没有返回响应` })
  try {
    return await fetchImpl(url, { ...init, signal: timeout.signal })
  } catch (error) {
    const reason = timeout.signal.aborted ? timeout.signal.reason : null
    if (reason?.name === "TimeoutError") throw reason
    if (signal?.aborted) throw signal.reason ?? abortError()
    throw error
  } finally {
    timeout.clear()
  }
}

/** Read one chunk from a reader, rejecting with a TimeoutError or abort reason when it stalls. */
export function readChunkWithTimeout(reader, timeoutMs, signal) {
  const numeric = Number(timeoutMs)
  const hasTimeout = Number.isFinite(numeric) && numeric > 0
  if (!hasTimeout && !signal) return reader.read()
  return new Promise((resolve, reject) => {
    let settled = false
    let timer = null
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      timer = null
      if (signal) signal.removeEventListener("abort", onAbort)
    }
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      cleanup()
      fn(value)
    }
    const onAbort = () => {
      const error = signal?.reason ?? abortError()
      finish(reject, error)
      try {
        reader.cancel(error).catch(() => {})
      } catch {}
    }
    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener("abort", onAbort, { once: true })
    }
    if (hasTimeout) {
      const seconds = Math.max(1, Math.round(numeric / 1000))
      timer = setTimeout(() => {
        const error = timeoutError(`上游响应超时：${seconds} 秒没有新数据`)
        finish(reject, error)
        try {
          reader.cancel(error).catch(() => {})
        } catch {}
      }, numeric)
    }
    reader.read().then(
      (result) => finish(resolve, result),
      (error) => finish(reject, error),
    )
  })
}

/** Read a whole response body with first-packet and idle timeouts. */
export async function readTextWithTimeout(response, { firstPacketTimeoutMs = 0, idleTimeoutMs = 0, signal } = {}) {
  if (!response?.body) return ""
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  let first = true
  try {
    for (;;) {
      const timeoutMs = first ? firstPacketTimeoutMs || idleTimeoutMs : idleTimeoutMs
      const { done, value } = await readChunkWithTimeout(reader, timeoutMs, signal)
      if (done) break
      first = false
      if (value && value.length) text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return text
  } finally {
    try {
      reader.releaseLock()
    } catch {}
  }
}

/**
 * Resume a body whose first chunk was already read, enforcing an idle timeout between chunks.
 * onDone runs exactly once when the stream closes, errors or is cancelled.
 */
export function resumeBodyWithIdle(firstChunk, reader, { idleTimeoutMs = 0, signal, onDone } = {}) {
  let finished = false
  let first = firstChunk
  const finish = () => {
    if (finished) return
    finished = true
    try {
      onDone?.()
    } catch {}
  }
  return new ReadableStream({
    start(controller) {
      if (first && first.length) controller.enqueue(first)
      first = null
    },
    async pull(controller) {
      try {
        const { done, value } = await readChunkWithTimeout(reader, idleTimeoutMs, signal)
        if (done) {
          controller.close()
          finish()
          return
        }
        if (value && value.length) controller.enqueue(value)
      } catch (error) {
        try {
          controller.error(error)
        } catch {}
        finish()
      }
    },
    cancel(reason) {
      finish()
      try {
        reader.cancel(reason).catch(() => {})
      } catch {}
    },
  })
}

/** Wrap a response body so silent upstream stalls error with TimeoutError. */
export function guardBodyWithIdle(body, { idleTimeoutMs = 0, signal, onDone } = {}) {
  const reader = body.getReader()
  return resumeBodyWithIdle(null, reader, { idleTimeoutMs, signal, onDone })
}

export function sleep(ms, signal) {
  const numeric = Number(ms)
  if (!(numeric > 0)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort)
      resolve()
    }, numeric)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? abortError())
    }
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener("abort", onAbort, { once: true })
    }
  })
}
