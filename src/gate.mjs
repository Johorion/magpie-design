// Per-account request pacing, concurrency cap and cooldown shared by chat and media calls.
// The manifest does not declare maxConcurrency: the host limit was never measured, so this
// gate is a local safety default (1 concurrent upstream request, 250 ms spacing).

import { envNumber } from "./http.mjs"

export const DEFAULT_MAX_CONCURRENCY = 1
export const DEFAULT_MIN_INTERVAL_MS = 250
export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000
export const DEFAULT_RISK_COOLDOWN_MS = 10 * 60_000
export const DEFAULT_MAX_COOLDOWN_MS = 30 * 60_000

export function createRequestGate({
  maxConcurrency = envNumber("DDESIGN_MAX_CONCURRENCY", DEFAULT_MAX_CONCURRENCY, { min: 1 }),
  minIntervalMs = envNumber("DDESIGN_MIN_INTERVAL_MS", DEFAULT_MIN_INTERVAL_MS, { min: 0 }),
  rateLimitCooldownMs = envNumber("DDESIGN_RATE_LIMIT_COOLDOWN_MS", DEFAULT_RATE_LIMIT_COOLDOWN_MS, { min: 0 }),
  riskCooldownMs = envNumber("DDESIGN_RISK_COOLDOWN_MS", DEFAULT_RISK_COOLDOWN_MS, { min: 0 }),
  maxCooldownMs = envNumber("DDESIGN_MAX_COOLDOWN_MS", DEFAULT_MAX_COOLDOWN_MS, { min: 0 }),
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const limit = Math.max(1, Math.floor(Number(maxConcurrency) || 1))
  const spacing = Math.max(0, Number(minIntervalMs) || 0)
  const cap = Math.max(0, Number(maxCooldownMs) || 0)
  const rateBase = Math.max(0, Number(rateLimitCooldownMs) || 0)
  const riskBase = Math.max(0, Number(riskCooldownMs) || 0)

  let active = 0
  const waiters = []
  let lastStartAt = -Infinity
  let cooldownUntil = 0
  let riskStreak = 0
  let riskLastAt = 0
  let rateLimitCount = 0
  let riskCount = 0

  async function acquire() {
    if (active < limit && waiters.length === 0) {
      active += 1
    } else {
      await new Promise((resolve) => {
        waiters.push(() => {
          active += 1
          resolve()
        })
      })
    }
    let released = false
    const release = () => {
      if (released) return
      released = true
      active = Math.max(0, active - 1)
      const next = waiters.shift()
      if (next) next()
    }
    try {
      const wait = Math.max(0, lastStartAt + spacing - now())
      if (wait > 0) await sleep(wait)
      lastStartAt = now()
      return release
    } catch (error) {
      release()
      throw error
    }
  }

  function clampCooldown(ms) {
    const bounded = Math.max(1000, Math.ceil(Number(ms) || 0))
    return cap > 0 ? Math.min(cap, bounded) : bounded
  }

  return {
    maxConcurrency: limit,
    minIntervalMs: spacing,
    acquire,

    async run(task) {
      const release = await acquire()
      try {
        return await task()
      } finally {
        release()
      }
    },

    cooldownRemaining() {
      return Math.max(0, cooldownUntil - now())
    },

    noteRateLimit(retryAfterMs = 0) {
      const requested = Number(retryAfterMs) > 0 ? Number(retryAfterMs) : rateBase
      const duration = clampCooldown(requested)
      rateLimitCount += 1
      cooldownUntil = Math.max(cooldownUntil, now() + duration)
      return Math.max(0, cooldownUntil - now())
    },

    noteRisk() {
      const at = now()
      if (at - riskLastAt > Math.max(riskBase * 2, 60_000)) riskStreak = 0
      riskStreak += 1
      riskLastAt = at
      riskCount += 1
      const base = Math.max(0, riskBase)
      const grown = base > 0 ? Math.min(base * 2 ** (riskStreak - 1), Math.max(base, cap)) : 0
      const duration = clampCooldown(grown)
      cooldownUntil = Math.max(cooldownUntil, at + duration)
      return Math.max(0, cooldownUntil - at)
    },

    noteSuccess() {
      riskStreak = 0
    },

    reset() {
      active = 0
      waiters.length = 0
      lastStartAt = -Infinity
      cooldownUntil = 0
      riskStreak = 0
      riskLastAt = 0
      rateLimitCount = 0
      riskCount = 0
    },

    snapshot() {
      return { maxConcurrency: limit, minIntervalMs: spacing, active, waiting: waiters.length, lastStartAt, cooldownUntil, riskStreak, rateLimitCount, riskCount }
    },
  }
}
