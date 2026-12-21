import assert from "node:assert/strict"
import test from "node:test"

import { MODELS } from "../src/context.mjs"
import { accountEntitlementsOf, isKnownUnavailableModel, liveOverridesOf, rowIsAvailable } from "../src/catalog.mjs"
import { configHook, contextTagOf, magpieContextOf, modelTagOf, modelsHook } from "../src/hooks.mjs"

const FELL_BACK = Symbol.for("magpie.fellBack")
const FELL_BACK_WHY = Symbol.for("magpie.fellBackWhy")

const WH_CONFIG = {
  text: { "1K": { "1_1": { width: 1024, height: 1024 } } },
  image: { "1K": { "1_1": { width: 1024, height: 1024 } } },
}

const IMAGE_NAMES = {
  wanxiang: "万相2.7-image (I2I)",
  happyWan: "HappyWan",
  kling: "可灵3.0",
}

function byId(id) {
  const model = MODELS.find((item) => item.id === id)
  assert.ok(model, `MODELS 包含 ${id}`)
  return model
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } })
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

function authOf(tag) {
  return { access: `cookie-${tag}`, metadata: { cookie: `cookie-${tag}`, csrf: `csrf-${tag}` } }
}

function liveHandler({ textRows = [], textStatus = 200, mediaData = {}, mediaStatus = 200, userData = { effectiveMemberName: "个人版" }, onRequest } = {}) {
  return async (url, init) => {
    const text = String(url)
    if (onRequest) onRequest(text, init)
    if (text.includes("/api/agent/v1/models")) {
      if (textStatus !== 200) return jsonResponse({ success: false, message: "text failed" }, textStatus)
      return jsonResponse({ success: true, data: textRows })
    }
    if (text.includes("/listIntegrateModel/new")) {
      if (mediaStatus !== 200) return jsonResponse({ success: false, message: "media failed" }, mediaStatus)
      return jsonResponse({ success: true, data: mediaData })
    }
    if (text.includes("/api/user/getUser")) {
      return jsonResponse({ success: true, data: userData })
    }
    return jsonResponse({ success: false, message: `unexpected ${text}` }, 404)
  }
}

test("上下文与 tag：>=1M 统一写 1,000,000 且不带上下文 tag；<1M 保留真实值并写 K tag", async () => {
  const entries = await modelsHook()()
  const keys = Object.keys(entries)
  assert.equal(keys.length, 49)
  assert.equal(entries[FELL_BACK], undefined)

  const textModels = MODELS.filter((model) => model.kind === "text" && !isKnownUnavailableModel(model))
  const capped = []
  const tagged = []
  for (const model of textModels) {
    const entry = entries[model.id]
    assert.ok(entry, `模型表包含 ${model.id}`)
    if (model.context >= 1_000_000) {
      assert.equal(entry.limit.context, 1_000_000, `${model.id} 封顶 1M`)
      assert.equal(entry.tag, undefined, `${model.id} 1M 不写 tag`)
      capped.push(model.id)
    } else {
      assert.equal(entry.limit.context, model.context, `${model.id} 保留真实上下文`)
      const expectedTag = `${Math.round(model.context / 1000)}K`
      assert.equal(entry.tag, expectedTag, `${model.id} 写 K tag`)
      assert.ok(entry.tag.length <= 16, `${model.id} tag ≤16 字`)
      tagged.push([model.id, entry.tag])
    }
  }
  assert.equal(capped.length, 16)
  assert.deepEqual(tagged.sort(), [
    ["claude_sonnet4_5", "200K"],
    ["gemini-3-pro-preview", "256K"],
    ["kimi-k2.6", "256K"],
    ["kimi-k2.7-code", "262K"],
    ["qwen3.6-plus", "262K"],
    ["qwen3.8-flash", "991K"],
    ["qwen3.8-max", "991K"],
    ["qwen4-max", "991K"],
  ])

  for (const id of ["gemini-3.5-flash", "deepseek-v4-flash-0731", "gpt-5.5-0424-global", "gpt-6.1-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.6-sol"]) {
    assert.equal(entries[id].limit.context, 1_000_000, `${id} 由 >1M 封顶`)
    assert.equal(entries[id].tag, undefined, `${id} 封顶后不带 tag`)
  }
  assert.equal(byId("gemini-3.5-flash").context, 1048576, "原始目录真值不改")
  assert.equal(byId("deepseek-v4-flash-0731").context, 1050000, "原始目录真值不改")
  assert.equal(entries["自由灵感模版 (I2I)-image"], undefined, "已知不可用模型不列")
  assert.equal(entries["deepseek-v4.1-flash-1017"], undefined, "上游已下线的 deepseek-v4.1-flash-1017 不列")

  assert.equal(magpieContextOf(1_048_576), 1_000_000)
  assert.equal(magpieContextOf(990_998), 990_998)
  assert.equal(contextTagOf(990_998), "991K")
  assert.equal(contextTagOf(1_000_000), "")
  assert.equal(modelTagOf(262_144, ""), "262K")
  assert.equal(modelTagOf(262_144, "beta"), "262K·beta", "合并优先紧凑形式")
  assert.equal(modelTagOf(262_144, "262K · beta"), "262K·beta", "已有同值 tag 归一为紧凑形式")
  assert.equal(modelTagOf(1_048_576, ""), "", "1M 无原 tag 时不写 tag")
  assert.equal(modelTagOf(1_048_576, "beta"), "beta", "1M 保留已有非上下文 tag")
  assert.equal(modelTagOf(1_048_576, "1M·beta"), "beta", "1M 剥离旧 1M 上下文片段后保留 beta")
  assert.equal(modelTagOf(1_048_576, "1M+beta"), "beta", "1M 剥离旧 1M+ 片段")
  assert.equal(modelTagOf(1_048_576, "1M+256K·beta"), "beta", "1M 循环剥离多个旧上下文片段")
  assert.equal(modelTagOf(1_048_576, "1M"), "", "1M 纯上下文片段被清空")
  assert.equal(modelTagOf(1_048_576, "1M+256K"), "", "1M 多个纯上下文片段被清空")
  assert.equal(modelTagOf(262_144, "256K·beta"), "262K·beta", "旧 K 值被新 K 值替换，不残留")
  assert.equal(modelTagOf(262_144, "上下文·229K"), "262K", "旧 上下文·229K 片段被剥离")
  assert.equal(modelTagOf(262_144, "上下文·229K·beta"), "262K·beta", "旧 上下文·229K· 片段被剥离后保留 beta")
  assert.equal(modelTagOf(262_144, "256K·262K·beta"), "262K·beta", "重复旧上下文 token 不重复残留")
  assert.equal(modelTagOf(262_144, "1M+256K·beta·200K"), "262K·beta", "首尾与中间旧上下文 token 全部循环剥离")
  const clipped = modelTagOf(262_144, "a-very-long-existing-tag-name")
  assert.ok(clipped.length <= 16, `合并 tag 裁剪到 16 字：${clipped}`)
  assert.ok(clipped.startsWith("262K·"), `合并 tag 保留 K 值与紧凑分隔：${clipped}`)
  assert.ok(clipped.endsWith("…"), `截断带省略号：${clipped}`)
  const emoji = modelTagOf(262_144, "🎨🎨🎨🎨🎨🎨🎨🎨🎨🎨")
  assert.ok(emoji.length <= 16, `代理对 tag 长度 ≤16：${emoji.length}`)
  assert.equal(emoji.isWellFormed(), true, `代理对截断不留下半代理：${emoji}`)
  assert.equal(/[\uD800-\uDFFF]/.test(emoji.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "")), false, "无孤立代理项")
})

test("configHook 用新目录刷新旧配置的 limit/tag，旧 limit 与旧上下文 tag 不覆盖新值，保留非上下文 tag 与用户自定义条目", async () => {
  const cfg = {
    provider: {
      ddesign: {
        models: {
          "gemini-3.5-flash": { id: "gemini-3.5-flash", name: "old-name", limit: { context: 1048576, output: 65536 }, tag: "old-tag", disabled: true },
          "deepseek-v4-flash-0731": { id: "deepseek-v4-flash-0731", limit: { context: 1050000, output: 384000 }, tag: "1M·beta" },
          "moonshot/kimi-k2.7-code": { id: "moonshot/kimi-k2.7-code", limit: { context: 262144, output: 46384 }, tag: "beta" },
          "自由灵感模版 (I2I)-image": { id: "自由灵感模版 (I2I)-image" },
          "my-custom-model": { id: "my-custom-model", name: "My Custom", limit: { context: 32000, output: 4096 }, tag: "custom" },
        },
      },
    },
  }
  await configHook()(cfg)
  const models = cfg.provider.ddesign.models
  assert.equal(Object.keys(models).length, 50, "49 个静态可用条目 + 1 个用户自定义条目")
  assert.equal(models["gemini-3.5-flash"].limit.context, 1_000_000)
  assert.equal(models["gemini-3.5-flash"].tag, "old-tag", "1M 保留非上下文旧 tag")
  assert.equal(models["gemini-3.5-flash"].name, "gemini-3.5-flash")
  assert.equal(models["gemini-3.5-flash"].disabled, true, "既有宿主字段保留")
  assert.equal(models["deepseek-v4-flash-0731"].limit.context, 1_000_000)
  assert.equal(models["deepseek-v4-flash-0731"].tag, "beta", "1M 剥离旧上下文片段后保留原 tag")
  assert.equal(models["moonshot/kimi-k2.7-code"], undefined, "旧公开 id 键不复活")
  assert.equal(models["kimi-k2.7-code"].limit.context, 262144)
  assert.equal(models["kimi-k2.7-code"].tag, "262K·beta")
  assert.equal(models["自由灵感模版 (I2I)-image"], undefined, "已确认下架的静态模型仍剔除")
  assert.deepEqual(models["my-custom-model"], { id: "my-custom-model", name: "My Custom", limit: { context: 32000, output: 4096 }, tag: "custom" }, "用户自定义条目原样保留")
})

test("provider.models 按账号目录过滤，回填上游真实 limit/cost/rate，并缓存账号目录", async () => {
  const qwen = byId("qwen3.8-flash")
  const kimi = byId("kimi-k2.7-code")
  const wanxiang = byId(IMAGE_NAMES.wanxiang)
  const happyWan = byId(IMAGE_NAMES.happyWan)
  const kling = byId(IMAGE_NAMES.kling)
  const requests = []
  const handler = liveHandler({
    onRequest: (text, init) => requests.push({ text, headers: init?.headers ?? {} }),
    textRows: [
      { value: "qwen3.8-flash", name: "Qwen3.8 Flash", maxContextLength: 1048576, maxOutputLength: 32768, costInput: 0.2, costOutput: 0.5, usageMultiplier: 2 },
      { value: "kimi-k2.7-code", name: "Kimi K2.7 Code", maxContextLength: 262144, maxOutputLength: 32000, tag: "beta" },
      { value: "claude-sonnet-5", visible: false },
      { value: "qwen3.8-max", show: 0 },
      { value: "gemini-3-pro-preview", vipOnly: true },
      { value: "glm-5.2", enable: false },
      { value: "qwen3.7-plus", visible: "FALSE" },
      { value: "qwen3.7-max", status: "DELETED" },
      { value: "brand-new-model", maxContextLength: 128000 },
    ],
    mediaData: {
      image: [
        { publicId: wanxiang.apiId, name: wanxiang.name, modelConstraints: [{ imageGenConstraint: { extra: { whConfig: WH_CONFIG } } }] },
        { publicId: "zi_you_ling_gan", name: "自由灵感模版 (I2I)" },
      ],
      v2v: [{ publicId: happyWan.apiId, name: happyWan.name }],
      i2v: [{ publicId: kling.apiId, name: kling.name }],
    },
    userData: { effectiveMemberName: "个人版", teamName: "设计团队", currentLoginTeam: { teamName: "设计团队" } },
  })
  const hook = modelsHook()
  const auth = authOf("live-1")
  const entries = await withFetch(handler, () => hook(undefined, { auth }))

  assert.deepEqual(Object.keys(entries).sort(), [IMAGE_NAMES.wanxiang, IMAGE_NAMES.happyWan, IMAGE_NAMES.kling, "kimi-k2.7-code", "qwen3.8-flash"].sort())
  assert.equal(entries[FELL_BACK], undefined)

  assert.equal(entries[qwen.id].limit.context, 1_000_000, "上游 1048576 也封顶 1M")
  assert.equal(entries[qwen.id].limit.output, 32768, "上游 maxOutputLength 覆盖静态值")
  assert.deepEqual(entries[qwen.id].cost, { input: 0.2, output: 0.5 }, "上游 costInput/costOutput 覆盖静态值")
  assert.equal(entries[qwen.id].rate, 2, "上游 usageMultiplier 写 rate")
  assert.equal(entries[qwen.id].tag, undefined)

  assert.equal(entries[kimi.id].limit.context, 262144)
  assert.equal(entries[kimi.id].limit.output, 32000)
  assert.equal(entries[kimi.id].tag, "262K·beta", "已有 tag 合并且不超过 16 字")
  assert.equal(entries["claude-sonnet-5"], undefined, "visible:false 不列")
  assert.equal(entries["qwen3.8-max"], undefined, "show:0 不列")
  assert.equal(entries["gemini-3-pro-preview"], undefined, "vipOnly 且账号非付费不列")
  assert.equal(entries["glm-5.2"], undefined, "enable:false 不列")
  assert.equal(entries["qwen3.7-plus"], undefined, "visible:\"FALSE\"（大写）不列")
  assert.equal(entries["qwen3.7-max"], undefined, "status:\"DELETED\"（大写）不列")
  assert.equal(entries["gpt-6.1-sol"], undefined, "账号目录未返回不列")
  assert.equal(entries["自由灵感模版 (I2I)-image"], undefined, "无图片约束不列")

  const textRequest = requests.find((item) => item.text.includes("/api/agent/v1/models"))
  assert.ok(textRequest, "请求了账号文本模型目录")
  assert.equal(textRequest.headers.cookie, "cookie-live-1")
  assert.equal(textRequest.headers["x-csrf-token"], "csrf-live-1")
  assert.ok(requests.some((item) => item.text.includes("/listIntegrateModel/new")), "请求了账号媒体目录")

  const requestCount = requests.length
  const cached = await withFetch(handler, () => hook(undefined, { auth }))
  assert.equal(requests.length, requestCount, "TTL 内走缓存，不重复请求上游")
  assert.deepEqual(Object.keys(cached).sort(), Object.keys(entries).sort())
})

test("provider.models 目录失败/空/无匹配时回退静态目录并标 fellBack，不返回空", async () => {
  const cases = [
    {
      name: "网络失败",
      handler: async () => { throw new Error("network down") },
      whyPattern: /读取失败/,
    },
    {
      name: "上游 500",
      handler: liveHandler({ textStatus: 500, mediaStatus: 500 }),
      whyPattern: /读取失败/,
    },
    {
      name: "目录为空",
      handler: liveHandler({ textRows: [], mediaData: {} }),
      whyPattern: /为空/,
    },
    {
      name: "目录无匹配",
      handler: liveHandler({
        textRows: [{ value: "brand-new-model" }],
        mediaData: { image: [{ publicId: "unknown-public-id", modelConstraints: [{ imageGenConstraint: { extra: { whConfig: WH_CONFIG } } }] }] },
      }),
      whyPattern: /无匹配/,
    },
  ]
  let index = 0
  for (const item of cases) {
    index += 1
    const hook = modelsHook()
    const entries = await withFetch(item.handler, () => hook(undefined, { auth: authOf(`fallback-${index}`) }))
    const keys = Object.keys(entries)
    assert.equal(keys.length, 49, `${item.name}：回退静态目录且不返回空`)
    assert.equal(entries[FELL_BACK], true, `${item.name}：标 fellBack`)
    assert.match(String(entries[FELL_BACK_WHY] ?? ""), item.whyPattern, `${item.name}：带原因`)
    assert.equal(entries["自由灵感模版 (I2I)-image"], undefined, `${item.name}：已知不可用项仍不列`)
  }
})

test("provider.models abort：挂起的媒体目录请求收到 signal 立即中止并回退，不等 30 秒超时", async () => {
  const controller = new AbortController()
  let markStarted
  const started = new Promise((resolve) => { markStarted = resolve })
  let mediaAborted = false
  const handler = async (url, init) => {
    const text = String(url)
    if (text.includes("/api/agent/v1/models")) return jsonResponse({ success: true, data: [] })
    if (text.includes("/api/user/getUser")) return jsonResponse({ success: true, data: { effectiveMemberName: "个人版" } })
    if (text.includes("/listIntegrateModel/new")) {
      markStarted()
      return await new Promise((resolve, reject) => {
        const signal = init?.signal
        const timer = setTimeout(() => {
          reject(new Error("媒体请求没有被 abort 中断，一直挂起"))
        }, 2000)
        const onAbort = () => {
          mediaAborted = true
          clearTimeout(timer)
          reject(signal?.reason ?? new Error("aborted"))
        }
        if (signal?.aborted) onAbort()
        else signal?.addEventListener("abort", onAbort, { once: true })
      })
    }
    return jsonResponse({ success: false, message: `unexpected ${text}` }, 404)
  }

  const hook = modelsHook()
  const startedAt = Date.now()
  const pending = withFetch(handler, () => hook(undefined, { auth: authOf("abort-media"), signal: controller.signal }))
  await Promise.race([
    started,
    new Promise((_, reject) => setTimeout(() => reject(new Error("媒体目录请求未发起")), 1500)),
  ])
  controller.abort()
  const entries = await pending
  const elapsed = Date.now() - startedAt
  assert.equal(mediaAborted, true, "媒体 fetch 收到的 signal 被 abort")
  assert.ok(elapsed < 1000, `abort 后应立即回退，实际 ${elapsed}ms`)
  assert.equal(entries[FELL_BACK], true, "abort 后回退静态目录并标 fellBack")
  assert.equal(Object.keys(entries).length, 49)
  assert.match(String(entries[FELL_BACK_WHY] ?? ""), /读取失败/)
})

test("accountEntitlementsOf：显式布尔/VIP 等级/effectiveMemberName 优先，泛化 teamName 不算付费", () => {
  assert.equal(accountEntitlementsOf({}).paid, false)
  assert.equal(accountEntitlementsOf({ effectiveMemberName: "个人版", teamName: "设计团队", currentLoginTeam: { teamName: "设计团队" } }).paid, false, "个人版 + 设计团队不算付费")
  assert.equal(accountEntitlementsOf({ teamName: "设计团队" }).paid, false, "泛化 teamName 不算付费")
  assert.equal(accountEntitlementsOf({ currentLoginTeam: { teamName: "设计团队" } }).paid, false)
  assert.equal(accountEntitlementsOf({ effectiveMemberName: "专业版", teamName: "设计团队" }).paid, true, "effectiveMemberName 专业版算付费")
  assert.equal(accountEntitlementsOf({ effectiveMemberName: "个人版", teamName: "VIP团队" }).paid, false, "有 effectiveMemberName 时不用 teamName")
  assert.equal(accountEntitlementsOf({ isVip: "TRUE" }).paid, true, "布尔字符串大小写兼容")
  assert.equal(accountEntitlementsOf({ vipLevel: 2 }).paid, true, "VIP 等级 > 0 算付费")
  assert.equal(accountEntitlementsOf({ vipLevel: 0, effectiveMemberName: "个人版" }).paid, false)
  assert.equal(accountEntitlementsOf({ effectiveMemberName: "个人版", vipLevel: 1 }).paid, true, "VIP 等级优先于个人版名称")
})

test("rowIsAvailable：兼容 enable:false、visible:\"FALSE\"、status:\"DELETED\" 等大小写/字段变体，并检查 presentation 嵌套字段", () => {
  assert.equal(rowIsAvailable(null), false)
  assert.equal(rowIsAvailable({ id: "x", enable: false }), false)
  assert.equal(rowIsAvailable({ id: "x", visible: "FALSE" }), false)
  assert.equal(rowIsAvailable({ id: "x", visible: " false " }), false)
  assert.equal(rowIsAvailable({ id: "x", status: "DELETED" }), false)
  assert.equal(rowIsAvailable({ id: "x", status: "deleted" }), false)
  assert.equal(rowIsAvailable({ id: "x", status: "已下架" }), false)
  assert.equal(rowIsAvailable({ id: "x", status: " 已下架 " }), false)
  assert.equal(rowIsAvailable({ id: "x", enabled: "FALSE" }), false)
  assert.equal(rowIsAvailable({ id: "x", hidden: "TRUE" }), false)
  assert.equal(rowIsAvailable({ id: "x", deleted: "true" }), false)
  assert.equal(rowIsAvailable({ id: "x", presentation: { visible: "FALSE" } }), false)
  assert.equal(rowIsAvailable({ id: "x", presentation: { status: "DELETED" } }), false)
  assert.equal(rowIsAvailable({ id: "x", presentation: { status: "已下架" } }), false)
  assert.equal(rowIsAvailable({ id: "x", presentation: { state: "disabled" } }), false)
  assert.equal(rowIsAvailable({ id: "x", presentation: { permission: "DENIED" } }), false)
  assert.equal(rowIsAvailable({ id: "x", presentation: { access: "restricted" } }), false)
  assert.equal(rowIsAvailable({ id: "x", presentation: { access: false } }), false)
  assert.equal(rowIsAvailable({ id: "x", presentation: { accessStatus: "unavailable" } }), false)
  assert.equal(rowIsAvailable({ id: "x", presentation: { accessStatus: "已下架" } }), false)
  assert.equal(rowIsAvailable({ id: "x", status: "VALID", presentation: { status: "VALID" } }), true)
  assert.equal(rowIsAvailable({ id: "x", visible: "TRUE", status: "ACTIVE" }), true)
  assert.equal(rowIsAvailable({ id: "x", vipOnly: "TRUE" }), false, "付费字段大小写兼容且默认非付费")
  assert.equal(rowIsAvailable({ id: "x", vipOnly: "TRUE" }, { paid: true }), true)
})

test("liveOverridesOf：rate 只认真实 usageMultiplier，不接受 rate/coefficient/multiplier 猜测", () => {
  const guessed = liveOverridesOf({ rate: 2, coefficient: 3, multiplier: 4 })
  assert.equal(guessed.rate, undefined, "rate/coefficient/multiplier 不当作 rate")
  assert.equal(liveOverridesOf({ usageMultiplier: 2 }).rate, 2)
  assert.equal(liveOverridesOf({ presentation: { usageMultiplier: 1.5 } }).rate, 1.5)
  assert.equal(liveOverridesOf({ usageMultiplier: 0 }).rate, undefined, "非正数不写")
})
