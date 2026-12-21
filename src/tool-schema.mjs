// Normalizes OpenAI function-tool JSON Schema for upstreams that only accept the
// classic function-calling subset. d.design answers an empty HTTP 500 when a tool
// schema uses draft 2020-12 features such as $defs/$ref with nullable type arrays.
// This keeps names, descriptions, properties, required lists and validation hints;
// it only lowers unsupported keywords into plain JSON Schema.

const DROPPED_SCHEMA_KEYS = new Set([
  "$schema",
  "$defs",
  "definitions",
  "$id",
  "$comment",
  "title",
  "default",
  "examples",
  "example",
  "format",
  "not",
  "if",
  "then",
  "else",
  "dependentRequired",
  "dependentSchemas",
  "patternProperties",
  "propertyNames",
  "contains",
  "minContains",
  "maxContains",
  "deprecated",
  "readOnly",
  "writeOnly",
  "contentMediaType",
  "contentEncoding",
])

const MAX_REF_DEPTH = 30

function pointerOf(root, ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) return undefined
  let current = root
  for (const raw of ref.slice(2).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~")
    if (current == null || typeof current !== "object") return undefined
    current = current[key]
  }
  return current
}

function sanitizeSchema(node, root, depth = 0) {
  if (depth > MAX_REF_DEPTH) return {}
  if (Array.isArray(node)) return node.map((item) => sanitizeSchema(item, root, depth + 1))
  if (!node || typeof node !== "object") return node
  if (typeof node.$ref === "string" && node.$ref.startsWith("#/")) {
    const target = pointerOf(root, node.$ref)
    if (target && typeof target === "object" && !Array.isArray(target)) {
      const merged = { ...target, ...node }
      delete merged.$ref
      return sanitizeSchema(merged, root, depth + 1)
    }
  }
  const out = {}
  for (const [key, value] of Object.entries(node)) {
    if (DROPPED_SCHEMA_KEYS.has(key)) continue
    if (key === "type" && Array.isArray(value)) {
      const types = value.filter((type) => typeof type === "string" && type !== "null")
      out.type = types[0] || "string"
      continue
    }
    if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
      out.properties = Object.fromEntries(Object.entries(value).map(([name, schema]) => [name, sanitizeSchema(schema, root, depth + 1)]))
      continue
    }
    if ((key === "items" || key === "additionalProperties" || key === "additionalItems") && value && typeof value === "object") {
      out[key] = sanitizeSchema(value, root, depth + 1)
      continue
    }
    if ((key === "anyOf" || key === "oneOf" || key === "allOf") && Array.isArray(value)) {
      const branches = value
        .filter((branch) => !(branch && typeof branch === "object" && branch.type === "null"))
        .map((branch) => sanitizeSchema(branch, root, depth + 1))
      if (key === "allOf") {
        for (const branch of branches) {
          for (const [branchKey, branchValue] of Object.entries(branch)) {
            if (branchKey === "properties" && out.properties && branchValue && typeof branchValue === "object") {
              out.properties = { ...out.properties, ...branchValue }
            } else if (branchKey === "required" && Array.isArray(out.required) && Array.isArray(branchValue)) {
              out.required = [...new Set([...out.required, ...branchValue])]
            } else if (!(branchKey in out)) {
              out[branchKey] = branchValue
            }
          }
        }
        continue
      }
      if (branches.length === 1) {
        for (const [branchKey, branchValue] of Object.entries(branches[0])) {
          if (!(branchKey in out)) out[branchKey] = branchValue
        }
        continue
      }
      if (branches.length > 1) {
        out[key] = branches
        continue
      }
      continue
    }
    if (value && typeof value === "object") {
      out[key] = sanitizeSchema(value, root, depth + 1)
      continue
    }
    out[key] = value
  }
  return out
}

/** Returns a sanitized copy of OpenAI function tools; non-function entries are left as-is. */
export function sanitizeTools(tools) {
  if (!Array.isArray(tools)) return tools
  return tools.map((tool) => {
    if (!tool || typeof tool !== "object" || !tool.function || typeof tool.function !== "object") return tool
    const fn = tool.function
    if (!fn.parameters || typeof fn.parameters !== "object") return tool
    return { ...tool, function: { ...fn, parameters: sanitizeSchema(fn.parameters, fn.parameters) } }
  })
}
