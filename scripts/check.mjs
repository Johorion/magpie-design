import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const ROOT = resolve(process.argv[2] ?? ".")
const failures = []
const checks = []

function expect(condition, label, reason) {
  checks.push({ label, ok: Boolean(condition) })
  if (!condition) failures.push(`${label} ｜ ${reason}`)
}

const pkgPath = join(ROOT, "package.json")
expect(existsSync(pkgPath), "package.json 存在", "插件必须是 npm 包")
const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")) : {}
const magpie = pkg.magpie ?? {}
const providers = magpie.providers ?? {}
const providerIds = Object.keys(providers)

expect(pkg.type === "module", "type 是 module", "magpie 用 import() 加载")
expect(/^\d+\.\d+\.\d+/.test(pkg.version ?? ""), "version 是语义化版本", "否则更新检测失效")
expect(Boolean(magpie.name), "magpie.name 存在", "已安装列表要显示")
expect(/[\u3400-\u9fff]/.test(magpie.name ?? "") && /[A-Za-z]/.test(magpie.name ?? ""), "magpie.name 是中文 + English", "只写一种语言，另一种语言搜不到")
expect(String(magpie.icon ?? "").startsWith("data:image/") || String(magpie.icon ?? "").startsWith("https://"), "magpie.icon 是 data URI 或 https", "其它形式会被丢弃")
expect(String(magpie.icon ?? "").length <= 1_572_864, "magpie.icon ≤ 1MB", "超限会被丢弃")
expect(magpie.carries === undefined, "无已作废的 magpie.carries", "宿主不读这个字段")
if (magpie.maxConcurrency !== undefined) {
  expect(Number.isInteger(magpie.maxConcurrency) && magpie.maxConcurrency >= 1 && magpie.maxConcurrency <= 1000, "magpie.maxConcurrency 是 1–1000 整数", "超出范围会被忽略")
}

expect(providerIds.length > 0, "有 magpie.providers", "渠道元数据唯一来源")
for (const id of providerIds) {
  const provider = providers[id]
  expect(provider.id === id, `providers.${id}.id 与键一致`, "id 要同时用于账号库与路由")
  const missing = ["name", "website", "icon", "subscription", "systemPrompt"].filter((field) => !provider[field])
  expect(missing.length === 0, `providers.${id} 字段齐全`, `缺少 ${missing.join("、")}`)
  expect(String(provider.icon ?? "").startsWith("data:image/") || String(provider.icon ?? "").startsWith("https://"), `providers.${id}.icon 是 data URI 或 https`, "其它形式会被丢弃")
  expect(typeof provider.systemPrompt?.source === "string" && provider.systemPrompt.source.length > 0, `providers.${id}.systemPrompt.source 存在`, "首行必须写明来源或标注未核实")
}

const entry = pkg.main ?? pkg.exports?.["."]?.import ?? pkg.exports?.["."] ?? "index.mjs"
const entryPath = join(ROOT, String(entry))
expect(existsSync(entryPath), `入口存在：${entry}`, "加载不到插件")

let pluginFns = []
if (existsSync(entryPath)) {
  try {
    const loaded = await import(pathToFileURL(entryPath).href)
    pluginFns = Object.entries(loaded).filter(([, value]) => typeof value === "function" && /Plugin$/.test(value.name ?? ""))
    expect(pluginFns.length > 0, "至少导出一个 XxxPlugin 函数", "没有插件函数等于不加载")
  } catch (error) {
    expect(false, "入口能被 import", String(error?.message ?? error))
  }
}

for (const [name, factory] of pluginFns) {
  try {
    const hooks = await factory({ client: {} })
    const shape = ["config", "auth", "provider", "chat.headers"].filter((key) => hooks?.[key] !== undefined)
    expect(shape.length > 0, `${name} 返回钩子`, "一个都没有就不是插件")
    if (hooks?.auth) {
      expect(typeof hooks.auth.provider === "string" && hooks.auth.provider.length > 0, `${name}.auth.provider 存在`, "账号库要按 provider 存")
      expect(providers[hooks.auth.provider] !== undefined, `${name}.auth.provider 在清单里`, "清单与代码不一致")
      const labels = (hooks.auth.methods ?? []).map((method) => method.label)
      expect(labels.length > 0, `${name} 至少一个登录方式`, "没有登录入口")
      expect(labels.every((label) => !/夸克|quark|chrome|edge/i.test(label)), `${name} 登录 label 不含浏览器名`, "label 要中性")
    }
  } catch (error) {
    expect(false, `${name} 能在空参数上加载`, String(error?.message ?? error))
  }
}

const sources = []
const walk = (dir) => {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", "native", "tests"].includes(item.name)) continue
    const full = join(dir, item.name)
    if (item.isDirectory()) walk(full)
    else if (/\.(mjs|js|cjs)$/.test(item.name) && !item.name.startsWith("check")) sources.push(full)
  }
}
walk(ROOT)

for (const file of sources) {
  const text = readFileSync(file, "utf8")
  expect(!/C:\\\\Users\\\\[A-Za-z0-9._-]+\\\\/.test(text), `${file.split(/[\\/]/).slice(-1)[0]} 无硬编码本机用户路径`, "换机器会失败")
  expect(!/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./.test(text), `${file.split(/[\\/]/).slice(-1)[0]} 无硬编码 JWT`, "看起来像真的 token")
  for (const provider of Object.values(providers)) {
    const display = provider.name
    if (display && display.length >= 3) {
      expect(!text.includes(display), `${file.split(/[\\/]/).slice(-1)[0]} 不写死渠道名「${display}」`, "渠道名只能在清单")
    }
  }
}

// --- round-3 (2026-12-17): engineering scripts, new modules, syntax, docs ---

for (const scriptName of ["test", "check", "doctor"]) {
  expect(
    typeof pkg.scripts?.[scriptName] === "string" && pkg.scripts[scriptName].length > 0,
    `package.json 有 ${scriptName} 脚本`,
    "工程脚本缺失",
  )
}
for (const requiredEntry of ["NOTICE.md", "docs", "scripts", "src"]) {
  expect((pkg.files ?? []).includes(requiredEntry), `package.json.files 包含 ${requiredEntry}`, "发布清单缺项")
}

const requiredSources = [
  "src/redact.mjs",
  "src/sse.mjs",
  "src/echo-model.mjs",
  "src/http.mjs",
  "src/gate.mjs",
  "src/catalog.mjs",
  "scripts/doctor.mjs",
  "scripts/probe-live.mjs",
  "NOTICE.md",
  "docs/protocol.md",
  "docs/parity.md",
]
for (const relative of requiredSources) {
  expect(existsSync(join(ROOT, relative)), `存在 ${relative}`, "本轮新增文件缺失")
}

const testDirFiles = existsSync(join(ROOT, "tests"))
  ? readdirSync(join(ROOT, "tests")).filter((name) => name.endsWith(".mjs")).map((name) => join(ROOT, "tests", name))
  : []
const syntaxFiles = [...new Set([join(ROOT, "index.mjs"), ...sources, join(ROOT, "scripts", "check.mjs"), ...testDirFiles])].filter((file) => existsSync(file))
const syntaxFailures = syntaxFiles.filter((file) => spawnSync(process.execPath, ["--check", file], { encoding: "utf8" }).status !== 0)
expect(
  syntaxFailures.length === 0,
  `${syntaxFiles.length} 个 mjs 文件 node --check 通过`,
  `语法失败：${syntaxFailures.map((file) => file.split(/[\\/]/).slice(-1)[0]).join("、")}`,
)

let contextModule = null
try {
  contextModule = await import(pathToFileURL(join(ROOT, "src", "context.mjs")).href)
  const kindCounts = contextModule.MODELS.reduce((counts, model) => {
    counts[model.kind] = (counts[model.kind] ?? 0) + 1
    return counts
  }, {})
  expect(
    contextModule.MODELS.length === 51 && kindCounts.text === 25 && kindCounts.image === 7 && kindCounts.video === 19,
    `目录 51 模型（文本 ${kindCounts.text} / 图片 ${kindCounts.image} / 视频 ${kindCounts.video}）`,
    "模型数量与 README / doctor 不一致",
  )
} catch (error) {
  expect(false, "context.mjs 可导入", String(error?.message ?? error))
}

const textModelIds = [
  ["kimi-k2.7-code", "Kimi K2.7 Code", "moonshot/kimi-k2.7-code"],
  ["minimax-m3", "MiniMax-M3", "MiniMax/MiniMax-M3"],
  ["claude-sonnet-5-bedrock", "Claude Sonnet 5 (Bedrock)", "bedrock/claude-sonnet-5"],
  ["claude-sonnet-5-vertex", "Claude Sonnet 5 (Vertex)", "vertex/claude-sonnet-5"],
  ["deepseek-v4-flash-0731", "DeepSeek V4 Flash 0731", "deepseek-v4-flash-0731"],
  ["gemini-3-pro-preview", "Gemini 3 Pro Preview", "gemini-3-pro-preview"],
]
const legacyPublicIds = ["moonshot/kimi-k2.7-code", "MiniMax/MiniMax-M3", "bedrock/claude-sonnet-5", "vertex/claude-sonnet-5"]
if (contextModule) {
  const idKey = (value) => String(value ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
  const byId = Object.fromEntries(contextModule.MODELS.map((model) => [model.id, model]))
  const badNames = contextModule.MODELS.filter((model) => !idKey(model.name).includes(idKey(model.id)))
  expect(badNames.length === 0, "全部模型（含图片）显示名包含模型 id 字母数字（前端 rawId 规则）", `不满足：${badNames.map((model) => model.id).join("、")}`)
  const rawLeaks = contextModule.MODELS.filter((model) => {
    const apiKey = idKey(model.apiId)
    return apiKey && apiKey !== idKey(model.id) && idKey(model.name).includes(apiKey)
  })
  expect(rawLeaks.length === 0, "模型显示名不包含上游 raw apiId（前端 rawId 规则）", `露出 raw apiId：${rawLeaks.map((model) => model.id).join("、")}`)
  const allNames = contextModule.MODELS.map((model) => model.name || model.id)
  expect(new Set(allNames).size === allNames.length, "51 模型显示名互不重复（前端 tell 规则）", "重名会在前端露出原始 id 小字")
  const mismatched = textModelIds.filter(([id, name, apiId]) => byId[id]?.name !== name || byId[id]?.apiId !== apiId)
  expect(mismatched.length === 0, "6 个清理模型公开 id/显示名/apiId 对齐映射", `不一致：${mismatched.map(([id]) => id).join("、")}`)
  const legacyListed = legacyPublicIds.filter((id) => byId[id] !== undefined)
  expect(legacyListed.length === 0, "旧公开 id 不列在模型表里", `仍在表中：${legacyListed.join("、")}`)
  try {
    const catalogModule = await import(pathToFileURL(join(ROOT, "src", "catalog.mjs")).href)
    const newOk = textModelIds.every(([id, , apiId]) => catalogModule.apiIdOf(id) === apiId)
    expect(newOk, "新公开 id 经 apiIdOf 映射到上游 apiId", "apiIdOf 未覆盖新公开 id")
    const aliasOk = legacyPublicIds.every((id) => catalogModule.apiIdOf(id) === id)
    expect(aliasOk, "旧公开 id 仍可作请求别名映射到上游 apiId", "旧 id 请求无法映射")
    const echoOk = catalogModule.equivalentEchoModelSet("claude-sonnet-5-bedrock").has("bedrock/claude-sonnet-5")
    expect(echoOk, "等价回声集合包含旧 public id 别名", "回声修正缺别名")
  } catch (error) {
    expect(false, "catalog.mjs 可导入", String(error?.message ?? error))
  }
  try {
    const hooksModule = await import(pathToFileURL(join(ROOT, "src", "hooks.mjs")).href)
    const entries = await hooksModule.modelsHook()()
    const entryList = Object.entries(entries)
    const textEntries = entryList.filter(([, entry]) => entry.capabilities?.output?.text)
    const imageEntries = entryList.filter(([, entry]) => entry.capabilities?.output?.image)
    const videoEntries = entryList.filter(([, entry]) => entry.capabilities?.output?.video)
    expect(
  entryList.length === 49 && textEntries.length === 24 && imageEntries.length === 6 && videoEntries.length === 19,
  `provider.models 列出 49 个可用模型（文本 ${textEntries.length} / 图片 ${imageEntries.length} / 视频 ${videoEntries.length}）`,
  "24 文本 + 6 图片 + 19 视频（已知不可用项已剔除）",
    )
    expect(entries["自由灵感模版 (I2I)-image"] === undefined, "已知不可用的自由灵感模版不列在模型表", "上游 400 模型约束不存在")
    const cappedOk = textEntries.every(([, entry]) => entry.limit.context < 1_000_000 || entry.limit.context === 1_000_000)
    expect(cappedOk, ">=1M 上下文统一写成 1,000,000", "前端 ctxShort 只有整 1M 才显示 1M")
    const tagOk = textEntries.every(([, entry]) => {
      const context = entry.limit?.context ?? 0
      if (context >= 1_000_000) return entry.tag === undefined
      return entry.tag === `${Math.round(context / 1000)}K`
    })
    expect(tagOk, "<1M 模型写 Math.round(context/1000)+K tag，1M 不写 tag", "前端只给 >=1M 画上下文徽章")
    expect(entryList.every(([, entry]) => entry.tag === undefined || String(entry.tag).length <= 16), "模型 tag ≤16 字", "宿主 tag 长度上限")
    const cappedCount = textEntries.filter(([, entry]) => contextModule.MODELS.find((model) => model.id === entry.id)?.context > 1_000_000 && entry.limit.context === 1_000_000).length
    expect(cappedCount === 7, "7 个真实上下文 >1M 的文本模型封顶为 1,000,000", `实际 ${cappedCount}`)
    const taggedCount = textEntries.filter(([, entry]) => typeof entry.tag === "string" && entry.tag.length > 0).length
    expect(taggedCount === 8, "8 个 <1M 文本模型带 K tag", `实际 ${taggedCount}`)

    const cfg = {
      provider: {
        ddesign: {
          models: {
            "deepseek-v4-flash-0731": { limit: { context: 1050000, output: 384000 } },
            "gemini-3-pro-preview": { limit: { context: 256000, output: 65536 }, tag: "stale-tag" },
          },
        },
      },
    }
    await hooksModule.configHook()(cfg)
    const configured = cfg.provider.ddesign.models
    expect(configured["deepseek-v4-flash-0731"].limit.context === 1000000, "config 刷新旧配置的 1M 封顶", "旧 1050000 不得压过新值")
    expect(
      configured["gemini-3-pro-preview"].tag.startsWith("256K") && configured["gemini-3-pro-preview"].tag.length <= 16,
      "config 刷新旧配置的 K tag 并合并原 tag",
      `实际 ${configured["gemini-3-pro-preview"].tag}`,
    )

    const hooksText = readFileSync(join(ROOT, "src", "hooks.mjs"), "utf8")
    expect(hooksText.includes("/models") && hooksText.includes("magpie.fellBack"), "hooks.mjs 接入账号模型目录与回退标记", "账号可用模型过滤")
  } catch (error) {
    expect(false, "hooks.mjs 可导入", String(error?.message ?? error))
  }
}

const readmeText = readFileSync(join(ROOT, "README.md"), "utf8")
expect(readmeText.includes("51") && readmeText.includes("magpie-design"), "README 写明上游快照 51 模型与包名", "README 未同步")
  expect(readmeText.includes("49 个可用模型") && readmeText.includes("1,000,000") && readmeText.includes("991K"), "README 写明 49 可用模型、1M 封顶与 K tag", "README 未同步上下文/tag")
expect(textModelIds.every(([id, name]) => readmeText.includes("`" + id + "`") && readmeText.includes(name)), "README 模型表同步 6 个清理模型", "README 未同步公开 id 或显示名")
expect(existsSync(join(ROOT, "NOTICE.md")) && readFileSync(join(ROOT, "NOTICE.md"), "utf8").includes("NOTICE"), "NOTICE.md 存在且含标题", "NOTICE")
const probeText = readFileSync(join(ROOT, "scripts", "probe-live.mjs"), "utf8")
expect(probeText.includes("--confirm") && probeText.includes("3426"), "probe-live 默认不发请求并指向 3426", "探测脚本约束缺失")
const doctorText = readFileSync(join(ROOT, "scripts", "doctor.mjs"), "utf8")
expect(!/fetch\s*\(/.test(doctorText) && !doctorText.includes("node:http") && !doctorText.includes("node:https"), "doctor 不联网", "doctor 只做本地自检")
expect(readFileSync(join(ROOT, "src", "redact.mjs"), "utf8").includes("redactText"), "redact.mjs 导出 redactText", "脱敏模块")
expect(readFileSync(join(ROOT, "src", "echo-model.mjs"), "utf8").includes("rewriteSseStream"), "echo-model.mjs 导出 rewriteSseStream", "回显修正")
expect(readFileSync(join(ROOT, "src", "hooks.mjs"), "utf8").includes("X-Magpie-Catalog"), "hooks.mjs 标记目录缓存来源", "目录缓存头")

for (const check of checks) console.log(`${check.ok ? "✓" : "✗"} ${check.label}`)
console.log(`\n通过 ${checks.filter((c) => c.ok).length} · 失败 ${failures.length}`)
if (failures.length) {
  console.log("\n失败明细：")
  for (const failure of failures) console.log(`  - ${failure}`)
  process.exit(1)
}
