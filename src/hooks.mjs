import { AGENT_BASE, MODELS, PROVIDER, PROVIDER_NAME, PROVIDER_WEBSITE, WEB_BASE } from "./context.mjs"
import { readCredential } from "./credential.mjs"
import { browserLogin } from "./browser-login.mjs"
import { createImageTask, createVideoTask, getTaskStatus, listIntegrateModels, waitForTask } from "./media.mjs"
import { balanceTextOf, isPayloadObject, normalizeAmount, payloadSnippet, quotaWindowsOf } from "./quota.mjs"
import {
  businessErrorFromPayload,
  errorFromResponse,
  errorResponseOf,
  isBusinessFailure,
  responseHeadersOf,
  signInHeaders,
  usageErrorOf,
} from "./errors.mjs"

const POINT_UNIT = "堆豆"
const SDK = "@ai-sdk/openai-compatible"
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

function entryOf(model) {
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
    ...(model.kind === "text" ? { limit: { context: model.context, output: model.output } } : {}),
    ...(model.cost ? { cost: model.cost } : {}),
  }
}

export function configHook() {
  return async (cfg) => {
    cfg.provider ??= {}
    const existing = cfg.provider[PROVIDER] ?? {}
    const models = {}
    for (const model of MODELS) models[model.id] = entryOf(model)
    cfg.provider[PROVIDER] = { ...existing, name: existing.name || PROVIDER_NAME, website: existing.website || PROVIDER_WEBSITE, npm: existing.npm || SDK, api: existing.api || AGENT_BASE, models: { ...models, ...(existing.models ?? {}) } }
  }
}

export function modelsHook() {
  return async () => {
    const entries = {}
    for (const model of MODELS) entries[model.id] = entryOf(model)
    return entries
  }
}

function localJsonResponse(payload, status) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json; charset=utf-8" } })
}

async function fetchJson(url, credential, signal) {
  const response = await fetch(url, { headers: headersOf(credential), signal })
  const text = await response.text()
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
    return { ok: false, retryable: signInHeaders(error)["X-Magpie-Sign-In"] !== "expired", message: String(error?.message ?? error) }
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

function apiIdOf(modelId) {
  const raw = String(modelId ?? "").trim()
  if (!raw) return ""
  const strippedImage = raw.replace(/-image$/i, "")
  const strippedGroup = raw.replace(/\s*\((?:V2V\/I2V|I2V\/V2V|V2V|I2V|I2I)\)$/i, "")
  const strippedBoth = strippedImage.replace(/\s*\((?:V2V\/I2V|I2V\/V2V|V2V|I2V|I2I)\)$/i, "")
  const candidates = [raw, strippedImage, strippedGroup, strippedBoth]
  const found = MODELS.find((model) =>
    candidates.includes(model.id) || candidates.includes(model.name) || candidates.includes(model.apiId),
  )
  if (found) return found.apiId
  return raw.includes("::") ? raw.split("::")[0] : raw
}

async function resolveMediaModel(credential, modelId, kind) {
  const groups = await listIntegrateModels(credential, {})
  for (const list of Object.values(groups ?? {})) {
    const found = (list ?? []).find((model) => model.publicId === modelId)
    if (found) return found
  }
  return { publicId: modelId, genType: kind === "video" ? "VIDEO" : "IMAGE" }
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
  if (!size) return {}
  const width = Number(size[1])
  const height = Number(size[2])
  if (!(width > 0 && height > 0)) return {}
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
  return { clarity, ratio }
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

async function generateImage(credential, input, init) {
  const body = await parseBody(input, init)
  if (!body?.prompt) return localJsonResponse({ error: { type: "invalid_request", message: "prompt 必填" } }, 400)
  const apiId = apiIdOf(String(body.model ?? ""))
  try {
    const model = await resolveMediaModel(credential, apiId, "image")
    const task = await createImageTask(credential, { modelId: apiId, model, prompt: String(body.prompt), count: Number(body.n ?? 1), ...imageOptionsOf(body) })
    const status = await waitForTask(credential, task.publicId, { intervalMs: 2000, timeoutMs: 600000, signal: init?.signal })
    return localJsonResponse({ created: Math.floor(Date.now() / 1000), data: status.works.map((item) => ({ url: item.fileUrl })).filter((item) => item.url) }, 200)
  } catch (error) {
    return errorResponseOf(error)
  }
}

async function createVideo(credential, input, init) {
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
    const task = await createVideoTask(credential, { modelId: apiId, prompt: body.prompt.trim(), ...options })
    if (!task.publicId) throw Object.assign(new Error("视频提交没有返回 publicId"), { status: 502 })
    return localJsonResponse({ id: task.publicId, object: "video", status: "queued", progress: 0 }, 200)
  } catch (error) {
    return errorResponseOf(error)
  }
}

async function videoStatus(credential, videoId, signal) {
  try {
    const status = await getTaskStatus(credential, decodeURIComponent(videoId), { signal })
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
    return localJsonResponse({ id: videoId, object: "video", status: state, progress, ...(detail ? { error: detail } : {}) }, 200)
  } catch (error) {
    return errorResponseOf(error)
  }
}

async function videoContent(credential, videoId, signal) {
  try {
    const status = await getTaskStatus(credential, decodeURIComponent(videoId), { signal })
    if (!status.finished) {
      return localJsonResponse({ error: { type: "invalid_request", message: status.failed ? "视频任务失败" : "视频还没生成完成" } }, status.failed ? 502 : 409)
    }
    const url = status.works.map((item) => item.fileUrl).find(Boolean)
    if (!url) throw Object.assign(new Error("视频任务完成但没有文件地址"), { status: 502 })
    const response = await fetch(url, { ...(signal ? { signal } : {}) })
    if (!response.ok) {
      return new Response(await response.text().catch(() => ""), {
        status: response.status,
        headers: { "content-type": response.headers.get("content-type") || "text/plain" },
      })
    }
    return new Response(response.body, {
      status: 200,
      headers: { "content-type": response.headers.get("content-type") || "video/mp4" },
    })
  } catch (error) {
    return errorResponseOf(error)
  }
}

export function loaderHook() {
  return async (getAuth) => {
    const credential = readCredential(await getAuth())
    if (!credential.cookie) return {}
    return {
      baseURL: AGENT_BASE,
      apiKey: "placeholder",
      fetch: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        const method = String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
        if (/\/images\/generations\b/.test(url)) {
          if (method !== "POST") return localJsonResponse({ error: { type: "invalid_request", message: "图片生成只支持 POST" } }, 405)
          return generateImage(credential, input, init)
        }
        if (/\/images\/edits\b/.test(url)) {
          return localJsonResponse({ error: { type: "invalid_request", message: "该插件不支持 /images/edits；图片生成请使用 /v1/images/generations" } }, 400)
        }
        const videoMatch = /\/videos(?:\/([^/?#]+))?(\/content)?(?:[?#]|$)/.exec(url)
        if (videoMatch) {
          const [, videoId, content] = videoMatch
          if (method === "POST" && !videoId) return createVideo(credential, input, init)
          if (method === "GET" && videoId && content) return videoContent(credential, videoId, init?.signal)
          if (method === "GET" && videoId) return videoStatus(credential, videoId, init?.signal)
          return localJsonResponse({ error: { type: "invalid_request", message: `不支持的视频请求：${method} ${url}` } }, 405)
        }
        if (!/\/chat\/completions\b/.test(url)) {
          return localJsonResponse({ error: { type: "invalid_request", message: `该端点没有实现：${method} ${url}`, code: "not_implemented" } }, 501)
        }
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
        for (const [key, value] of Object.entries(headersOf(credential))) headers.set(key, value)
        headers.delete("host")
        headers.delete("content-length")
        let requestBody = init?.body
        if (requestBody == null && input instanceof Request) requestBody = await input.clone().text().catch(() => null)
        if (typeof requestBody === "string" || requestBody instanceof Uint8Array) {
          try {
            const text = typeof requestBody === "string" ? requestBody : new TextDecoder().decode(requestBody)
            const parsed = JSON.parse(text)
            if (parsed?.model) parsed.model = apiIdOf(String(parsed.model))
            requestBody = JSON.stringify(parsed)
          } catch {}
        }
        const response = await fetch(`${AGENT_BASE}/chat/completions`, { method: "POST", headers, body: requestBody, signal: init?.signal ?? (input instanceof Request ? input.signal : undefined) })
        if (response.status === 401 || response.status === 402) {
          const text = await response.text()
          let payload = null
          try {
            payload = text ? JSON.parse(text) : null
          } catch {
            payload = null
          }
          const responseHeaders = new Headers(responseHeadersOf(response.headers))
          if (response.status === 402) {
            responseHeaders.set("X-Magpie-Sign-In", "kept")
          } else {
            for (const [key, value] of Object.entries(signInHeaders(errorFromResponse(response, text, payload)))) {
              responseHeaders.set(key, value)
            }
          }
          return new Response(text, { status: response.status, headers: responseHeaders })
        }
        return response
      },
    }
  }
}
