import { AGENT_BASE, MODELS, PROVIDER, PROVIDER_NAME, PROVIDER_WEBSITE, WEB_BASE } from "./context.mjs"
import { readCredential } from "./credential.mjs"
import { browserLogin } from "./browser-login.mjs"
import { readPointTasks } from "./points.mjs"
import { createImageTask, createVideoTask, listIntegrateModels, waitForTask } from "./media.mjs"

function headersOf(credential) {
  const headers = { cookie: credential.cookie }
  if (credential.csrf) headers["x-csrf-token"] = credential.csrf
  return headers
}

export function configHook() {
  return async (cfg) => {
    cfg.provider ??= {}
    const existing = cfg.provider[PROVIDER] ?? {}
    const models = {}
    for (const model of MODELS) {
      const output = model.kind === "image" ? ["image"] : model.kind === "video" ? ["video"] : ["text"]
      models[model.id] = { name: model.name, limit: { context: model.context, output: model.output }, modalities: { input: model.vision ? ["text", "image"] : ["text"], output }, attachment: model.vision || model.kind !== "text", reasoning: model.reasoning, tool_call: model.tools }
    }
    cfg.provider[PROVIDER] = { ...existing, name: existing.name || PROVIDER_NAME, website: existing.website || PROVIDER_WEBSITE, npm: existing.npm || "@ai-sdk/openai-compatible", api: existing.api || AGENT_BASE, models: { ...models, ...(existing.models ?? {}) } }
  }
}

export function modelsHook() {
  return async () => {
    const entries = {}
    for (const model of MODELS) {
      const output = model.kind === "image" ? { text: false, image: true, video: false } : model.kind === "video" ? { text: false, image: false, video: true } : { text: true, image: false, video: false }
      entries[model.id] = { id: model.id, name: model.name, apiId: model.id, api: { id: model.id, url: AGENT_BASE, npm: "@ai-sdk/openai-compatible" }, status: model.kind === "text" ? "active" : "beta", capabilities: { reasoning: model.reasoning, attachment: model.vision || model.kind !== "text", toolcall: model.tools, input: { text: true, image: model.vision, audio: false, video: false, pdf: false }, output }, limit: { context: model.context, output: model.output } }
    }
    return entries
  }
}

async function pointInfo(credential, signal) {
  const response = await fetch(`${WEB_BASE}/api/point/getPoint`, { headers: headersOf(credential), signal })
  const payload = await response.json().catch(() => null)
  if (!response.ok || payload?.code === "401") return { ok: false, auth: response.status === 401 || payload?.code === "401" }
  return { ok: true, data: payload?.data ?? payload }
}

async function userInfo(credential, signal) {
  const response = await fetch(`${WEB_BASE}/api/user/getUser`, { headers: headersOf(credential), signal })
  const payload = await response.json().catch(() => null)
  return payload?.data ?? null
}

async function verifyCookie(cookies, { signal } = {}) {
  const result = await pointInfo(cookies, signal)
  if (!result.ok) return { ok: false, retryable: !result.auth, message: result.auth ? "登录态无效" : "积分接口暂时不可用" }
  const user = await userInfo(cookies, signal).catch(() => null)
  return { ok: true, account: user }
}

// 算出每个堆友账号唯一且稳定的 accountId。
//
// magpie 用 accountId 区分账号，相同就覆盖。以前固定用 username，
// 拿不到时还退化成 "堆友"，结果所有账号都撞在同一个 id 上。
// 这里按「越稳定越优先」取：账号内部 id -> username -> cookie 指纹。
function accountIdOf(user, cookie) {
  const direct = [user?.userId, user?.uid, user?.id, user?.accountId, user?.memberId]
  for (const value of direct) {
    const text = String(value ?? "").trim()
    if (text && text !== "0" && text !== "undefined" && text !== "null") return text
  }
  const named = String(user?.username ?? user?.nickName ?? user?.mobile ?? "").trim()
  if (named) return named
  // 兜底：用 cookie 里最像身份的那几个值做指纹，仍然不同账号不同 id。
  const jar = String(cookie ?? "")
  const pick = ["DUIYOU_UID", "uid", "userId", "SESSION", "sessionid", "token"]
  for (const key of pick) {
    const match = jar.match(new RegExp(`(?:^|;\\s*)${key}=([^;]+)`))
    if (match) return `${key}:${match[1].slice(0, 40)}`
  }
  return ""
}

export function methodsHook() {
  return [{
    type: "oauth",
    label: "浏览器登录",
    authorize: async () => ({
      url: `${WEB_BASE}/`,
      method: "auto",
      opened: true,
      instructions: "在弹出的浏览器里登录堆友。登录成功后窗口会自动关闭。",
      async callback(_value, { signal } = {}) {
        const result = await browserLogin({ verifyToken: verifyCookie, signal })
        if (result.type !== "success") return { type: "failed", error: result.error }
        const user = result.account ?? {}
        const accountId = accountIdOf(user, result.access)
        if (!accountId) return { type: "failed", error: "登录成功但没读到账号信息，请重试一次" }
        return {
          type: "success",
          access: result.access,
          accountId,
          metadata: { ...result.metadata, username: String(user.username || user.nickName || accountId) },
        }
      },
    }),
  }]
}

export function usageHook() {
  return async (getAuth) => {
    const credential = readCredential(await getAuth())
    if (!credential.cookie) return { error: "未登录堆友" }
    const result = await pointInfo(credential)
    if (!result.ok) return { error: "读取堆豆失败" }
    const user = await userInfo(credential).catch(() => null)
    const amount = Number(result.data?.amount ?? result.data?.point ?? result.data?.balance ?? 0)
    const teamId = String(user?.teamId || "")
    const plan = teamId === "DUIYOU" ? "个人版" : String(user?.teamName || teamId || "团队版")
    let taskWindow = null
    try {
      const tasks = await readPointTasks(credential)
      const unfinished = tasks.filter((task) => task.state !== "FINISHED").length
      taskWindow = { name: "任务", textOnly: true, display: `未完成 ${unfinished} / ${tasks.length} 个` }
    } catch {}
    return { plan, user: String(user?.username || ""), windows: [{ name: "堆豆", used: 0, limit: Math.max(1, amount), amount: 0, unit: "堆豆", display: `剩余 ${amount} 堆豆` }, ...(taskWindow ? [taskWindow] : [])] }
  }
}

function apiIdOf(modelId) {
  const found = MODELS.find((model) => model.id === modelId)
  if (found) return found.apiId
  return String(modelId).includes("::") ? String(modelId).split("::")[0] : String(modelId)
}

async function resolveMediaModel(credential, modelId, kind) {
  const groups = await listIntegrateModels(credential, {}).catch(() => ({}))
  for (const list of Object.values(groups ?? {})) {
    const found = (list ?? []).find((model) => model.publicId === modelId)
    if (found) return found
  }
  return { publicId: modelId, genType: kind === "video" ? "VIDEO" : "IMAGE" }
}

function parseBody(init) {
  try {
    return JSON.parse(typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body))
  } catch {
    return null
  }
}

function sizeOf(body) {
  const match = /^(d+)x(d+)$/.exec(String(body?.size ?? ""))
  return match ? { width: Number(match[1]), height: Number(match[2]) } : {}
}

async function generateImage(credential, init) {
  const body = parseBody(init)
  if (!body?.prompt) return new Response(JSON.stringify({ error: { type: "invalid_request", message: "prompt 必填" } }), { status: 400, headers: { "content-type": "application/json" } })
  const apiId = apiIdOf(String(body.model ?? ""))
  try {
    const model = await resolveMediaModel(credential, apiId, "image")
    const task = await createImageTask(credential, { modelId: apiId, model, prompt: String(body.prompt), count: Number(body.n ?? 1), ...sizeOf(body) })
    const status = await waitForTask(credential, task.publicId, { intervalMs: 2000, timeoutMs: 600000 })
    return new Response(JSON.stringify({ created: Math.floor(Date.now() / 1000), data: status.works.map((item) => ({ url: item.fileUrl })).filter((item) => item.url) }), { status: 200, headers: { "content-type": "application/json" } })
  } catch (error) {
    return new Response(JSON.stringify({ error: { type: "upstream_error", code: error.code ?? "image_failed", message: String(error.message ?? error) } }), { status: 502, headers: { "content-type": "application/json" } })
  }
}

async function generateVideo(credential, init) {
  const body = parseBody(init)
  if (!body?.prompt) return new Response(JSON.stringify({ error: { type: "invalid_request", message: "prompt 必填" } }), { status: 400, headers: { "content-type": "application/json" } })
  const apiId = apiIdOf(String(body.model ?? ""))
  try {
    const task = await createVideoTask(credential, { modelId: apiId, prompt: String(body.prompt), duration: Number(body.duration ?? 5) })
    const status = await waitForTask(credential, task.publicId, { intervalMs: 3000, timeoutMs: 900000 })
    return new Response(JSON.stringify({ created: Math.floor(Date.now() / 1000), data: status.works.map((item) => ({ url: item.fileUrl, cover_url: item.coverUrl })).filter((item) => item.url) }), { status: 200, headers: { "content-type": "application/json" } })
  } catch (error) {
    return new Response(JSON.stringify({ error: { type: "upstream_error", code: error.code ?? "video_failed", message: String(error.message ?? error) } }), { status: 502, headers: { "content-type": "application/json" } })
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
        if (/\/images\/generations\b/.test(url)) return generateImage(credential, init)
        if (/\/videos\/generations\b/.test(url)) return generateVideo(credential, init)
        if (!/\/chat\/completions\b/.test(url)) return fetch(input, init)
        const headers = new Headers(init?.headers)
        for (const [key, value] of Object.entries(headersOf(credential))) headers.set(key, value)
        headers.delete("host")
        headers.delete("content-length")
        let requestBody = init?.body
        if (typeof requestBody === "string" || requestBody instanceof Uint8Array) {
          try {
            const text = typeof requestBody === "string" ? requestBody : new TextDecoder().decode(requestBody)
            const parsed = JSON.parse(text)
            if (parsed?.model) parsed.model = apiIdOf(String(parsed.model))
            requestBody = JSON.stringify(parsed)
          } catch {}
        }
        const response = await fetch(`${AGENT_BASE}/chat/completions`, { method: "POST", headers, body: requestBody, signal: init?.signal })
        if (response.status === 401) return new Response(JSON.stringify({ error: { type: "upstream_error", code: "sign_in_required", message: "堆友登录已失效，请重新登录。" } }), { status: 401, headers: { "content-type": "application/json" } })
        return response
      },
    }
  }
}
