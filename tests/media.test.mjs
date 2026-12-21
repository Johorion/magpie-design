import assert from "node:assert/strict"
import test from "node:test"

import { configHook, loaderHook, modelsHook } from "../src/hooks.mjs"
import { MODELS } from "../src/context.mjs"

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

function bodyOf(init) {
  return JSON.parse(String(init?.body ?? "{}"))
}

test("目录：文本模型键用公开 slug 并保留 apiId，图片 id 全部含 image，媒体不写 limit，能力字段齐全", async () => {
  const entries = await modelsHook()()
  const claude = entries["claude-sonnet-5"]
  assert.ok(claude, "基线条目仍可用")
  assert.equal(claude.name, "Claude Sonnet 5")
  assert.equal(claude.api.id, "claude-sonnet-5")
  assert.equal(entries["Claude Sonnet 5"], undefined)
  assert.ok(entries["kimi-k2.7-code"], "公开 slug 作键")
  assert.equal(entries["kimi-k2.7-code"].apiId, "moonshot/kimi-k2.7-code")
  assert.equal(entries["moonshot/kimi-k2.7-code"], undefined, "旧公开 id 不列在模型表")
  assert.deepEqual(entries["qwen3.8-flash"].cost, { input: 0.15, output: 0.47 })
  assert.equal(entries["qwen3.8-flash"].limit.context, 990998)
  assert.equal(entries["qwen3.8-flash"].limit.output, 65536)
  assert.equal(entries["qwen3.8-flash"].tag, "991K")
  assert.equal(entries["qwen3.8-flash"].capabilities.temperature, false)

  const images = Object.values(entries).filter((entry) => entry.capabilities.output.image)
  const videos = Object.values(entries).filter((entry) => entry.capabilities.output.video)
  assert.equal(images.length, 6)
  assert.equal(videos.length, 19)
  assert.equal(entries["自由灵感模版 (I2I)-image"], undefined, "已知不可用模型不列在模型表")
  for (const entry of images) {
    assert.match(entry.id, /image/i, entry.id)
    assert.equal(entry.modalities.output[0], "image")
    assert.equal(entry.limit, undefined)
    assert.equal(entry.tool_call, false)
  }
  for (const entry of videos) {
    assert.equal(entry.modalities.output[0], "video")
    assert.equal(entry.capabilities.input.image, true, entry.id)
    assert.equal(entry.limit, undefined)
  }
  assert.ok(entries["HappyWan Prime"] && entries["HappyWan"])
  assert.equal(entries["HappyWan"].capabilities.input.video, true)
  assert.equal(entries["HappyWan Prime"].capabilities.input.video, true)

  const cfg = {}
  await configHook()(cfg)
  assert.deepEqual(Object.keys(cfg.provider.ddesign.models).sort(), Object.keys(entries).sort())
})

test("图片请求：目录别名映射回上游 publicId，按 size 传宽高", async () => {
  const calls = []
  const loader = await loaderHook()(async () => AUTH)
  const image = MODELS.find((model) => model.kind === "image" && /image/i.test(model.id) && !model.id.includes("全新"))
  const whConfig = {
    text: { "1K": { "1_1": { width: 1024, height: 1024 } } },
    image: { "1K": { "1_1": { width: 1024, height: 1024 } } },
  }
  const response = await withFetch(async (url, init) => {
    const text = String(url)
    calls.push({ url: text, body: init?.body ? bodyOf(init) : null })
    if (text.includes("/listIntegrateModel/new")) {
      return jsonResponse({
        success: true,
        data: { image: [{ publicId: image.apiId, modelConstraints: [{ imageGenConstraint: { extra: { whConfig } } }] }] },
      })
    }
    if (text.includes("/records/integrateGenerate")) return jsonResponse({ success: true, data: { publicId: "img-1" } })
    if (text.includes("/records/detail")) {
      return jsonResponse({ success: true, data: { publicId: "img-1", state: "FINISHED", status: "SUCCEED", worksItems: [{ fileWaterId: "images/1.png", state: "FINISHED", status: "SUCCEED" }] } })
    }
    return jsonResponse({ success: false, message: "not found" }, 404)
  }, () => loader.fetch("https://d.design/v1/images/generations", {
    method: "POST",
    body: JSON.stringify({ model: image.id, prompt: "一只猫", size: "1024x1024", n: 1 }),
  }))
  assert.equal(response.status, 200)
  const generated = calls.find((call) => call.url.includes("/records/integrateGenerate"))
  assert.equal(generated.body.modelId, image.apiId)
  const body = await response.json()
  assert.equal(body.data.length, 1)
  assert.equal(body.data[0].url, "https://d.design/api/asset/preview?key=images%2F1.png&type=HD")
})

test("视频：POST /v1/videos 建任务，GET 状态映射与 content 返回字节", async () => {
  const video = MODELS.find((model) => model.kind === "video" && model.name === "HappyWan")
  let detailPayload = { publicId: "task-1", state: "RUNNING", status: "DOING", worksItems: [] }
  const loader = await loaderHook()(async () => AUTH)
  const responses = await withFetch(async (url, init) => {
    const text = String(url)
    if (text.includes("/records/integrateGenerateVideo")) {
      assert.equal(bodyOf(init).modelId, video.apiId)
      assert.equal(bodyOf(init).videoGenerateType, "T2V")
      assert.equal(bodyOf(init).duration, 5)
      return jsonResponse({ success: true, data: { publicId: "task-1" } })
    }
    if (text.includes("/records/detail")) return jsonResponse({ success: true, data: detailPayload })
    if (text.includes("/api/asset/preview")) {
      assert.match(text, /key=videos%2F1\.mp4/)
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { "content-type": "video/mp4" } })
    }
    return jsonResponse({ success: false, message: "unexpected " + text }, 404)
  }, async () => {
    const created = await loader.fetch("https://d.design/v1/videos", { method: "POST", body: JSON.stringify({ model: video.id, prompt: "海浪", seconds: 5, size: "1280x720" }) })
    const createdBody = await created.json()
    const running = await loader.fetch("https://d.design/v1/videos/task-1")
    const runningBody = await running.json()
    detailPayload = { publicId: "task-1", state: "FINISHED", status: "SUCCEED", worksItems: [{ fileWaterId: "videos/1.mp4", state: "FINISHED", status: "SUCCEED" }] }
    const done = await loader.fetch("https://d.design/v1/videos/task-1")
    const doneBody = await done.json()
    const content = await loader.fetch("https://d.design/v1/videos/task-1/content")
    return { created, createdBody, running, runningBody, done, doneBody, content }
  })
  assert.equal(responses.created.status, 200)
  assert.equal(responses.createdBody.id, "task-1")
  assert.equal(responses.createdBody.object, "video")
  assert.equal(responses.createdBody.status, "queued")
  assert.equal(responses.runningBody.status, "in_progress")
  assert.equal(responses.doneBody.status, "completed")
  assert.equal(responses.doneBody.progress, 100)
  assert.equal(responses.content.status, 200)
  assert.equal(responses.content.headers.get("content-type"), "video/mp4")
  assert.deepEqual([...new Uint8Array(await responses.content.arrayBuffer())], [1, 2, 3, 4])
})

test("视频：失败状态、参考图未接与 edits 明确 400 或失败状态", async () => {
  const loader = await loaderHook()(async () => AUTH)
  const failed = await withFetch(async (url) => {
    const text = String(url)
    if (text.includes("/records/detail")) {
      return jsonResponse({ success: true, data: { publicId: "bad-1", state: "FAILED", status: "FAIL", failMsg: "内容不合规", worksItems: [] } })
    }
    return jsonResponse({ success: false, message: "unexpected" }, 404)
  }, async () => {
    const status = await loader.fetch("https://d.design/v1/videos/bad-1")
    const content = await loader.fetch("https://d.design/v1/videos/bad-1/content")
    return { status, content }
  })
  assert.equal(failed.status.status, 200)
  assert.deepEqual(await failed.status.json(), { id: "bad-1", object: "video", status: "failed", progress: 100, error: "内容不合规" })
  assert.equal(failed.content.status, 502)

  const rejectReference = await loader.fetch("https://d.design/v1/videos", {
    method: "POST",
    body: JSON.stringify({ model: "HappyWan", prompt: "动起来", input_reference: "https://example.test/a.png" }),
  })
  assert.equal(rejectReference.status, 400)
  const edits = await loader.fetch("https://d.design/v1/images/edits", { method: "POST", body: "{}" })
  assert.equal(edits.status, 400)
  const unknown = await loader.fetch("https://d.design/v1/embeddings", { method: "POST", body: "{}" })
  assert.equal(unknown.status, 501)
})
