import assert from "node:assert/strict"
import test from "node:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { DDesignAuthPlugin } from "../index.mjs"
import { CHECKIN_CAPTCHA_MESSAGE, checkinClaimTasksEnabled, checkinHook, requiresCaptcha } from "../src/checkin.mjs"
import { exportAccountsMessage, exportAccountsToFile, readProviderStore } from "../src/export-accounts.mjs"

const PROVIDER = "ddesign"
const AUTH = { access: "a=1", metadata: { cookie: "a=1", csrf: "c=2" } }

const SAMPLE = {
  [PROVIDER]: {
    type: "oauth",
    access: "fake-cookie-main",
    refresh: "fake-refresh-main",
    expires: 1_796_786_333_000,
    accountId: "堆友主账号",
    uid: "1001",
    metadata: { cookie: "fake-cookie-main", csrf: "csrf-main", username: "堆友主账号" },
  },
  [`${PROVIDER}#abc123`]: {
    type: "oauth",
    access: "fake-cookie-second",
    accountId: "堆友副账号",
    uid: "1002",
    metadata: { cookie: "fake-cookie-second", csrf: "csrf-second" },
  },
  other: { type: "oauth", access: "other-provider" },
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

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } })
}

function checkinFetch({ tasks, finish }) {
  const finishCalls = []
  const seen = []
  const handler = async (url, init) => {
    const text = String(url)
    const method = String(init?.method ?? "GET").toUpperCase()
    seen.push({ method, text })
    if (text.includes("/api/point/queryPointTaskNew")) return jsonResponse({ success: true, data: tasks })
    if (text.includes("/api/point/finishTask")) {
      const actionType = JSON.parse(String(init.body)).actionType
      finishCalls.push(actionType)
      return finish(actionType)
    }
    return jsonResponse({ success: false, message: "unexpected " + text }, 404)
  }
  return { handler, finishCalls, seen }
}

const TASKS = [
  { code: "EVERYDAY_LOGIN", name: "每日登录", state: "TODO", rewardCount: 5 },
  { code: "SURVEY", name: "问卷", state: "TODO", rewardCount: 10 },
  { code: "AGENT_TRIAL", name: "Agent 体验", state: "TODO", rewardCount: 20 },
  { code: "DONE_TASK", name: "已完成任务", state: "FINISHED", rewardCount: 1 },
]

test("签到默认只领每日签到，不自动领取问卷/体验等风险任务，不消耗积分", async () => {
  const stub = checkinFetch({
    tasks: TASKS,
    finish: () => jsonResponse({ success: true, data: { givePoint: true, pointCount: 5 } }),
  })
  const result = await withFetch(stub.handler, () => checkinHook()(async () => AUTH))
  assert.equal(result.outcome, "claimed")
  assert.equal(result.credit, 5)
  assert.match(result.message, /每日登录/)
  assert.equal(result.message.includes("问卷"), false)
  assert.deepEqual(stub.finishCalls, ["EVERYDAY_LOGIN"])
  assert.ok(stub.seen.every((call) => call.text.includes("/api/point/queryPointTaskNew") || call.text.includes("/api/point/finishTask")))
  assert.equal(stub.seen.length, 2)
})

test("签到 options.claimTasks / checkinClaimTasks 与 env 开关才领取其余任务", async () => {
  const stub = checkinFetch({
    tasks: TASKS,
    finish: (actionType) => jsonResponse({ success: true, data: { givePoint: true, pointCount: actionType === "EVERYDAY_LOGIN" ? 5 : 10 } }),
  })
  const result = await withFetch(stub.handler, () => checkinHook({ claimTasks: true })(async () => AUTH))
  assert.equal(result.outcome, "claimed")
  assert.equal(result.credit, 25)
  assert.match(result.message, /每日登录/)
  assert.match(result.message, /问卷/)
  assert.match(result.message, /Agent 体验/)
  assert.deepEqual(stub.finishCalls, ["EVERYDAY_LOGIN", "SURVEY", "AGENT_TRIAL"])

  assert.equal(checkinClaimTasksEnabled({}), false)
  assert.equal(checkinClaimTasksEnabled({ claimTasks: true }), true)
  assert.equal(checkinClaimTasksEnabled({ checkinClaimTasks: true }), true)
  assert.equal(checkinClaimTasksEnabled({ claimTasks: false, checkinClaimTasks: true }), false)
  assert.equal(checkinClaimTasksEnabled({}, { DDESIGN_CHECKIN_CLAIM_TASKS: "1" }), true)
  assert.equal(checkinClaimTasksEnabled({}, { DDESIGN_CHECKIN_CLAIM_TASKS: "0" }), false)

  const envStub = checkinFetch({
    tasks: TASKS,
    finish: () => jsonResponse({ success: true, data: { givePoint: true, pointCount: 5 } }),
  })
  const viaEnv = await withEnv({ DDESIGN_CHECKIN_CLAIM_TASKS: "1" }, () =>
    withFetch(envStub.handler, () => checkinHook()(async () => AUTH)))
  assert.equal(viaEnv.outcome, "claimed")
  assert.equal(envStub.finishCalls.includes("SURVEY"), true)
})

test("签到遇到 captcha 如实报告且不代解、不再继续其他任务", async () => {
  const captchaStub = checkinFetch({
    tasks: TASKS,
    finish: (actionType) => {
      if (actionType === "SURVEY") return jsonResponse({ success: false, code: "CAPTCHA", message: "请完成人机验证" })
      return jsonResponse({ success: true, data: { givePoint: true, pointCount: 5 } })
    },
  })
  const result = await withFetch(captchaStub.handler, () => checkinHook({ claimTasks: true })(async () => AUTH))
  assert.equal(result.outcome, "failed")
  assert.equal(result.captcha, true)
  assert.equal(result.message, CHECKIN_CAPTCHA_MESSAGE)
  assert.match(result.message, /captcha/)
  assert.match(result.message, /不代解/)
  assert.deepEqual(captchaStub.finishCalls, ["EVERYDAY_LOGIN", "SURVEY"])

  const dailyStub = checkinFetch({
    tasks: TASKS,
    finish: () => jsonResponse({ success: false, code: "CAPTCHA", message: "需要拖动滑块验证" }),
  })
  const daily = await withFetch(dailyStub.handler, () => checkinHook()(async () => AUTH))
  assert.equal(daily.outcome, "failed")
  assert.equal(daily.captcha, true)
  assert.equal(daily.message, CHECKIN_CAPTCHA_MESSAGE)
  assert.deepEqual(dailyStub.finishCalls, ["EVERYDAY_LOGIN"])
  assert.equal(requiresCaptcha(new Error("正常错误")), false)
})

test("签到未登录、登录失效与普通失败分支", async () => {
  const notSigned = await checkinHook()(async () => ({ access: "", metadata: {} }))
  assert.equal(notSigned.outcome, "failed")
  assert.equal(notSigned.signIn, "expired")

  const expiredStub = checkinFetch({
    tasks: [],
    finish: () => jsonResponse({ success: true, data: {} }),
  })
  const expired = await withFetch(async () => jsonResponse({ success: false, code: "401", message: "登录已失效" }), () =>
    checkinHook()(async () => AUTH))
  assert.equal(expired.outcome, "failed")
  assert.equal(expired.signIn, "expired")
  assert.equal(expired.message, "登录已失效")
  assert.equal(expiredStub.finishCalls.length, 0)

  const plain = await withFetch(async () => jsonResponse({ success: false, message: "cookie=secret123 失败" }, 500), () =>
    checkinHook()(async () => AUTH))
  assert.equal(plain.outcome, "failed")
  assert.equal(plain.message.includes("secret123"), false)
  assert.equal(plain.captcha, undefined)
})

function sandbox(store = SAMPLE) {
  const home = mkdtempSync(join(tmpdir(), "magpie-ddesign-export-r3-"))
  const configHome = join(home, ".config")
  mkdirSync(join(configHome, "magpie"), { recursive: true })
  writeFileSync(join(configHome, "magpie", "plugin-auth.json"), JSON.stringify(store))
  return { home, env: { XDG_CONFIG_HOME: configHome }, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

test("脱敏导出：凭据字段替换为 [REDACTED]，文件名带 redacted，原文不被修改", () => {
  const box = sandbox()
  try {
    const before = JSON.stringify(SAMPLE)
    const { entries } = readProviderStore({ providers: [PROVIDER], home: box.home, env: box.env })
    const now = () => new Date(2026, 11, 17, 19, 30, 0).getTime()
    const result = exportAccountsToFile({ entries, providers: [PROVIDER], home: box.home, now, platform: "linux", redact: true })
    assert.equal(result.count, 2)
    assert.equal(result.redacted, true)
    assert.match(result.file, /magpie-ddesign-accounts-redacted-20261217-193000\.json$/)
    const content = readFileSync(result.file, "utf8")
    assert.equal(content.includes("fake-cookie-main"), false)
    assert.equal(content.includes("fake-cookie-second"), false)
    assert.equal(content.includes("csrf-main"), false)
    assert.equal(content.includes("fake-refresh-main"), false)
    const parsed = JSON.parse(content)
    assert.equal(parsed[PROVIDER]["堆友主账号"].access, "[REDACTED]")
    assert.equal(parsed[PROVIDER]["堆友主账号"].refresh, "[REDACTED]")
    assert.equal(parsed[PROVIDER]["堆友主账号"].metadata.cookie, "[REDACTED]")
    assert.equal(parsed[PROVIDER]["堆友主账号"].metadata.csrf, "[REDACTED]")
    assert.equal(parsed[PROVIDER]["堆友主账号"].metadata.username, "堆友主账号")
    assert.equal(parsed[PROVIDER]["堆友主账号"].accountId, "堆友主账号")
    assert.equal(JSON.stringify(SAMPLE), before)

    const message = exportAccountsMessage({ providers: [PROVIDER], home: box.home, env: box.env, platform: "win32", redact: true })
    assert.match(message.message, /^已导出 2 个脱敏账号到 /)
    assert.match(message.message, /已脱敏，不含登录凭据/)
    assert.ok(message.message.length <= 300)
  } finally {
    box.cleanup()
  }
})

test("插件选项 exportRedact / checkinClaimTasks 生效，默认导出仍含凭据", async () => {
  const box = sandbox()
  try {
    const plugin = await DDesignAuthPlugin({}, { homeDirectory: box.home, exportRedact: true })
    const redacted = await plugin.auth.action(async () => ({}), {}, { id: "export-accounts" })
    assert.match(redacted.message, /已导出 2 个脱敏账号到 /)
    const files = readdirSync(join(box.home, "Downloads"))
    assert.equal(files.length, 1)
    assert.match(files[0], /-redacted-/)
    const content = readFileSync(join(box.home, "Downloads", files[0]), "utf8")
    assert.equal(content.includes("fake-cookie-main"), false)

    const box2 = sandbox()
    try {
      const plainPlugin = await DDesignAuthPlugin({}, { homeDirectory: box2.home })
      const plain = await plainPlugin.auth.action(async () => ({}), {}, { id: "export-accounts" })
      assert.match(plain.message, /^已导出 2 个账号到 /)
      assert.match(plain.message, /含有效登录凭据/)
      const plainFiles = readdirSync(join(box2.home, "Downloads"))
      assert.equal(plainFiles[0].includes("redacted"), false)
      assert.equal(readFileSync(join(box2.home, "Downloads", plainFiles[0]), "utf8").includes("fake-cookie-main"), true)
    } finally {
      box2.cleanup()
    }

    const stub = checkinFetch({
      tasks: TASKS,
      finish: () => jsonResponse({ success: true, data: { givePoint: true, pointCount: 5 } }),
    })
    const withOption = await DDesignAuthPlugin({}, { checkinClaimTasks: true })
    const result = await withFetch(stub.handler, () => withOption.auth.checkin(async () => AUTH))
    assert.equal(stub.finishCalls.includes("SURVEY"), true)
    assert.equal(result.outcome, "claimed")
  } finally {
    box.cleanup()
  }
})

test("export-accounts 模块仍导出既有动作定义，Downloads 目录按需创建", () => {
  const box = sandbox()
  try {
    assert.equal(existsSync(join(box.home, "Downloads")), false)
    const result = exportAccountsMessage({ providers: [PROVIDER], home: box.home, env: box.env })
    assert.equal(existsSync(join(box.home, "Downloads")), true)
    assert.match(result.message, /^已导出 2 个账号到 /)
  } finally {
    box.cleanup()
  }
})
