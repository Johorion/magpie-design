import { existsSync } from "node:fs"
import { join } from "node:path"
import { findChromiumBrowser, launchChromiumLoginWindow } from "./browser-runtime.mjs"
import { LOGIN_URL } from "./context.mjs"

const PROFILE_PREFIX = "magpie-ddesign-"
const START_TIMEOUT_MS = 30_000
const LOGIN_TIMEOUT_MS = 5 * 60_000
const LOGIN_EXTRA_ARGUMENTS = ["--no-proxy-server", "--lang=zh-CN"]

export function browserCandidates(environment = process.env, platformName = process.platform) {
  const candidates = []
  if (environment?.DDESIGN_BROWSER) candidates.push(environment.DDESIGN_BROWSER)
  if (platformName === "win32") {
    for (const root of [environment.LOCALAPPDATA, environment.PROGRAMFILES, environment["PROGRAMFILES(X86)"]].filter(Boolean)) {
      candidates.push(join(root, "Google", "Chrome", "Application", "chrome.exe"))
      candidates.push(join(root, "Microsoft", "Edge", "Application", "msedge.exe"))
      candidates.push(join(root, "Chromium", "Application", "chrome.exe"))
    }
  } else if (platformName === "darwin") {
    for (const name of ["Google Chrome", "Microsoft Edge", "Chromium"]) candidates.push(`/Applications/${name}.app/Contents/MacOS/${name}`)
  } else {
    candidates.push("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge")
  }
  return [...new Set(candidates)].filter((candidate) => existsSync(candidate))
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function readCookies(port) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const page = targets.find((target) => target.type === "page" && String(target.url).includes("d.design")) || targets.find((target) => target.type === "page")
  if (!page) return null
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true })
    socket.addEventListener("error", () => reject(new Error("CDP WebSocket 连接失败")), { once: true })
  })
  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP 读取超时")), 10_000)
      socket.addEventListener("message", (event) => {
        const message = JSON.parse(String(event.data))
        if (message.id !== 1) return
        clearTimeout(timer)
        resolve(message?.result?.cookies ?? [])
      })
      socket.send(JSON.stringify({ id: 1, method: "Network.getAllCookies" }))
    })
    const cookies = result.filter((cookie) => String(cookie.domain).includes("d.design"))
    if (cookies.length === 0) return null
    const cookie = cookies.map((item) => `${item.name}=${item.value}`).join("; ")
    const csrf = cookies.find((item) => item.name === "XSRF-TOKEN")?.value ?? ""
    return { cookie, csrf }
  } finally {
    socket.close()
  }
}

export async function browserLogin({ url = LOGIN_URL, timeoutMs = LOGIN_TIMEOUT_MS, startTimeoutMs = START_TIMEOUT_MS, environment = process.env, platformName = process.platform, verifyToken = async () => ({ ok: true }), signal } = {}) {
  const executable = (environment === process.env ? findChromiumBrowser({ platform: platformName, env: environment, overridePath: environment.DDESIGN_BROWSER }) : "") || browserCandidates(environment, platformName)[0]
  if (!executable) return { type: "failed", error: "没有找到 Chromium 浏览器。装 Chrome / Edge，或设置 DDESIGN_BROWSER。" }
  let loginWindow
  try {
    loginWindow = await launchChromiumLoginWindow({
      url,
      executable,
      profilePrefix: PROFILE_PREFIX,
      startupTimeoutMs: startTimeoutMs,
      platform: platformName,
      extraArguments: LOGIN_EXTRA_ARGUMENTS,
      signal,
    })
  } catch (error) {
    if (signal?.aborted) return { type: "failed", error: "登录已取消" }
    return { type: "failed", error: `浏览器没有就绪：${String(error?.message ?? error)}` }
  }
  try {
    const loginDeadline = Date.now() + timeoutMs
    let lastError = ""
    while (Date.now() < loginDeadline) {
      if (signal?.aborted) return { type: "failed", error: "登录已取消" }
      try {
        const cookies = await readCookies(loginWindow.port)
        if (cookies) {
          const verification = await verifyToken(cookies, { signal })
          if (verification?.ok) return { type: "success", access: cookies.cookie, metadata: { cookie: cookies.cookie, csrf: cookies.csrf } }
          lastError = String(verification?.message ?? "")
        }
      } catch (error) { lastError = String(error?.message ?? error) }
      await sleep(1000)
    }
    return { type: "failed", error: lastError || "等待登录超时，请在浏览器里完成堆友登录。" }
  } finally { await loginWindow.stop() }
}
