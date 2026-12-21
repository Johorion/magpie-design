import { AGENT_BASE, MODELS, PROVIDER, PROVIDER_NAME, PROVIDER_WEBSITE, WEB_BASE } from "./context.mjs"
import { credentialHash, readCredential } from "./credential.mjs"
import { browserLogin } from "./browser-login.mjs"
import { createImageTask, createVideoTask, getTaskStatus, listIntegrateModels, waitForTask } from "./media.mjs"
import { balanceTextOf, isPayloadObject, normalizeAmount, payloadSnippet, quotaWindowsOf } from "./quota.mjs"
import {
  MODEL_TAG_MAX,
  ONE_MILLION,
  accountEntitlementsOf,
  apiIdOf,
  catalogModelOf,
  catalogRowsOf,
  createCatalogCache,
  isKnownUnavailableModel,
  liveOverridesOf,
  matchCatalogModel,
  mediaRowsOf,
  publicModelIdOf,
  rowHasImageConstraints,
  rowIsAvailable,
  selectableModels,
  staticMediaModelOf,
} from "./catalog.mjs"
import { rewriteJsonText, rewriteSseStream } from "./echo-model.mjs"
import { sanitizeTools } from "./tool-schema.mjs"
import { createRequestGate } from "./gate.mjs"
import {
  DEFAULT_FIRST_PACKET_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  abortError,
  envNumber,
  fetchWithTimeout,
  guardBodyWithIdle,
  isRetryableFetchError,
  readChunkWithTimeout,
  readTextWithTimeout,
  resumeBodyWithIdle,
  sleep,
} from "./http.mjs"
import {
  FORBIDDEN_KIND,
  UpstreamError,
  classifyForbidden,
  errorFromResponse,
  errorResponseOf,
  forbiddenHint,
  isBusinessFailure,
  businessErrorFromPayload,
  responseHeadersOf,
  signInHeaders,
  usageErrorOf,
} from "./errors.mjs"
import { redactText } from "./redact.mjs"

const POINT_UNIT = "堆豆"
const SDK = "@ai-sdk/openai-compatible"
const RETRYABLE_STATUS = new Set([502, 503, 504])
const VIDEO_RATIOS = [
  ["16_9", 16 / 9],
  ["4_3", 4 / 3],
  ["3_2", 3 / 2],
  ["1_1", 1],
  ["2_3", 2 / 3],
  ["3_4", 3 / 4],
  ["9_16", 9 / 16],
]

const OUTPUTS = {
  text: { text: true, image: false, audio: false, video: false, pdf: false },
  image: { text: false, image: true, audio: false, video: false, pdf: false },
  video: { text: false, image: false, audio: false, video: true, pdf: false },
}

function limitsOf() {
  return {
    firstPacketTimeoutMs: envNumber("DDESIGN_FIRST_PACKET_TIMEOUT_MS", DEFAULT_FIRST_PACKET_TIMEOUT_MS, { min: 1 }),
    streamIdleTimeoutMs: envNumber("DDESIGN_STREAM_IDLE_TIMEOUT_MS", DEFAULT_STREAM_IDLE_TIMEOUT_MS, { min: 1 }),
    requestTimeoutMs: envNumber("DDESIGN_REQUEST_TIMEOUT_MS", DEFAULT_REQUEST_TIMEOUT_MS, { min: 1 }),
    maxRetries: envNumber("DDESIGN_MAX_RETRIES", 1, { min: 0 }),
    retryBackoffMs: envNumber("DDESIGN_RETRY_BACKOFF_MS", 300, { min: 0 }),
  }
}

function headersOf(credential) {
  const headers = { cookie: credential.cookie }
  if (credential.csrf) headers["x-csrf-token"] = credential.csrf
  return headers
}

function modalitiesOf(model) {
  const input = ["text"]
  if (model.vision) input.push("image")
  if (model.video) input.push("video")
  return {
    input,
    output: model.kind === "image" ? ["image"] : model.kind === "video" ? ["video"] : ["text"],
  }
}

function capabilitiesOf(model) {
  return {
    temperature: Boolean(model.temperature),
    reasoning: Boolean(model.reasoning),
    attachment: Boolean(model.vision),
    toolcall: Boolean(model.tools),
    input: { text: true, image: Boolean(model.vision), audio: false, video: Boolean(model.video), pdf: false },
    output: OUTPUTS[model.kind] ?? OUTPUTS.text,
  }
}

export function magpieContextOf(raw) {
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) return 0
  return value >= ONE_MILLION ? ONE_MILLION : Math.trunc(value)
}

export function contextTagOf(raw) {
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0 || value >= ONE_MILLION) return ""
  const thousands = Math.round(value / 1_000)
  return thousands > 0 ? `${thousands}K` : ""
}

function clipTag(value, max = MODEL_TAG_MAX) {
  const text = String(value ?? "").trim()
  if (text.length <= max) return text
  const limit = Math.max(0, max - 1)
  let out = ""
  for (const char of text) {
    if (out.length + char.length > limit) break
    out += char
  }
  return `${out}…`
}

const CONTEXT_TOKEN_SOURCE = String.raw`(?:上下文(?:长度|窗口)?|(?:上下文(?:长度|窗口)?\s*)?\d+(?:\.\d+)?\s*[KkMm](?:上下文)?)`
const TAG_SEPARATOR_SOURCE = String.raw`[·•|+,\/\-\s]`
const CONTEXT_TOKEN_ONLY = new RegExp(`^${CONTEXT_TOKEN_SOURCE}$`, "u")
const CONTEXT_TOKEN_LEADING = new RegExp(`^${TAG_SEPARATOR_SOURCE}*${CONTEXT_TOKEN_SOURCE}(?:${TAG_SEPARATOR_SOURCE}+|$)`, "iu")
const CONTEXT_TOKEN_TRAILING = new RegExp(`(?:^|${TAG_SEPARATOR_SOURCE}+)${CONTEXT_TOKEN_SOURCE}${TAG_SEPARATOR_SOURCE}*$`, "iu")
const CONTEXT_TOKEN_MIDDLE = new RegExp(`${TAG_SEPARATOR_SOURCE}+${CONTEXT_TOKEN_SOURCE}(?=${TAG_SEPARATOR_SOURCE}|$)`, "giu")
const TAG_SEPARATOR_EDGES = /^[·•|+,\/\-\s]+|[·•|+,\/\-\s]+$/gu

/** Remove every old context fragment (256K / 1M / 上下文 / 上下文·229K …) and keep only non-context text. */
function stripContextTokens(value) {
  let rest = String(value ?? "").trim()
  for (let round = 0; round < 12 && rest; round += 1) {
    if (CONTEXT_TOKEN_ONLY.test(rest)) return ""
    const before = rest
    rest = rest
      .replace(CONTEXT_TOKEN_LEADING, "")
      .replace(CONTEXT_TOKEN_TRAILING, "")
      .replace(CONTEXT_TOKEN_MIDDLE, "")
      .replace(TAG_SEPARATOR_EDGES, "")
      .trim()
    if (rest === before) break
  }
  return rest
}

export function modelTagOf(rawContext, existingTag = "") {
  const contextTag = contextTagOf(rawContext)
  const rest = stripContextTokens(existingTag)
  if (!contextTag) return clipTag(rest)
  if (!rest) return contextTag
  return clipTag(`${contextTag}·${rest}`)
}

function entryOf(model) {
  const text = model.kind === "text"
  const rawContext = Number(model.context ?? 0)
  const rawOutput = Number(model.output ?? 0)
  const context = text ? magpieContextOf(rawContext) : 0
  const limit = text
    ? {
        ...(context > 0 ? { context } : {}),
        ...(Number.isFinite(rawOutput) && rawOutput > 0 ? { output: Math.trunc(rawOutput) } : {}),
      }
    : null
  const tag = text ? modelTagOf(rawContext, model.tag) : ""
  return {
    id: model.id,
    name: model.name,
    apiId: model.apiId,
    api: { id: model.apiId, url: AGENT_BASE, npm: SDK },
    modalities: modalitiesOf(model),
    tool_call: Boolean(model.tools),
    reasoning: Boolean(model.reasoning),
    attachment: Boolean(model.vision),
    capabilities: capabilitiesOf(model),
    ...(limit && Object.keys(limit).length > 0 ? { limit } : {}),
    ...(tag ? { tag } : {}),
    ...(model.cost ? { cost: model.cost } : {}),
    ...(Number.isFinite(model.rate) && model.rate > 0 ? { rate: model.rate } : {}),
    ...(model.free === true ? { free: true } : {}),
  }
}

function selectableStaticModels() {
  return selectableModels(MODELS)
}

function entriesFromModels(models) {
  const entries = {}
  for (const model of models) entries[model.id] = entryOf(model)
  return entries
}

function staticEntries() {
  return entriesFromModels(selectableStaticModels())
}

const FELL_BACK = Symbol.for("magpie.fellBack")
const FELL_BACK_WHY = Symbol.for("magpie.fellBackWhy")

function markFallback(entries, why) {
  const out = { ...entries }
  out[FELL_BACK] = true
  if (why) out[FELL_BACK_WHY] = String(why)
  return out
}

export function configHook() {
  return async (cfg) => {
    cfg.provider ??= {}
    const existing = cfg.provider[PROVIDER] ?? {}
    const staticModels = selectableStaticModels()
    const models = entriesFromModels(staticModels)
    const byId = new Map(staticModels.map((model) => [model.id, model]))
    const previousModels = existing.models && typeof existing.models === "object" ? existing.models : {}
    const refreshed = {}
    const preserved = {}
    for (const [key, value] of Object.entries(previousModels)) {
      const publicId = publicModelIdOf(key)
      const base = models[publicId]
      if (!base) {
        const knownModel = catalogModelOf(key) ?? catalogModelOf(publicId)
        if (knownModel && isKnownUnavailableModel(knownModel)) continue
        preserved[key] = value
        continue
      }
      const previous = value && typeof value === "object" ? { ...value } : {}
      const next = { ...previous, ...base }
      const model = byId.get(publicId)
      const mergedTag = model && model.kind === "text" ? modelTagOf(model.context, previous.tag) : base.tag
      if (mergedTag) next.tag = mergedTag
      else delete next.tag
      if (!base.limit) delete next.limit
      if (!base.cost) delete next.cost
      if (!Number.isFinite(base.rate)) delete next.rate
      if (base.free !== true) delete next.free
      refreshed[publicId] = next
    }
    const nextModels = {}
    for (const [id, entry] of Object.entries(models)) nextModels[id] = refreshed[id] ?? entry
    for (const [key, value] of Object.entries(preserved)) {
      if (!Object.prototype.hasOwnProperty.call(nextModels, key)) nextModels[key] = value
    }
    cfg.provider[PROVIDER] = {
      ...existing,
      name: existing.name || PROVIDER_NAME,
      website: existing.website || PROVIDER_WEBSITE,
      npm: existing.npm || SDK,
      api: existing.api || AGENT_BASE,
      models: nextModels,
    }
  }
}

async function fetchAccountTextRows(credential, signal, timeoutMs) {
  const payload = await fetchJson(`${AGENT_BASE}/models`, credential, signal, timeoutMs)
  return catalogRowsOf(payload)
}

async function fetchAccountMediaRows(credential, signal, timeoutMs) {
  const groups = await listIntegrateModels(credential, {}, { timeoutMs, signal })
  return mediaRowsOf(groups)
}

async function loadAccountCatalog(credential, { signal, timeoutMs }) {
  const results = await Promise.allSettled([
    fetchAccountTextRows(credential, signal, timeoutMs),
    fetchAccountMediaRows(credential, signal, timeoutMs),
    userInfo(credential, signal).catch(() => null),
  ])
  if (signal?.aborted) throw signal.reason ?? abortError()
  const [textResult, mediaResult, userResult] = results
  return {
    text: textResult.status === "fulfilled" ? textResult.value : null,
    textError: textResult.status === "rejected" ? redactText(String(textResult.reason?.message ?? textResult.reason)) : "",
    media: mediaResult.status === "fulfilled" ? mediaResult.value : null,
    mediaError: mediaResult.status === "rejected" ? redactText(String(mediaResult.reason?.message ?? mediaResult.reason)) : "",
    user: userResult.status === "fulfilled" ? userResult.value : null,
  }
}

function mergeLiveModel(model, row) {
  return { ...model, ...liveOverridesOf(row) }
}

function textEntriesFor(catalog, entitlements) {
  const models = selectableStaticModels().filter((model) => model.kind === "text")
  const rows = Array.isArray(catalog?.text) ? catalog.text : null
  if (rows && rows.length > 0) {
    const matched = new Map()
    for (const row of rows) {
      if (!rowIsAvailable(row, entitlements)) continue
      const model = matchCatalogModel(models, row)
      if (model && !matched.has(model.id)) matched.set(model.id, row)
    }
    if (matched.size > 0) {
      const entries = {}
      for (const model of models) {
        const row = matched.get(model.id)
        if (row) entries[model.id] = entryOf(mergeLiveModel(model, row))
      }
      return { entries, why: "" }
    }
    return { entries: entriesFromModels(models), why: "账号文本模型目录与本地目录无匹配" }
  }
  const why = catalog?.textError ? `账号文本模型目录读取失败：${catalog.textError}` : "账号文本模型目录为空"
  return { entries: entriesFromModels(models), why }
}

function mediaEntriesFor(catalog, entitlements) {
  const models = selectableStaticModels().filter((model) => model.kind !== "text")
  const rows = Array.isArray(catalog?.media) ? catalog.media : null
  if (rows && rows.length > 0) {
    const byPublicId = new Map()
    for (const row of rows) {
      if (!rowIsAvailable(row, entitlements)) continue
      const publicId = String(row.publicId ?? row.apiId ?? row.id ?? row.value ?? "").trim()
      if (publicId && !byPublicId.has(publicId)) byPublicId.set(publicId, row)
    }
    const entries = {}
    for (const model of models) {
      const keys = [model.apiId, model.id, ...(Array.isArray(model.aliases) ? model.aliases : [])]
      const row = keys.map((key) => byPublicId.get(String(key ?? "").trim())).find(Boolean)
      if (!row) continue
      if (model.kind === "image" && !rowHasImageConstraints(row)) continue
      entries[model.id] = entryOf(model)
    }
    if (Object.keys(entries).length > 0) return { entries, why: "" }
    return { entries: entriesFromModels(models), why: "账号媒体模型目录与本地目录无匹配" }
  }
  const why = catalog?.mediaError ? `账号媒体模型目录读取失败：${catalog.mediaError}` : "账号媒体模型目录为空"
  return { entries: entriesFromModels(models), why }
}

export function modelsHook() {
  const catalogCache = createCatalogCache()
  return async (_provider, options = {}) => {
    const auth = options?.auth
    const signal = options?.signal
    const credential = readCredential(auth)
    if (!credential.cookie) return staticEntries()
    const accountKey = credentialHash(credential) || "account"
    const limits = limitsOf()
    let loaded
    try {
      loaded = await catalogCache.get(accountKey, () => loadAccountCatalog(credential, { signal, timeoutMs: limits.requestTimeoutMs }))
    } catch (error) {
      return markFallback(staticEntries(), `账号模型目录读取失败：${redactText(String(error?.message ?? error))}`)
    }
    const catalog = loaded?.value ?? null
    const entitlements = accountEntitlementsOf(catalog?.user)
    const textPart = textEntriesFor(catalog, entitlements)
    const mediaPart = mediaEntriesFor(catalog, entitlements)
    const entries = { ...textPart.entries, ...mediaPart.entries }
    if (Object.keys(entries).length === 0) {
      return markFallback(staticEntries(), "账号模型目录没有可用条目，已回退静态目录")
    }
    const why = [textPart.why, mediaPart.why].filter(Boolean).join("；")
    return why ? markFallback(entries, why) : entries
  }
}

function localJsonResponse(payload, status, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...extraHeaders },
  })
}

async function fetchJson(url, credential, signal, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const response = await fetchWithTimeout(url, { headers: headersOf(credential), ...(signal ? { signal } : {}) }, { timeoutMs, signal })
  const text = await readTextWithTimeout(response, { firstPacketTimeoutMs: timeoutMs, idleTimeoutMs: timeoutMs, signal })
  let payload = null
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    payload = null
  }
  if (!response.ok) throw errorFromResponse(response, text, payload)
  if (isBusinessFailure(payload)) throw businessErrorFromPayload(payload, text, response)
  return payload
}

async function pointInfo(credential, signal) {
  return fetchJson(`${WEB_BASE}/api/point/getPoint`, credential, signal)
}

async function userInfo(credential, signal) {
  const payload = await fetchJson(`${WEB_BASE}/api/user/getUser`, credential, signal)
  return payload?.data ?? null
}

async function verifyCookie(cookies, { signal } = {}) {
  try {
    await pointInfo(cookies, signal)
    const user = await userInfo(cookies, signal).catch(() => null)
    return { ok: true, account: user }
  } catch (error) {
    const expired = signInHeaders(error)["X-Magpie-Sign-In"] === "expired"
    return { ok: false, retryable: !expired, message: redactText(String(error?.message ?? error)) }
  }
}

export function methodsHook() {
  return [{
    type: "oauth",
    label: "浏览器登录",
    authorize: async () => ({
      url: `${WEB_BASE}/`,
      method: "auto",
      opened: true,
      instructions: `在弹出的浏览器里登录${PROVIDER_NAME}。登录成功后窗口会自动关闭。`,
      async callback(_value, { signal } = {}) {
        const result = await browserLogin({ verifyToken: verifyCookie, signal })
        if (result.type !== "success") return { type: "failed", error: result.error }
        return { type: "success", access: result.access, accountId: String(result.account?.username || PROVIDER_NAME), metadata: { ...result.metadata, username: String(result.account?.username || "") } }
      },
    }),
  }]
}

export function planOfUser(user) {
  for (const value of [user?.effectiveMemberName, user?.currentLoginTeam?.teamName, user?.teamName]) {
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return ""
}

export function usageHook() {
  return async (getAuth) => {
    const credential = readCredential(await getAuth())
    if (!credential.cookie) return { error: `未登录${PROVIDER_NAME}` }
    try {
      const payload = await pointInfo(credential)
      if (!isPayloadObject(payload)) return { error: payloadSnippet(payload) }
      const data = payload.data ?? payload
      if (!isPayloadObject(data)) return { error: payloadSnippet(data) }
      const user = await userInfo(credential).catch(() => null)
      const balance = normalizeAmount(data.amount ?? data.point ?? data.balance)
      const plan = planOfUser(user)
      const windows = quotaWindowsOf({ name: POINT_UNIT, unit: POINT_UNIT, balance, balanceText: balanceTextOf(balance) })
      return {
        ...(plan ? { plan } : {}),
        ...(user?.username ? { user: String(user.username) } : {}),
        windows,
      }
    } catch (error) {
      return usageErrorOf(error)
    }
  }
}

async function parseBody(input, init) {
  let raw = init?.body
  if (raw == null && input instanceof Request) raw = await input.clone().text().catch(() => null)
  try {
    if (typeof raw === "string") return JSON.parse(raw)
    if (raw instanceof Uint8Array || raw instanceof ArrayBuffer) return JSON.parse(new TextDecoder().decode(raw))
    if (raw && typeof raw === "object" && !(raw instanceof ReadableStream) && !(raw instanceof Blob)) return raw
    return null
  } catch {
    return null
  }
}

function imageOptionsOf(body) {
  const size = /^(\d+)x(\d+)$/.exec(String(body?.size ?? ""))
  if (!size) return { width: 1024, height: 1024, clarity: "1K", ratio: "1_1" }
  const width = Number(size[1])
  const height = Number(size[2])
  if (!(width > 0 && height > 0)) return { width: 1024, height: 1024, clarity: "1K", ratio: "1_1" }
  const target = width / height
  let ratio = "1_1"
  let distance = Infinity
  for (const [name, value] of VIDEO_RATIOS) {
    const gap = Math.abs(value - target)
    if (gap < distance) {
      distance = gap
      ratio = name
    }
  }
  const longest = Math.max(width, height)
  const clarity = longest >= 4000 ? "4K" : longest >= 2000 ? "2K" : "1K"
  return { width, height, clarity, ratio }
}

function videoOptionsOf(body) {
  const size = /^(\d+)x(\d+)$/.exec(String(body?.size ?? ""))
  let ratio = "16_9"
  let clarity = "720P"
  if (size) {
    const width = Number(size[1])
    const height = Number(size[2])
    if (width > 0 && height > 0) {
      const target = width / height
      let bestDistance = Infinity
      for (const [name, value] of VIDEO_RATIOS) {
        const distance = Math.abs(value - target)
        if (distance < bestDistance) {
          bestDistance = distance
          ratio = name
        }
      }
      clarity = height >= 1080 || width >= 1920 ? "1080P" : height >= 720 || width >= 1280 ? "720P" : "480P"
    }
  }
  const duration = Number(body?.seconds ?? body?.duration ?? 5)
  return { ratio, clarity, duration: Number.isFinite(duration) && duration > 0 ? duration : 5 }
}

function cooldownResponse(gate) {
  const remaining = gate.cooldownRemaining()
  if (!(remaining > 0)) return null
  const seconds = Math.max(1, Math.ceil(remaining / 1000))
  return localJsonResponse({
    error: {
      message: `账号冷却中：上次上游限流或风控拦截后需等待约 ${seconds} 秒再试（不是登录失效）`,
      type: "rate_limit_error",
      code: "account_cooldown",
      status: 429,
    },
  }, 429, { "Retry-After": String(seconds) })
}

function noteCooldownFromError(gate, error) {
  if (!gate || !error) return
  if (Number(error.status) === 429) gate.noteRateLimit(error.retryAfterMs)
  else if (Number(error.status) === 403) {
    const kind = error.forbiddenKind || classifyForbidden(`${error.message ?? ""} ${error.code ?? ""}`)
    if (kind === FORBIDDEN_KIND.riskControl) gate.noteRisk()
  }
}

async function resolveMediaModel(credential, modelId, kind, ctx) {
  let result = null
  let failure = null
  try {
    result = await ctx.catalog.get(ctx.accountKey, () => listIntegrateModels(credential, {}, ctx.mediaOptions))
  } catch (error) {
    failure = error
  }
  const groups = result?.value ?? {}
  for (const list of Object.values(groups)) {
    const found = (list ?? []).find((model) => model?.publicId === modelId)
    if (found) {
      const source = result.source === "last-good" ? "last-good-stale" : result.source
      return { model: found, catalogSource: source, catalogStale: source.endsWith("-stale") }
    }
  }
  const staticModel = staticMediaModelOf(modelId, kind)
  if (staticModel) {
    return { model: undefined, staticModel, catalogSource: failure ? "static-stale" : "static-unconfirmed", catalogStale: true }
  }
  return { model: undefined, catalogSource: failure ? "catalog-unavailable" : "catalog-miss", catalogStale: true }
}

async function generateImage(credential, input, init, ctx) {
  const blocked = cooldownResponse(ctx.gate)
  if (blocked) return blocked
  const body = await parseBody(input, init)
  if (!body?.prompt) return localJsonResponse({ error: { type: "invalid_request", message: "prompt 必填" } }, 400)
  const apiId = apiIdOf(String(body.model ?? ""))
  try {
    const options = imageOptionsOf(body)
    const resolved = await resolveMediaModel(credential, apiId, "image", ctx)
    const task = await createImageTask(credential, {
      modelId: apiId,
      ...(resolved.model ? { model: resolved.model } : {}),
      prompt: String(body.prompt),
      count: Number(body.n ?? 1),
      clarity: options.clarity,
      ratio: options.ratio,
      ...(resolved.model ? {} : { width: options.width, height: options.height }),
    }, ctx.mediaOptions)
    const status = await waitForTask(credential, task.publicId, { intervalMs: 2000, timeoutMs: 600000, signal: init?.signal }, ctx.mediaOptions)
    return localJsonResponse(
      { created: Math.floor(Date.now() / 1000), data: status.works.map((item) => ({ url: item.fileUrl })).filter((item) => item.url) },
      200,
      { "X-Magpie-Catalog": resolved.catalogSource },
    )
  } catch (error) {
    noteCooldownFromError(ctx.gate, error)
    return errorResponseOf(error)
  }
}

async function createVideo(credential, input, init, ctx) {
  const blocked = cooldownResponse(ctx.gate)
  if (blocked) return blocked
  const body = await parseBody(input, init)
  if (!body?.prompt || typeof body.prompt !== "string" || !body.prompt.trim()) {
    return localJsonResponse({ error: { type: "invalid_request", message: "prompt 必填" } }, 400)
  }
  if (body.input_reference || body.last_frame || body.reference_images || body.last_frame_image) {
    return localJsonResponse({ error: { type: "invalid_request", message: "参考图/参考视频生成还没接（只有文字生成视频）" } }, 400)
  }
  const apiId = apiIdOf(String(body.model ?? ""))
  const options = videoOptionsOf(body)
  try {
    const task = await createVideoTask(credential, { modelId: apiId, prompt: body.prompt.trim(), ...options }, ctx.mediaOptions)
    if (!task.publicId) throw Object.assign(new Error("视频提交没有返回 publicId"), { status: 502 })
    return localJsonResponse({ id: task.publicId, object: "video", status: "queued", progress: 0 }, 200)
  } catch (error) {
    noteCooldownFromError(ctx.gate, error)
    return errorResponseOf(error)
  }
}

async function videoStatus(credential, videoId, signal, ctx) {
  const blocked = cooldownResponse(ctx.gate)
  if (blocked) return blocked
  try {
    const status = await getTaskStatus(credential, decodeURIComponent(videoId), { signal }, ctx.mediaOptions)
    const raw = status.raw && typeof status.raw === "object" ? status.raw : {}
    const completed = status.finished
    const failed = status.failed || (status.state === "FINISHED" && !status.finished)
    let state = "in_progress"
    let progress = 0
    if (completed) {
      state = "completed"
      progress = 100
    } else if (failed) {
      state = "failed"
      progress = 100
    } else if (!status.state || /QUEUED|PENDING|WAITING/i.test(String(status.state))) {
      state = "queued"
    }
    const detail = failed
      ? [raw.failMsg, raw.fail_msg, raw.errorMsg, raw.error_msg, raw.message].find((value) => typeof value === "string" && value) || ""
      : ""
    return localJsonResponse({ id: videoId, object: "video", status: state, progress, ...(detail ? { error: redactText(detail) } : {}) }, 200)
  } catch (error) {
    noteCooldownFromError(ctx.gate, error)
    return errorResponseOf(error)
  }
}

async function videoContent(credential, videoId, signal, ctx) {
  const blocked = cooldownResponse(ctx.gate)
  if (blocked) return blocked
  try {
    const status = await getTaskStatus(credential, decodeURIComponent(videoId), { signal }, ctx.mediaOptions)
    if (!status.finished) {
      return localJsonResponse({ error: { type: "invalid_request", message: status.failed ? "视频任务失败" : "视频还没生成完成" } }, status.failed ? 502 : 409)
    }
    const url = status.works.map((item) => item.fileUrl).find(Boolean)
    if (!url) throw Object.assign(new Error("视频任务完成但没有文件地址"), { status: 502 })
    const response = await fetchWithTimeout(url, { ...(signal ? { signal } : {}) }, { timeoutMs: ctx.limits.firstPacketTimeoutMs, signal })
    if (!response.ok) {
      return new Response(await readTextWithTimeout(response, { firstPacketTimeoutMs: ctx.limits.firstPacketTimeoutMs, idleTimeoutMs: ctx.limits.streamIdleTimeoutMs, signal }).catch(() => ""), {
        status: response.status,
        headers: { "content-type": response.headers.get("content-type") || "text/plain" },
      })
    }
    const headers = new Headers({ "content-type": response.headers.get("content-type") || "video/mp4" })
    const length = response.headers.get("content-length")
    if (length) headers.set("content-length", length)
    const body = response.body ? guardBodyWithIdle(response.body, { idleTimeoutMs: ctx.limits.streamIdleTimeoutMs, signal }) : response.body
    return new Response(body, { status: 200, headers })
  } catch (error) {
    noteCooldownFromError(ctx.gate, error)
    return errorResponseOf(error)
  }
}

function backoffOf(limits, attempt, signal) {
  return sleep(limits.retryBackoffMs * (attempt + 1), signal).catch(() => {})
}

async function chatCompletion({ credential, input, init, ctx }) {
  const { limits, gate } = ctx
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  for (const [key, value] of Object.entries(headersOf(credential))) headers.set(key, value)
  headers.delete("host")
  headers.delete("content-length")
  let requestBody = init?.body
  if (requestBody == null && input instanceof Request) requestBody = await input.clone().text().catch(() => null)
  let requestedModel = ""
  let wantsStream = false
  if (typeof requestBody === "string" || requestBody instanceof Uint8Array) {
    try {
      const text = typeof requestBody === "string" ? requestBody : new TextDecoder().decode(requestBody)
      const parsed = JSON.parse(text)
      if (typeof parsed?.model === "string") {
        requestedModel = publicModelIdOf(parsed.model)
        parsed.model = apiIdOf(parsed.model)
      }
      wantsStream = parsed?.stream === true
      if (Array.isArray(parsed?.tools)) parsed.tools = sanitizeTools(parsed.tools)
      requestBody = JSON.stringify(parsed)
    } catch {}
  }
  // d.design 只在 Accept 明确为 text/event-stream 时按 SSE 返回；缺这个头时 stream:true 会回 PARSE_ERROR「响应解析失败」。
  if (wantsStream) headers.set("accept", "text/event-stream")
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
  const blocked = cooldownResponse(gate)
  if (blocked) return blocked
  const release = await gate.acquire()
  let handedOff = false
  try {
    for (let attempt = 0; ; attempt += 1) {
      const startedAt = Date.now()
      let response
      try {
        response = await fetchWithTimeout(`${AGENT_BASE}/chat/completions`, {
          method: "POST",
          headers,
          body: requestBody,
          ...(signal ? { signal } : {}),
        }, { timeoutMs: limits.firstPacketTimeoutMs, signal })
      } catch (error) {
        if (signal?.aborted) return errorResponseOf(abortError())
        if (attempt < limits.maxRetries && isRetryableFetchError(error)) {
          await backoffOf(limits, attempt, signal)
          continue
        }
        return errorResponseOf(error)
      }
      if (!response.ok) {
        let text = ""
        try {
          text = await readTextWithTimeout(response, { firstPacketTimeoutMs: limits.firstPacketTimeoutMs, idleTimeoutMs: limits.streamIdleTimeoutMs, signal })
        } catch {}
        let payload = null
        try {
          payload = text ? JSON.parse(text) : null
        } catch {
          payload = null
        }
        if (response.status === 401 || response.status === 402) {
          const responseHeaders = new Headers(responseHeadersOf(response.headers))
          if (response.status === 402) {
            responseHeaders.set("X-Magpie-Sign-In", "kept")
          } else {
            for (const [key, value] of Object.entries(signInHeaders(errorFromResponse(response, text, payload)))) responseHeaders.set(key, value)
          }
          return new Response(text, { status: response.status, headers: responseHeaders })
        }
        const error = errorFromResponse(response, text, payload)
        if (response.status === 403) {
          const kind = error.forbiddenKind || classifyForbidden(`${error.message} ${error.code}`)
          if (kind === FORBIDDEN_KIND.riskControl) gate.noteRisk()
          error.forbiddenKind = kind
          error.hint = forbiddenHint(kind)
          return errorResponseOf(error)
        }
        if (response.status === 429) {
          gate.noteRateLimit(error.retryAfterMs)
          return errorResponseOf(error)
        }
        if (RETRYABLE_STATUS.has(response.status) && attempt < limits.maxRetries) {
          await backoffOf(limits, attempt, signal)
          continue
        }
        return errorResponseOf(error)
      }
      const contentType = response.headers.get("content-type") ?? ""
      const looksSse = /event-stream/i.test(contentType) || (wantsStream && !/json/i.test(contentType))
      if (looksSse && response.body) {
        const reader = response.body.getReader()
        const remainingFirst = Math.max(1, limits.firstPacketTimeoutMs - (Date.now() - startedAt))
        let first
        try {
          first = await readChunkWithTimeout(reader, remainingFirst, signal)
        } catch (error) {
          try {
            await reader.cancel(error).catch(() => {})
          } catch {}
          if (signal?.aborted) return errorResponseOf(abortError())
          if (attempt < limits.maxRetries) {
            await backoffOf(limits, attempt, signal)
            continue
          }
          return errorResponseOf(error)
        }
        if (first.done) {
          if (attempt < limits.maxRetries) {
            await backoffOf(limits, attempt, signal)
            continue
          }
          return errorResponseOf(new UpstreamError("上游流式响应为空", { status: 502 }))
        }
        gate.noteSuccess()
        handedOff = true
        const rawBody = resumeBodyWithIdle(first.value, reader, {
          idleTimeoutMs: limits.streamIdleTimeoutMs,
          signal,
          onDone: release,
        })
        const outHeaders = new Headers(response.headers)
        outHeaders.delete("content-length")
        outHeaders.delete("content-encoding")
        return new Response(rewriteSseStream(rawBody, requestedModel), {
          status: response.status,
          statusText: response.statusText,
          headers: outHeaders,
        })
      }
      let text
      try {
        text = await readTextWithTimeout(response, {
          firstPacketTimeoutMs: Math.max(1, limits.firstPacketTimeoutMs - (Date.now() - startedAt)),
          idleTimeoutMs: limits.streamIdleTimeoutMs,
          signal,
        })
      } catch (error) {
        if (signal?.aborted) return errorResponseOf(abortError())
        if (attempt < limits.maxRetries && isRetryableFetchError(error)) {
          await backoffOf(limits, attempt, signal)
          continue
        }
        return errorResponseOf(error)
      }
      gate.noteSuccess()
      const nextText = /json/i.test(contentType) || /^\s*[\{\[]/.test(text) ? rewriteJsonText(text, requestedModel) : text
      const outHeaders = new Headers(response.headers)
      outHeaders.delete("content-length")
      outHeaders.delete("content-encoding")
      return new Response(nextText, {
        status: response.status,
        statusText: response.statusText,
        headers: outHeaders,
      })
    }
  } finally {
    if (!handedOff) release()
  }
}

export function loaderHook() {
  return async (getAuth) => {
    const credential = readCredential(await getAuth())
    if (!credential.cookie) return {}
    const limits = limitsOf()
    const gate = createRequestGate()
    const catalog = createCatalogCache()
    const ctx = {
      gate,
      catalog,
      limits,
      accountKey: credentialHash(credential) || "account",
      mediaOptions: {
        fetchImpl: (url, init) => globalThis.fetch(url, init),
        run: (task) => gate.run(task),
        timeoutMs: limits.requestTimeoutMs,
      },
    }
    return {
      baseURL: AGENT_BASE,
      apiKey: "placeholder",
      fetch: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        const method = String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
        if (/\/images\/generations\b/.test(url)) {
          if (method !== "POST") return localJsonResponse({ error: { type: "invalid_request", message: "图片生成只支持 POST" } }, 405)
          return generateImage(credential, input, init, ctx)
        }
        if (/\/images\/edits\b/.test(url)) {
          return localJsonResponse({ error: { type: "invalid_request", message: "该插件不支持 /images/edits；图片生成请使用 /v1/images/generations" } }, 400)
        }
        const videoMatch = /\/videos(?:\/([^/?#]+))?(\/content)?(?:[?#]|$)/.exec(url)
        if (videoMatch) {
          const [, videoId, content] = videoMatch
          if (method === "POST" && !videoId) return createVideo(credential, input, init, ctx)
          if (method === "GET" && videoId && content) return videoContent(credential, videoId, init?.signal, ctx)
          if (method === "GET" && videoId) return videoStatus(credential, videoId, init?.signal, ctx)
          return localJsonResponse({ error: { type: "invalid_request", message: `不支持的视频请求：${method} ${url}` } }, 405)
        }
        if (!/\/chat\/completions\b/.test(url)) {
          return localJsonResponse({ error: { type: "invalid_request", message: `该端点没有实现：${method} ${url}`, code: "not_implemented" } }, 501)
        }
        return chatCompletion({ credential, input, init, ctx })
      },
    }
  }
}
