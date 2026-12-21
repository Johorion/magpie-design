import { providerManifest } from "./manifest.mjs"

const provider = providerManifest("ddesign")

export const PROVIDER = provider.id
export const PROVIDER_NAME = provider.name
export const PROVIDER_WEBSITE = provider.website
export const WEB_BASE = "https://d.design"
export const AGENT_BASE = `${WEB_BASE}/api/agent/v1`
export const LOGIN_URL = `${WEB_BASE}/`
export const MODELS = [
  {
    "apiId": "qwen3.8-flash",
    "name": "qwen3.8-flash",
    "kind": "text",
    "group": "",
    "context": 990998,
    "output": 65536,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": true,
    "temperature": false,
    "cost": {
      "input": 0.15,
      "output": 0.47
    },
    "id": "qwen3.8-flash"
  },
  {
    "apiId": "qwen3.8-max",
    "name": "qwen3.8-max",
    "kind": "text",
    "group": "",
    "context": 990998,
    "output": 65536,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": true,
    "temperature": false,
    "cost": {
      "input": 0.15,
      "output": 0.6
    },
    "id": "qwen3.8-max"
  },
  {
    "apiId": "moonshot/kimi-k2.7-code",
    "name": "Kimi K2.7 Code",
    "kind": "text",
    "group": "",
    "context": 262144,
    "output": 46384,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": true,
    "temperature": false,
    "cost": {
      "input": 0.15,
      "output": 0.6
    },
    "id": "kimi-k2.7-code",
    "aliases": [
      "moonshot/kimi-k2.7-code"
    ]
  },
  {
    "apiId": "MiniMax/MiniMax-M3",
    "name": "MiniMax-M3",
    "kind": "text",
    "group": "",
    "context": 1000000,
    "output": 524288,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": true,
    "temperature": false,
    "cost": {
      "input": 0.15,
      "output": 0.6
    },
    "id": "minimax-m3",
    "aliases": [
      "MiniMax/MiniMax-M3"
    ]
  },
  {
    "apiId": "gemini-3.5-flash",
    "name": "gemini-3.5-flash",
    "kind": "text",
    "group": "",
    "context": 1048576,
    "output": 65536,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": true,
    "temperature": false,
    "cost": {
      "input": 0.15,
      "output": 0.6
    },
    "id": "gemini-3.5-flash"
  },
  {
    "apiId": "glm-5.2",
    "name": "glm-5.2",
    "kind": "text",
    "group": "",
    "context": 1000000,
    "output": 128000,
    "reasoning": true,
    "tools": true,
    "vision": false,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 1.74,
      "output": 3.48
    },
    "id": "glm-5.2"
  },
  {
    "apiId": "qwen3.7-plus",
    "name": "qwen3.7-plus",
    "kind": "text",
    "group": "",
    "context": 1000000,
    "output": 64000,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": true,
    "temperature": false,
    "cost": {
      "input": 1.74,
      "output": 3.48
    },
    "id": "qwen3.7-plus"
  },
  {
    "apiId": "qwen3.7-max",
    "name": "qwen3.7-max",
    "kind": "text",
    "group": "",
    "context": 1000000,
    "output": 64000,
    "reasoning": true,
    "tools": true,
    "vision": false,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 1.74,
      "output": 3.48
    },
    "id": "qwen3.7-max"
  },
  {
    "apiId": "deepseek-v4-pro",
    "name": "deepseek-v4-pro",
    "kind": "text",
    "group": "",
    "context": 1000000,
    "output": 384000,
    "reasoning": true,
    "tools": true,
    "vision": false,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 1.74,
      "output": 3.48
    },
    "id": "deepseek-v4-pro"
  },
  {
    "apiId": "deepseek-v4-flash-0731",
    "name": "DeepSeek V4 Flash 0731",
    "kind": "text",
    "group": "",
    "context": 1050000,
    "output": 384000,
    "reasoning": true,
    "tools": true,
    "vision": false,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 0.14,
      "output": 0.28
    },
    "id": "deepseek-v4-flash-0731"
  },
  {
    "apiId": "kimi-k2.6",
    "name": "kimi-k2.6",
    "kind": "text",
    "group": "",
    "context": 256000,
    "output": 65500,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 0.14,
      "output": 0.28
    },
    "id": "kimi-k2.6"
  },
  {
    "apiId": "gpt-5.6-terra",
    "name": "gpt-5.6-terra",
    "kind": "text",
    "group": "",
    "context": 1178000,
    "output": 128000,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 10,
      "output": 45
    },
    "id": "gpt-5.6-terra"
  },
  {
    "apiId": "gpt-5.6-luna",
    "name": "gpt-5.6-luna",
    "kind": "text",
    "group": "",
    "context": 1178000,
    "output": 128000,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 10,
      "output": 45
    },
    "id": "gpt-5.6-luna"
  },
  {
    "apiId": "gpt-5.6-sol",
    "name": "gpt-5.6-sol",
    "kind": "text",
    "group": "",
    "context": 1178000,
    "output": 128000,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 10,
      "output": 45
    },
    "id": "gpt-5.6-sol"
  },
  {
    "apiId": "gpt-5.5-0424-global",
    "name": "gpt-5.5-0424-global",
    "kind": "text",
    "group": "",
    "context": 1050000,
    "output": 128000,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 10,
      "output": 45
    },
    "id": "gpt-5.5-0424-global"
  },
  {
    "apiId": "claude-sonnet-5",
    "name": "Claude Sonnet 5",
    "kind": "text",
    "group": "",
    "context": 1000000,
    "output": 64000,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 3,
      "output": 15
    },
    "id": "claude-sonnet-5"
  },
  {
    "apiId": "bedrock/claude-sonnet-5",
    "name": "Claude Sonnet 5 (Bedrock)",
    "kind": "text",
    "group": "",
    "context": 1000000,
    "output": 64000,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 3,
      "output": 15
    },
    "id": "claude-sonnet-5-bedrock",
    "aliases": [
      "bedrock/claude-sonnet-5"
    ]
  },
  {
    "apiId": "vertex/claude-sonnet-5",
    "name": "Claude Sonnet 5 (Vertex)",
    "kind": "text",
    "group": "",
    "context": 1000000,
    "output": 64000,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 3,
      "output": 15
    },
    "id": "claude-sonnet-5-vertex",
    "aliases": [
      "vertex/claude-sonnet-5"
    ]
  },
  {
    "apiId": "claude-sonnet-4-6",
    "name": "Claude Sonnet 4.6",
    "kind": "text",
    "group": "",
    "context": 1000000,
    "output": 64000,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 3,
      "output": 15
    },
    "id": "claude-sonnet-4-6"
  },
  {
    "apiId": "qwen3.6-plus",
    "name": "Qwen 3.6 Plus",
    "kind": "text",
    "group": "",
    "context": 262144,
    "output": 32768,
    "reasoning": false,
    "tools": true,
    "vision": true,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 1,
      "output": 4
    },
    "id": "qwen3.6-plus"
  },
  {
    "apiId": "qwen4-max",
    "name": "qwen4-max",
    "kind": "text",
    "group": "",
    "context": 990998,
    "output": 65536,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": true,
    "temperature": false,
    "cost": {
      "input": 0.15,
      "output": 0.6
    },
    "id": "qwen4-max"
  },
  {
    "apiId": "claude_sonnet4_5",
    "name": "Claude Sonnet 4.5",
    "kind": "text",
    "group": "",
    "context": 200000,
    "output": 64000,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": false,
    "temperature": false,
    "cost": {
      "input": 3,
      "output": 15
    },
    "id": "claude_sonnet4_5"
  },
  {
    "apiId": "gemini-3-pro-preview",
    "name": "Gemini 3 Pro Preview",
    "kind": "text",
    "group": "",
    "context": 256000,
    "output": 65536,
    "reasoning": true,
    "tools": true,
    "vision": true,
    "video": true,
    "temperature": false,
    "cost": {
      "input": 1.25,
      "output": 10
    },
    "id": "gemini-3-pro-preview"
  },
  {
    "apiId": "gpt-6.1-sol",
    "name": "GPT-6.1 Sol",
    "kind": "text",
    "group": "",
    "context": 1050000,
    "output": 128000,
    "reasoning": false,
    "tools": true,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "gpt-6.1-sol"
  },
  {
    "apiId": "deepseek-v4.1-flash-1017",
    "name": "deepseek-v4.1-flash-1017",
    "kind": "text",
    "group": "",
    "context": 1000000,
    "output": 364000,
    "reasoning": false,
    "tools": true,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "deepseek-v4.1-flash-1017"
  },
  {
    "apiId": "dec7eaea3e4111f18f2e00163e00a7ab",
    "name": "全新imageV2 (I2I)",
    "kind": "image",
    "group": "I2I",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "全新imageV2 (I2I)"
  },
  {
    "apiId": "d4967573501411f08f2e00163e00a7ab",
    "name": "标准图片模型 (I2I) image",
    "kind": "image",
    "group": "I2I",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "标准图片模型 (I2I)-image",
    "aliases": [
      "标准图片模型 (I2I)"
    ]
  },
  {
    "apiId": "03871877c5d311f08f2e00163e00a7ab",
    "name": "全能图片玩法 (I2I) image",
    "kind": "image",
    "group": "I2I",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "全能图片玩法 (I2I)-image",
    "aliases": [
      "全能图片玩法 (I2I)"
    ]
  },
  {
    "apiId": "455bda95909611f18f2e00163e00a7ab",
    "name": "Seedream 5.0 pro (I2I) image",
    "kind": "image",
    "group": "I2I",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "Seedream 5.0 pro (I2I)-image",
    "aliases": [
      "Seedream 5.0 pro (I2I)"
    ]
  },
  {
    "apiId": "49b1c59371d311f08f2e00163e00a7ab",
    "name": "Qwen-Image 2.0 (I2I)",
    "kind": "image",
    "group": "I2I",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "Qwen-Image 2.0 (I2I)"
  },
  {
    "apiId": "03871877c5d311f08f2e00163e00b999",
    "name": "万相2.7-image (I2I)",
    "kind": "image",
    "group": "I2I",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "万相2.7-image (I2I)"
  },
  {
    "apiId": "zi_you_ling_gan",
    "name": "自由灵感模版 (I2I) image",
    "kind": "image",
    "group": "I2I",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "自由灵感模版 (I2I)-image",
    "aliases": [
      "自由灵感模版 (I2I)"
    ]
  },
  {
    "apiId": "e4f304868d264f7ea27aad193d89e513",
    "name": "HappyWan Prime",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": true,
    "temperature": false,
    "id": "HappyWan Prime"
  },
  {
    "apiId": "2e75601ddefd4505ad49ef37b89ab5ae",
    "name": "HappyWan",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": true,
    "temperature": false,
    "id": "HappyWan"
  },
  {
    "apiId": "c890f4b88f2811f18f2e00163e00a7ab",
    "name": "Wan3.0",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": true,
    "temperature": false,
    "id": "Wan3.0"
  },
  {
    "apiId": "532b5982430211f18f2e00163e00a7ab123",
    "name": "HappyHorse 1.1",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "HappyHorse 1.1"
  },
  {
    "apiId": "9b4c0f6b90a311f18f2e00163e00a7ab",
    "name": "MiniMax H3",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": true,
    "temperature": false,
    "id": "MiniMax H3"
  },
  {
    "apiId": "f8f07d37946211f18f2e00163e00a7ab",
    "name": "Seedance 2.5",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": true,
    "temperature": false,
    "id": "Seedance 2.5"
  },
  {
    "apiId": "532b5982430211f18f2e00163e00a7ab",
    "name": "HappyHorse 1.0",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "HappyHorse 1.0"
  },
  {
    "apiId": "03871877c5d311f08f2e00163e00a777",
    "name": "Wan2.7",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": true,
    "temperature": false,
    "id": "Wan2.7"
  },
  {
    "apiId": "03871877c5d311f08f2e00163e00a885",
    "name": "Wan2.6",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": true,
    "temperature": false,
    "id": "Wan2.6"
  },
  {
    "apiId": "202e0aa1742e11f18f2e00163e00a7ab",
    "name": "Seedance 2.0 mini",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": true,
    "temperature": false,
    "id": "Seedance 2.0 mini"
  },
  {
    "apiId": "03871877c5d311f08f2e00163e00a784",
    "name": "Seedance 2.0 VIP",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": true,
    "temperature": false,
    "id": "Seedance 2.0 VIP"
  },
  {
    "apiId": "03871877c5d311f08f2e00163e00a783",
    "name": "可灵3.0 Omni",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": true,
    "temperature": false,
    "id": "可灵3.0 Omni"
  },
  {
    "apiId": "ff490416898a11f18f2e00163e00a7ab",
    "name": "精选视频模型-轻量版",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": true,
    "temperature": false,
    "id": "精选视频模型-轻量版"
  },
  {
    "apiId": "ff7bcf77898a11f18f2e00163e00a7ab",
    "name": "精选视频模型",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": true,
    "temperature": false,
    "id": "精选视频模型"
  },
  {
    "apiId": "3963f468a05b11f18f2e00163e00a7ab",
    "name": "精选视频模型-增强版",
    "kind": "video",
    "group": "V2V/I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": true,
    "temperature": false,
    "id": "精选视频模型-增强版"
  },
  {
    "apiId": "03871877c5d311f08f2e00163e00a782",
    "name": "可灵3.0",
    "kind": "video",
    "group": "I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "可灵3.0"
  },
  {
    "apiId": "103aebd9742f11f18f2e00163e00a7ab",
    "name": "可灵3.0 Turbo",
    "kind": "video",
    "group": "I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "可灵3.0 Turbo"
  },
  {
    "apiId": "03871877c5d311f08f2e00163e00a985",
    "name": "可灵2.5",
    "kind": "video",
    "group": "I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "可灵2.5"
  },
  {
    "apiId": "03871877c5d311f08f2e00163e00a781",
    "name": "海螺2.3",
    "kind": "video",
    "group": "I2V",
    "context": 0,
    "output": 0,
    "reasoning": false,
    "tools": false,
    "vision": true,
    "video": false,
    "temperature": false,
    "id": "海螺2.3"
  }
]
