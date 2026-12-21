import { businessErrorFromPayload, errorFromResponse, isBusinessFailure } from "./errors.mjs"
import { DEFAULT_REQUEST_TIMEOUT_MS, abortError, fetchWithTimeout, readTextWithTimeout, sleep } from "./http.mjs"

export const DESIGN_ORIGIN = "https://d.design"
export const IMAGE_RATIOS = ["16_9", "4_3", "3_2", "1_1", "2_3", "3_4", "9_16"]
export const IMAGE_CLARITIES = ["1K", "2K", "4K"]
export const VIDEO_CLARITIES = ["480P", "720P", "1080P"]
export const VIDEO_GENERATE_TYPES = ["T2V", "I2V", "V2V", "MF2V"]
export const TERMINAL_STATES = ["FINISHED", "FAILED"]

const TERMINAL_FAILURE_STATUS = ["FAIL", "FAILED", "TIMEOUT"]

export class DesignApiError extends Error {
  constructor(message, { code, status, payload, rawBody, upstreamHeaders, authEvidence } = {}) {
    super(message)
    this.name = "DesignApiError"
    this.code = code ?? null
    this.status = status ?? null
    this.payload = payload ?? null
    if (rawBody !== undefined) this.rawBody = rawBody
    if (upstreamHeaders) this.upstreamHeaders = upstreamHeaders
    if (authEvidence) this.authEvidence = true
  }
}

function authHeaders(credential) {
  const headers = { accept: "application/json, text/plain, */*", "content-type": "application/json" }
  const cookie = String(credential?.cookie ?? "").trim()
  if (cookie) headers.cookie = cookie
  return headers
}

function buildQuery(query) {
  if (!query) return ""
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue
    search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ""
}

export function assetUrl(fileKey, { origin = DESIGN_ORIGIN, variant = "HD" } = {}) {
  if (!fileKey) return null
  if (/^https?:\/\//.test(fileKey)) return fileKey
  return `${origin}/api/asset/preview?key=${encodeURIComponent(fileKey)}&type=${variant}`
}

export function resolveImageSize(model, { clarity = "1K", ratio = "1_1", hasReference = false } = {}) {
  const constraint = (model?.modelConstraints ?? []).find(entry => entry?.imageGenConstraint?.extra?.whConfig)
  const whConfig = constraint?.imageGenConstraint?.extra?.whConfig
  const primary = hasReference ? "image" : "text"
  const secondary = hasReference ? "text" : "image"
  const clarityTable = whConfig?.[primary]?.[clarity] ?? whConfig?.[secondary]?.[clarity]
  const size = clarityTable?.[ratio]
  if (!size?.width || !size?.height) {
    throw new DesignApiError(`模型 ${model?.name ?? model?.publicId ?? "unknown"} 的约束缺少 ${clarity}/${ratio} 尺寸`, { code: "SIZE_UNRESOLVED" })
  }
  return { width: size.width, height: size.height }
}

function allowedChoice(config, requested) {
  const allowed = (Array.isArray(config?.allowedValues) ? config.allowedValues : []).map((item) => String(item?.value ?? item))
  if (!allowed.length) return requested
  if (allowed.includes(String(requested))) return String(requested)
  const fallback = String(config?.defaultValue ?? "")
  return allowed.includes(fallback) ? fallback : allowed[0]
}

function normalizeWorksItem(item, origin) {
  const fileKey = item?.fileWaterId || item?.fileId || null
  const coverKey = item?.videoCover || item?.videoCdnCover || null
  return {
    publicId: item?.publicId ?? null,
    worksType: item?.worksType ?? null,
    subAigcType: item?.subAigcType ?? null,
    state: item?.state ?? null,
    status: item?.status ?? null,
    width: item?.width ?? null,
    height: item?.height ?? null,
    fileKey,
    fileUrl: assetUrl(fileKey, { origin }),
    coverKey,
    coverUrl: assetUrl(coverKey, { origin }),
    duration: item?.videoBizInfo?.duration ?? null,
    clarity: item?.videoBizInfo?.clarity ?? item?.clarity ?? null,
    costPoint: item?.costPoint ?? null,
    raw: item,
  }
}

function normalizeRecord(record, origin) {
  const status = record?.status ?? null
  const state = record?.state ?? null
  const works = record?.worksItems ?? record?.results ?? []
  return {
    publicId: record?.publicId ?? null,
    state,
    status,
    finished: state === "FINISHED" && status === "SUCCEED",
    failed: state === "FAILED" || TERMINAL_FAILURE_STATUS.includes(status),
    costPoint: record?.costPoint ?? null,
    subTaskType: record?.subTaskType ?? null,
    prompts: record?.prompts ?? record?.prompt ?? null,
    modelId: record?.modelId ?? null,
    width: record?.width ?? null,
    height: record?.height ?? null,
    picNum: record?.picNum ?? null,
    works: works.map(item => normalizeWorksItem(item, origin)),
    raw: record,
  }
}

function combineSignals(...signals) {
  const list = signals.filter(Boolean)
  if (list.length === 0) return undefined
  if (list.length === 1) return list[0]
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") return AbortSignal.any(list)
  const controller = new AbortController()
  for (const signal of list) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      break
    }
    signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true })
  }
  return controller.signal
}

export function createMediaClient(credential, { origin = DESIGN_ORIGIN, fetchImpl = globalThis.fetch, run = (task) => task(), timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, signal: clientSignal } = {}) {
  const headers = authHeaders(credential)

  async function call(path, { method = "GET", body, query, signal } = {}) {
    const effectiveSignal = combineSignals(clientSignal, signal)
    if (effectiveSignal?.aborted) throw effectiveSignal.reason ?? abortError()
    return run(async () => {
      if (effectiveSignal?.aborted) throw effectiveSignal.reason ?? abortError()
      const response = await fetchWithTimeout(`${origin}/api${path}${buildQuery(query)}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        ...(effectiveSignal ? { signal: effectiveSignal } : {}),
      }, { timeoutMs, signal: effectiveSignal, fetchImpl })
      const text = await readTextWithTimeout(response, { firstPacketTimeoutMs: timeoutMs, idleTimeoutMs: timeoutMs, signal: effectiveSignal })
      let payload = null
      try {
        payload = text ? JSON.parse(text) : null
      } catch {
        if (!response.ok) throw errorFromResponse(response, text, null)
        throw new DesignApiError(`接口返回非 JSON：${path}`, { status: 502, payload: text.slice(0, 500) })
      }
      if (!response.ok) throw errorFromResponse(response, text, payload)
      if (isBusinessFailure(payload)) throw businessErrorFromPayload(payload, text, response)
      return payload?.data ?? payload
    })
  }

  async function createImageTask({
    modelId,
    model,
    prompt,
    clarity = "1K",
    ratio = "1_1",
    count = 1,
    referenceFileIds = [],
    width,
    height,
    source,
    entry,
    generateMode = "INTELLIGENT",
  } = {}) {
    if (!modelId) throw new DesignApiError("createImageTask 需要 modelId", { code: "MISSING_MODEL" })
    if (!prompt) throw new DesignApiError("createImageTask 需要 prompt", { code: "MISSING_PROMPT" })
    const hasReference = referenceFileIds.length > 0
    const imageConstraint = model?.modelConstraints?.[0]?.imageGenConstraint
    const resolvedClarity = allowedChoice(imageConstraint?.resolutionConfig, clarity)
    const resolvedRatio = allowedChoice(imageConstraint?.aspectRatioConfig, ratio)
    const size = model ? resolveImageSize(model, { clarity: resolvedClarity, ratio: resolvedRatio, hasReference }) : width && height ? { width, height } : null
    if (!size) throw new DesignApiError("createImageTask 需要 model 或 width/height，否则服务端会生成正方形图", { code: "MISSING_SIZE" })
    const body = {
      modelId,
      workType: "image",
      prompts: prompt,
      clarity: resolvedClarity,
      ratio: resolvedRatio,
      picNum: count,
      ...(size ? size : {}),
      ...(source ? { source } : {}),
      ...(entry ? { entry } : {}),
      ...(generateMode ? { generateMode } : {}),
    }
    if (hasReference) {
      body.picOriginalFiles = referenceFileIds.map(fileId => ({ fileId }))
      body.picFileId = referenceFileIds[0]
      body.picFileType = "oss"
    }
    const data = await call("/v1/aigc/records/integrateGenerate", { method: "POST", body })
    return { publicId: data?.publicId ?? null, raw: data }
  }

  async function createVideoTask({
    modelId,
    prompt,
    clarity = "720P",
    duration = 5,
    ratio = "16_9",
    firstFrameFileId,
    lastFrameFileId,
    referenceVideoUrls = [],
    segments = [],
    enableAudio = false,
    enableMultiShots = false,
    source,
    entry,
    generateMode = "INTELLIGENT",
  } = {}) {
    if (!modelId) throw new DesignApiError("createVideoTask 需要 modelId", { code: "MISSING_MODEL" })
    if (!prompt) throw new DesignApiError("createVideoTask 需要 prompt", { code: "MISSING_PROMPT" })
    const videoGenerateType = segments.length ? "MF2V" : referenceVideoUrls.length ? "V2V" : firstFrameFileId || lastFrameFileId ? "I2V" : "T2V"
    const body = {
      modelId,
      workType: "video",
      prompt,
      clarity,
      duration,
      ratio,
      videoGenerateType,
      enableAudio,
      enableMultiShots,
      picFileId: firstFrameFileId ?? null,
      lastFrameFileId: lastFrameFileId ?? null,
      ...(source ? { source } : {}),
      ...(entry ? { entry } : {}),
      ...(generateMode ? { generateMode } : {}),
    }
    if (referenceVideoUrls.length) body.referenceVideoUrls = referenceVideoUrls
    if (segments.length) body.segments = segments
    const data = await call("/v1/aigc/records/integrateGenerateVideo", { method: "POST", body })
    return { publicId: data?.publicId ?? null, raw: data }
  }

  async function getTaskDetail(publicId, { signal } = {}) {
    if (!publicId) throw new DesignApiError("getTaskDetail 需要 publicId", { code: "MISSING_PUBLIC_ID" })
    return call("/v1/aigc/records/detail", { query: { publicId }, signal })
  }

  async function getTaskStatus(publicId, { signal } = {}) {
    return normalizeRecord(await getTaskDetail(publicId, { signal }), origin)
  }

  async function waitForTask(publicId, { intervalMs = 3000, timeoutMs = 600000, signal } = {}) {
    const startedAt = Date.now()
    for (;;) {
      const status = await getTaskStatus(publicId, { signal })
      if (status.finished) return status
      if (status.failed) {
        const raw = status.raw && typeof status.raw === "object" ? status.raw : {}
        const detail = [raw.failMsg, raw.fail_msg, raw.errorMsg, raw.error_msg, raw.message].find((value) => typeof value === "string" && value) || ""
        throw new DesignApiError(detail || `任务失败：${publicId}`, { code: "TASK_FAILED", payload: status.raw })
      }
      if (Date.now() - startedAt > timeoutMs) throw new DesignApiError(`任务超时：${publicId}`, { code: "TASK_TIMEOUT", status: 504, payload: status.raw })
      await sleep(intervalMs, signal)
    }
  }

  async function listIntegrateModels({ genType = "", pageNo = 1, pageSize = 100 } = {}, { signal } = {}) {
    return call("/v1/aigc/model/listIntegrateModel/new", { method: "POST", body: { genType, pageNo, pageSize }, signal })
  }

  async function findModel(publicId, options) {
    const groups = await listIntegrateModels(options)
    for (const models of Object.values(groups ?? {})) {
      const found = (models ?? []).find(model => model.publicId === publicId)
      if (found) return found
    }
    return null
  }

  async function listMyRecords({ pageNo = 1, pageSize = 20 } = {}) {
    return call("/v1/aigc/records/listMyRecord", { method: "POST", body: { pageNo, pageSize } })
  }

  async function listGenerating({ pageNo = 1, pageSize = 20 } = {}) {
    return call("/v1/aigc/records/listGenerating", { query: { pageNo, pageSize } })
  }

  async function getPointBalance() {
    return call("/point/getPoint")
  }

  return {
    createImageTask,
    createVideoTask,
    getTaskDetail,
    getTaskStatus,
    waitForTask,
    listIntegrateModels,
    findModel,
    listMyRecords,
    listGenerating,
    getPointBalance,
  }
}

export function createImageTask(credential, params, options) {
  return createMediaClient(credential, options).createImageTask(params)
}

export function createVideoTask(credential, params, options) {
  return createMediaClient(credential, options).createVideoTask(params)
}

export function getTaskDetail(credential, publicId, options) {
  return createMediaClient(credential, options).getTaskDetail(publicId)
}

export function getTaskStatus(credential, publicId, waitOptions, options) {
  return createMediaClient(credential, options).getTaskStatus(publicId, waitOptions)
}

export function waitForTask(credential, publicId, waitOptions, options) {
  return createMediaClient(credential, options).waitForTask(publicId, waitOptions)
}

export function listIntegrateModels(credential, params, options) {
  return createMediaClient(credential, options).listIntegrateModels(params)
}

export function listMyRecords(credential, params, options) {
  return createMediaClient(credential, options).listMyRecords(params)
}

export function listGenerating(credential, params, options) {
  return createMediaClient(credential, options).listGenerating(params)
}

export function getPointBalance(credential, options) {
  return createMediaClient(credential, options).getPointBalance()
}
