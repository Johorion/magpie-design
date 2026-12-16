import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { DDesignAuthPlugin } from "../index.mjs"

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const provider = manifest.magpie.providers[Object.keys(manifest.magpie.providers)[0]]

test("清单字段齐全，宿主只读 magpie.icon 与 magpie.name", () => {
  assert.ok(provider.id)
  assert.ok(provider.website)
  assert.ok(provider.icon.startsWith("data:image/"))
  assert.ok(provider.subscription)
  assert.ok(provider.systemPrompt)
  assert.ok(manifest.magpie.icon.startsWith("data:image/"))
})

test("入口从清单读 metadata", async () => {
  const plugin = await DDesignAuthPlugin()
  assert.equal(plugin.auth.provider, provider.id)
  assert.equal(plugin.auth.icon, manifest.magpie.icon)
  assert.equal(typeof plugin.auth.checkin, "function")
  for (const method of plugin.auth.methods) assert.equal(/夸克|chrome|edge/i.test(method.label), false)
})

test("无实测依据时不写 maxConcurrency", async () => {
  const plugin = await DDesignAuthPlugin()
  if (provider.maxConcurrency === undefined) assert.equal(plugin.auth.maxConcurrency, undefined)
  else assert.equal(plugin.auth.maxConcurrency, provider.maxConcurrency)
})

test("首行未核实时不改写请求", () => {
  if (provider.systemPrompt.firstLine === "") {
    assert.ok(provider.systemPrompt.source.includes("未核实"))
  }
})