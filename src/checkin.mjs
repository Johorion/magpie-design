import { claimDailyCheckin, claimTask, readPointTasks } from "./points.mjs"
import { readCredential } from "./credential.mjs"

export function checkinHook() {
  return async (getAuth) => {
    const credential = readCredential(await getAuth())
    if (!credential.cookie) return { outcome: "failed", message: "堆友未登录", signIn: "expired" }
    try {
      const tasks = await readPointTasks(credential)
      const daily = await claimDailyCheckin(credential, { tasks })
      let credit = daily.claimed ? Number(daily.pointCount ?? 0) : 0
      const grantedTasks = []
      if (daily.claimed) grantedTasks.push("每日登录")
      for (const task of tasks) {
        if (task.state === "FINISHED" || task.actionType === "EVERYDAY_LOGIN") continue
        try {
          const result = await claimTask(credential, task.actionType)
          if (result.granted) {
            credit += Number(result.pointCount ?? 0)
            grantedTasks.push(task.name)
          }
        } catch {}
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
      return { outcome: "failed", message: String(error?.message ?? error) }
    }
  }
}
