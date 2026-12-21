import assert from "node:assert/strict"
import test from "node:test"

import { MODELS } from "../src/context.mjs"
import { apiIdOf, catalogModelOf, equivalentEchoModelSet, publicModelIdOf } from "../src/catalog.mjs"
import { rewriteJsonText, rewriteSsePayload } from "../src/echo-model.mjs"
import { configHook, loaderHook, modelsHook } from "../src/hooks.mjs"

const AUTH = { access: "a=1", metadata: { cookie: "a=1", csrf: "c=2" } }

const EXPECTED = [
  { id: "kimi-k2.7-code", name: "Kimi K2.7 Code", apiId: "moonshot/kimi-k2.7-code", legacy: "moonshot/kimi-k2.7-code", rawContext: 262144, context: 262144, output: 46384, tag: "262K", vision: true, video: true, cost: { input: 0.15, output: 0.6 } },
  { id: "minimax-m3", name: "MiniMax-M3", apiId: "MiniMax/MiniMax-M3", legacy: "MiniMax/MiniMax-M3", rawContext: 1000000, context: 1000000, output: 524288, tag: undefined, vision: true, video: true, cost: { input: 0.15, output: 0.6 } },
  { id: "claude-sonnet-5-bedrock", name: "Claude Sonnet 5 (Bedrock)", apiId: "bedrock/claude-sonnet-5", legacy: "bedrock/claude-sonnet-5", rawContext: 1000000, context: 1000000, output: 64000, tag: undefined, vision: true, video: false, cost: { input: 3, output: 15 } },
  { id: "claude-sonnet-5-vertex", name: "Claude Sonnet 5 (Vertex)", apiId: "vertex/claude-sonnet-5", legacy: "vertex/claude-sonnet-5", rawContext: 1000000, context: 1000000, output: 64000, tag: undefined, vision: true, video: false, cost: { input: 3, output: 15 } },
  { id: "deepseek-v4-flash-0731", name: "DeepSeek V4 Flash 0731", apiId: "deepseek-v4-flash-0731", legacy: null, rawContext: 1050000, context: 1000000, output: 384000, tag: undefined, vision: false, video: false, cost: { input: 0.14, output: 0.28 } },
  { id: "gemini-3-pro-preview", name: "Gemini 3 Pro Preview", apiId: "gemini-3-pro-preview", legacy: null, rawContext: 256000, context: 256000, output: 65536, tag: "256K", vision: true, video: true, cost: { input: 1.25, output: 10 } },
]

function idKeyOf(value) {
  return String(value ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
}

async function withFetch(handler, run) {
  const original = globalThis.fetch
  globalThis.fetch = handler
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

test("公开 id 映射：6 个模型的 id/显示名/apiId 与元数据保持，旧公开 id 只作别名", async () => {
  const entries = await modelsHook()()
  const cfg = {}
  await configHook()(cfg)
  for (const expected of EXPECTED) {
    const model = MODELS.find((item) => item.id === expected.id)
    assert.ok(model, `MODELS 包含 ${expected.id}`)
    assert.equal(model.name, expected.name)
    assert.equal(model.apiId, expected.apiId)
    assert.equal(model.context, expected.rawContext)
    assert.equal(model.output, expected.output)
    assert.equal(model.reasoning, true)
    assert.equal(model.tools, true)
    assert.equal(model.vision, expected.vision)
    assert.equal(model.video, expected.video)
    assert.equal(model.temperature, false)
    assert.deepEqual(model.cost, expected.cost)
    assert.equal(model.kind, "text")

    const entry = entries[expected.id]
    assert.ok(entry, `模型表包含 ${expected.id}`)
    assert.equal(entry.id, expected.id)
    assert.equal(entry.name, expected.name)
    assert.equal(entry.apiId, expected.apiId)
    assert.equal(entry.api.id, expected.apiId)
    assert.equal(entry.limit.context, expected.context)
    assert.equal(entry.limit.output, expected.output)
    assert.equal(entry.tag, expected.tag)
    assert.equal(entry.capabilities.reasoning, true)
    assert.equal(entry.capabilities.toolcall, true)
    assert.equal(entry.capabilities.input.image, expected.vision)
    assert.equal(entry.capabilities.input.video, expected.video)
    assert.deepEqual(entry.cost, expected.cost)
    assert.equal(cfg.provider.ddesign.models[expected.id].api.id, expected.apiId)

    if (expected.legacy) {
      assert.equal(entries[expected.legacy], undefined, `旧公开 id 不列在模型表：${expected.legacy}`)
      assert.equal(cfg.provider.ddesign.models[expected.legacy], undefined, `旧公开 id 不列在 config 模型表：${expected.legacy}`)
      assert.ok((model.aliases ?? []).includes(expected.legacy), `aliases 保留旧公开 id：${expected.legacy}`)
    }
  }
})

test("前端 rawId/tell 规则：文本与图片显示名含 id 字母数字、不露 raw apiId，全目录显示名唯一", () => {
  const text = MODELS.filter((model) => model.kind === "text")
  const images = MODELS.filter((model) => model.kind === "image")
  for (const model of MODELS) {
    assert.ok(idKeyOf(model.name).includes(idKeyOf(model.id)), `${model.id} 显示名应含 id 字母数字`)
    if (idKeyOf(model.apiId) !== idKeyOf(model.id)) {
      assert.equal(idKeyOf(model.name).includes(idKeyOf(model.apiId)), false, `${model.id} 显示名不应露出 raw apiId`)
    }
  }
  for (const model of images) {
    assert.ok(idKeyOf(model.name).includes(idKeyOf(model.id)), `${model.id} 图片显示名应含 id 字母数字`)
  }
  const names = MODELS.map((model) => model.name || model.id)
  assert.equal(new Set(names).size, names.length, "同渠道模型显示名不得重复")
  assert.equal(text.length, 25)
  assert.equal(images.length, 7)
})

test("apiId 映射与回声别名：新公开 id、旧公开 id 与显示名都归一到上游真实 id", () => {
  for (const expected of EXPECTED) {
    assert.equal(apiIdOf(expected.id), expected.apiId)
    assert.equal(apiIdOf(expected.apiId), expected.apiId)
    assert.equal(apiIdOf(expected.name), expected.apiId)
    assert.equal(catalogModelOf(expected.id)?.id, expected.id)
    assert.equal(catalogModelOf(expected.apiId)?.id, expected.id)
    const echo = equivalentEchoModelSet(expected.id)
    assert.ok(echo.has(expected.id.toLowerCase()))
    assert.ok(echo.has(expected.name.toLowerCase()))
    assert.ok(echo.has(expected.apiId.toLowerCase()))
  }
  const legacyEcho = equivalentEchoModelSet("vertex/claude-sonnet-5")
  assert.ok(legacyEcho.has("claude-sonnet-5-vertex"))
  assert.ok(legacyEcho.has("claude sonnet 5 (vertex)"))
  assert.equal(apiIdOf("bedrock/claude-sonnet-5::fast"), "bedrock/claude-sonnet-5")
})

test("loader 聊天：新公开 id 与旧公开 id 都发上游 apiId，回声回写为公开 id", async () => {
  const cases = [
    { request: "kimi-k2.7-code", upstream: "moonshot/kimi-k2.7-code", echo: "moonshot/kimi-k2.7-code", publicId: "kimi-k2.7-code" },
    { request: "moonshot/kimi-k2.7-code", upstream: "moonshot/kimi-k2.7-code", echo: "moonshot/kimi-k2.7-code", publicId: "kimi-k2.7-code" },
    { request: "minimax-m3", upstream: "MiniMax/MiniMax-M3", echo: "MiniMax/MiniMax-M3", publicId: "minimax-m3" },
    { request: "MiniMax/MiniMax-M3", upstream: "MiniMax/MiniMax-M3", echo: "MiniMax/MiniMax-M3", publicId: "minimax-m3" },
    { request: "claude-sonnet-5-bedrock", upstream: "bedrock/claude-sonnet-5", echo: "Claude Sonnet 5 (Bedrock)", publicId: "claude-sonnet-5-bedrock" },
    { request: "bedrock/claude-sonnet-5", upstream: "bedrock/claude-sonnet-5", echo: "bedrock/claude-sonnet-5", publicId: "claude-sonnet-5-bedrock" },
    { request: "claude-sonnet-5-vertex", upstream: "vertex/claude-sonnet-5", echo: "vertex/claude-sonnet-5", publicId: "claude-sonnet-5-vertex" },
    { request: "gemini-3-pro-preview", upstream: "gemini-3-pro-preview", echo: "Gemini 3 Pro Preview", publicId: "gemini-3-pro-preview" },
  ]
  for (const item of cases) {
    const seen = []
    const loader = await loaderHook()(async () => AUTH)
    const response = await withFetch(async (_url, init) => {
      seen.push(JSON.parse(String(init.body)))
      return new Response(JSON.stringify({ id: "x", model: item.echo, choices: [{ message: { role: "assistant", content: "ok" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: item.request, messages: [{ role: "user", content: "hi" }] }),
    }))
    assert.equal(seen[0].model, item.upstream, `${item.request} -> 上游 ${item.upstream}`)
    assert.equal(response.status, 200)
    assert.equal((await response.json()).model, item.publicId, `回声归一为公开 id ${item.publicId}`)
  }
})

test("loader 聊天：gateway 传 apiId 作为 body.model 时，上游收到 apiId，非流式与流式回声均为公开 id", async () => {
  const cases = [
    { apiId: "moonshot/kimi-k2.7-code", publicId: "kimi-k2.7-code", echoes: ["moonshot/kimi-k2.7-code", "Kimi K2.7 Code", "kimi-k2.7-code"] },
    { apiId: "MiniMax/MiniMax-M3", publicId: "minimax-m3", echoes: ["MiniMax/MiniMax-M3", "minimax-m3"] },
    { apiId: "bedrock/claude-sonnet-5", publicId: "claude-sonnet-5-bedrock", echoes: ["bedrock/claude-sonnet-5", "Claude Sonnet 5 (Bedrock)"] },
    { apiId: "vertex/claude-sonnet-5", publicId: "claude-sonnet-5-vertex", echoes: ["vertex/claude-sonnet-5", "claude-sonnet-5-vertex"] },
  ]
  for (const item of cases) {
    for (const echo of item.echoes) {
      // 非流式
      const seen = []
      const loader = await loaderHook()(async () => AUTH)
      const response = await withFetch(async (_url, init) => {
        seen.push(JSON.parse(String(init.body)))
        return new Response(JSON.stringify({ id: "x", model: echo, choices: [{ message: { role: "assistant", content: "ok" } }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: item.apiId, messages: [{ role: "user", content: "hi" }] }),
      }))
      assert.equal(seen[0].model, item.apiId, `${item.apiId} 发上游保持 apiId`)
      assert.equal((await response.json()).model, item.publicId, `非流式 apiId 输入回声 ${echo} -> 公开 id ${item.publicId}`)

      // 流式
      const loaderSse = await loaderHook()(async () => AUTH)
      const sseBody = `data: {"model":"${echo}","choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n`
      const sseResponse = await withFetch(async () => new Response(sseBody, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }), () => loaderSse.fetch("https://d.design/api/agent/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: item.apiId, stream: true, messages: [] }),
      }))
      const sseText = await sseResponse.text()
      const first = JSON.parse(sseText.split("\n")[0].slice(6))
      assert.equal(first.model, item.publicId, `流式 apiId 输入回声 ${echo} -> 公开 id ${item.publicId}`)
      assert.equal(sseText.includes(`"model":"${item.apiId}"`), false, `流式响应不再含 apiId ${item.apiId}`)
    }
  }
})

test("loader 聊天：apiId 输入下未知 raw id 与换模型值都改写为请求公开 id，不泄漏上游 raw id", async () => {
  for (const upstreamModel of ["claude-sonnet-4-6", "vendor/raw-model-v9", "Some Unknown Model"]) {
    const loader = await loaderHook()(async () => AUTH)
    const response = await withFetch(async () => new Response(JSON.stringify({ model: upstreamModel, choices: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }), () => loader.fetch("https://d.design/api/agent/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "moonshot/kimi-k2.7-code", messages: [] }),
    }))
    assert.equal((await response.json()).model, "kimi-k2.7-code", `非流式 ${upstreamModel} -> 公开 id`)

    const loaderSse = await loaderHook()(async () => AUTH)
    const swapped = `data: {"model":"${upstreamModel}","choices":[{"delta":{"content":"x"}}]}\n\ndata: [DONE]\n\n`
    const sseResponse = await withFetch(async () => new Response(swapped, { status: 200, headers: { "content-type": "text/event-stream" } }), () =>
      loaderSse.fetch("https://d.design/api/agent/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "moonshot/kimi-k2.7-code", stream: true, messages: [] }),
      }))
    const text = await sseResponse.text()
    assert.equal(JSON.parse(text.split("\n")[0].slice(6)).model, "kimi-k2.7-code", `流式 ${upstreamModel} -> 公开 id`)
    assert.equal(text.includes(upstreamModel), false, `流式响应不再泄漏 ${upstreamModel}`)
  }
})

test("echo 辅助：requestedModel 为 apiId/旧别名/显示名时目标均为公开 id，未知/换模型值改写为请求公开 id", () => {
  assert.equal(publicModelIdOf("moonshot/kimi-k2.7-code"), "kimi-k2.7-code")
  assert.equal(publicModelIdOf("kimi-k2.7-code"), "kimi-k2.7-code")
  assert.equal(publicModelIdOf("Kimi K2.7 Code"), "kimi-k2.7-code")
  assert.equal(publicModelIdOf("MiniMax/MiniMax-M3"), "minimax-m3")
  assert.equal(publicModelIdOf("bedrock/claude-sonnet-5"), "claude-sonnet-5-bedrock")
  assert.equal(publicModelIdOf("vertex/claude-sonnet-5::fast"), "claude-sonnet-5-vertex")
  assert.equal(publicModelIdOf("unknown-model-x"), "unknown-model-x")
  assert.equal(publicModelIdOf(""), "")

  // 直接调 rewrite*：requestedModel 传 apiId，上游回声 apiId/显示名/未知值/另一模型 -> 公开 id
  const json = rewriteJsonText(JSON.stringify({ model: "moonshot/kimi-k2.7-code", choices: [] }), "moonshot/kimi-k2.7-code")
  assert.equal(JSON.parse(json).model, "kimi-k2.7-code")
  const sse = rewriteSsePayload(JSON.stringify({ model: "Kimi K2.7 Code", choices: [] }), "moonshot/kimi-k2.7-code")
  assert.equal(JSON.parse(sse).model, "kimi-k2.7-code")
  const other = JSON.stringify({ model: "kimi-k2.6", choices: [] })
  assert.equal(JSON.parse(rewriteJsonText(other, "moonshot/kimi-k2.7-code")).model, "kimi-k2.7-code")
  const unknown = JSON.stringify({ model: "mystery-v9", choices: [] })
  assert.equal(JSON.parse(rewriteSsePayload(unknown, "moonshot/kimi-k2.7-code")).model, "kimi-k2.7-code")
  const missing = JSON.stringify({ choices: [] })
  assert.equal(JSON.parse(rewriteJsonText(missing, "kimi-k2.7-code")).model, "kimi-k2.7-code")
})
