// Unified response correction for chat completions (JSON and SSE).
// Rules:
//  - `model` is always rewritten to the requested public model id on chat
//    completion payloads (alias, display name, apiId, unknown/raw id or a
//    missing field alike), so raw upstream ids never reach the host and
//    request-vs-served stays consistent. Non-chat payloads without a model
//    field (e.g. HTTP 200 business errors) are left untouched.
//  - reasoning is dual-written: reasoning_content <-> reasoning on message/delta/root.
//  - SSE is transformed line-by-line with newline preservation (see sse.mjs).

import { publicModelIdOf } from "./catalog.mjs"
import { transformSseStream } from "./sse.mjs"

function dualWriteReasoning(target) {
  if (!target || typeof target !== "object" || Array.isArray(target)) return false
  const hasReasoningContent = typeof target.reasoning_content === "string" && target.reasoning_content.length > 0
  const hasReasoning = typeof target.reasoning === "string" && target.reasoning.length > 0
  if (hasReasoningContent && !hasReasoning) {
    target.reasoning = target.reasoning_content
    return true
  }
  if (hasReasoning && !hasReasoningContent) {
    target.reasoning_content = target.reasoning
    return true
  }
  return false
}

export function rewriteReasoningShape(json) {
  let changed = false
  if (Array.isArray(json.choices)) {
    for (const choice of json.choices) {
      if (!choice || typeof choice !== "object") continue
      if (dualWriteReasoning(choice.delta)) changed = true
      if (dualWriteReasoning(choice.message)) changed = true
    }
  }
  if (dualWriteReasoning(json)) changed = true
  return changed
}

function isChatCompletionPayload(json) {
  if (Array.isArray(json?.choices)) return true
  return typeof json?.object === "string" && /^chat\.completion(?:\.chunk)?$/i.test(json.object)
}

export function rewriteModelAndReasoning(json, requestedModel) {
  if (!json || typeof json !== "object" || Array.isArray(json)) return false
  let changed = false
  const echoModel = publicModelIdOf(requestedModel)
  if (echoModel && (isChatCompletionPayload(json) || typeof json.model === "string")) {
    if (json.model !== echoModel) {
      json.model = echoModel
      changed = true
    }
  }
  if (rewriteReasoningShape(json)) changed = true
  return changed
}

export function rewriteJsonText(text, requestedModel) {
  if (typeof text !== "string" || !text.trim()) return text
  if (!text.trimStart().startsWith("{")) return text
  let json
  try {
    json = JSON.parse(text)
  } catch {
    return text
  }
  if (!json || typeof json !== "object") return text
  if (!rewriteModelAndReasoning(json, requestedModel)) return text
  return JSON.stringify(json)
}

export function rewriteSsePayload(payloadText, requestedModel) {
  if (typeof payloadText !== "string") return payloadText
  const trimmed = payloadText.trim()
  if (!trimmed || trimmed === "[DONE]" || !trimmed.startsWith("{")) return payloadText
  let json
  try {
    json = JSON.parse(trimmed)
  } catch {
    return payloadText
  }
  if (!json || typeof json !== "object") return payloadText
  if (!rewriteModelAndReasoning(json, requestedModel)) return payloadText
  return JSON.stringify(json)
}

function carriesToolCall(part) {
  if (!part || typeof part !== "object") return false
  if (Array.isArray(part.tool_calls)) return part.tool_calls.length > 0
  if (part.tool_calls && typeof part.tool_calls === "object") return true
  return !!(part.function_call && typeof part.function_call === "object")
}

/**
 * Tracks whether each streamed choice ever announced a non-empty finish_reason.
 * Some OpenAI-compatible upstreams close a clean stream with [DONE] (or plain EOF)
 * without the closing chunk strict clients require. closing() returns that missing
 * chunk, or "" when nothing is missing (or no assistant choice was seen).
 */
export function createFinishReasonGuard(requestedModel) {
  const choices = new Map()
  const meta = { id: "", created: 0, model: "" }

  function observe(payloadText) {
    if (typeof payloadText !== "string") return
    const trimmed = payloadText.trim()
    if (!trimmed.startsWith("{")) return
    let json
    try {
      json = JSON.parse(trimmed)
    } catch {
      return
    }
    if (!json || typeof json !== "object" || Array.isArray(json)) return
    if (typeof json.id === "string" && json.id) meta.id = json.id
    if (typeof json.model === "string" && json.model) meta.model = json.model
    if (typeof json.created === "number" && Number.isFinite(json.created)) meta.created = json.created
    if (!Array.isArray(json.choices)) return
    for (const choice of json.choices) {
      if (!choice || typeof choice !== "object") continue
      const index = Number.isInteger(choice.index) && choice.index >= 0 ? choice.index : 0
      let state = choices.get(index)
      if (!state) {
        state = { index, finish: false, toolCalls: false }
        choices.set(index, state)
      }
      if (typeof choice.finish_reason === "string" && choice.finish_reason.trim() !== "") state.finish = true
      if (carriesToolCall(choice.delta) || carriesToolCall(choice.message)) state.toolCalls = true
    }
  }

  function closing() {
    const pending = [...choices.values()].filter((choice) => !choice.finish)
    if (pending.length === 0) return ""
    const model = publicModelIdOf(requestedModel) || requestedModel || meta.model
    const chunk = {
      id: meta.id || `chatcmpl-magpie-design-${Date.now()}`,
      object: "chat.completion.chunk",
      created: meta.created > 0 ? meta.created : Math.floor(Date.now() / 1000),
      ...(model ? { model } : {}),
      choices: pending.map((choice) => ({
        index: choice.index,
        delta: {},
        finish_reason: choice.toolCalls ? "tool_calls" : "stop",
      })),
    }
    return JSON.stringify(chunk)
  }

  return { observe, closing }
}

export function rewriteSseStream(body, requestedModel) {
  return transformSseStream(body, (payload) => rewriteSsePayload(payload, requestedModel), {
    finishGuard: createFinishReasonGuard(requestedModel),
  })
}

/** Rewrite a full Response (SSE or JSON) based on its content-type. Returns the original when untouched. */
export async function rewriteResponse(res, requestedModel, { wantsStream = false } = {}) {
  if (!res?.body) return res
  const contentType = res.headers.get("content-type") ?? ""
  const looksSse = /event-stream/i.test(contentType) || (wantsStream && !/json/i.test(contentType))
  const looksJson = !looksSse && /json/i.test(contentType)
  if (!looksSse && !looksJson) return res
  if (looksSse) {
    const headers = new Headers(res.headers)
    headers.delete("content-length")
    headers.delete("content-encoding")
    return new Response(rewriteSseStream(res.body, requestedModel), { status: res.status, statusText: res.statusText, headers })
  }
  const text = await res.text()
  const next = rewriteJsonText(text, requestedModel)
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  return new Response(next, { status: res.status, statusText: res.statusText, headers })
}
