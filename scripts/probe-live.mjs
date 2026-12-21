// Minimal live probe through the local 3426 shim -> 3425 magpie gateway.
// Sends nothing unless --confirm is passed. Never reads or prints credentials.
// Usage:
//   node scripts/probe-live.mjs --model claude-sonnet-5 [--mode chat|models] [--stream] [--confirm]
//   node scripts/probe-live.mjs --mode models --confirm
// Allowed base is the 3426 shim only; never call 3425 directly.

import { redactSummary } from "../src/redact.mjs"

const args = process.argv.slice(2)
const flagValue = (flag, fallback) => {
  const index = args.indexOf(flag)
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback
}
const confirm = args.includes("--confirm")
const stream = args.includes("--stream")
const base = String(flagValue("--base", process.env.DDESIGN_PROBE_BASE || "http://127.0.0.1:3426")).replace(/\/+$/u, "")
const rawModel = String(flagValue("--model", "claude-sonnet-5"))
const model = rawModel.includes("/") ? rawModel : `ddesign/${rawModel}`
const mode = String(flagValue("--mode", "chat"))

if (/^https?:\/\/(?:127\.0\.0\.1|localhost):3425\b/u.test(base)) {
  console.log(JSON.stringify({ error: "禁止直连 3425，请使用 3426 shim" }))
  process.exit(2)
}

if (!confirm) {
  console.log(JSON.stringify({
    dryRun: true,
    mode,
    base,
    model: mode === "chat" ? model : null,
    stream,
    path: "scripts/probe-live.mjs -> 3426 shim -> 3425 magpie -> upstream",
    note: "未发送任何请求。加 --confirm 才会发一条最小请求；聊天探测可能消耗渠道额度，脚本不读取也不发送任何凭据。",
    commands: {
      chat: `node scripts/probe-live.mjs --model ${rawModel} --confirm`,
      stream: `node scripts/probe-live.mjs --model ${rawModel} --stream --confirm`,
      models: "node scripts/probe-live.mjs --mode models --confirm",
    },
  }, null, 2))
  process.exit(0)
}

function summarizeError(payload, text) {
  const message = payload?.error?.message ?? payload?.message ?? payload?.error ?? text ?? ""
  return redactSummary(typeof message === "string" ? message : JSON.stringify(message), 200)
}

async function probeModels() {
  const startedAt = Date.now()
  const response = await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(30_000) })
  const text = await response.text()
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {}
  const list = Array.isArray(payload?.data) ? payload.data : []
  const ids = list.map((item) => String(item?.id ?? "")).filter(Boolean)
  const matched = ids.filter((id) => id.startsWith("ddesign/"))
  return {
    mode: "models",
    base,
    status: response.status,
    total: ids.length,
    ddesignCount: matched.length,
    sample: matched.slice(0, 5),
    ms: Date.now() - startedAt,
    ...(response.ok ? {} : { error: summarizeError(payload, text) }),
  }
}

async function probeChat() {
  const startedAt = Date.now()
  const response = await fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream, max_tokens: 16, messages: [{ role: "user", content: "ping" }] }),
    signal: AbortSignal.timeout(120_000),
  })
  const out = { mode: "chat", base, model, stream, status: response.status, ms: 0, models: [], contentLength: 0, done: false, finishReason: null, error: null }
  if (!stream) {
    const text = await response.text()
    let payload = null
    try {
      payload = JSON.parse(text)
    } catch {}
    if (typeof payload?.model === "string") out.models.push(payload.model)
    const message = payload?.choices?.[0]?.message
    out.contentLength = String(message?.content ?? "").length
    out.finishReason = payload?.choices?.[0]?.finish_reason ?? null
    if (!response.ok || payload?.error) out.error = summarizeError(payload, text)
  } else {
    const reader = response.body?.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let cut = buffer.indexOf("\n")
        while (cut >= 0) {
          const line = buffer.slice(0, cut).replace(/\r$/u, "")
          buffer = buffer.slice(cut + 1)
          cut = buffer.indexOf("\n")
          if (!line.startsWith("data:")) continue
          const payloadText = line.slice(5).trim()
          if (payloadText === "[DONE]") {
            out.done = true
            continue
          }
          try {
            const chunk = JSON.parse(payloadText)
            if (typeof chunk?.model === "string" && !out.models.includes(chunk.model)) out.models.push(chunk.model)
            const delta = chunk?.choices?.[0]?.delta
            if (delta?.content) out.contentLength += String(delta.content).length
            if (chunk?.choices?.[0]?.finish_reason) out.finishReason = chunk.choices[0].finish_reason
            if (chunk?.error) out.error = summarizeError(chunk, payloadText)
          } catch {}
        }
      }
    }
  }
  out.ms = Date.now() - startedAt
  return out
}

try {
  const result = mode === "models" ? await probeModels() : await probeChat()
  console.log(JSON.stringify(result, null, 2))
  process.exit(result.status >= 200 && result.status < 300 ? 0 : 1)
} catch (error) {
  const name = String(error?.name ?? "Error")
  const timedOut = name === "TimeoutError" || name === "AbortError"
  console.log(JSON.stringify({ mode, status: 0, error: timedOut ? "探测超时（未获响应）" : redactSummary(String(error?.message ?? error), 200) }, null, 2))
  process.exit(1)
}
