import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LOGIN_URL } from "./context.mjs"

const PROFILE_PREFIX = "magpie-ddesign-"
const START_TIMEOUT_MS = 30_000
const LOGIN_TIMEOUT_MS = 5 * 60_000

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
  const executable = browserCandidates(environment, platformName)[0]
  if (!executable) return { type: "failed", error: "没有找到 Chromium 浏览器。装 Chrome / Edge，或设置 DDESIGN_BROWSER。" }
  const profile = mkdtempSync(join(tmpdir(), PROFILE_PREFIX))
  const child = spawn(executable, ["--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking", "--disable-sync", "--disable-blink-features=AutomationControlled", "--exclude-switches=enable-automation", "--no-proxy-server", "--lang=zh-CN", url], { stdio: "ignore", windowsHide: false })
  const close = async () => {
    if (platformName === "win32" && child.pid) {
      try { spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true }) } catch {}
    }
    try { child.kill() } catch {}
    await sleep(300)
    try { rmSync(profile, { recursive: true, force: true }) } catch {}
  }
  try {
    const portFile = join(profile, "DevToolsActivePort")
    const deadline = Date.now() + startTimeoutMs
    let port = 0
    while (Date.now() < deadline) {
      if (signal?.aborted) return { type: "failed", error: "登录已取消" }
      if (existsSync(portFile)) {
        const value = Number(readFileSync(portFile, "utf8").split(/\r?\n/)[0])
        if (Number.isFinite(value) && value > 0) { port = value; break }
      }
      await sleep(200)
    }
    if (!port) return { type: "failed", error: "浏览器没有打开调试端口。" }
    const loginDeadline = Date.now() + timeoutMs
    let lastError = ""
    while (Date.now() < loginDeadline) {
      if (signal?.aborted) return { type: "failed", error: "登录已取消" }
      try {
        const cookies = await readCookies(port)
        if (cookies) {
          const verification = await verifyToken(cookies, { signal })
            if (verification?.ok) {
              // account 必须带出去：调用方要靠它算出每个账号唯一的 accountId，
              // 丢了就只能退回固定字符串，第二个账号会覆盖第一个。
              return {
                type: "success",
                access: cookies.cookie,
                account: verification.account ?? null,
                metadata: { cookie: cookies.cookie, csrf: cookies.csrf },
              }
            }
          lastError = String(verification?.message ?? "")
        }
      } catch (error) { lastError = String(error?.message ?? error) }
      await sleep(1000)
    }
    return { type: "failed", error: lastError || "等待登录超时，请在浏览器里完成堆友登录。" }
  } finally { await close() }
}
