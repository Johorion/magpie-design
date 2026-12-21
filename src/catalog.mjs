// Model catalog helpers and the dynamic media catalog cache (TTL + single-flight + last-good).

import { MODELS } from "./context.mjs"
import { envNumber } from "./http.mjs"

const GROUP_SUFFIX = /\s*\((?:V2V\/I2V|I2V\/V2V|V2V|I2V|I2I)\)$/i

export const DEFAULT_CATALOG_TTL_MS = 5 * 60_000
export const ONE_MILLION = 1_000_000
export const MODEL_TAG_MAX = 16
export const KNOWN_UNAVAILABLE_MODEL_IDS = Object.freeze(["自由灵感模版 (I2I)-image", "deepseek-v4.1-flash-1017"])
const KNOWN_UNAVAILABLE_API_IDS = Object.freeze(["zi_you_ling_gan", "deepseek-v4.1-flash-1017"])

export function idKeyOf(value) {
  return String(value ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
}

export function isKnownUnavailableModel(model) {
  if (!model || typeof model !== "object") return false
  return KNOWN_UNAVAILABLE_MODEL_IDS.includes(model.id) || KNOWN_UNAVAILABLE_API_IDS.includes(model.apiId)
}

/** Account-visible static catalog: known-broken models are dropped unless nothing would remain. */
export function selectableModels(models) {
  const list = (Array.isArray(models) ? models : []).filter((model) => model && typeof model === "object")
  const filtered = list.filter((model) => !isKnownUnavailableModel(model))
  return filtered.length > 0 ? filtered : list
}

function keyCandidatesOf(modelId) {
  const raw = String(modelId ?? "").trim()
  if (!raw) return []
  const strippedImage = raw.replace(/-image$/i, "")
  const strippedGroup = raw.replace(GROUP_SUFFIX, "")
  const strippedBoth = strippedImage.replace(GROUP_SUFFIX, "")
  return [raw, strippedImage, strippedGroup, strippedBoth]
}

function matchesModel(model, candidates) {
  if (candidates.includes(model.id) || candidates.includes(model.name) || candidates.includes(model.apiId)) return true
  return Array.isArray(model.aliases) && model.aliases.some((alias) => candidates.includes(alias))
}

export function apiIdOf(modelId) {
  const raw = String(modelId ?? "").trim()
  if (!raw) return ""
  const found = MODELS.find((model) => matchesModel(model, keyCandidatesOf(raw)))
  if (found) return found.apiId
  if (raw.includes("::")) return apiIdOf(raw.split("::")[0])
  return raw
}

export function catalogModelOf(modelId) {
  const raw = String(modelId ?? "").trim()
  if (!raw) return null
  return MODELS.find((model) => matchesModel(model, keyCandidatesOf(raw))) ?? null
}

/**
 * Normalize any known request key (public id / display name / apiId / legacy alias)
 * to the catalog public id. Unknown values are returned trimmed unchanged.
 */
export function publicModelIdOf(modelId) {
  const raw = String(modelId ?? "").trim()
  if (!raw) return ""
  const found = catalogModelOf(raw)
  if (found) return found.id
  if (raw.includes("::")) return publicModelIdOf(raw.split("::")[0])
  return raw
}

/**
 * Upstream model values that count as an echo of the requested model
 * (kept for alias recognition and compatibility; response rewriting now
 * always writes the requested public id on chat completions).
 */
export function equivalentEchoModelSet(requestedModel) {
  const raw = String(requestedModel ?? "").trim()
  const set = new Set()
  if (!raw) return set
  const add = (value) => {
    const text = String(value ?? "").trim().toLowerCase()
    if (text) set.add(text)
  }
  add(raw)
  add(apiIdOf(raw))
  const publicId = publicModelIdOf(raw)
  add(publicId)
  const found = catalogModelOf(publicId)
  if (found) {
    add(found.id)
    add(found.name)
    add(found.apiId)
    for (const alias of found.aliases ?? []) add(alias)
    add(apiIdOf(found.id))
    add(apiIdOf(found.name))
  }
  return set
}

export function isEchoOfRequested(value, requestedModel) {
  if (typeof value !== "string") return false
  return equivalentEchoModelSet(requestedModel).has(value.trim().toLowerCase())
}

export function staticMediaModelOf(modelId, kind = "") {
  const raw = String(modelId ?? "").trim()
  if (!raw) return null
  const wantedKind = kind === "image" || kind === "video" ? kind : ""
  return MODELS.find((model) =>
    model.kind !== "text" &&
    (!wantedKind || model.kind === wantedKind) &&
    (model.apiId === raw || model.id === raw || model.name === raw || (model.aliases ?? []).includes(raw) || apiIdOf(raw) === model.apiId),
  ) ?? null
}

const BLOCKED_STATUS = /^(delisted|disabled|hidden|unavailable|offline|inactive|blocked|forbidden|removed|deleted|archived|expired|suspended|unpublished|下架|已下架|已删除|禁用|隐藏)$/i
const NEGATIVE_FLAGS = ["visible", "accessible", "available", "enabled", "enable", "show", "display", "active", "allowed", "authorized", "permitted", "usable", "canUse", "canUseModel", "isAvailable", "isEnabled", "isEnable", "isVisible", "isActive", "isShow", "isDisplay", "isAccessible", "isUsable", "isAllowed", "isPublic"]
const BLOCKING_FLAGS = ["hidden", "disabled", "delisted", "deleted", "blocked", "forbidden", "removed", "inactive", "unpublished", "archived", "isHidden", "isDisabled", "isDelisted", "isDeleted", "isBlocked", "isForbidden", "isRemoved"]
const RESTRICTED_FLAGS = ["vipOnly", "memberOnly", "needVip", "requiresVip", "paidOnly", "needMember", "requiresMember", "vip_only", "member_only", "paid_only", "onlyVip", "onlyMember", "needVIP", "vipRequired", "memberRequired"]
const RESTRICTED_LEVEL = /^(vip|member|paid|premium|pro|plus|team|enterprise)$/i
const PAID_PLAN_PATTERN = /(vip|会员|专业|旗舰|企业|pro|plus|max|premium|paid)/i
const TEAM_PAID_PATTERN = /(vip|会员|付费|paid|premium|subscriber)/i
const PAID_BOOLEAN_KEYS = ["isVip", "vip", "isVipUser", "isMember", "member", "isPaid", "paid", "hasSubscription", "isPremium", "premium", "isPro", "pro", "isSubscriber", "subscriber"]
const VIP_LEVEL_KEYS = ["vipLevel", "memberLevel", "vip_level", "member_level", "vipGrade", "memberGrade"]
const ROW_CANDIDATE_FIELDS = ["value", "id", "model", "modelId", "apiId", "publicId", "name", "label", "displayName", "title"]

function fieldValue(obj, key) {
  if (!obj || typeof obj !== "object") return undefined
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key]
  const lower = key.toLowerCase()
  for (const [name, value] of Object.entries(obj)) {
    if (name.toLowerCase() === lower) return value
  }
  return undefined
}

function trimmedText(value) {
  return typeof value === "string" && value.trim() ? value.trim() : ""
}

const isFalsyFlag = (value) => {
  if (value === false || value === 0) return true
  if (typeof value === "string") {
    const text = value.trim().toLowerCase()
    return text === "false" || text === "0" || text === "no" || text === "off"
  }
  return false
}
const isTruthyFlag = (value) => {
  if (value === true || value === 1) return true
  if (typeof value === "string") {
    const text = value.trim().toLowerCase()
    return text === "true" || text === "1" || text === "yes" || text === "on"
  }
  return false
}

export function rowRequiresPaid(row) {
  if (!row || typeof row !== "object") return false
  const presentation = row.presentation && typeof row.presentation === "object" ? row.presentation : null
  for (const source of [row, presentation]) {
    if (!source) continue
    if (RESTRICTED_FLAGS.some((key) => isTruthyFlag(fieldValue(source, key)))) return true
    const level = fieldValue(source, "accessLevel")
    if (typeof level === "string" && RESTRICTED_LEVEL.test(level.trim())) return true
  }
  return false
}

export function rowIsAvailable(row, { paid = false } = {}) {
  if (!row || typeof row !== "object") return false
  const presentation = row.presentation && typeof row.presentation === "object" ? row.presentation : null
  for (const source of [row, presentation]) {
    if (!source) continue
    if (NEGATIVE_FLAGS.some((key) => isFalsyFlag(fieldValue(source, key)))) return false
    if (BLOCKING_FLAGS.some((key) => isTruthyFlag(fieldValue(source, key)))) return false
    for (const key of ["status", "state"]) {
      const value = fieldValue(source, key)
      if (typeof value === "string" && BLOCKED_STATUS.test(value.trim())) return false
    }
    for (const key of ["permission", "access", "accessStatus"]) {
      const value = fieldValue(source, key)
      if (typeof value === "string") {
        const text = value.trim()
        if (BLOCKED_STATUS.test(text) || /^(denied|forbidden|none|no|disabled|delisted|hidden|restricted|unavailable|blocked|deleted|inactive|expired)$/i.test(text)) return false
      }
      if (isFalsyFlag(value)) return false
    }
  }
  return paid || !rowRequiresPaid(row)
}

function paidLevelOf(data) {
  for (const key of VIP_LEVEL_KEYS) {
    const value = fieldValue(data, key)
    if (value === undefined || value === null || value === "") continue
    if (typeof value === "boolean") {
      if (value) return true
      continue
    }
    if (typeof value === "number") {
      if (Number.isFinite(value) && value > 0) return true
      continue
    }
    if (typeof value === "string") {
      const text = value.trim()
      if (!text) continue
      const numeric = Number(text)
      if (Number.isFinite(numeric)) {
        if (numeric > 0) return true
        continue
      }
      if (PAID_PLAN_PATTERN.test(text)) return true
    }
  }
  return null
}

export function accountEntitlementsOf(user) {
  const data = user && typeof user === "object" ? user : {}
  for (const key of PAID_BOOLEAN_KEYS) {
    if (isTruthyFlag(fieldValue(data, key))) return { paid: true }
  }
  if (paidLevelOf(data) === true) return { paid: true }
  const effective = trimmedText(fieldValue(data, "effectiveMemberName"))
  if (effective) return { paid: PAID_PLAN_PATTERN.test(effective) }
  for (const key of ["memberName", "vipName", "planName"]) {
    const name = trimmedText(fieldValue(data, key))
    if (name && PAID_PLAN_PATTERN.test(name)) return { paid: true }
  }
  const team = trimmedText(fieldValue(data, "teamName")) || trimmedText(fieldValue(data.currentLoginTeam, "teamName"))
  return { paid: Boolean(team && TEAM_PAID_PATTERN.test(team)) }
}

function rowKeySet(row) {
  const keys = new Set()
  for (const field of ROW_CANDIDATE_FIELDS) {
    const raw = row?.[field]
    if (typeof raw !== "string") continue
    const text = raw.trim().toLowerCase()
    if (!text) continue
    const bare = text.split("::")[0]
    keys.add(text)
    keys.add(bare)
    const normalized = idKeyOf(bare)
    if (normalized) keys.add(`key:${normalized}`)
  }
  return keys
}

export function matchCatalogModel(models, row) {
  const keys = rowKeySet(row)
  if (keys.size === 0) return null
  for (const model of Array.isArray(models) ? models : []) {
    if (!model) continue
    const values = [model.id, model.apiId, model.name, ...(Array.isArray(model.aliases) ? model.aliases : [])]
    for (const value of values) {
      const raw = String(value ?? "").trim().toLowerCase()
      if (!raw) continue
      const bare = raw.split("::")[0]
      if (keys.has(raw) || keys.has(bare)) return model
      const normalized = idKeyOf(bare)
      if (normalized && keys.has(`key:${normalized}`)) return model
    }
  }
  return null
}

export function catalogRowsOf(payload) {
  if (Array.isArray(payload)) return payload.filter((item) => item && typeof item === "object")
  if (!payload || typeof payload !== "object") return []
  const arrayKeys = ["data", "models", "modelList", "availableModels", "list", "items", "result", "records", "rows"]
  const innerKeys = ["data", "models", "modelList", "availableModels", "list", "items", "records", "rows"]
  for (const key of arrayKeys) {
    const value = payload[key]
    if (Array.isArray(value)) {
      const rows = value.filter((item) => item && typeof item === "object")
      if (rows.length > 0) return rows
    } else if (value && typeof value === "object") {
      for (const inner of innerKeys) {
        if (Array.isArray(value[inner])) {
          const rows = value[inner].filter((item) => item && typeof item === "object")
          if (rows.length > 0) return rows
        }
      }
      const entries = Object.entries(value)
      if (entries.length > 0 && entries.every(([, item]) => item && typeof item === "object" && !Array.isArray(item))) {
        return entries.map(([keyName, item]) => (item.id || item.value ? item : { id: keyName, ...item }))
      }
    }
  }
  return []
}

export function mediaRowsOf(groups) {
  if (!groups) return []
  if (Array.isArray(groups)) {
    return groups.flatMap((item) => {
      if (!item || typeof item !== "object") return []
      if (Array.isArray(item.models)) return item.models.filter((row) => row && typeof row === "object")
      if (Array.isArray(item.list)) return item.list.filter((row) => row && typeof row === "object")
      return [item]
    })
  }
  if (typeof groups !== "object") return []
  const rows = []
  for (const value of Object.values(groups)) {
    if (Array.isArray(value)) {
      rows.push(...value.filter((row) => row && typeof row === "object"))
    } else if (value && typeof value === "object") {
      if (Array.isArray(value.models)) rows.push(...value.models.filter((row) => row && typeof row === "object"))
      else if (Array.isArray(value.list)) rows.push(...value.list.filter((row) => row && typeof row === "object"))
      else if (typeof value.publicId === "string") rows.push(value)
    }
  }
  return rows
}

export function rowHasImageConstraints(row) {
  const list = Array.isArray(row?.modelConstraints) ? row.modelConstraints : []
  return list.some((item) => Boolean(item?.imageGenConstraint?.extra?.whConfig))
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === "") return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

function positiveNumber(value) {
  const number = finiteNumber(value)
  return number !== undefined && number > 0 ? number : undefined
}

export function liveOverridesOf(row) {
  if (!row || typeof row !== "object") return {}
  const overrides = {}
  const context = positiveNumber(row.maxContextLength ?? row.max_input_tokens ?? row.maxInputTokens ?? row.contextLength ?? row.context_length)
  const output = positiveNumber(row.maxOutputLength ?? row.max_output_tokens ?? row.maxOutputTokens ?? row.max_tokens ?? row.outputLength)
  if (context !== undefined) overrides.context = context
  if (output !== undefined) overrides.output = output
  const costInput = finiteNumber(row.costInput ?? row.cost_input ?? row.cost?.input)
  const costOutput = finiteNumber(row.costOutput ?? row.cost_output ?? row.cost?.output)
  if (costInput !== undefined && costOutput !== undefined) overrides.cost = { input: costInput, output: costOutput }
  const rate = positiveNumber(row.usageMultiplier ?? row.presentation?.usageMultiplier)
  if (rate !== undefined) overrides.rate = rate
  if (row.free === true || row.isFree === true || row.presentation?.free === true) overrides.free = true
  if (typeof row.tag === "string" && row.tag.trim()) overrides.tag = row.tag.trim()
  return overrides
}

export function createCatalogCache({ ttlMs = envNumber("DDESIGN_CATALOG_TTL_MS", DEFAULT_CATALOG_TTL_MS, { min: 0 }), now = Date.now } = {}) {
  const ttl = Math.max(0, Number(ttlMs) || 0)
  const entries = new Map()
  const inflight = new Map()

  return {
    ttlMs: ttl,

    async get(key, load) {
      const entry = entries.get(key)
      const ageMs = entry ? Math.max(0, now() - entry.fetchedAt) : Infinity
      if (entry && ageMs < ttl) return { value: entry.value, source: "cache", stale: false, ageMs }
      let pending = inflight.get(key)
      if (!pending) {
        pending = Promise.resolve()
          .then(load)
          .then((value) => {
            entries.set(key, { value, fetchedAt: now() })
            return { value, source: "upstream", stale: false, ageMs: 0 }
          })
          .finally(() => {
            if (inflight.get(key) === pending) inflight.delete(key)
          })
        inflight.set(key, pending)
      }
      try {
        return await pending
      } catch (error) {
        const last = entries.get(key)
        if (last) return { value: last.value, source: "last-good", stale: true, ageMs: Math.max(0, now() - last.fetchedAt), error }
        throw error
      }
    },

    invalidate(key) {
      entries.delete(key)
    },

    clear() {
      entries.clear()
    },

    get size() {
      return entries.size
    },

    get pending() {
      return inflight.size
    },
  }
}
