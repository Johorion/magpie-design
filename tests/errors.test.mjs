import assert from "node:assert/strict"
import test from "node:test"

import { loaderHook, usageHook } from "../src/hooks.mjs"
import { readPointBalance } from "../src/points.mjs"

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

function jsonResponse(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json", ...headers } })
}

test("聊天 401：有登录失效证据原样透传并标 expired", async () => {
  const loader = await loaderHook()(async () => AUTH)
  const body = { code: "401", message: "登录已失效" }
  const response = await withFetch(async () => jsonResponse(body, 401), () =>
    loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
  assert.equal(response.status, 401)
  assert.equal(response.headers.get("X-Magpie-Sign-In"), "expired")
  assert.deepEqual(await response.json(), body)
})

test("聊天裸 401 原样透传正文且不写 X-Magpie-Sign-In", async () => {
  const loader = await loaderHook()(async () => AUTH)
  const body = { message: "Unauthorized" }
  const response = await withFetch(async () => jsonResponse(body, 401), () =>
    loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
  assert.equal(response.status, 401)
  assert.equal(response.headers.get("X-Magpie-Sign-In"), null)
  assert.deepEqual(await response.json(), body)
})

test("聊天 402 原样透传并标 kept；429 保留 Retry-After；5xx 不改写", async () => {
  const loader = await loaderHook()(async () => AUTH)
  const quota = await withFetch(async () => jsonResponse({ code: "402", message: "堆豆不足" }, 402), () =>
    loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
  assert.equal(quota.status, 402)
  assert.equal(quota.headers.get("X-Magpie-Sign-In"), "kept")
  assert.equal((await quota.json()).message, "堆豆不足")

  const limited = await withFetch(async () => jsonResponse({ success: false, message: "请求过于频繁" }, 429, { "Retry-After": "7" }), () =>
    loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get("Retry-After"), "7")
  assert.equal((await limited.json()).message, "请求过于频繁")

  // 429 now opens a local account cooldown, so the 5xx passthrough check uses a fresh loader.
  const fresh = await loaderHook()(async () => AUTH)
  const server = await withFetch(async () => jsonResponse({ code: "500", message: "内部错误" }, 500), () =>
    fresh.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
  assert.equal(server.status, 500)
  assert.equal((await server.json()).message, "内部错误")
})

test("图片生成上游 429 透传状态码、正文与 Retry-After，不改写 502", async () => {
  const { MODELS } = await import("../src/context.mjs")
  const image = MODELS.find((item) => item.kind === "image")
  const loader = await loaderHook()(async () => AUTH)
  const body = { success: false, message: "操作太频繁" }
  const response = await withFetch(async (url) => {
    const text = String(url)
    if (text.includes("/listIntegrateModel/new")) {
      return jsonResponse({
        success: true,
        data: {
          image: [{
            publicId: image.apiId,
            modelConstraints: [{ imageGenConstraint: { extra: { whConfig: { text: { "1K": { "1_1": { width: 1024, height: 1024 } } } } } } }],
          }],
        },
      })
    }
    if (text.includes("/integrateGenerate")) return jsonResponse(body, 429, { "Retry-After": "9" })
    return jsonResponse({ success: false, message: "not found" }, 404)
  }, () => loader.fetch("https://d.design/v1/images/generations", {
    method: "POST",
    body: JSON.stringify({ model: image.id, prompt: "一只猫" }),
  }))
  assert.equal(response.status, 429)
  assert.equal(response.headers.get("Retry-After"), "9")
  assert.deepEqual(await response.json(), body)
})

test("视频生成上游 503 与 HTTP 200 业务错误按语义转码并保留原文", async () => {
  const loader = await loaderHook()(async () => AUTH)
  const failed = { success: false, message: "服务不可用" }
  const response = await withFetch(async (url) => {
    const text = String(url)
    if (text.includes("/listIntegrateModel/new")) return jsonResponse({ success: true, data: {} })
    if (text.includes("/integrateGenerateVideo")) return jsonResponse(failed, 503)
    return jsonResponse({ success: false, message: "not found" }, 404)
  }, () => loader.fetch("https://d.design/v1/videos", {
    method: "POST",
    body: JSON.stringify({ model: "Wan3.0 (V2V)", prompt: "一只猫" }),
  }))
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), failed)

  const business = { success: false, code: "401", message: "登录已失效" }
  const next = await withFetch(async (url) => {
    const text = String(url)
    if (text.includes("/listIntegrateModel/new")) return jsonResponse({ success: true, data: {} })
    if (text.includes("/integrateGenerateVideo")) return jsonResponse(business, 200)
    return jsonResponse({ success: false, message: "not found" }, 404)
  }, () => loader.fetch("https://d.design/v1/videos", {
    method: "POST",
    body: JSON.stringify({ model: "Wan3.0 (V2V)", prompt: "一只猫" }),
  }))
  assert.equal(next.status, 401)
  assert.equal(next.headers.get("X-Magpie-Sign-In"), "expired")
  assert.deepEqual(await next.json(), business)
})

test("usage 透传上游错误原文；401 有证据才标 expired", async () => {
  const bare = await withFetch(async () => jsonResponse({ message: "Unauthorized" }, 401), () =>
    usageHook()(async () => AUTH))
  assert.equal(bare.error, "Unauthorized")
  assert.equal(bare.signIn, undefined)
  const expired = await withFetch(async () => jsonResponse({ success: false, code: "401", message: "登录已失效" }, 200), () =>
    usageHook()(async () => AUTH))
  assert.equal(expired.error, "登录已失效")
  assert.equal(expired.signIn, "expired")
})

test("readPointBalance 缺 amount 时不填 0", async () => {
  const value = await withFetch(async () => jsonResponse({ success: true, data: { pointAccountId: "a", teamId: "DUIYOU" } }), () =>
    readPointBalance({ cookie: "a=1" }))
  assert.equal(value.amount, null)
  assert.equal(value.coinAmount, null)
})

test("模型配置与目录条目补齐 modalities、tool_call/toolcall 与五模态布尔", async () => {
  const { configHook, modelsHook } = await import("../src/hooks.mjs")
  const cfg = {}
  await configHook()(cfg)
  const entries = await modelsHook()()
  for (const [id, entry] of Object.entries(entries)) {
    assert.equal(typeof entry.tool_call, "boolean", `${id} tool_call`)
    assert.equal(typeof entry.capabilities.toolcall, "boolean", `${id} toolcall`)
    assert.equal(typeof entry.capabilities.input.audio, "boolean", `${id} input.audio`)
    assert.equal(typeof entry.capabilities.input.video, "boolean", `${id} input.video`)
    assert.equal(typeof entry.capabilities.input.pdf, "boolean", `${id} input.pdf`)
    assert.equal(typeof entry.capabilities.output.audio, "boolean", `${id} output.audio`)
    assert.equal(typeof entry.capabilities.output.pdf, "boolean", `${id} output.pdf`)
    assert.ok(Array.isArray(entry.modalities.input) && Array.isArray(entry.modalities.output), `${id} modalities`)
    if (entry.modalities.input.includes("video")) assert.equal(entry.capabilities.input.video, true, `${id} video`)
    const configured = cfg.provider.ddesign.models[id]
    assert.equal(typeof configured.tool_call, "boolean", `${id} config tool_call`)
    assert.ok(Array.isArray(configured.modalities.input), `${id} config modalities`)
    assert.equal(typeof configured.capabilities.output.audio, "boolean", `${id} config output.audio`)
  }
})
