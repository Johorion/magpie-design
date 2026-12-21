import assert from "node:assert/strict"
import test from "node:test"

import { apiIdOf, createCatalogCache, equivalentEchoModelSet, staticMediaModelOf } from "../src/catalog.mjs"
import { MODELS } from "../src/context.mjs"
import { createRequestGate } from "../src/gate.mjs"
import { loaderHook } from "../src/hooks.mjs"

const AUTH = { access: "a=1", metadata: { cookie: "a=1", csrf: "c=2" } }
const IMAGE = MODELS.find((model) => model.kind === "image" && model.name === "万相2.7-image (I2I)")
const WH_CONFIG = {
  text: { "1K": { "1_1": { width: 1024, height: 1024 } } },
  image: { "1K": { "1_1": { width: 1024, height: 1024 } } },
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

async function withEnv(vars, run) {
  const previous = {}
  for (const [key, value] of Object.entries(vars)) {
    previous[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = String(value)
  }
  try {
    return await run()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function jsonResponse(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json", ...headers } })
}

function textStream(parts) {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part))
      controller.close()
    },
  })
}

function modelGroups() {
  return {
    success: true,
    data: {
      image: [{
        publicId: IMAGE.apiId,
        name: IMAGE.name,
        modelConstraints: [{ imageGenConstraint: { extra: { whConfig: WH_CONFIG } } }],
      }],
    },
  }
}

test("gate：maxConcurrency 限制并发，minIntervalMs 控制请求起点间隔", async () => {
  let active = 0
  let peak = 0
  const gate = createRequestGate({ maxConcurrency: 2, minIntervalMs: 0 })
  await Promise.all([0, 1, 2, 3].map(() => gate.run(async () => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise((resolve) => setTimeout(resolve, 20))
    active -= 1
  })))
  assert.equal(peak, 2)
  assert.equal(gate.maxConcurrency, 2)
  assert.equal(gate.snapshot().active, 0)

  let clock = 0
  const sleeps = []
  const paced = createRequestGate({
    maxConcurrency: 1,
    minIntervalMs: 120,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms)
      clock += ms
    },
  })
  const releaseFirst = await paced.acquire()
  clock += 10
  releaseFirst()
  const releaseSecond = await paced.acquire()
  releaseSecond()
  assert.deepEqual(sleeps, [110])
})

test("gate：429 冷却、风控指数退避封顶与成功清零", () => {
  let clock = 1_000_000
  const gate = createRequestGate({
    minIntervalMs: 0,
    rateLimitCooldownMs: 5000,
    riskCooldownMs: 1000,
    maxCooldownMs: 3000,
    now: () => clock,
    sleep: async () => {},
  })
  assert.equal(gate.cooldownRemaining(), 0)
  assert.equal(gate.noteRateLimit(0), 3000)
  assert.equal(gate.cooldownRemaining(), 3000)
  clock += 1000
  assert.equal(gate.cooldownRemaining(), 2000)
  clock += 5000
  assert.equal(gate.cooldownRemaining(), 0)

  assert.equal(gate.noteRisk(), 1000)
  assert.equal(gate.noteRisk(), 2000)
  assert.equal(gate.noteRisk(), 3000)
  clock += 10_000
  gate.noteSuccess()
  assert.equal(gate.noteRisk(), 1000)
  const snapshot = gate.snapshot()
  assert.equal(snapshot.rateLimitCount, 1)
  assert.equal(snapshot.riskCount, 4)
  gate.reset()
  assert.equal(gate.cooldownRemaining(), 0)
  assert.equal(gate.snapshot().riskCount, 0)
})

test("catalog cache：TTL、single-flight、last-good(stale)，失败不缓存", async () => {
  let now = 0
  let loads = 0
  let blocker = null
  let mode = "ok"
  const cache = createCatalogCache({ ttlMs: 1000, now: () => now })
  const load = async () => {
    loads += 1
    if (blocker) await blocker
    if (mode === "fail") throw new Error("upstream down")
    return { image: [{ publicId: "m1" }] }
  }
  const first = await cache.get("acc", load)
  assert.equal(first.source, "upstream")
  assert.equal(first.stale, false)
  assert.equal(loads, 1)

  const cached = await cache.get("acc", load)
  assert.equal(cached.source, "cache")
  assert.equal(loads, 1)

  now = 1500
  mode = "fail"
  const stale = await cache.get("acc", load)
  assert.equal(stale.source, "last-good")
  assert.equal(stale.stale, true)
  assert.equal(stale.value.image[0].publicId, "m1")
  assert.equal(loads, 2)
  assert.ok(stale.error instanceof Error)

  const again = await cache.get("acc", load)
  assert.equal(again.source, "last-good")
  assert.equal(loads, 3)

  const fresh = createCatalogCache({ ttlMs: 1000, now: () => now })
  loads = 0
  mode = "ok"
  let release
  blocker = new Promise((resolve) => {
    release = resolve
  })
  const p1 = fresh.get("acc", load)
  const p2 = fresh.get("acc", load)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(loads, 1)
  release()
  blocker = null
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(loads, 1)
  assert.equal(r1.source, "upstream")
  assert.equal(r2.source, "upstream")
  assert.equal(fresh.pending, 0)

  const empty = createCatalogCache({ ttlMs: 1000, now: () => now })
  await assert.rejects(() => empty.get("x", async () => {
    throw new Error("boom")
  }), /boom/)
  assert.equal(empty.size, 0)
})

test("catalog 辅助：别名映射、等价回声集合与静态媒体查找", () => {
  assert.equal(apiIdOf("万相2.7-image (I2I)"), "03871877c5d311f08f2e00163e00b999")
  assert.equal(apiIdOf("标准图片模型 (I2I)-image"), "d4967573501411f08f2e00163e00a7ab")
  assert.equal(apiIdOf("claude-sonnet-5::fast"), "claude-sonnet-5")
  assert.equal(apiIdOf("unknown-model"), "unknown-model")
  assert.equal(apiIdOf("kimi-k2.7-code"), "moonshot/kimi-k2.7-code")
  assert.equal(apiIdOf("moonshot/kimi-k2.7-code"), "moonshot/kimi-k2.7-code")
  assert.equal(apiIdOf("minimax-m3"), "MiniMax/MiniMax-M3")
  assert.equal(apiIdOf("MiniMax/MiniMax-M3"), "MiniMax/MiniMax-M3")
  assert.equal(apiIdOf("claude-sonnet-5-bedrock"), "bedrock/claude-sonnet-5")
  assert.equal(apiIdOf("bedrock/claude-sonnet-5"), "bedrock/claude-sonnet-5")
  assert.equal(apiIdOf("claude-sonnet-5-vertex"), "vertex/claude-sonnet-5")
  assert.equal(apiIdOf("vertex/claude-sonnet-5"), "vertex/claude-sonnet-5")
  assert.equal(apiIdOf("kimi-k2.7-code::fast"), "moonshot/kimi-k2.7-code")
  const echo = equivalentEchoModelSet("Claude Sonnet 5")
  assert.ok(echo.has("claude-sonnet-5"))
  assert.ok(echo.has("claude sonnet 5"))
  assert.equal(echo.has("claude-sonnet-4-6"), false)
  const echoBedrock = equivalentEchoModelSet("claude-sonnet-5-bedrock")
  assert.ok(echoBedrock.has("bedrock/claude-sonnet-5"))
  assert.ok(echoBedrock.has("claude sonnet 5 (bedrock)"))
  const echoVertex = equivalentEchoModelSet("vertex/claude-sonnet-5")
  assert.ok(echoVertex.has("claude-sonnet-5-vertex"))
  assert.ok(echoVertex.has("claude sonnet 5 (vertex)"))
  assert.equal(equivalentEchoModelSet("").size, 0)
  assert.equal(staticMediaModelOf(IMAGE.apiId, "image").id, IMAGE.id)
  assert.equal(staticMediaModelOf("nope", "image"), null)
})

test("loader 目录缓存：TTL 内复用，第二次走 cache 并带来源标记", async () => {
  await withEnv({ DDESIGN_CATALOG_TTL_MS: "60000", DDESIGN_MIN_INTERVAL_MS: "0" }, async () => {
    let listCalls = 0
    const loader = await loaderHook()(async () => AUTH)
    const generated = await withFetch(async (url) => {
      const text = String(url)
      if (text.includes("/listIntegrateModel/new")) {
        listCalls += 1
        return jsonResponse(modelGroups())
      }
      if (text.includes("/records/integrateGenerate")) return jsonResponse({ success: true, data: { publicId: "img-1" } })
      if (text.includes("/records/detail")) {
        return jsonResponse({ success: true, data: { publicId: "img-1", state: "FINISHED", status: "SUCCEED", worksItems: [{ fileWaterId: "images/1.png", state: "FINISHED", status: "SUCCEED" }] } })
      }
      return jsonResponse({ success: false, message: "not found" }, 404)
    }, async () => {
      const first = await loader.fetch("https://d.design/v1/images/generations", { method: "POST", body: JSON.stringify({ model: IMAGE.id, prompt: "一只猫", size: "1024x1024" }) })
      const second = await loader.fetch("https://d.design/v1/images/generations", { method: "POST", body: JSON.stringify({ model: IMAGE.id, prompt: "一只狗", size: "1024x1024" }) })
      return { first, second }
    })
    assert.equal(generated.first.status, 200)
    assert.equal(generated.first.headers.get("X-Magpie-Catalog"), "upstream")
    assert.equal(generated.second.status, 200)
    assert.equal(generated.second.headers.get("X-Magpie-Catalog"), "cache")
    assert.equal(listCalls, 1)
  })
})

test("loader 目录缓存：TTL 过期刷新失败回 last-good 并标 stale，失败不缓存", async () => {
  await withEnv({ DDESIGN_CATALOG_TTL_MS: "0", DDESIGN_MIN_INTERVAL_MS: "0" }, async () => {
    let listCalls = 0
    const loader = await loaderHook()(async () => AUTH)
    const responses = await withFetch(async (url) => {
      const text = String(url)
      if (text.includes("/listIntegrateModel/new")) {
        listCalls += 1
        if (listCalls === 1) return jsonResponse(modelGroups())
        return jsonResponse({ success: false, message: "上游目录暂时不可用" }, 500)
      }
      if (text.includes("/records/integrateGenerate")) return jsonResponse({ success: true, data: { publicId: "img-1" } })
      if (text.includes("/records/detail")) {
        return jsonResponse({ success: true, data: { publicId: "img-1", state: "FINISHED", status: "SUCCEED", worksItems: [{ fileWaterId: "images/1.png", state: "FINISHED", status: "SUCCEED" }] } })
      }
      return jsonResponse({ success: false, message: "not found" }, 404)
    }, async () => {
      const first = await loader.fetch("https://d.design/v1/images/generations", { method: "POST", body: JSON.stringify({ model: IMAGE.id, prompt: "一", size: "1024x1024" }) })
      const second = await loader.fetch("https://d.design/v1/images/generations", { method: "POST", body: JSON.stringify({ model: IMAGE.id, prompt: "二", size: "1024x1024" }) })
      const third = await loader.fetch("https://d.design/v1/images/generations", { method: "POST", body: JSON.stringify({ model: IMAGE.id, prompt: "三", size: "1024x1024" }) })
      return { first, second, third }
    })
    assert.equal(responses.first.headers.get("X-Magpie-Catalog"), "upstream")
    assert.equal(responses.second.status, 200)
    assert.equal(responses.second.headers.get("X-Magpie-Catalog"), "last-good-stale")
    assert.equal(responses.third.status, 200)
    assert.equal(responses.third.headers.get("X-Magpie-Catalog"), "last-good-stale")
    assert.equal(listCalls, 3)
  })
})

test("loader 目录缓存：首次取目录失败走静态兜底并标 static-stale", async () => {
  await withEnv({ DDESIGN_CATALOG_TTL_MS: "60000", DDESIGN_MIN_INTERVAL_MS: "0" }, async () => {
    const calls = []
    const loader = await loaderHook()(async () => AUTH)
    const response = await withFetch(async (url, init) => {
      const text = String(url)
      calls.push({ url: text, body: init?.body ? JSON.parse(String(init.body)) : null })
      if (text.includes("/listIntegrateModel/new")) return jsonResponse({ success: false, message: "目录超时" }, 503)
      if (text.includes("/records/integrateGenerate")) return jsonResponse({ success: true, data: { publicId: "img-static" } })
      if (text.includes("/records/detail")) {
        return jsonResponse({ success: true, data: { publicId: "img-static", state: "FINISHED", status: "SUCCEED", worksItems: [{ fileWaterId: "images/s.png", state: "FINISHED", status: "SUCCEED" }] } })
      }
      return jsonResponse({ success: false, message: "not found" }, 404)
    }, () => loader.fetch("https://d.design/v1/images/generations", {
      method: "POST",
      body: JSON.stringify({ model: IMAGE.id, prompt: "静态兜底", size: "1024x1024" }),
    }))
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("X-Magpie-Catalog"), "static-stale")
    const generate = calls.find((call) => call.url.includes("/records/integrateGenerate"))
    assert.equal(generate.body.modelId, IMAGE.apiId)
    assert.equal(generate.body.width, 1024)
    assert.equal(generate.body.height, 1024)
    assert.equal(generate.body.clarity, "1K")
    assert.equal(generate.body.ratio, "1_1")
  })
})

test("聊天重试：502/503/504 在输出前重试一次；429 不自动重试", async () => {
  await withEnv({ DDESIGN_MAX_RETRIES: "1", DDESIGN_RETRY_BACKOFF_MS: "0", DDESIGN_MIN_INTERVAL_MS: "0" }, async () => {
    let calls = 0
    const loader = await loaderHook()(async () => AUTH)
    const response = await withFetch(async () => {
      calls += 1
      if (calls === 1) return jsonResponse({ success: false, message: "服务不可用" }, 503)
      return jsonResponse({ model: "claude-sonnet-5", choices: [{ message: { content: "ok" } }] }, 200)
    }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "claude-sonnet-5", stream: false }) }))
    assert.equal(response.status, 200)
    assert.equal(calls, 2)
    assert.equal((await response.json()).choices[0].message.content, "ok")
  })

  await withEnv({ DDESIGN_MAX_RETRIES: "1", DDESIGN_RETRY_BACKOFF_MS: "0", DDESIGN_MIN_INTERVAL_MS: "0" }, async () => {
    let calls = 0
    const loader = await loaderHook()(async () => AUTH)
    const response = await withFetch(async () => {
      calls += 1
      return jsonResponse({ success: false, message: "请求过于频繁" }, 429, { "Retry-After": "1" })
    }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
    assert.equal(response.status, 429)
    assert.equal(calls, 1)
  })
})

test("聊天首包超时与空流在输出前重试；网络错误重试后成功", async () => {
  await withEnv({ DDESIGN_FIRST_PACKET_TIMEOUT_MS: "40", DDESIGN_MAX_RETRIES: "1", DDESIGN_RETRY_BACKOFF_MS: "0", DDESIGN_MIN_INTERVAL_MS: "0" }, async () => {
    let calls = 0
    const loader = await loaderHook()(async () => AUTH)
    const response = await withFetch(async (url, init) => {
      calls += 1
      if (calls === 1) {
        return await new Promise((resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })
        })
      }
      return jsonResponse({ model: "claude-sonnet-5", choices: [{ message: { content: "retry-ok" } }] }, 200)
    }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "claude-sonnet-5" }) }))
    assert.equal(response.status, 200)
    assert.equal(calls, 2)
    assert.equal((await response.json()).choices[0].message.content, "retry-ok")

    let emptyCalls = 0
    const streamLoader = await loaderHook()(async () => AUTH)
    const streamed = await withFetch(async () => {
      emptyCalls += 1
      if (emptyCalls === 1) return new Response(textStream([]), { status: 200, headers: { "content-type": "text/event-stream" } })
      return new Response(textStream(["data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n"]), { status: 200, headers: { "content-type": "text/event-stream" } })
    }, () => streamLoader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "claude-sonnet-5", stream: true }) }))
    assert.equal(streamed.status, 200)
    assert.equal(emptyCalls, 2)
    assert.match(await streamed.text(), /"content":"hi"/)
  })
})

test("流式已输出后不再重试：中途断流直接报错，后续请求照常可发", async () => {
  await withEnv({ DDESIGN_MAX_RETRIES: "1", DDESIGN_RETRY_BACKOFF_MS: "0", DDESIGN_MIN_INTERVAL_MS: "0", DDESIGN_STREAM_IDLE_TIMEOUT_MS: "5000" }, async () => {
    let calls = 0
    const encoder = new TextEncoder()
    const loader = await loaderHook()(async () => AUTH)
    const response = await withFetch(async () => {
      calls += 1
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode("data: {\"choices\":[{\"delta\":{\"content\":\"first\"}}]}\n\n"))
          setTimeout(() => controller.error(new Error("socket hang up")), 15)
        },
      }), { status: 200, headers: { "content-type": "text/event-stream" } })
    }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "claude-sonnet-5", stream: true }) }))
    assert.equal(response.status, 200)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let seen = ""
    let caught = null
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        seen += decoder.decode(value, { stream: true })
      }
    } catch (error) {
      caught = error
    }
    assert.ok(caught, "断流应向上抛出")
    assert.match(seen, /"content":"first"/)
    assert.equal(seen.includes('"finish_reason"'), false, "中途断流不得伪造正常结束帧")
    assert.equal(calls, 1)
  })
})

test("SSE 空闲超时：首包已到但后续无数据时按 idle 超时报错且不重试", async () => {
  await withEnv({ DDESIGN_FIRST_PACKET_TIMEOUT_MS: "500", DDESIGN_STREAM_IDLE_TIMEOUT_MS: "40", DDESIGN_MAX_RETRIES: "1", DDESIGN_RETRY_BACKOFF_MS: "0", DDESIGN_MIN_INTERVAL_MS: "0" }, async () => {
    let calls = 0
    const encoder = new TextEncoder()
    const loader = await loaderHook()(async () => AUTH)
    const response = await withFetch(async () => {
      calls += 1
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode("data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n"))
        },
      }), { status: 200, headers: { "content-type": "text/event-stream" } })
    }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "claude-sonnet-5", stream: true }) }))
    const reader = response.body.getReader()
    let seen = ""
    let caught = null
    const decoder = new TextDecoder()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        seen += decoder.decode(value, { stream: true })
      }
    } catch (error) {
      caught = error
    }
    assert.match(seen, /"content":"hi"/)
    assert.ok(caught)
    assert.equal(caught.name, "TimeoutError")
    assert.equal(calls, 1)
  })
})

test("媒体请求：超时映射 504，创建任务不自动重试 503", async () => {
  await withEnv({ DDESIGN_REQUEST_TIMEOUT_MS: "40", DDESIGN_MAX_RETRIES: "1", DDESIGN_RETRY_BACKOFF_MS: "0", DDESIGN_MIN_INTERVAL_MS: "0" }, async () => {
    const loader = await loaderHook()(async () => AUTH)
    const timed = await withFetch(async (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })
    }), () => loader.fetch("https://d.design/v1/videos", { method: "POST", body: JSON.stringify({ model: "HappyWan", prompt: "猫" }) }))
    assert.equal(timed.status, 504)
    const timedBody = await timed.json()
    assert.equal(timedBody.error.code, "upstream_timeout")
    assert.match(timedBody.error.message, /超时/)
  })

  await withEnv({ DDESIGN_REQUEST_TIMEOUT_MS: "500", DDESIGN_MAX_RETRIES: "1", DDESIGN_RETRY_BACKOFF_MS: "0", DDESIGN_MIN_INTERVAL_MS: "0" }, async () => {
    let calls = 0
    const loader = await loaderHook()(async () => AUTH)
    const response = await withFetch(async () => {
      calls += 1
      return jsonResponse({ success: false, message: "服务不可用" }, 503)
    }, () => loader.fetch("https://d.design/v1/videos", { method: "POST", body: JSON.stringify({ model: "HappyWan", prompt: "猫" }) }))
    assert.equal(response.status, 503)
    assert.equal(calls, 1)
  })
})

test("聊天并发闸门：流式占用名额期间后续请求排队，流结束后放行", async () => {
  await withEnv({ DDESIGN_MIN_INTERVAL_MS: "0", DDESIGN_MAX_CONCURRENCY: "1" }, async () => {
    const encoder = new TextEncoder()
    let calls = 0
    let streamController = null
    const loader = await loaderHook()(async () => AUTH)
    const response = await withFetch(async (url, init) => {
      calls += 1
      const body = JSON.parse(String(init.body))
      if (body.stream) {
        return new Response(new ReadableStream({
          start(controller) {
            streamController = controller
            controller.enqueue(encoder.encode("data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n"))
          },
        }), { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      return jsonResponse({ choices: [{ message: { content: "b" } }] }, 200)
    }, async () => {
      const firstPromise = loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "claude-sonnet-5", stream: true }) })
      const first = await firstPromise
      const firstText = first.text()
      const secondPromise = loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "claude-sonnet-5", stream: false }) })
      await new Promise((resolve) => setTimeout(resolve, 40))
      assert.equal(calls, 1)
      streamController.close()
      await firstText
      const second = await secondPromise
      return { second }
    })
    assert.equal(calls, 2)
    assert.equal(response.second.status, 200)
    assert.equal((await response.second.json()).choices[0].message.content, "b")
  })
})
