const KILO = 1024
const MEGA = 1024 * 1024
const SEPARATOR_PATTERN = /[\s,\u00a0\u2009，]/g
const NUMBER_PATTERN = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/
const SNIPPET_LIMIT = 200

export const DISPLAY = Object.freeze({
  exhausted: "已用尽",
  unavailable: "无可用额度",
  noLimit: "未设上限",
  missing: "未提供额度数据",
})

export function isPayloadObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function payloadSnippet(value) {
  let text
  try {
    text = typeof value === "string" ? value : JSON.stringify(value)
  } catch {
    text = String(value)
  }
  const snippet = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, SNIPPET_LIMIT)
  return snippet || "上游返回了空内容"
}

function readAmount(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? { amount: value, text: String(value) } : null
  }
  if (value === null || value === undefined) return null
  let text = String(value).trim().replace(SEPARATOR_PATTERN, "")
  if (!text) return null
  const multiplier = /k$/i.test(text) ? KILO : /m$/i.test(text) ? MEGA : 1
  text = text.replace(/[km]$/i, "").replace(/^[^\d+-.]+/, "").replace(/[^\d.eE+-]+$/, "")
  if (!NUMBER_PATTERN.test(text)) return null
  const amount = Number(text) * multiplier
  if (!Number.isFinite(amount)) return null
  return { amount, text: multiplier === 1 ? text : String(amount) }
}

export function normalizeAmount(value) {
  const reading = readAmount(value)
  return reading === null ? null : reading.amount
}

function plainDecimalText(text) {
  let plain = text.replace(/^\+/, "")
  plain = plain.replace(/^(-?)0+(?=\d)/, "$1")
  if (plain.startsWith(".")) plain = `0${plain}`
  if (plain.startsWith("-.")) plain = `-0${plain.slice(1)}`
  if (plain.endsWith(".")) plain = plain.slice(0, -1)
  return plain === "" || plain === "-" ? "0" : plain
}

export function balanceTextOf(balance) {
  if (balance === null || balance === undefined || balance === "") return ""
  const amount = Number(balance)
  if (!Number.isFinite(amount)) return ""
  return Number.isInteger(amount) ? String(amount) : plainDecimalText(String(amount))
}

function percentOf(used, limit) {
  if (!(limit > 0)) return 0
  return Math.round((used / limit) * 10000) / 100
}

export function balanceWindowOf({ name, unit, balance, balanceText = "" }) {
  const text = String(balanceText ?? "")
  return { name, balance, balanceText: text || balanceTextOf(balance), unit }
}

export function textWindowOf({ name, unit, display }) {
  return { name, unit, display }
}

export function barWindowOf({ name, unit, limit, amount }) {
  return { name, amount, limit, used: Math.max(0, percentOf(amount, limit)), unit }
}

export function quotaWindowsOf({ name, unit, balance = null, balanceText = "", amount = null, limit = null, quotaEnabled }) {
  if (balance !== null) return [balanceWindowOf({ name, unit, balance, balanceText })]
  const activeLimit = quotaEnabled === false ? null : limit
  if (activeLimit === null) {
    if (amount === null) return [textWindowOf({ name, unit, display: DISPLAY.missing })]
    return []
  }
  if (activeLimit > 0) {
    if (amount === null) return []
    return [barWindowOf({ name, unit, limit: activeLimit, amount })]
  }
  if (activeLimit === 0) {
    return [textWindowOf({ name, unit, display: amount !== null && amount > 0 ? DISPLAY.exhausted : DISPLAY.unavailable })]
  }
  return [textWindowOf({ name, unit, display: DISPLAY.noLimit })]
}
