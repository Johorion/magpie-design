# 堆友Agent 协议与模型目录

来源：2026-12-16 真实账号读取 `GET https://d.design/api/agent/v1/models`（25 条文本模型）与 `POST https://d.design/api/agent/v1/aigc/model/listIntegrateModel/new`（I2I 7 条、V2V 15 条、I2V 19 条，按 publicId 去重为 26 个媒体模型）。响应只存字段摘要，不存凭据。2026-12-17 第三轮本地打磨后，补充响应修正、错误分类、超时重试、并发闸门、目录缓存与选项说明。2026-12-18 第五轮：1M 上下文封顶与 K tag、账号可用模型目录过滤、回显统一改写为请求公开 id。

## 模型目录

- 文本 25 条：对外公开 id 为干净 slug（与显示名一一对应，显示名字母数字包含 id 字母数字，避免宿主前端 rawId/tell 露出原始 id 小字）：`kimi-k2.7-code`（Kimi K2.7 Code，apiId `moonshot/kimi-k2.7-code`）、`minimax-m3`（MiniMax-M3，apiId `MiniMax/MiniMax-M3`）、`claude-sonnet-5-bedrock`（Claude Sonnet 5 (Bedrock)，apiId `bedrock/claude-sonnet-5`）、`claude-sonnet-5-vertex`（Claude Sonnet 5 (Vertex)，apiId `vertex/claude-sonnet-5`）、`deepseek-v4-flash-0731`（DeepSeek V4 Flash 0731）、`gemini-3-pro-preview`（Gemini 3 Pro Preview）与其余 19 条；`apiId` / `api.id` 保留上游真实 `value`（如 `claude-sonnet-5`、`gpt-6.1-sol`）；`limit.context` 取上游 `maxContextLength`，`limit.output` 取 `maxOutputLength`；`capabilities.toolcall = toolCall`，`reasoning`，`input.image/video` 按 `inputModalities`（`multimodal` 作并集）；`capabilities.temperature = supportsTemperature`；有 `costInput`/`costOutput` 时写 `cost: { input, output }`（每百万 token USD），不再把 `costInput` 冒充 `rate`。
- **上下文与 tag 归一**：`src/context.mjs` 保留原始快照上下文（含 1048576 / 1050000 / 1178000 等）。生成模型条目时：真实上下文 `>= 1,000,000` 统一写 `limit.context = 1,000,000` 且不写上下文 `tag`（前端 `ctxShort` 只有整 1M 才显示 `1M`，否则 1048576 会显示 `1.0M`）；若已有非上下文 tag，先循环剥离所有旧上下文片段（`1M` / `256K` / `上下文` 等，如 `1M+beta` → `beta`、`1M+256K·beta` → `beta`）再保留原 tag（纯上下文 tag 如 `1M` / `1M+256K` 清空）；`< 1,000,000` 保留真实 `limit.context` 并写 `tag = Math.round(context/1000) + "K"`（`qwen3.8-flash` / `qwen3.8-max` / `qwen4-max` 990998→`991K`，`kimi-k2.7-code` / `qwen3.6-plus` 262144→`262K`，`kimi-k2.6` / `gemini-3-pro-preview` 256000→`256K`，`claude_sonnet4_5` 200000→`200K`）。若模型已有 tag，循环剥离其中所有旧上下文 token（含 `256K`、`上下文·229K` 等）后，合并为紧凑形式 `上下文·原tag`（如 `256K·beta` → `262K·beta`），不重复残留；按代码点安全截断到 ≤16 字（不拆代理对）。
- 图片 7 条（I2I）：`api.id` = 上游 `publicId`；键 = 上游 `name` + ` (I2I)`，其中 4 个不含 `image` 的键追加 `-image`（宿主供图判据要求 id 含 `image`）；带 `-image` 的显示名追加 ` image`（如 `标准图片模型 (I2I) image`）以满足前端 rawId 规则，原显示名保留为别名；`capabilities.output = { image: true, text: false }`；`limit` 省略。`自由灵感模版 (I2I)-image`（`zi_you_ling_gan`）作为已知不可用项始终不列出（上游文本生图 400「模型约束不存在」；账号目录返回也不恢复，除非移除排除规则），默认静态目录为 50 个模型（25 文本 + 6 图片 + 19 视频）。
- 视频 19 条：按 `publicId` 合并 V2V/I2V 重复行（原 34 行 -> 19 个模型）；键/显示名 = 上游 `name`；`capabilities.output = { video: true, text: false }`，`input.image` 全部为 true（I2V 首帧或 V2V 参考图），`input.video` 按 V2V `refUploadConfig.supportedTypes` 含 `VIDEO` 置 true（15 个）；`limit` 省略。
- 旧键兼容：`src/catalog.mjs` 的 `apiIdOf` / `catalogModelOf` 同时接受公开 id、显示名、`apiId`、`aliases`（旧公开 id，如 `moonshot/kimi-k2.7-code`、`MiniMax/MiniMax-M3`、`bedrock/claude-sonnet-5`、`vertex/claude-sonnet-5`）、带 ` (V2V)/(I2V)/(I2I)` 的旧键与 `-image` 后缀，映射回 `apiId`（`::` 前缀按上游旧格式切分后继续映射）。
- **账号可用模型过滤（`provider.models(provider, { auth, signal })`）**：有登录 Cookie 时并行读取账号文本目录 `GET /api/agent/v1/models`、账号媒体目录 `POST /api/v1/aigc/model/listIntegrateModel/new` 与 `/api/user/getUser`（套餐名/会员字段）。文本按 `value/id/model/apiId/name`（含归一化 idKey）匹配静态目录；媒体按 `publicId` 匹配；只保留账号目录返回且未被 `visible:false` / `enable:false` / `accessible:false` / `enabled:false` / `show:false` / `hidden:true` / `disabled:true` / `delisted:true` / `deleted:true` / `status:DELETED|delisted|disabled|hidden|unavailable|已下架...` / `permission:denied` 等字段剔除的条目（布尔/字段值大小写兼容，含 `"FALSE"` / `"TRUE"`；`status` / `state` / `permission` / `access` / `accessStatus` 同时检查顶层与 `presentation` 嵌套对象）；`vipOnly` / `memberOnly` / `paidOnly` 等只在账号套餐判定为付费时保留（优先显式布尔、VIP 等级与 `effectiveMemberName`；有 `effectiveMemberName` 时不用 `teamName`，泛化团队名如 `设计团队` 不判付费）；图片条目还要求 `modelConstraints` 里存在 `imageGenConstraint.extra.whConfig`（否则无法解析尺寸，上游报「模型约束不存在」）。上游行有真实 `maxContextLength` / `maxOutputLength` / `costInput`+`costOutput` / `usageMultiplier` / `free` 时覆盖静态值；`rate` 只认真实 `usageMultiplier`（顶层或 `presentation.usageMultiplier`），不接受 `rate` / `coefficient` / `multiplier` 猜测；上下文仍按 1M 封顶与 K tag 规则输出；无值不猜。
- **缓存、回退与标记**：账号目录结果按 Cookie 的 SHA-256 短哈希为键缓存（TTL 5 分钟 `DDESIGN_CATALOG_TTL_MS`、single-flight，复用 `createCatalogCache`）。任一目录读取失败/返回空/与静态目录无匹配时，对应种类回退静态可用目录；最终条目为空时回退静态可用目录（49 个），返回对象带 `Symbol.for("magpie.fellBack") = true` 与 `Symbol.for("magpie.fellBackWhy")` 原因字符串；无登录时不请求上游、返回静态目录且不标回退。宿主 abort signal 传到文本目录与 `listIntegrateModels` / `createMediaClient` / `call`，abort 时挂起的媒体目录请求立即中止并回退静态目录（不等 30 秒请求超时）；宿主 abort signal 触发的失败不缓存。
- **config 钩子**：用新静态条目刷新 `cfg.provider.ddesign.models` 的 `id/apiId/name/limit/tag`（旧公开 id 键归一到公开 id；旧 `limit` 与旧上下文 tag 不会压过新值，1M 模型保留已有非上下文 tag；无新 tag 时删除旧 tag；无 cost/limit 时删除旧字段；保留宿主既有 `disabled` 等字段；只剔除已确认下架的静态模型如 `自由灵感模版 (I2I)-image`，用户手工添加且不在静态目录的自定义条目原样保留）。
- 成本点（堆豆，2026-12-16 目录 `pointRule`）：图片 10 / 25 / 60；视频 14–90（最便宜 HappyWan I2V 14）。本插件不把堆豆写进 `cost`（宿主 cost 是 USD/百万 token）。

## 端点

| 宿主请求 | 上游 | 说明 |
|---|---|---|
| `POST /v1/chat/completions` | `https://d.design/api/agent/v1/chat/completions` | Cookie + `x-csrf-token`；`model` 经 `apiId` 映射；`tools`/`tool_choice` 原样转发；`stream:true` 时强制 `Accept: text/event-stream`；成功响应经回显/SSE 修正后返回 |
| `POST /v1/images/generations` | `listIntegrateModel/new` + `records/integrateGenerate` + `records/detail` | `size` 归一到模型 `whConfig` 的 ratio/clarity；模型只支持 2K 时自动用 `resolutionConfig.defaultValue`/允许值；返回 `{created, data:[{url}]}` 与 `X-Magpie-Catalog` |
| `GET /v1/videos/{id}` | `records/detail?publicId=` | `state/status` 映射 `queued` / `in_progress` / `completed` / `failed`，带 `progress` |
| `GET /v1/videos/{id}/content` | `worksItems[].fileWaterId` 经 `/api/asset/preview` | 返回视频字节与上游 `content-type`（按 idle 超时守卫流），不是 302 |
| `POST /v1/images/edits` | 不转发 | 明确 400 |
| 其它未实现端点 | 不转发 | 501 `not_implemented` |

### 聊天请求头

- 请求体 `stream:true` 时，插件在转发前强制设置 `Accept: text/event-stream`；非流式保持入站值不变。
- 2026-12-20 直连上游实测：`stream:true` 不带这个头时返回 HTTP 200 `application/json` `{"code":"PARSE_ERROR","success":false,"message":"响应解析失败"}`；带上后 `qwen3.8-flash`、`qwen4-max` 返回 `text/event-stream` 并正常出 `data:` 帧。

## 聊天响应修正（`src/echo-model.mjs` + `src/sse.mjs`）

- **model 回显**：聊天补全响应（流式/非流式）的顶层 `model` 统一改写为请求模型对应的**公开 id**（`publicModelIdOf` 归一：公开 id、显示名、`apiId`、旧公开别名、未知 raw id、真实换模型值、缺失 `model` 的聊天帧都写公开 id；无 choices 且无 model 的 HTTP 200 业务错误不注入 model）；请求 `body.model` 是 `api.id`（gateway 传 apiId）时同样写公开 id（如 `moonshot/kimi-k2.7-code` → `kimi-k2.7-code`），上游 raw id 不再透传给宿主，`served` 与请求一致。`usage` 字段不改动（含 SSE 仅 usage 帧 `choices:[]` + `usage`）。
- **reasoning 双写**：`choices[].message`、`choices[].delta` 与根对象的 `reasoning_content` ↔ `reasoning` 互为副本；
  两边都有不同值时保持原文不动。
- **SSE**：逐行解析、跨 chunk 缓冲，原样保留 LF / CRLF 与空行；连续 `data:` 行按 SSE 规范以 `\n` 拼接后再解析 JSON
  （改写的帧压成单行 `data: <json>`，未改写的帧逐行原样输出）；注释行（`: ...`）、`event:` 等非 data 行保留。
- **`[DONE]`**：流内已出现 `[DONE]` 后停止转发后续事件；若已转发过数据事件但流内缺 `[DONE]`，在流结束时补 `data: [DONE]` + 空行
  （沿用流的换行风格）；空流或无数据事件不补。
- **`finish_reason` 补齐**：`rewriteSseStream` 为每条流建一个 `finishGuard`，观察每个 choice 是否出现过非空 `finish_reason` 及 `tool_calls`/`function_call` 增量。
  若流干净结束（显式 `[DONE]` 或 EOF 补 `[DONE]`）时仍有 choice 没声明结束原因，在 `[DONE]` 之前合成一帧
  `chat.completion.chunk`：沿用上游 `id`/`created`、`model` 写请求公开 id、`delta: {}`、`finish_reason` 为 `tool_calls`（见过工具调用）
  或 `stop`。上游已有的 `finish_reason`（`stop`/`length`/`tool_calls` 等）不改写；`choices: []` 的 usage-only 帧、只有注释或空流不补；
  上游流中途报错或空闲超时不经过 flush，错误原样上抛，不合成结束帧。
- 非流式 JSON 回合同样应用 model 回显与 reasoning 双写；改写后删除 `content-length` 由运行时重算。

## 错误分类与透传（`src/errors.mjs` + `src/redact.mjs`）

- **401**：有登录失效证据（code/文案）才写 `X-Magpie-Sign-In: expired`，裸 401 不写；正文原样透传。
- **402**：原样透传正文并写 `X-Magpie-Sign-In: kept`。
- **403**：拆三类并返回结构化 JSON `{ error: { message, type: "permission_error", code, hint, status: 403 } }`：
  - `content_filtered`：文案命中内容审核/违规/敏感/不合规等；中文提示改提示词或附件。
  - `risk_control`：文案命中风控/频繁/人机验证/滑块/限流等；中文提示降低并发并等待冷却；同时开启本地风控冷却。
  - `permission_denied`：其余（无权限/未开通/会员等）；中文提示确认账号权限或换模型。
  上游原文与提示拼在 `message`，`hint` 单列，`code` 为分类名。
- **429**：解析 `Retry-After`（秒数、小数、HTTP 日期；`retry-after-ms` 优先）为毫秒；原样透传正文与响应头（含 `Retry-After`），
  并按账号开启本地冷却（无 `Retry-After` 时用默认 60 秒，封顶 30 分钟）。冷却期内新请求不发上游，直接返回
  429 `{ error: { code: "account_cooldown", type: "rate_limit_error", message, status: 429 } }` 与整数秒 `Retry-After`。
- **499 / 504**：`AbortError` → 499 `request_aborted`（客户端中断）；`TimeoutError` → 504 `upstream_timeout`。连通错误 → 502。
- **其它非 2xx（404/429 未解析到/5xx 等）**：状态码、正文与关键头原样透传；HTTP 200 业务错误按语义转码并保留上游原文。
- **脱敏**：`redactText` 应用于生成的错误文案、`usage` 错误与响应摘要；上游原始正文（透传证据）不改写。规则覆盖
  `cookie:` 整行、`csrf`/`x-csrf-token`、`authorization`/`access_token`/`refresh_token`/`token`/`password`/`secret`/`api_key`、
  `Bearer`/`Basic`、JWT、`sk-`/`key-` 形态令牌、手机号中段。`redactHeaders` 将敏感头替换为 `[REDACTED]`。

## 超时、重试与并发闸门（`src/http.mjs` + `src/gate.mjs`）

- **超时**：聊天首包（响应头或首个流分片）默认 60 秒；响应体分片之间与 SSE 空闲默认 120 秒；媒体/积分 JSON 请求默认 30 秒。
  超时统一为 `TimeoutError`，SSE 空闲超时会让已返回的流以 `TimeoutError` 报错。
- **重试（仅输出前）**：聊天在尚未向宿主输出任何分片/正文前，对网络错误、首包超时、空流、502/503/504 重试（默认 1 次，
  线性退避 300ms×次数）。一旦已经转发首个分片，中途断流或空闲超时直接向宿主报错，不重试。429 不自动重试。媒体建任务
  （`integrateGenerate` / `integrateGenerateVideo`）可能扣堆豆，**不重试**；媒体查询/目录请求同样不自动重试，由宿主重试。
- **并发闸门**：每账号一个闸门（loader 实例内）；默认 `maxConcurrency = 1`、`minIntervalMs = 250`。聊天占位从发请求起
  持续到响应体结束/取消；媒体每次 HTTP 调用占位到正文读完。`package.json.magpie.providers.ddesign` 不声明 `maxConcurrency`
  （宿主实测值未验证）。
- **冷却**：429 → 按 `Retry-After` 或默认 60 秒；403 风控 → 10 分钟起、连续风控指数退避、封顶 30 分钟；成功响应清零风控连击。
  冷却状态在 loader 实例内（每账号），不落盘。

## 目录缓存（`src/catalog.mjs`）

- 媒体目录 `listIntegrateModel/new` 按账号 Cookie 的 SHA-256 短哈希为键缓存；TTL 默认 5 分钟（`DDESIGN_CATALOG_TTL_MS`）。
- 同一 key 并发请求 single-flight，共享一次上游请求；成功后刷新 last-good。
- 过期刷新失败：有 last-good 则返回旧目录并标 `stale`（响应头 `X-Magpie-Catalog: last-good-stale`），失败本身不写入缓存，
  下一次请求仍会尝试刷新；无 last-good 时抛给调用方。
- 目录获取失败且静态 51 模型目录里有该媒体模型：用静态条目兜底但**显式标 stale**（`static-stale`），图片不传约束模型、
  按请求 `size` 或默认 1024×1024 发送；目录成功但模型缺失而静态目录有时标 `static-unconfirmed`；都缺失标 `catalog-miss` / `catalog-unavailable`。
- 上游目录返回的模型若带 `whConfig` 约束，仍按原有逻辑归一 ratio/clarity 与尺寸。
- `provider.models` 的账号文本/媒体目录缓存也走 `createCatalogCache`（key 为 Cookie 哈希，TTL 5 分钟）；失败/空/无匹配回退静态可用目录（49 个）并带 `magpie.fellBack` / `magpie.fellBackWhy`，回退结果也缓存以避免每次反射打上游。
- **工具 schema 降级**（`src/tool-schema.mjs`）：聊天请求的 `tools[].function.parameters` 转发前清洗为经典 JSON Schema。内联 `$defs`/`$ref`；丢弃 `$schema`/`$id`/`$defs`/`title`/`default`/`examples`/`format`/`not`/`if`/`then`/`else`/`dependentRequired`/`patternProperties` 等关键字；`type: ["T","null"]` 取 `T`；`anyOf`/`oneOf` 去 null 分支，单分支合并、多分支保留；`allOf` 合并。保留工具名、描述、properties、required、enum、数值约束。未清洗时 d.design 对包含 `$defs`/`$ref`/nullable type 数组（如 `mcp__craft__core_evidence_show`）的请求返回空体 HTTP 500；清洗后 148 个 DSH 工具实测返回 HTTP 200 SSE。

## 签到与账号导出

- 签到（`src/checkin.mjs`）：读 `queryPointTaskNew` 一次；总是尝试每日签到（`EVERYDAY_LOGIN`）。问卷、Agent 体验等其余任务
  属于风险动作，默认不领取，需插件选项 `checkinClaimTasks: true` 或 `DDESIGN_CHECKIN_CLAIM_TASKS=1`。签到不消耗积分。
  上游返回 captcha（验证码/滑块/人机验证）时返回 `{ outcome: "failed", captcha: true, message: "堆友签到需要人机验证（captcha），插件不代解验证码；请打开 https://d.design 手动完成签到" }`，
  不重试也不尝试绕过；登录失效返回 `signIn: "expired"`；失败文案经脱敏。
- 导出账号（`src/export-accounts.mjs`）：默认把 `plugin-auth.json` 中本渠道账号原样导出到
  `~/Downloads/magpie-ddesign-accounts-<时间戳>.json`（动作二次确认、`0600`、Windows 提示 ACL）。选项 `exportRedact: true`
  或 `DDESIGN_EXPORT_REDACT=1` 时导出脱敏副本 `...-accounts-redacted-<时间戳>.json`：`access`/`refresh`/`cookie`/`csrf`/
  `token`/`api_key` 等字段非空值替换为 `[REDACTED]`，保留 `accountId`/`uid`/`expires`/`metadata.username`。

## 真实账号实测（2026-12-16，ddesign / 拾趣的思维链头脑豆，初始 464 堆豆）

- 聊天工具（`qwen3.8-flash`，`get_weather(city)`）：非流式 200，`finish_reason: tool_calls`，参数 `{"city": "上海"}`；带 `role:"tool"` 结果回传第二轮 200，`finish_reason: stop`，回答「上海当前温度 23°C」；流式请求出现 `delta.tool_calls` 分片与 `finish_reason: tool_calls`。
- 图片：`万相2.7-image (I2I)` 经 `/v1/images/generations`（size 1024x1024）200，约 14s，返回 `data[0].url`，扣 10 堆豆（464 → 454）；`自由灵感模版 (I2I)-image` 上游 400「模型约束不存在」（原样透传，未屏蔽；2026-12-18 已从模型表保守剔除）。
- 视频：`HappyWan` 经 `POST /v1/videos` 返回 200 `{id:"1mPL1ASJ5q", object:"video", status:"queued", progress:0}`；轮询 `GET /v1/videos/1mPL1ASJ5q` 先返回 `in_progress`，约 4 分钟后返回 `completed` / `progress:100`；`GET /v1/videos/1mPL1ASJ5q/content` 返回 200 `video/mp4`、2,418,310 字节（MP4 `ftyp` 头），积分保持 444（该任务 `costPoint=0`、`isVipTrial=true`）。
- 余额：`auth.usage` 返回 `{name:"堆豆", balance:464, balanceText:"464"}`。

## 未验证 / 已知问题

- 2026-12-20：安装目录同步并重载；`node --test "tests/*.test.mjs"` 92 项、`scripts/check.mjs` 127 项、`scripts/doctor.mjs` 35 项通过；直连上游确认 `stream:true` 需要 `Accept: text/event-stream`，并确认 `deepseek-v4.1-flash-1017` 虽在 `/api/agent/v1/models` 标为可用，聊天接口仍回「模型不存在」（非流式 `CE-001`「用户设置的model错误」）；`qwen3.8-flash`、`qwen4-max` 带 Accept 头可正常流式。宿主 3426 的模型暴露仍只有 `deepseek-v4.1-flash-1017`，宿主侧聊天未通过。
- 2026-12-18 第五轮改动只在本机单测/mock 上验证；当时未重载插件、未发真实上游请求。真实 `/api/agent/v1/models` 响应字段名已在 2026-12-20 用真实账号读回（25 条文本模型，含 `value`/`provider`/`apiProtocol` 等）；账号权限/套餐字段（显式布尔、VIP 等级、effectiveMemberName/teamName）与 `usageMultiplier` 的真实返回未重新核对。
- 视频参考图/参考视频、图片编辑未实现；其它视频模型未逐一提交（仅实测 `HappyWan` T2V）。
- `自由灵感模版 (I2I)-image` 已从模型表始终剔除（上游文本生图 400「模型约束不存在」；账号目录返回也不恢复，如上游提供模板参数需改代码再接入）。
- 宿主并发上限、上游真实换模型/raw id 回显值未实测；回显规则已改为聊天补全响应无条件写回请求公开 id（mock 覆盖）。
