import assert from "node:assert/strict"
import test from "node:test"

import {
  FORBIDDEN_KIND,
  classifyForbidden,
  errorResponseOf,
  forbiddenHint,
  parseRetryAfter,
  retryAfterMsOf,
  usageErrorOf,
} from "../src/errors.mjs"
import { abortError, timeoutError } from "../src/http.mjs"
import { redactHeaders, redactSummary, redactText } from "../src/redact.mjs"
import { loaderHook, usageHook } from "../src/hooks.mjs"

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

test("Retry-After 解析：秒数、小数、HTTP 日期与 retry-after-ms", () => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0)
  assert.equal(parseRetryAfter("7"), 7000)
  assert.equal(parseRetryAfter("0.5"), 500)
  assert.equal(parseRetryAfter("0"), 0)
  assert.equal(parseRetryAfter("-3"), 0)
  assert.equal(parseRetryAfter("Wed, 17 Dec 2026 12:00:05 GMT", now), 5000)
  assert.equal(parseRetryAfter("Wed, 17 Dec 2026 11:59:00 GMT", now), 0)
  assert.equal(parseRetryAfter("not-a-date"), 0)
  assert.equal(parseRetryAfter(undefined), 0)
  assert.equal(retryAfterMsOf(new Headers({ "retry-after": "9" })), 9000)
  assert.equal(retryAfterMsOf(new Headers({ "retry-after-ms": "250" })), 250)
  assert.equal(retryAfterMsOf(new Headers({ "retry-after": "Wed, 17 Dec 2026 12:00:05 GMT" }), now), 5000)
  assert.equal(retryAfterMsOf(new Headers()), 0)
})

test("403 拆分风控 / 内容 / 权限并给中文下一步提示", () => {
  assert.equal(classifyForbidden("访问过于频繁，请稍后再试"), FORBIDDEN_KIND.riskControl)
  assert.equal(classifyForbidden("人机验证未通过"), FORBIDDEN_KIND.riskControl)
  assert.equal(classifyForbidden("内容审核未通过"), FORBIDDEN_KIND.contentFiltered)
  assert.equal(classifyForbidden("提示词包含敏感内容"), FORBIDDEN_KIND.contentFiltered)
  assert.equal(classifyForbidden("无权限使用该模型"), FORBIDDEN_KIND.permissionDenied)
  assert.equal(classifyForbidden("forbidden"), FORBIDDEN_KIND.permissionDenied)
  assert.equal(classifyForbidden(""), FORBIDDEN_KIND.permissionDenied)
  for (const kind of Object.values(FORBIDDEN_KIND)) {
    const hint = forbiddenHint(kind)
    assert.ok(/[一-鿿]/.test(hint), `${kind} 提示应为中文`)
    assert.ok(hint.length > 8)
  }
  assert.match(forbiddenHint(FORBIDDEN_KIND.riskControl), /风控/)
  assert.match(forbiddenHint(FORBIDDEN_KIND.contentFiltered), /内容/)
  assert.match(forbiddenHint(FORBIDDEN_KIND.permissionDenied), /权限/)
})

test("AbortError → 499 request_aborted；TimeoutError → 504 upstream_timeout", async () => {
  const aborted = errorResponseOf(abortError())
  assert.equal(aborted.status, 499)
  assert.equal(aborted.headers.get("X-Magpie-Sign-In"), null)
  const abortedBody = await aborted.json()
  assert.equal(abortedBody.error.code, "request_aborted")
  assert.match(abortedBody.error.message, /取消/)

  const timedOut = errorResponseOf(timeoutError("上游响应超时：30 秒没有返回响应"))
  assert.equal(timedOut.status, 504)
  const timeoutBody = await timedOut.json()
  assert.equal(timeoutBody.error.code, "upstream_timeout")
  assert.match(timeoutBody.error.message, /超时/)

  const english = errorResponseOf(Object.assign(new Error("The operation timed out"), { name: "TimeoutError" }))
  assert.equal(english.status, 504)
  assert.match((await english.json()).error.message, /上游响应超时/)
})

test("redactText / redactSummary / redactHeaders 脱敏凭据", () => {
  const redacted = redactText("x-csrf-token: csrf123 Bearer abcdefghij eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl access_token=secret998")
  assert.equal(redacted.includes("csrf123"), false)
  assert.equal(redacted.includes("abcdefghij"), false)
  assert.equal(redacted.includes("eyJhbGciOiJIUzI1NiJ9"), false)
  assert.equal(redacted.includes("secret998"), false)
  assert.match(redacted, /x-csrf-token: \[REDACTED\]/)
  assert.match(redacted, /Bearer \[REDACTED\]/)
  assert.equal(redactText("cookie=a=1; b=2").includes("b=2"), false)
  assert.equal(redactText("cookie=a=1; b=2"), "cookie=[REDACTED]")
  assert.equal(redactText("手机 13812345678"), "手机 138****5678")
  assert.equal(redactText("sk-abcdefghijklmnop"), "[REDACTED]")
  const summary = redactSummary(`token=abc123 ${"x".repeat(400)}`, 50)
  assert.equal(summary.includes("abc123"), false)
  assert.ok(summary.length <= 51)
  const headers = redactHeaders(new Headers({ cookie: "a=1", "x-csrf-token": "c=2", "x-request-id": "req-1" }))
  assert.equal(headers.cookie, "[REDACTED]")
  assert.equal(headers["x-csrf-token"], "[REDACTED]")
  assert.equal(headers["x-request-id"], "req-1")
})

test("聊天 429：原样透传正文与 Retry-After（HTTP 日期），同账号下一请求被本地冷却拦为 429", async () => {
  let fetchCalls = 0
  const retryDate = new Date(Date.now() + 5000).toUTCString()
  const rawBody = { success: false, message: "请求过于频繁" }
  const loader = await loaderHook()(async () => AUTH)
  const first = await withFetch(async () => {
    fetchCalls += 1
    return jsonResponse(rawBody, 429, { "Retry-After": retryDate })
  }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
  assert.equal(first.status, 429)
  assert.equal(first.headers.get("Retry-After"), retryDate)
  assert.deepEqual(await first.json(), rawBody)
  assert.equal(fetchCalls, 1)

  const second = await withFetch(async () => {
    fetchCalls += 1
    return jsonResponse({ choices: [] }, 200)
  }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
  assert.equal(second.status, 429)
  assert.equal(fetchCalls, 1)
  const retryAfter = Number(second.headers.get("Retry-After"))
  assert.ok(retryAfter >= 1 && retryAfter <= 5, `Retry-After=${retryAfter}`)
  const blocked = await second.json()
  assert.equal(blocked.error.code, "account_cooldown")
  assert.match(blocked.error.message, /冷却/)
})

test("聊天 429：秒数 Retry-After 也解析为冷却时长；媒体请求同样受冷却拦截", async () => {
  let fetchCalls = 0
  const loader = await loaderHook()(async () => AUTH)
  await withFetch(async () => {
    fetchCalls += 1
    return jsonResponse({ success: false, message: "操作太频繁" }, 429, { "Retry-After": "2" })
  }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
  assert.equal(fetchCalls, 1)
  const media = await withFetch(async () => {
    fetchCalls += 1
    return jsonResponse({ success: true, data: {} })
  }, () => loader.fetch("https://d.design/v1/videos", { method: "POST", body: JSON.stringify({ model: "HappyWan", prompt: "猫" }) }))
  assert.equal(media.status, 429)
  assert.equal(fetchCalls, 1)
  const retryAfter = Number(media.headers.get("Retry-After"))
  assert.ok(retryAfter >= 1 && retryAfter <= 2)
  assert.equal((await media.json()).error.code, "account_cooldown")
})

test("聊天 403：风控给中文提示并开启冷却；内容/权限不改写为冷却", async () => {
  const riskLoader = await loaderHook()(async () => AUTH)
  const risk = await withFetch(async () => jsonResponse({ message: "访问过于频繁，请稍后再试" }, 403), () =>
    riskLoader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
  assert.equal(risk.status, 403)
  const riskBody = await risk.json()
  assert.equal(riskBody.error.code, "risk_control")
  assert.equal(riskBody.error.type, "permission_error")
  assert.match(riskBody.error.message, /访问过于频繁/)
  assert.match(riskBody.error.message, /风控/)
  assert.match(riskBody.error.hint, /风控/)
  const blocked = await withFetch(async () => jsonResponse({ choices: [] }, 200), () =>
    riskLoader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
  assert.equal(blocked.status, 429)
  assert.equal((await blocked.json()).error.code, "account_cooldown")

  let calls = 0
  const contentLoader = await loaderHook()(async () => AUTH)
  const content = await withFetch(async () => {
    calls += 1
    if (calls === 1) return jsonResponse({ message: "内容审核未通过" }, 403)
    return jsonResponse({ choices: [{ message: { content: "ok" } }] }, 200)
  }, () => contentLoader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
  assert.equal(content.status, 403)
  const contentBody = await content.json()
  assert.equal(contentBody.error.code, "content_filtered")
  assert.match(contentBody.error.message, /内容/)
  assert.match(contentBody.error.hint, /内容/)
  const afterContent = await withFetch(async () => jsonResponse({ choices: [] }, 200), () =>
    contentLoader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
  assert.equal(afterContent.status, 200)

  const permLoader = await loaderHook()(async () => AUTH)
  const perm = await withFetch(async () => jsonResponse({ message: "无权限使用该模型" }, 403), () =>
    permLoader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
  const permBody = await perm.json()
  assert.equal(permBody.error.code, "permission_denied")
  assert.match(permBody.error.hint, /权限/)
})

test("网络错误 → 502 且错误文案脱敏；客户端中止 → 499；上游超时 → 504", async () => {
  await withEnv({ DDESIGN_MAX_RETRIES: "0" }, async () => {
    const loader = await loaderHook()(async () => AUTH)
    const failed = await withFetch(async () => {
      throw new Error("fetch failed cookie=secret123 Bearer abcdef123456")
    }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
    assert.equal(failed.status, 502)
    const failedBody = await failed.json()
    assert.equal(failedBody.error.message.includes("secret123"), false)
    assert.equal(failedBody.error.message.includes("abcdef123456"), false)
    assert.match(failedBody.error.message, /\[REDACTED\]/)
  })

  await withEnv({ DDESIGN_MAX_RETRIES: "0" }, async () => {
    const controller = new AbortController()
    controller.abort()
    const loader = await loaderHook()(async () => AUTH)
    const aborted = await withFetch(async (url, init) => {
      if (init?.signal?.aborted) throw init.signal.reason
      return jsonResponse({ choices: [] }, 200)
    }, () => loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}", signal: controller.signal }))
    assert.equal(aborted.status, 499)
    assert.equal((await aborted.json()).error.code, "request_aborted")
  })

  await withEnv({ DDESIGN_FIRST_PACKET_TIMEOUT_MS: "30", DDESIGN_MAX_RETRIES: "0" }, async () => {
    const loader = await loaderHook()(async () => AUTH)
    const timed = await withFetch(async (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })
    }), () => loader.fetch("https://d.design/api/agent/v1/chat/completions", { method: "POST", body: "{}" }))
    assert.equal(timed.status, 504)
    const timedBody = await timed.json()
    assert.equal(timedBody.error.code, "upstream_timeout")
    assert.match(timedBody.error.message, /超时/)
  })
})

test("usage 错误文案脱敏；TimeoutError 给中文超时提示", async () => {
  const redacted = await withFetch(async () => jsonResponse({ message: "cookie=secret-cookie bad" }, 401), () =>
    usageHook()(async () => AUTH))
  assert.equal(redacted.error.includes("secret-cookie"), false)
  assert.match(redacted.error, /\[REDACTED\]/)
  const timedOut = usageErrorOf(Object.assign(new Error("socket"), { name: "TimeoutError" }))
  assert.match(timedOut.error, /超时/)
})
