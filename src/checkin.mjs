import { claimDailyCheckin, claimTask, readPointTasks } from "./points.mjs"
import { readCredential } from "./credential.mjs"
import { isAuthEvidence } from "./errors.mjs"
import { redactText } from "./redact.mjs"

// Claiming extra point tasks (surveys, agent trials) is a risky action: it is off by
// default and only enabled with the plugin option checkinClaimTasks or env
// DDESIGN_CHECKIN_CLAIM_TASKS=1. The daily check-in itself is always attempted.
const REWARD_TASK_SKIP = new Set(["EVERYDAY_LOGIN"])
const CAPTCHA_PATTERN = /captcha|验证码|滑块|人机验证|拖动|图形验证|安全验证|verify[ _-]?(?:code|token|captcha)|challenge/i

export const CHECKIN_CAPTCHA_MESSAGE = "堆友签到需要人机验证（captcha），插件不代解验证码；请打开 https://d.design 手动完成签到"

export function requiresCaptcha(error) {
  if (!error) return false
  const fields = [error.message, error.code, typeof error.rawBody === "string" ? error.rawBody.slice(0, 500) : ""]
  return fields.some((value) => CAPTCHA_PATTERN.test(String(value ?? "")))
}

export function checkinClaimTasksEnabled(options = {}, env = process.env) {
  if (typeof options?.claimTasks === "boolean") return options.claimTasks
  if (typeof options?.checkinClaimTasks === "boolean") return options.checkinClaimTasks
  return /^(1|true|yes|on)$/i.test(String(env?.DDESIGN_CHECKIN_CLAIM_TASKS ?? "").trim())
}

export function checkinHook(options = {}) {
  return async (getAuth) => {
    const credential = readCredential(await getAuth())
    if (!credential.cookie) return { outcome: "failed", message: "堆友未登录", signIn: "expired" }
    try {
      const tasks = await readPointTasks(credential)
      const daily = await claimDailyCheckin(credential, { tasks })
      let credit = daily.claimed ? Number(daily.pointCount ?? 0) : 0
      const grantedTasks = []
      if (daily.claimed) grantedTasks.push("每日登录")
      if (checkinClaimTasksEnabled(options)) {
        for (const task of tasks) {
          if (task.state === "FINISHED" || REWARD_TASK_SKIP.has(task.actionType)) continue
          try {
            const result = await claimTask(credential, task.actionType)
            if (result.granted) {
              credit += Number(result.pointCount ?? 0)
              grantedTasks.push(task.name)
            }
          } catch (error) {
            if (requiresCaptcha(error)) throw error
          }
        }
      }
      if (grantedTasks.length > 0) {
        return { outcome: "claimed", credit, message: `已领取：${grantedTasks.join("、")}，+${credit} 堆豆` }
      }
      if (daily.reason === "already_finished") {
        return { outcome: "claimed", credit: 0, message: "今天已签到" }
      }
      if (daily.reason === "task_not_listed") {
        return { outcome: "inactive", message: "当前没有签到活动" }
      }
      return { outcome: "done", credit: 0, message: "暂无可领取任务" }
    } catch (error) {
      if (requiresCaptcha(error)) {
        return { outcome: "failed", message: CHECKIN_CAPTCHA_MESSAGE, captcha: true }
      }
      const message = redactText(String(error?.message ?? error))
      if (isAuthEvidence(error)) return { outcome: "failed", message, signIn: "expired" }
      return { outcome: "failed", message }
    }
  }
}
