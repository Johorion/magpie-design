import test from "node:test"
import assert from "node:assert/strict"

import { usageHook } from "../src/hooks.mjs"
import { DISPLAY, balanceTextOf, normalizeAmount, quotaWindowsOf } from "../src/quota.mjs"
import { PROVIDER_NAME } from "../src/context.mjs"

const WINDOW_KEYS = new Set([
  "name",
  "balance",
  "balanceText",
  "use",
  "limit",
  "amount",
  "used",
  "unit",
  "display",
  "aside",
  "pool",
  "free",
  "resetSecs",
  "resetsAt",
  "runsOutAt",
  "runsOut",
  "marker",
  "model",
  "models",
  "notModels",
  "family",
  "span",
])

const AUTH = { access: "a=1", metadata: { cookie: "a=1", csrf: "c=2" } }

function stubFetch(routes) {
  const original = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(typeof input === "string" ? input : input.url)
    const matched = Object.entries(routes).find(([path]) => url.includes(path))
    if (matched === undefined) return new Response(JSON.stringify({ success: true, data: null }), { status: 200 })
    const payload = matched[1]
    const body = typeof payload === "string" ? payload : JSON.stringify(payload)
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } })
  }
  return () => {
    globalThis.fetch = original
  }
}

async function usageWith(routes) {
  const restore = stubFetch(routes)
  try {
    return await usageHook()(async () => AUTH)
  } finally {
    restore()
  }
}

function routesOf({ point, tasks = [], user = { username: "tester", teamId: "DUIYOU" } }) {
  return {
    "/api/point/getPoint": { success: true, data: point },
    "/api/user/getUser": { success: true, data: user },
    "/api/point/queryPointTaskNew": { success: true, data: tasks },
  }
}

test("余额 0 时 balanceText 是 \"0\"，窗口不带 limit 与 used", async () => {
  const usage = await usageWith(routesOf({ point: { amount: 0 } }))
  assert.equal(usage.error, undefined)
  assert.equal(usage.windows.length, 1)
  const [window] = usage.windows
  assert.equal(window.name, "堆豆")
  assert.equal(window.unit, "堆豆")
  assert.equal(window.balance, 0)
  assert.equal(window.balanceText, "0")
  assert.equal(window.limit, undefined)
  assert.equal(window.used, undefined)
  assert.equal(window.amount, undefined)
  assert.equal(window.display, undefined)
})

test("余额 1234 时 balance 与 balanceText 都是纯数字", async () => {
  const usage = await usageWith(routesOf({ point: { amount: 1234 } }))
  const [window] = usage.windows
  assert.equal(window.balance, 1234)
  assert.equal(window.balanceText, "1234")
  assert.equal(window.limit, undefined)
})

test("千分位与货币符号按 8.0 归一", async () => {
  const usage = await usageWith(routesOf({ point: { amount: "¥1,234" } }))
  const [window] = usage.windows
  assert.equal(window.balance, 1234)
  assert.equal(window.balanceText, "1234")
})

test("响应不是对象时返回 error，一个窗口都不出", async () => {
  const textUsage = await usageWith(routesOf({ point: "oops" }))
  assert.equal(textUsage.windows, undefined)
  assert.equal(textUsage.error, "oops")
  const arrayUsage = await usageWith(routesOf({ point: [1, 2, 3] }))
  assert.equal(arrayUsage.windows, undefined)
  assert.equal(arrayUsage.error, "[1,2,3]")
})

test("额度字段缺失时给「未提供额度数据」文字窗口", async () => {
  const usage = await usageWith(routesOf({ point: { coinAmount: 5 } }))
  assert.deepEqual(usage.windows, [{ name: "堆豆", unit: "堆豆", display: DISPLAY.missing }])
})

test("未登录时返回 error，不读接口", async () => {
  const usage = await usageHook()(async () => ({ access: "", metadata: {} }))
  assert.equal(usage.windows, undefined)
  assert.equal(typeof usage.error, "string")
  assert.match(usage.error, new RegExp(PROVIDER_NAME))
})

test("任务进度不进额度窗口；没有官方套餐字段时不输出 plan", async () => {
  const usage = await usageWith(routesOf({
    point: { amount: 10 },
    tasks: [{ code: "A", state: "FINISHED" }, { code: "B", state: "TODO" }],
    user: { username: "tester", teamId: "DUIYOU" },
  }))
  assert.deepEqual(usage.windows.map((window) => window.name), ["堆豆"])
  assert.equal(usage.plan, undefined)
  assert.equal(usage.user, "tester")
})

test("plan 只取上游明确返回的名称字段", async () => {
  const named = await usageWith(routesOf({ point: { amount: 10 }, user: { username: "t", teamId: "T1", teamName: "设计团队" } }))
  assert.equal(named.plan, "设计团队")
  const effective = await usageWith(routesOf({ point: { amount: 10 }, user: { username: "t", teamId: "T1", effectiveMemberName: "专业版" } }))
  assert.equal(effective.plan, "专业版")
  const personal = await usageWith(routesOf({ point: { amount: 10 }, user: { username: "t", teamId: "DUIYOU" } }))
  assert.equal(personal.plan, undefined)
})

test("所有窗口只用 1.5 白名单字段", async () => {
  const usage = await usageWith(routesOf({ point: { amount: 42 }, tasks: [{ code: "A", state: "TODO" }] }))
  for (const window of usage.windows) {
    for (const key of Object.keys(window)) assert.ok(WINDOW_KEYS.has(key), `窗口出现白名单外的键 ${key}`)
  }
})

test("normalizeAmount 归一失败按缺失处理", () => {
  assert.equal(normalizeAmount(undefined), null)
  assert.equal(normalizeAmount(null), null)
  assert.equal(normalizeAmount(""), null)
  assert.equal(normalizeAmount("abc"), null)
  assert.equal(normalizeAmount(Number.NaN), null)
  assert.equal(normalizeAmount("1.5k"), 1536)
  assert.equal(normalizeAmount("2M"), 2097152)
  assert.equal(normalizeAmount("-3"), -3)
})

test("余额文本不带千分位，0 就是 \"0\"", () => {
  assert.equal(balanceTextOf(0), "0")
  assert.equal(balanceTextOf(1234567), "1234567")
  assert.equal(balanceTextOf(12.5), "12.5")
  assert.equal(balanceTextOf(null), "")
})

test("属性：随机余额永远不产生假总量", () => {
  let seed = 20261212
  const nextRandom = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  for (let index = 0; index < 500; index += 1) {
    const balance = Math.floor(nextRandom() * 10_000_000)
    const windows = quotaWindowsOf({ name: "堆豆", unit: "堆豆", balance, balanceText: balanceTextOf(balance) })
    assert.equal(windows.length, 1)
    const [window] = windows
    assert.equal(window.balance, balance)
    assert.equal(window.balanceText, String(balance))
    assert.equal(window.limit, undefined)
    assert.equal(window.used, undefined)
    assert.equal(window.amount, undefined)
  }
})
