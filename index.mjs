import { readFileSync } from "node:fs"
import { configHook, loaderHook, methodsHook, modelsHook, usageHook } from "./src/hooks.mjs"
import { checkinHook } from "./src/checkin.mjs"
import { EXPORT_ACTION, exportAccountsAction } from "./src/export-accounts.mjs"
import { PROVIDER } from "./src/context.mjs"
import { providerManifest } from "./src/manifest.mjs"
import { usageErrorOf } from "./src/errors.mjs"

const manifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
const provider = providerManifest(PROVIDER)
const PROVIDERS = Object.keys(manifest.magpie.providers ?? {})

function exportRedactEnabled(options = {}, env = process.env) {
  if (typeof options?.exportRedact === "boolean") return options.exportRedact
  return /^(1|true|yes|on)$/i.test(String(env?.DDESIGN_EXPORT_REDACT ?? "").trim())
}

export const DDesignAuthPlugin = async (_ctx = {}, options = {}) => {
  const withExportAction = (result) => ({ ...result, actions: [EXPORT_ACTION] })
  const usage = usageHook()
  return {
    config: configHook(),
    auth: {
      provider: PROVIDER,
      icon: manifest.magpie.icon,
      ...(provider.maxConcurrency ? { maxConcurrency: provider.maxConcurrency } : {}),
      methods: methodsHook(),
      loader: loaderHook(),
      usage: async (...args) => {
        try {
          return withExportAction(await usage(...args))
        } catch (error) {
          return withExportAction(usageErrorOf(error))
        }
      },
      action: async (_getAuth, _provider, { id } = {}) =>
        exportAccountsAction({ id, providers: PROVIDERS, home: options.homeDirectory, redact: exportRedactEnabled(options) }),
      checkin: checkinHook(options),
    },
    provider: { id: PROVIDER, models: modelsHook() },
  }
}
