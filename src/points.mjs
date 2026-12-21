import { WEB_BASE } from "./context.mjs"
import { businessErrorFromPayload, errorFromResponse, isBusinessFailure } from "./errors.mjs"
import { DEFAULT_REQUEST_TIMEOUT_MS, fetchWithTimeout, readTextWithTimeout } from "./http.mjs"

export const DAILY_CHECKIN_ACTION = "EVERYDAY_LOGIN"

const POINT_PATH = {
  tasks: "/api/point/queryPointTaskNew",
  finishTask: "/api/point/finishTask",
  balance: "/api/point/getPoint",
  expiringBalance: "/api/point/getExpiringBalance",
  recentPoint: "/api/point/getPointRecentPoint",
}

function buildHeaders(credential, hasBody) {
  const headers = { cookie: String(credential?.cookie ?? ""), accept: "application/json" }
  if (credential?.csrf) headers["x-csrf-token"] = String(credential.csrf)
  if (hasBody) headers["content-type"] = "application/json"
  return headers
}

async function requestPointApi(path, credential, { method = "GET", body, signal, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS } = {}) {
  if (!credential?.cookie) throw new Error("堆友登录态缺失")
  const hasBody = body !== undefined
  const response = await fetchWithTimeout(`${WEB_BASE}${path}`, {
    method,
    headers: buildHeaders(credential, hasBody),
    body: hasBody ? JSON.stringify(body) : undefined,
    ...(signal ? { signal } : {}),
  }, { timeoutMs, signal })
  const text = await readTextWithTimeout(response, { firstPacketTimeoutMs: timeoutMs, idleTimeoutMs: timeoutMs, signal })
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {
    payload = null
  }
  if (!response.ok) throw errorFromResponse(response, text, payload)
  if (isBusinessFailure(payload)) throw businessErrorFromPayload(payload, text, response)
  if (payload === null) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status })
  return payload.data ?? null
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export async function readPointTasks(credential, { signal } = {}) {
  const tasks = await requestPointApi(POINT_PATH.tasks, credential, { signal })
  return (Array.isArray(tasks) ? tasks : []).map((task) => ({
    actionType: String(task.code ?? ""),
    name: String(task.name ?? ""),
    taskType: String(task.taskType ?? ""),
    rewardCount: Number(task.rewardCount ?? 0),
    totalTimes: task.totalTimes ?? null,
    finishedTimes: task.finishedTimes ?? null,
    state: String(task.state ?? ""),
  }))
}

export function findDailyCheckinTask(tasks) {
  return (Array.isArray(tasks) ? tasks : []).find((task) => task.actionType === DAILY_CHECKIN_ACTION) ?? null
}

export async function claimTask(credential, actionType, { signal } = {}) {
  const result = await requestPointApi(POINT_PATH.finishTask, credential, {
    method: "POST",
    body: { actionType },
    signal,
  })
  return { granted: result?.givePoint === true, pointCount: result?.pointCount ?? null }
}

export async function claimDailyCheckin(credential, { signal, tasks } = {}) {
  const task = findDailyCheckinTask(tasks ?? await readPointTasks(credential, { signal }))
  if (!task) return { actionType: DAILY_CHECKIN_ACTION, claimed: false, reason: "task_not_listed", task: null, pointCount: null }
  if (task.state === "FINISHED") return { actionType: DAILY_CHECKIN_ACTION, claimed: false, reason: "already_finished", task, pointCount: null }
  const result = await claimTask(credential, DAILY_CHECKIN_ACTION, { signal })
  return {
    actionType: DAILY_CHECKIN_ACTION,
    claimed: result.granted,
    reason: result.granted ? "granted" : "not_granted",
    task,
    pointCount: result.pointCount,
  }
}

export async function readPointBalance(credential, { signal } = {}) {
  const balance = await requestPointApi(POINT_PATH.balance, credential, { signal })
  return {
    pointAccountId: balance?.pointAccountId ?? null,
    amount: numberOrNull(balance?.amount),
    coinAmount: numberOrNull(balance?.coinAmount),
    userId: balance?.userId ?? null,
    teamId: balance?.teamId ?? null,
  }
}

export async function readExpiringBalance(credential, { signal } = {}) {
  const balance = await requestPointApi(POINT_PATH.expiringBalance, credential, { signal })
  return { pointCount: balance?.pointCount ?? null, coinCount: balance?.coinCount ?? null }
}

export async function readRecentPoint(credential, { signal } = {}) {
  const recent = await requestPointApi(POINT_PATH.recentPoint, credential, { signal })
  return {
    pointCount: recent?.pointCount ?? null,
    pointExpireDate: recent?.pointExpireDate ?? null,
    coinCount: recent?.coinCount ?? null,
    coinExpireDate: recent?.coinExpireDate ?? null,
  }
}
