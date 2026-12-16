# 堆友Agent 协议与模型目录

来源：2026-12-16 真实账号读取 `GET https://d.design/api/agent/v1/models`（25 条文本模型）与 `POST https://d.design/api/agent/v1/aigc/model/listIntegrateModel/new`（I2I 7 条、V2V 15 条、I2V 19 条，按 publicId 去重为 26 个媒体模型）。响应只存字段摘要，不存凭据。

## 模型目录

- 文本 25 条：模型键 = 上游 `value`（真实 id，如 `claude-sonnet-5`、`gpt-6.1-sol`），显示名 = 上游 `label`；`limit.context = maxContextLength`，`limit.output = maxOutputLength`；`capabilities.toolcall = toolCall`，`reasoning`，`input.image/video` 按 `inputModalities`（`multimodal` 作并集）；`capabilities.temperature = supportsTemperature`；有 `costInput`/`costOutput` 时写 `cost: { input, output }`（每百万 token USD），不再把 `costInput` 冒充 `rate`。
- 图片 7 条（I2I）：`api.id` = 上游 `publicId`；键 = 上游 `name` + ` (I2I)`，其中 4 个不含 `image` 的键追加 `-image`（宿主供图判据要求 id 含 `image`）；`capabilities.output = { image: true, text: false }`；`limit` 省略。
- 视频 19 条：按 `publicId` 合并 V2V/I2V 重复行（原 34 行 -> 19 个模型）；键/显示名 = 上游 `name`；`capabilities.output = { video: true, text: false }`，`input.image` 全部为 true（I2V 首帧或 V2V 参考图），`input.video` 按 V2V `refUploadConfig.supportedTypes` 含 `VIDEO` 置 true（15 个）；`limit` 省略。
- 旧键兼容：loader 的 `apiIdOf` 同时接受 `name`、带 ` (V2V)/(I2V)/(I2I)` 的旧键与 `-image` 后缀，映射回 `apiId`。
- 成本点（堆豆，2026-12-16 目录 `pointRule`）：图片 10 / 25 / 60；视频 14–90（最便宜 HappyWan I2V 14）。本插件不把堆豆写进 `cost`（宿主 cost 是 USD/百万 token）。

## 端点

| 宿主请求 | 上游 | 说明 |
|---|---|---|
| `POST /v1/chat/completions` | `https://d.design/api/agent/v1/chat/completions` | Cookie + `x-csrf-token`；`model` 经 `apiId` 映射；`tools`/`tool_choice` 原样转发；SSE/JSON 原样返回 |
| `POST /v1/images/generations` | `listIntegrateModel/new` + `records/integrateGenerate` + `records/detail` | `size` 归一到模型 `whConfig` 的 ratio/clarity；模型只支持 2K 时自动用 `resolutionConfig.defaultValue`/允许值；返回 `{created, data:[{url}]}` |
| `GET /v1/videos/{id}` | `records/detail?publicId=` | `state/status` 映射 `queued` / `in_progress` / `completed` / `failed`，带 `progress` |
| `GET /v1/videos/{id}/content` | `worksItems[].fileWaterId` 经 `/api/asset/preview` | 返回视频字节与上游 `content-type`，不是 302 |
| `POST /v1/images/edits` | 不转发 | 明确 400 |
| 其它未实现端点 | 不转发 | 501 `not_implemented` |

## 错误透传

非 2xx 原样返回状态码、正文与必要头（含 `Retry-After`）；HTTP 200 业务错误按语义转码并保留上游 message；401 有登录失效证据才写 `X-Magpie-Sign-In: expired`，裸 401 不写，402 写 `kept`；403/404/429/5xx 不改写。

## 真实账号实测（2026-12-16，ddesign / 拾趣的思维链头脑豆，初始 464 堆豆）

- 聊天工具（`qwen3.8-flash`，`get_weather(city)`）：非流式 200，`finish_reason: tool_calls`，参数 `{"city": "上海"}`；带 `role:"tool"` 结果回传第二轮 200，`finish_reason: stop`，回答「上海当前温度 23°C」；流式请求出现 `delta.tool_calls` 分片与 `finish_reason: tool_calls`。
- 图片：`万相2.7-image (I2I)` 经 `/v1/images/generations`（size 1024x1024）200，约 14s，返回 `data[0].url`，扣 10 堆豆（464 → 454）；`自由灵感模版 (I2I)-image` 上游 400「模型约束不存在」（原样透传，未屏蔽）。
- 视频：`HappyWan` 经 `POST /v1/videos` 返回 200 `{id:"1mPL1ASJ5q", object:"video", status:"queued", progress:0}`；轮询 `GET /v1/videos/1mPL1ASJ5q` 先返回 `in_progress`，约 4 分钟后返回 `completed` / `progress:100`；`GET /v1/videos/1mPL1ASJ5q/content` 返回 200 `video/mp4`、2,418,310 字节（MP4 `ftyp` 头），积分保持 444（该任务 `costPoint=0`、`isVipTrial=true`）。
- 余额：`auth.usage` 返回 `{name:"堆豆", balance:464, balanceText:"464"}`。

## 未验证 / 已知问题

- 视频参考图/参考视频、图片编辑未实现；其它视频模型未逐一提交（仅实测 `HappyWan` T2V）。
- `自由灵感模版 (I2I)` 文本生图上游 400；如上游提供模板参数可再接入。
