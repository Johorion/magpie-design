import test from "node:test"
import assert from "node:assert/strict"
import { sanitizeTools } from "../src/tool-schema.mjs"

test("工具 schema 清洗：内联 $defs/$ref、去 draft 关键字、可空 type 数组取非 null 类型", () => {
  const original = [{
    type: "function",
    function: {
      name: "mcp__craft__core_evidence_show",
      description: "All evidence recorded in this session",
      parameters: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        $defs: { Detail: { enum: ["complete", "summary"], type: "string" } },
        title: "BundleParams",
        additionalProperties: false,
        type: "object",
        properties: {
          detail: { $ref: "#/$defs/Detail", default: "summary" },
          evidence_id: { default: null, description: "Only this record.", type: ["string", "null"] },
          operation: { anyOf: [{ type: "string" }, { type: "null" }], description: "Only this operation." },
          limit: { type: ["integer", "null"], default: 20, format: "uint32", minimum: 1 },
          format: { type: "string", format: "date-time", default: "x" },
        },
        required: ["detail"],
      },
    },
  }]
  const before = JSON.stringify(original)
  const [tool] = sanitizeTools(original)
  assert.deepEqual(tool, {
    type: "function",
    function: {
      name: "mcp__craft__core_evidence_show",
      description: "All evidence recorded in this session",
      parameters: {
        additionalProperties: false,
        type: "object",
        properties: {
          detail: { enum: ["complete", "summary"], type: "string" },
          evidence_id: { description: "Only this record.", type: "string" },
          operation: { description: "Only this operation.", type: "string" },
          limit: { type: "integer", minimum: 1 },
          format: { type: "string" },
        },
        required: ["detail"],
      },
    },
  })
  assert.equal(JSON.stringify(original), before, "不修改调用方原始 tools")
})

test("工具 schema 清洗：多分支 anyOf/oneOf 保留且递归清洗，allOf 合并，additionalProperties/items 对象递归处理", () => {
  const [tool] = sanitizeTools([{
    type: "function",
    function: {
      name: "mixed",
      parameters: {
        type: "object",
        properties: {
          value: {
            description: "string or number",
            oneOf: [{ type: ["integer", "null"], default: 0 }, { type: ["string", "null"], maxLength: 8 }],
          },
          composite: { allOf: [{ type: "object", properties: { a: { type: ["string", "null"], default: null } } }, { properties: { b: { enum: ["x"], type: "string", default: "x" } } }] },
          map: { type: "object", additionalProperties: { anyOf: [{ type: "string" }, { type: "null" }], default: null } },
          list: { type: "array", items: [{ type: ["string", "null"] }, { type: ["integer", "null"] }] },
        },
        not: { required: ["forbidden"] },
      },
    },
  }])
  assert.deepEqual(tool.function.parameters, {
    type: "object",
    properties: {
      value: { description: "string or number", oneOf: [{ type: "integer" }, { type: "string", maxLength: 8 }] },
      composite: { type: "object", properties: { a: { type: "string" }, b: { enum: ["x"], type: "string" } } },
      map: { type: "object", additionalProperties: { type: "string" } },
      list: { type: "array", items: [{ type: "string" }, { type: "integer" }] },
    },
  })
})

test("工具 schema 清洗：无 parameters/非数组/非 function 条目原样保留", () => {
  const input = [{ type: "function", function: { name: "no_args" } }, { type: "custom", custom: { x: 1 } }]
  const out = sanitizeTools(input)
  assert.deepEqual(out, input)
  assert.equal(sanitizeTools(undefined), undefined)
  const output = out[0]
  assert.equal(output, input[0])
})
