import assert from "node:assert/strict"
import test from "node:test"

import { rewriteJsonText, rewriteResponse, rewriteSsePayload, rewriteSseStream } from "../src/echo-model.mjs"
import { transformSseStream, transformSseText } from "../src/sse.mjs"
import { loaderHook } from "../src/hooks.mjs"

const AUTH = { access: "a=1", metadata: { cookie: "a=1", csrf: "c=2" } }

async function withFetch(handler, run) {
  const original = globalThis.fetch
  globalThis.fetch = handler
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

function chunkedStream(parts) {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part))
      controller.close()
    },
  })
}

test("JSON 回显：等价回声与未知值/换模型/缺失值都写成请求公开 id，非聊天 JSON 不动", () => {
  const renamed = rewriteJsonText(JSON.stringify({ id: "x", model: "Claude Sonnet 5", choices: [] }), "claude-sonnet-5")
  assert.equal(JSON.parse(renamed).model, "claude-sonnet-5")

  const same = JSON.stringify({ id: "x", model: "claude-sonnet-5", choices: [] })
  assert.equal(rewriteJsonText(same, "claude-sonnet-5"), same)

  const swapped = rewriteJsonText(JSON.stringify({ id: "x", model: "claude-sonnet-4-6", choices: [] }), "claude-sonnet-5")
  assert.equal(JSON.parse(swapped).model, "claude-sonnet-5")

  const unknown = rewriteJsonText(JSON.stringify({ id: "x", model: "mystery-model-v9", choices: [] }), "claude-sonnet-5")
  assert.equal(JSON.parse(unknown).model, "claude-sonnet-5")

  const missing = rewriteJsonText(JSON.stringify({ id: "x", choices: [] }), "claude-sonnet-5")
  assert.equal(JSON.parse(missing).model, "claude-sonnet-5")

  // 旧别名（带分组后缀）仍等价，且归一为目录公开 id
  const alias = JSON.stringify({ model: "万相2.7-image (I2I)" })
  const legacy = rewriteJsonText(alias, "万相2.7-image (I2I)-image")
  assert.equal(JSON.parse(legacy).model, "万相2.7-image (I2I)")
  // requestedModel 传 apiId 时同样归一为公开 id（不是 apiId）
  const apiEcho = rewriteJsonText(JSON.stringify({ model: "moonshot/kimi-k2.7-code", choices: [] }), "moonshot/kimi-k2.7-code")
  assert.equal(JSON.parse(apiEcho).model, "kimi-k2.7-code")

  assert.equal(rewriteJsonText("not json", "claude-sonnet-5"), "not json")
  assert.equal(rewriteJsonText("[1,2,3]", "claude-sonnet-5"), "[1,2,3]")
  // HTTP 200 业务错误（无 choices 无 model）不注入 model
  const businessError = JSON.stringify({ code: "PARSE_ERROR", success: false, message: "响应解析失败" })
  assert.equal(rewriteJsonText(businessError, "claude-sonnet-5"), businessError)
})

test("reasoning 双写：message/delta/根层 reasoning_content ↔ reasoning", () => {
  const message = JSON.parse(rewriteJsonText(JSON.stringify({
    model: "claude-sonnet-5",
    choices: [{ message: { role: "assistant", content: "hi", reasoning_content: "先想" } }],
  }), "claude-sonnet-5"))
  assert.equal(message.choices[0].message.reasoning, "先想")
  assert.equal(message.choices[0].message.reasoning_content, "先想")

  const delta = JSON.parse(rewriteSsePayload(JSON.stringify({
    choices: [{ delta: { reasoning: "再想" } }],
  }), ""))
  assert.equal(delta.choices[0].delta.reasoning_content, "再想")

  const root = JSON.parse(rewriteJsonText(JSON.stringify({ reasoning: "根" }), ""))
  assert.equal(root.reasoning_content, "根")

  // 两边都有值时不动原文
  const both = JSON.stringify({ choices: [{ delta: { reasoning_content: "a", reasoning: "b" } }] })
  assert.equal(rewriteJsonText(both, ""), both)
})

test("SSE 逐行保留：跨 chunk 的 LF/CRLF、空行与注释原样", async () => {
  const input = ": ping\r\n\r\ndata: {\"model\":\"claude-sonnet-5\"}\r\n\r\ndata: [DONE]\r\n\r\n"
  const stream = chunkedStream([": pi", "ng\r", "\n\r\ndata: {\"mod", "el\":\"claude-sonnet-5\"}", "\r\n\r\ndata: [DO", "NE]\r\n\r\n"])
  const out = await new Response(transformSseStream(stream, (payload) => rewriteSsePayload(payload, "claude-sonnet-5"))).text()
  assert.equal(out, input)

  const lf = "data: {\"provider\":\"ok\"}\n\ndata: [DONE]\n\n"
  assert.equal(await transformSseText(lf, (payload) => payload), lf)
})

test("SSE 模型与 reasoning 改写：保留 CRLF 与空行，[DONE] 原样", async () => {
  const input = "data: {\"model\":\"Claude Sonnet 5\",\"choices\":[{\"delta\":{\"reasoning_content\":\"想\"}}]}\r\n\r\ndata: [DONE]\r\n\r\n"
  const out = await transformSseText(input, (payload) => rewriteSsePayload(payload, "claude-sonnet-5"))
  const [first, blank, done] = out.split("\r\n")
  assert.equal(blank, "")
  assert.equal(done, "data: [DONE]")
  const frame = JSON.parse(first.slice(6))
  assert.equal(frame.model, "claude-sonnet-5")
  assert.equal(frame.choices[0].delta.reasoning, "想")
  assert.ok(out.endsWith("data: [DONE]\r\n\r\n"))
  assert.equal(out.split("\r\n").length, 5)
})

test("SSE 多行 data 拼接后改写，未知模型也归一为请求公开 id", async () => {
  const changed = "data: {\"model\":\"Claude Sonnet 5\",\ndata: \"choices\":[{\"delta\":{\"reasoning\":\"x\"}}]}\n\n"
  const out = await transformSseText(changed, (payload) => rewriteSsePayload(payload, "claude-sonnet-5"))
  const lines = out.split("\n")
  assert.equal(lines.length, 5)
  assert.match(lines[0], /^data: \{.*"model":"claude-sonnet-5".*\}$/)
  assert.equal(JSON.parse(lines[0].slice(6)).choices[0].delta.reasoning_content, "x")
  assert.equal(lines[1], "")
  assert.equal(lines[2], "data: [DONE]")
  assert.equal(lines[3], "")
  assert.equal(lines[4], "")

  const unknown = "data: {\"model\":\"other-vendor\",\ndata: \"choices\":[]}\n\n"
  const rewritten = await transformSseText(unknown, (payload) => rewriteSsePayload(payload, "claude-sonnet-5"))
  const frame = JSON.parse(rewritten.split("\n")[0].slice(6))
  assert.equal(frame.model, "claude-sonnet-5")
  assert.deepEqual(frame.choices, [])
  assert.equal(rewritten.includes("other-vendor"), false)
  assert.ok(rewritten.endsWith("data: [DONE]\n\n"))
})

test("SSE [DONE] 缺失补齐、已有 [DONE] 后停读、无数据不补", async () => {
  const noDone = "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n"
  const ensured = await transformSseText(noDone, (payload) => payload)
  assert.equal(ensured, `${noDone}data: [DONE]\n\n`)

  const crlf = "data: {\"choices\":[]}\r\n\r\n"
  const ensuredCrlf = await transformSseText(crlf, (payload) => payload)
  assert.equal(ensuredCrlf, `${crlf}data: [DONE]\r\n\r\n`)

  const withDone = "data: {\"choices\":[]}\n\ndata: [DONE]\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"late\"}}]}\n\n"
  const stopped = await transformSseText(withDone, (payload) => payload)
  assert.equal(stopped, "data: {\"choices\":[]}\n\ndata: [DONE]\n\n")
  assert.equal(stopped.includes("late"), false)

  const doneNoBlank = await transformSseText("data: {\"a\":1}\n\ndata: [DONE]", (payload) => payload)
  assert.equal(doneNoBlank, "data: {\"a\":1}\n\ndata: [DONE]\n\n")

  assert.equal(await transformSseText("", (payload) => payload), "")
  assert.equal(await transformSseText(": keep-alive\n\n", (payload) => payload), ": keep-alive\n\n")
})

test("SSE 缺 finish_reason：干净 EOF 或已有 [DONE] 时都在 [DONE] 前补合成结束帧", async () => {
  const content = JSON.stringify({
    id: "chatcmpl-finish-1",
    object: "chat.completion.chunk",
    created: 1700000000,
    model: "Claude Sonnet 5",
    choices: [{ index: 0, delta: { content: "hi" } }],
  })
  for (const input of [`data: ${content}\n\n`, `data: ${content}\n\ndata: [DONE]\n\n`]) {
    const out = await new Response(rewriteSseStream(chunkedStream([input]), "claude-sonnet-5")).text()
    const frames = out.split(/\r?\n/).filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)))
    assert.equal(frames.length, 2)
    assert.equal(frames[0].choices[0].finish_reason, undefined)
    const closing = frames[1]
    assert.equal(closing.id, "chatcmpl-finish-1")
    assert.equal(closing.object, "chat.completion.chunk")
    assert.equal(closing.created, 1700000000)
    assert.equal(closing.model, "claude-sonnet-5")
    assert.deepEqual(closing.choices, [{ index: 0, delta: {}, finish_reason: "stop" }])
    assert.ok(out.endsWith("data: [DONE]\n\n"))
    assert.ok(out.indexOf('"finish_reason":"stop"') < out.indexOf("data: [DONE]"))
  }
})

test("SSE 合成结束帧：tool_calls 增量补 tool_calls，已有 finish_reason 不重复补", async () => {
  const tool = JSON.stringify({
    id: "chatcmpl-tool",
    object: "chat.completion.chunk",
    created: 1700000001,
    model: "claude-sonnet-5",
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "get_weather", arguments: "{}" } }] } }],
  })
  const toolOut = await new Response(rewriteSseStream(chunkedStream([`data: ${tool}\n\n`]), "claude-sonnet-5")).text()
  const toolFrames = toolOut.split(/\r?\n/).filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)))
  assert.equal(toolFrames.length, 2)
  assert.equal(toolFrames[0].choices[0].finish_reason, undefined)
  assert.equal(toolFrames[1].choices[0].finish_reason, "tool_calls")

  const finished = JSON.stringify({
    id: "chatcmpl-tool",
    object: "chat.completion.chunk",
    created: 1700000001,
    model: "claude-sonnet-5",
    choices: [{ index: 0, delta: {}, finish_reason: "length" }],
  })
  const doneOut = await new Response(rewriteSseStream(chunkedStream([`data: ${tool}\n\ndata: ${finished}\n\ndata: [DONE]\n\n`]), "claude-sonnet-5")).text()
  const doneFrames = doneOut.split(/\r?\n/).filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)))
  assert.deepEqual(doneFrames.map((frame) => frame.choices[0].finish_reason), [undefined, "length"])
  assert.equal(doneOut.includes('"finish_reason":"stop"'), false)
  assert.equal(doneOut.includes('"finish_reason":"tool_calls"'), false)
})

test("SSE 合成结束帧：纯 usage / 无 choice 的流不补 finish_reason", async () => {
  const usageOnly = JSON.stringify({
    id: "chatcmpl-usage",
    object: "chat.completion.chunk",
    created: 1700000002,
    model: "Claude Sonnet 5",
    choices: [],
    usage: { prompt_tokens: 3, completion_tokens: 0, total_tokens: 3 },
  })
  const out = await new Response(rewriteSseStream(chunkedStream([`data: ${usageOnly}\n\ndata: [DONE]\n\n`]), "claude-sonnet-5")).text()
  const frames = out.split(/\r?\n/).filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)))
  assert.equal(frames.length, 1)
  assert.deepEqual(frames[0].choices, [])
  assert.equal(frames[0].usage.total_tokens, 3)
  assert.equal(out.includes('"finish_reason"'), false)
})

test("rewriteResponse 按 content-type 改写 JSON / SSE，其它返回原响应", async () => {
  const sse = new Response(chunkedStream(["data: {\"model\":\"Claude Sonnet 5\"}\n\n"]), {
    status: 200,
    headers: { "content-type": "text/event-stream", "content-length": "99" },
  })
  const rewritten = await rewriteResponse(sse, "claude-sonnet-5", { wantsStream: true })
  assert.equal(rewritten.headers.get("content-length"), null)
  const text = await rewritten.text()
  assert.match(text, /"model":"claude-sonnet-5"/)
  assert.ok(text.endsWith("data: [DONE]\n\n"))

  const json = new Response(JSON.stringify({ model: "Claude Sonnet 5", choices: [] }), { headers: { "content-type": "application/json" } })
  const rewrittenJson = await rewriteResponse(json, "claude-sonnet-5")
  assert.equal((await rewrittenJson.json()).model, "claude-sonnet-5")

  const log = new Response("plain", { headers: { "content-type": "text/plain" } })
  assert.equal(await rewriteResponse(log, "claude-sonnet-5"), log)
})

test("loader 聊天非流式：等价回声与未知回显都改写为请求公开 id、reasoning 双写", async () => {
  const loader = await loaderHook()(async () => AUTH)
  const seenBodies = []
  const upstream = { model: "Claude Sonnet 5", choices: [{ message: { role: "assistant", content: "ok", reasoning_content: "步骤" } }] }
  const response = await withFetch(async (url, init) => {
    seenBodies.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify(upstream), { status: 200, headers: { "content-type": "application/json", "content-length": "999" } })
  }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "claude-sonnet-5", messages: [{ role: "user", content: "hi" }] }),
  }))
  assert.equal(seenBodies[0].model, "claude-sonnet-5")
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-length"), null)
  const body = await response.json()
  assert.equal(body.model, "claude-sonnet-5")
  assert.equal(body.choices[0].message.reasoning, "步骤")

  const loader2 = await loaderHook()(async () => AUTH)
  const swapped = await withFetch(async () => new Response(JSON.stringify({ model: "other-model-xyz", choices: [] }), { headers: { "content-type": "application/json" } }), () =>
    loader2.fetch("https://d.design/api/agent/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "claude-sonnet-5", messages: [] }),
    }))
  assert.equal((await swapped.json()).model, "claude-sonnet-5")
})

test("loader 聊天流式：跨 chunk 改写并补 [DONE]，缺失 finish_reason 时补 stop 帧", async () => {
  const loader = await loaderHook()(async () => AUTH)
  const parts = [
    "data: {\"model\":\"Claude Sonnet 5\",\"choices\":[{\"delta\":{\"reasoning_content\":\"想\"}}]}\r\n\r\n",
    "data: {\"model\":\"Claude Sonnet 5\",\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\r\n\r\n",
  ]
  const response = await withFetch(async () => new Response(chunkedStream(parts), {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "content-length": "123" },
  }), () => loader.fetch("https://d.design/api/agent/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "claude-sonnet-5", stream: true, messages: [] }),
  }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-length"), null)
  const text = await response.text()
  assert.match(text, /"model":"claude-sonnet-5"/)
  assert.match(text, /"reasoning":"想"/)
  assert.match(text, /"reasoning_content":"想"/)
  assert.ok(text.endsWith("data: [DONE]\r\n\r\n"))
  assert.equal(text.includes("Claude Sonnet 5"), false)
  const frames = text.split(/\r?\n/).filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)))
  assert.equal(frames.length, 3)
  assert.equal(frames.at(-1).choices[0].finish_reason, "stop")
  assert.equal(frames.at(-1).model, "claude-sonnet-5")
  assert.ok(text.indexOf('"finish_reason":"stop"') < text.indexOf("data: [DONE]"))
})

test("loader 聊天请求头：stream:true 强制 Accept text/event-stream，非流式保持原值", async () => {
  const seen = []
  const loader = await loaderHook()(async () => AUTH)
  const sseResponse = await withFetch(async (url, init) => {
    seen.push(new Headers(init.headers))
    return new Response(chunkedStream([
      "data: {\"model\":\"claude-sonnet-5\",\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n",
      "data: [DONE]\n\n",
    ]), { status: 200, headers: { "content-type": "text/event-stream" } })
  }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ model: "claude-sonnet-5", stream: true, messages: [] }),
  }))
  assert.equal(sseResponse.status, 200)
  assert.match(await sseResponse.text(), /"content":"hi"/)
  assert.equal(seen[0]?.get("accept"), "text/event-stream")
  assert.equal(seen[0]?.get("cookie"), "a=1")
  assert.equal(seen[0]?.get("x-csrf-token"), "c=2")

  const loader2 = await loaderHook()(async () => AUTH)
  const plain = await withFetch(async (url, init) => {
    seen.push(new Headers(init.headers))
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200, headers: { "content-type": "application/json" } })
  }, () => loader2.fetch("https://d.design/api/agent/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ model: "claude-sonnet-5", stream: false, messages: [] }),
  }))
  assert.equal(plain.status, 200)
  assert.equal(seen[1]?.get("accept"), "application/json")
})

test("usage 字段不改动：非流式 JSON 与 SSE 仅 usage 帧（choices:[] + usage）", async () => {
  const usage = {
    prompt_tokens: 12,
    completion_tokens: 5,
    total_tokens: 17,
    prompt_tokens_details: { cached_tokens: 3 },
  }
  const jsonUpstream = {
    id: "chatcmpl-1",
    model: "raw-upstream-id",
    choices: [{ message: { role: "assistant", content: "ok" } }],
    usage,
  }
  const jsonOut = JSON.parse(rewriteJsonText(JSON.stringify(jsonUpstream), "claude-sonnet-5"))
  assert.equal(jsonOut.model, "claude-sonnet-5")
  assert.deepEqual(jsonOut.usage, usage, "非流式 usage 原样保留")

  const sseInput = `data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", model: "raw-upstream-id", choices: [], usage })}\n\ndata: [DONE]\n\n`
  const sseOut = await transformSseText(sseInput, (payload) => rewriteSsePayload(payload, "claude-sonnet-5"))
  const frames = sseOut.split("\n").filter((line) => line.startsWith("data: {"))
  assert.equal(frames.length, 1)
  const frame = JSON.parse(frames[0].slice(6))
  assert.equal(frame.model, "claude-sonnet-5", "SSE usage 帧 model 写请求公开 id")
  assert.deepEqual(frame.choices, [])
  assert.deepEqual(frame.usage, usage, "SSE usage 帧 usage 原样保留")
  assert.equal(sseOut.includes("raw-upstream-id"), false)

  const usageOnlyInput = `data: ${JSON.stringify({ choices: [], usage })}\n\n`
  const usageOnlyOut = await transformSseText(usageOnlyInput, (payload) => rewriteSsePayload(payload, "claude-sonnet-5"))
  const usageOnlyFrame = JSON.parse(usageOnlyOut.split("\n")[0].slice(6))
  assert.equal(usageOnlyFrame.model, "claude-sonnet-5", "无 model 的 usage 帧也补请求公开 id")
  assert.deepEqual(usageOnlyFrame.choices, [])
  assert.deepEqual(usageOnlyFrame.usage, usage, "仅 usage 帧 usage 不改动")
})

test("loader 聊天流式：usage-only 帧（choices:[]+usage）改写 model 且保留 usage", async () => {
  const usage = { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 }
  const loader = await loaderHook()(async () => AUTH)
  const sse = `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "moonshot/kimi-k2.7-code", choices: [{ delta: { content: "hi" } }] })}\n\n`
    + `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "moonshot/kimi-k2.7-code", choices: [], usage })}\n\n`
    + "data: [DONE]\n\n"
  const response = await withFetch(async () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }), () =>
    loader.fetch("https://d.design/api/agent/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "moonshot/kimi-k2.7-code", stream: true, messages: [] }),
    }))
  const text = await response.text()
  const frames = text.split("\n").filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)))
  assert.equal(frames.length, 3)
  assert.equal(frames.every((frame) => frame.model === "kimi-k2.7-code"), true)
  assert.deepEqual(frames[1].choices, [])
  assert.deepEqual(frames[1].usage, usage, "loader 流式 usage 帧 usage 原样保留")
  assert.deepEqual(frames[2].choices, [{ index: 0, delta: {}, finish_reason: "stop" }], "缺 finish_reason 时在 [DONE] 前补结束帧")
  assert.equal(text.includes("moonshot/kimi-k2.7-code"), false, "不泄漏上游 raw id")
})
