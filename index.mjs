import { readFileSync } from "node:fs"
import { configHook, loaderHook, methodsHook, modelsHook, usageHook } from "./src/hooks.mjs"
import { checkinHook } from "./src/checkin.mjs"
import { PROVIDER } from "./src/context.mjs"
import { providerManifest } from "./src/manifest.mjs"

const manifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
const provider = providerManifest(PROVIDER)

export const DDesignAuthPlugin = async () => ({
  config: configHook(),
  auth: { provider: PROVIDER, icon: manifest.magpie.icon, maxConcurrency: provider.maxConcurrency, methods: methodsHook(), loader: loaderHook(), usage: usageHook(), checkin: checkinHook() },
  provider: { id: PROVIDER, models: modelsHook() },
})
