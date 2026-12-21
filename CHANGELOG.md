# CHANGELOG

## 0.3.9 — 2026-12-21（工具 JSON Schema 降级修 d.design 空体 HTTP 500；隐藏已下线的 deepseek-v4.1-flash-1017）

改了什么：
- 根因：`GPT-6.1 Sol` 对 DSH 发出的部分工具定义返回 HTTP 500 空响应体。抓包实测 DSH 请求含 148 个工具（约 149 KB），其中 `mcp__craft__core_evidence_show` 使用 JSON Schema draft 2020-12 的 `$schema`/`$defs`/`$ref`、`type: ["string","null"]`、`default`、`oneOf`/`anyOf` 等；该单个工具即可让上游在 0.3 秒内回空 500，而去掉 `tools` 或清洗后同一来源请求正常。普通大请求体（9 MB）、长文本（5.5 万 token）、24 个大工具、`reasoning_effort:max`、`stream_options.include_usage` 均可正常流式，确认触发点是 schema 方言不是长度。
- 新增 `src/tool-schema.mjs`：`sanitizeTools(tools)` 在 `chatCompletion` 发给上游前把 `function.parameters` 降级为经典 JSON Schema。内联本地 `$defs`/`$ref`；丢弃 `$schema`/`$id`/`$defs`/`definitions`/`title`/`default`/`examples`/`format`/`not`/`if`/`then`/`else`/`dependentRequired`/`dependentSchemas`/`patternProperties`/`propertyNames`/`contains` 等扩展关键字；可空 `type: ["T","null"]` 取 `T`；单分支 `anyOf`/`oneOf` 合并到父级、多分支保留清洗后的分支、`allOf` 合并 `properties` 与 `required`；递归处理 `properties`/`items`/`additionalProperties`。保留工具名、描述、字段名、required、enum、数值/字符串约束；不修改原对象。
- 下线模型：`deepseek-v4.1-flash-1017` 加入 `KNOWN_UNAVAILABLE_MODEL_IDS`/`KNOWN_UNAVAILABLE_API_IDS`，上游聊天接口实测回 400「模型不存在」。默认静态可用目录 50 → 49（24 文本 + 6 图片 + 19 视频）；同步更新测试、`scripts/check.mjs`、`scripts/doctor.mjs`、README/docs。
- 本机运行配置：0.3.7 起文本公开 id 规范成 slug，`GPT-6.1 Sol` 的旧 id 勾选失效；已备份 `providers.json` 后在 ddesign 的 `models` 勾选新 id `gpt-6.1-sol`。本地网关 `/v1/models` 现列出 `ddesign/qwen4-max` 与 `ddesign/gpt-6.1-sol`，不再列出 deepseek。
- 清理：定位期间加入的临时请求体抓取代码、开关与抓包目录已全部删除。

怎么验证：
- `node --test`：98 pass / 0 fail（新增 `tests/tool-schema.test.mjs` 3 项：真实 `mcp__craft__core_evidence_show` 风格 schema 清洗、多分支/`allOf`/`items`/`additionalProperties` 递归清洗、无参数工具与非法输入原样返回）；`node scripts/check.mjs`：通过 130 · 失败 0；`node scripts/doctor.mjs`：通过 35 · 失败 0。
- 真实上游重放（同账号、走运行中插件 loader）：将抓到的 DSH 请求体（277,778 字节、148 工具、8 条消息）模型改为 `gpt-6.1-sol`、`max_tokens:64` → HTTP 200 `text/event-stream`，解析到 16 个 content 帧，带非空 `finish_reason` 并以 `[DONE]` 结束；同一请求未清洗前 0.8 秒回 HTTP 500 空体。
- 本机 Magpie 网关端到端：`POST /v1/chat/completions`，`model:ddesign/gpt-6.1-sol`，带含 `$defs`/`$ref`/可空 `type` 数组的测试工具 → HTTP 200，content `OK`，`finish_reason:"stop"`；`GET /v1/models` 列出 `ddesign/gpt-6.1-sol`、`ddesign/qwen4-max`。

未验证：
- 未在 DSH 图形界面里由用户再次发送完整长会话；`qwen4-max` 未用 DSH 全量 148 工具实发聊天；清洗规则对任意外部工具 schema 的覆盖只做了上述特征与真实 148 工具验证，未穷举所有 JSON Schema 关键字。

## 0.3.8 — 2026-12-21（流式补 finish_reason，修严格客户端 Stream ended without finish_reason）

改了什么：
- `src/sse.mjs`：`transformSseStream` 新增可选 `finishGuard`（`observe(payload)` / `closing()`）。已转发数据且遇到 `[DONE]`、或流干净 EOF 需要补 `[DONE]` 时，先调用 `closing()` 在 `[DONE]` 之前输出合成结束帧；不传 `finishGuard` 时行为与之前完全一致。
- `src/echo-model.mjs`：新增 `createFinishReasonGuard(requestedModel)` 并接入 `rewriteSseStream`。逐帧记录每个 choice 是否出现过非空 `finish_reason`，以及是否出现过 `tool_calls` / `function_call` 增量。流干净结束仍缺 `finish_reason` 时合成一个 `chat.completion.chunk`：沿用上游 `id`/`created`，`model` 写请求公开 id，`choices[].delta` 为 `{}`，`finish_reason` 在见过工具调用时为 `tool_calls`，否则为 `stop`。上游已声明 `finish_reason`（`stop`/`length`/`tool_calls` 等）不重写、不重复补；`choices:[]` 的 usage-only 帧、只有注释或空流不补。
- 断流边界：只在流正常 flush 时补结束帧；上游流中途报错（socket 错误/空闲超时）仍原样向上抛错，不伪造 `finish_reason`，保留宿主重试与告警语义。若上游是“干净 EOF 但内容其实未生成完”，补 `stop` 只解决严格客户端的协议报错，不能保证内容完整（见未验证）。
- 测试：92 → 95 项。`tests/echo-sse.test.mjs` 新增 3 项：干净 EOF/已有 `[DONE]` 补 `stop` 帧、工具调用增量补 `tool_calls` 且已有 `length` 不重复补、usage-only/无 choice 不补；loader 流式与 usage-only 用例同步断言合成结束帧位于 `[DONE]` 之前；`tests/resilience.test.mjs` 断流用例断言不出现伪造的 `finish_reason`。
- 文档：README、docs/protocol.md、docs/parity.md 同步 SSE 结束帧语义。

怎么验证：
- `node --test`：95 pass / 0 fail；`node scripts/check.mjs`：通过 127 · 失败 0；`node scripts/doctor.mjs`：通过 35 · 失败 0。

未验证：
- 未向真实 d.design 上游重放流式请求；真实上游缺 `finish_reason` 的原因（上游截断还是省略收尾帧）未复测。若上游是中途截断，现在不会再有 `Stream ended without finish_reason`，但仍可能拿到不完整正文；工具调用流的结束原因按已见增量推断。

## 0.3.7-local.20261220 — 2026-12-20（聊天流式请求补 Accept: text/event-stream；上游 deepseek-v4.1-flash-1017 实测不可用记录）

改了什么：
- 聊天请求头（`src/hooks.mjs` 的 `chatCompletion`）：请求体 `stream: true` 时强制 `Accept: text/event-stream`，非流式不改。d.design `/api/agent/v1/chat/completions` 在缺这个头时，`stream:true` 会返回 HTTP 200 `{"code":"PARSE_ERROR","success":false,"message":"响应解析失败"}`；2026-12-20 直连上游对照实测：同一条 `qwen3.8-flash` 请求，不带这个头回 `PARSE_ERROR`，带上回 `text/event-stream` 并正常出数据帧。
- 测试：91 → 92 项；`tests/echo-sse.test.mjs` 新增「loader 聊天请求头：stream:true 强制 Accept text/event-stream，非流式保持原值」，同时断言 Cookie / CSRF 头仍保留。
- 文档：`README.md`、`docs/protocol.md`、`docs/parity.md`、`NOTICE.md` 同步请求头要求与已知限制；记录 2026-12-20 实测：目录里的 `deepseek-v4.1-flash-1017` 仍被聊天接口拒为「模型不存在」（非流式 `CE-001`「用户设置的model错误」），同路径 `qwen3.8-flash` / `qwen4-max` 带 Accept 头可流式。

怎么验证：
- `node --test "tests/*.test.mjs"`：92 项通过，0 失败，exit 0；`node scripts/check.mjs` 127 项通过；`node scripts/doctor.mjs` 35 项通过。
- 安装目录同步后跑同一套测试；插件 loader 用真实账号直连 `qwen3.8-flash`（`stream:true`，`max_tokens:16`，入站 Accept 故意设 `application/json`）返回 `text/event-stream` 并收到数据帧。
- 证据档位：单元/mock、静态审查、真实上游直连；宿主 3426 全链路只验到 `deepseek-v4.1-flash-1017` 仍被上游拒绝，宿主 3426 未暴露 `qwen3.8-flash`。

未验证：
- magpie 里堆友只暴露 `deepseek-v4.1-flash-1017` 一个模型，上游聊天接口拒绝它，宿主侧聊天仍未通过；未改 magpie 的模型勾选/路由设置。
- 宿主 `usage.jsonl` 的 `served` 与真实模型回显未通过 3426 复测。

## 0.3.7-local.20261218b — 2026-12-18（第五轮复核修复：权限/字段兼容、usage 测试、rate 收紧、config 自定义条目、图片显示名、tag 代理对安全）

改了什么：
- 账号权限判定（`src/catalog.mjs`）：`accountEntitlementsOf` 不再把泛化 `teamName`（如 `设计团队`）判为付费；优先显式布尔、VIP 等级（`vipLevel`/`memberLevel` 等）与 `effectiveMemberName`，有 `effectiveMemberName` 时不再看 `teamName`；布尔字符串大小写兼容。
- 可用性字段兼容（`src/catalog.mjs`）：`rowIsAvailable` / `rowRequiresPaid` 字段读取大小写稳健，兼容 `enable:false`、`visible:"FALSE"`、`status:"DELETED"`、`hidden:"TRUE"`、`deleted:"true"`、`presentation.visible:"FALSE"`，并补充 `deleted` 等 blocked 状态。
- `liveOverridesOf` 的 `rate` 只认真实 `usageMultiplier`（顶层或 `presentation.usageMultiplier`），移除 `rate` / `coefficient` / `multiplier` 猜测。
- `configHook`（`src/hooks.mjs`）：只刷新静态可用模型、只剔除已确认下架的静态模型（`自由灵感模版 (I2I)-image`）；不在静态目录的用户手工自定义条目原样保留，不再静默删除。
- tag 合并（`src/hooks.mjs`）：优先紧凑形式 `上下文·原tag`（如 `262K·beta`）；超 16 字按代码点截断，代理对（emoji 等）安全不拆半。
- 图片显示名（`src/context.mjs`）：4 个带 `-image` 的图片显示名追加 ` image`（如 `标准图片模型 (I2I) image`），满足前端 rawId 规则；原显示名保留为 `aliases`。
- 文档：README 第 122 行改为与实现一致的「始终不列出，账号目录返回也不恢复」；README / `docs/protocol.md` / `docs/parity.md` / NOTICE 同步权限字段、rate、tag、config 自定义条目与图片显示名。
- 测试：85 → 90 项；新增个人版+设计团队权限、rowIsAvailable 字段变体、rate 只认 usageMultiplier、config 自定义条目保留、图片/文本显示名 rawId 与 raw apiId 检查、usage 字段保留与 SSE 仅 usage 帧（`choices:[]`+`usage`）及 loader 流式 usage 帧；check 126 → 127 项，doctor 33 → 35 项。

怎么验证：
- `npm test`：90 项通过，0 失败，exit 0。
- `npm run check`：127 项通过，exit 0；`npm run doctor`：35 项通过，exit 0。
- 证据档位：单元/mock、静态审查；**实机未验证**。

未验证：
- 未执行 `magpie plugin off/on`、未重启网关、未同步安装目录；运行中的 3425 是否加载新代码未实机确认。
- 未发真实上游请求：账号权限/套餐字段（显式布尔、VIP 等级、effectiveMemberName/teamName）与 `usageMultiplier` 的真实返回未重新核对；上游仍返回 PARSE_ERROR，回显、usage 帧与 `usage.jsonl` 的 `served` 未实机确认。

## 0.3.7-local.20261218 — 2026-12-18（第五轮上下文封顶/K tag、账号可用模型过滤、回显统一改写）

改了什么：
- 上下文归一与 tag（`src/hooks.mjs`）：`magpieContextOf` 把 `>= 1,000,000` 的文本上下文统一写 `limit.context = 1,000,000`（`gemini-3.5-flash` 1048576、`deepseek-v4-flash-0731`/`gpt-5.5-0424-global`/`gpt-6.1-sol` 1050000、`gpt-5.6-terra/luna/sol` 1178000 不再让前端显示 1.0M/1.1M/1.2M）；`src/context.mjs` 原始快照值不改。`< 1,000,000` 保留真实 `limit.context` 并写 `tag = Math.round(context/1000) + "K"`（8 个模型：`991K` ×3、`262K` ×2、`256K` ×2、`200K`）；已有 tag 优先合并为紧凑 `上下文·原tag`，按代码点安全截断到 ≤16 字；1M 模型不写 tag。
- config 刷新（`src/hooks.mjs`）：`configHook` 用新静态条目刷新旧配置的 `id/apiId/name/limit/tag`，旧公开 id 键归一到公开 id；无新 tag 删除旧 tag，无新 cost/limit 删除旧字段；保留宿主既有 `disabled` 等字段，只剔除已确认下架的静态模型（用户自定义条目保留，见 20261218b）；不再用 `{...models, ...existing.models}` 让旧 `1048576/1050000/1178000` 与旧 tag 压过新值。
- 账号可用模型过滤（`src/catalog.mjs`、`src/hooks.mjs`）：`provider.models(provider, { auth, signal })` 有登录 Cookie 时并行读取账号文本目录 `GET /api/agent/v1/models`、账号媒体目录 `listIntegrateModel/new` 与 `/api/user/getUser`；按账号目录返回、可见/可用字段（`visible/accessible/enabled/show/hidden/disabled/delisted/status/permission`）、套餐字段（`vipOnly/memberOnly/paidOnly` 等仅套餐判定付费时保留）与图片约束（`imageGenConstraint.extra.whConfig`）过滤；上游真实 `maxContextLength`/`maxOutputLength`/`costInput`+`costOutput`/`usageMultiplier`/`free` 有值时覆盖静态值，无值不猜。已知不可用的 `自由灵感模版 (I2I)-image`（上游 400「模型约束不存在」）从模型表保守剔除，默认静态可用目录 50 个（25 文本 + 6 图片 + 19 视频）。
- 缓存与回退（`src/hooks.mjs`）：账号目录按 Cookie 的 SHA-256 短哈希缓存，TTL 5 分钟 + single-flight；目录失败/为空/无匹配回退静态可用 50 并标 `Symbol.for("magpie.fellBack") = true` + `Symbol.for("magpie.fellBackWhy")` 原因，回退也计入 TTL 缓存避免频繁打上游；无登录不打上游、不标回退；宿主 abort 不缓存。
- 回显统一改写（`src/echo-model.mjs`）：聊天补全响应（JSON/SSE）顶层 `model` 无论上游是等价别名、显示名、apiId、未知 raw id、真实换模型值还是缺失 `model`，都改为请求对应的公开 id；无 choices 且无 model 的 HTTP 200 业务错误（如 PARSE_ERROR）不注入 model；reasoning 双写与 SSE 行为不变。
- 测试（81 → 85 项）：`tests/model-ids.test.mjs` 更新 deepseek-v4-flash-0731 期望 context 为 1000000、kimi-k2.7-code tag `262K`、gemini-3-pro-preview tag `256K`，换模型/未知 raw id 断言改为改写为公开 id；`tests/echo-sse.test.mjs` 更新未知/换模型/缺失 model 断言并加业务错误不注入；`tests/media.test.mjs` 图片数 7→6、断言 `991K` 与自由灵感不列；新增 `tests/catalog-filter.test.mjs` 4 项覆盖 1M 封顶、8 个 K tag、tag 合并 ≤16 字、config 刷新、账号目录过滤与上游字段回填、缓存复用、失败/空/无匹配回退与 `fellBack` 标记。
- 检查与文档：`scripts/check.mjs` 115→126 项、`scripts/doctor.mjs` 28→33 项（1M 封顶、K tag、tag≤16、50 个可用模型、已知不可用不列、config 刷新、回退标记）；README、`docs/protocol.md`、`docs/parity.md`、`NOTICE.md` 同步。

怎么验证：
- `node --test "tests/*.test.mjs"`：85 项全部通过，0 失败，exit 0。
- `node scripts/check.mjs`：126 项全部通过，exit 0；`node scripts/doctor.mjs`：33 项全部通过，exit 0。
- 证据档位：单元/mock、静态审查；**实机未验证**。

未验证：
- 未执行 `magpie plugin off/on`、未重启网关、未同步安装目录；运行中的 3425 是否加载新代码未实机确认。
- 未发真实上游请求：真实 `/api/agent/v1/models` 与 `listIntegrateModel/new` 的账号过滤字段本轮未重新探测，按 2026-12-16 摘要与常见字段兼容解析；上游仍返回 PARSE_ERROR，回显与 `usage.jsonl` 的 `served` 未实机确认。

## 0.3.7-local.20261217c — 2026-12-17（第四轮回显归一为目录公开 id）

改了什么：
- 回声目标归一（`src/catalog.mjs`、`src/hooks.mjs`、`src/echo-model.mjs`）：magpie 传给插件 loader 的 `body.model` 是 `api.id`（上游真实 id，如 `moonshot/kimi-k2.7-code`），此前 `requestedModel` 直接取 `parsed.model`，等价回声被回写成该 apiId，宿主 `usage.jsonl` 的 `served` 出现原始值、UI 显示橙色原始模型标签。现 `src/catalog.mjs` 新增 `publicModelIdOf`（公开 id / 显示名 / apiId / 旧别名 / `::` 前缀 → 目录公开 id，未知值原样返回）；`src/hooks.mjs` 在改写上游 body 前把 `requestedModel` 归一为公开 id，`src/echo-model.mjs` 的 `rewriteModelAndReasoning` 也把目标归一为公开 id；流式（SSE）与非流式（JSON）共用该路径。只改写等价回声（同模型的已知别名 / apiId / 显示名），未知值与真实换模型原样透传。
- 测试（81 项）：`tests/model-ids.test.mjs` 扩展到 7 项——公开 id 与旧别名请求回声均为公开 id；gateway 传 apiId 时上游收到 apiId、非流式与流式回声均为公开 id；apiId 输入下真实换模型不被伪装；`publicModelIdOf` 与 `rewrite*` 直接调用覆盖。`tests/echo-sse.test.mjs` 旧别名断言改为归一公开 id，并加 apiId 输入回声断言。
- 文档：README、`docs/protocol.md`、`docs/parity.md`、NOTICE.md 同步「回声归一为目录公开 id」。

怎么验证：
- `node --test "tests/*.test.mjs"`：81 项全部通过，0 失败，exit 0。
- `node scripts/check.mjs`：115 项全部通过，exit 0；`node scripts/doctor.mjs`：28 项全部通过，exit 0。
- 证据档位：单元/mock、静态审查；**实机未验证**。

未验证：
- 未执行 `magpie plugin off/on`、未重启网关；运行中的 3425 是否加载新代码、宿主 UI 与 `usage.jsonl` 的 `served` 是否已为公开 id 未实机确认。
- 未发真实上游请求：真实上游在 apiId 请求下的回显值未复测。

## 0.3.7-local.20261217b — 2026-12-17（第四轮公开模型 id 清理，对齐宿主 UI）

改了什么：
- 公开 id 清理（`src/context.mjs`）：文本 6 个模型改为干净 slug 并配对应显示名（`kimi-k2.7-code` / Kimi K2.7 Code、`minimax-m3` / MiniMax-M3、`claude-sonnet-5-bedrock` / Claude Sonnet 5 (Bedrock)、`claude-sonnet-5-vertex` / Claude Sonnet 5 (Vertex)、`deepseek-v4-flash-0731` / DeepSeek V4 Flash 0731、`gemini-3-pro-preview` / Gemini 3 Pro Preview）；显示名字母数字包含 id 字母数字且同渠道不重名，避免宿主前端 rawId/tell 规则把原始 id 小字露出来。
- apiId 与别名（`src/context.mjs`、`src/catalog.mjs`）：`apiId` 与 `api.id` 保留上游真实 id（`moonshot/kimi-k2.7-code`、`MiniMax/MiniMax-M3`、`bedrock/claude-sonnet-5`、`vertex/claude-sonnet-5` 等）；`aliases` 记录 4 个改动模型的旧公开 id；`apiIdOf` / `catalogModelOf` / `staticMediaModelOf` / `equivalentEchoModelSet` 支持别名（`::` 前缀切分后继续映射），旧公开 id 仍作请求别名兼容且不列在模型表里。
- 元数据：能力、上下文、输出、费用、temperature、reasoning 等字段与改动前一致；静态目录与模型表键同步为公开 id，config / models 钩子只列新 id。
- 检查与文档：`scripts/check.mjs` 107→115 项（文本显示名含 id 字母数字、显示名唯一、6 模型映射、旧 id 不入表、apiIdOf 新/旧映射、回声集合含别名、README 同步）；`scripts/doctor.mjs` 24→28 项（rawId/tell、旧 id 不入表、apiId 映射）；README、`docs/protocol.md`、`docs/parity.md`、NOTICE.md 同步。
- 测试（74→81 项）：`tests/media.test.mjs` 与 `tests/resilience.test.mjs` 更新到公开 slug / 别名语义，新增 `tests/model-ids.test.mjs` 4 项（映射与元数据保持、rawId/tell 规则、apiId 与回声别名、loader 聊天新旧 id 上游映射与回声回写）。

怎么验证：
- `node --test "tests/*.test.mjs"`：81 项全部通过，0 失败，exit 0。
- `node scripts/check.mjs`：115 项全部通过，exit 0（含语法检查）。
- `node scripts/doctor.mjs`：28 项全部通过，exit 0。
- 证据档位：单元/端到端 mock、静态审查；**实机未验证**。

未验证：
- 未执行 `magpie plugin off/on`、未重启网关；运行中的 3425 是否加载新代码、宿主 UI 是否不再显示 rawId/tell 小字未实机确认。
- 未发真实上游请求：真实上游对公开 id/别名请求的响应与回声值未复测；媒体 4 个带 `-image` 后缀的 id 未纳入本轮（宿主供图要求 id 含 `image`）。

## 0.3.7-local.20261217 — 2026-12-17（第三轮本地打磨 + 文档整理）

改了什么：
- 回显与 SSE（新增 `src/echo-model.mjs`、`src/sse.mjs`）：聊天 JSON/SSE 统一修正。`model` 只把与请求等价的目录 id / 显示名 / apiId / 旧别名回写为请求 id，未知值、缺失值与其它模型名原样透传（不掩盖真实换模型）；`reasoning_content` ↔ `reasoning` 在 message/delta/根层双写。SSE 逐行跨 chunk 保留 LF/CRLF 与空行，多行 `data:` 按规范拼接，`[DONE]` 后停读、缺失时在已转发数据后补齐，空流不补。
- 错误与请求层（`src/errors.mjs` + 新增 `src/redact.mjs`）：429 解析 `Retry-After`（秒/小数/HTTP 日期，`retry-after-ms` 优先）并原样透传正文与头，同时按账号开启本地冷却（冷却期内新请求返回 429 `account_cooldown` + 整数秒 `Retry-After`，不发上游）；403 拆 `risk_control` / `content_filtered` / `permission_denied` 并附中文 `hint`（风控同时开启指数退避冷却）；`AbortError`→499 `request_aborted`、`TimeoutError`→504 `upstream_timeout`、连通错误→502；生成的错误文案、usage 错误与摘要经 `redactText` 脱敏（cookie/csrf/authorization/token/Bearer/JWT/`sk-`/手机号中段）。
- 请求韧性（新增 `src/http.mjs`、`src/gate.mjs`）：聊天首包 60s、SSE 空闲 120s、媒体/积分 JSON 请求 30s 超时（统一 `TimeoutError`）；聊天仅在输出前重试（网络错误、首包超时、空流、502–504，默认 1 次线性退避），已输出后断流不重试，429 不自动重试，媒体建任务不重试；每账号并发闸门（默认 1 并发 + 250ms 间隔）+ 429/风控冷却（封顶 30 分钟）；清单未声明 `maxConcurrency`（无实测依据）。
- 目录缓存（新增 `src/catalog.mjs`）：媒体目录 TTL 5 分钟 + single-flight + last-good；失败不缓存；过期刷新失败回 last-good 并标 `last-good-stale`，首次失败走静态目录兜底并标 `static-stale` / `static-unconfirmed`；图片响应头 `X-Magpie-Catalog` 明示来源，不掩盖 stale。
- 签到与导出（`src/checkin.mjs`、`src/export-accounts.mjs`、`index.mjs`）：签到默认只领每日签到（不消耗积分），问卷/体验等风险任务需 `checkinClaimTasks: true` 或 `DDESIGN_CHECKIN_CLAIM_TASKS=1`；captcha 如实返回 `{ outcome: "failed", captcha: true, message }`，不代解；登录失效返回 `signIn: "expired"`。导出账号默认行为不变（明文 + 二次确认 + 0600 + ACL 提示），新增 `exportRedact: true` / `DDESIGN_EXPORT_REDACT=1` 脱敏导出（凭据字段 `[REDACTED]`、文件名 `-redacted-`）。
- 工程：`package.json` 增加 `test` / `check` / `doctor` / `probe` 脚本与 `files`（NOTICE.md、docs、scripts）；新增 `scripts/doctor.mjs`（无凭据无网络自检）、`scripts/probe-live.mjs`（默认 dry-run，`--confirm` 才经 3426 shim 发最小探测，禁止直连 3425）；`scripts/check.mjs` 扩到 107 项（脚本、文件存在、30 个 mjs `node --check`、51 模型计数、README/NOTICE/doctor/probe 约束）；README 重写（51 模型表、文件对照、选项/环境变量、已知限制、测试现状）；新增 `NOTICE.md`；更新 `docs/protocol.md`、`docs/parity.md`。
- 测试：既有 36 项全过并新增 38 项（共 74 项）：`tests/echo-sse.test.mjs`、`tests/errors-r3.test.mjs`、`tests/resilience.test.mjs`、`tests/checkin-export-r3.test.mjs`。`tests/errors.test.mjs` 中 429 后的 5xx 断言改用新 loader 实例（429 现在会开启账号冷却，属有意新行为）。
- 文档整理（2026-12-17 夜）：按 bohr 仓库风格统一 README（居中标题、徽章、`<sub>` 来源行、通道与能力、51 模型目录、登录与续期、额度、签到与插件选项、安装与测试、目录结构、已知限制、许可与来源）、NOTICE.md 与 CHANGELOG.md；新增 `assets/icon.png`、`.gitattributes`、`.github/workflows/test.yml`；`package.json` 补 `author` / `repository` / `homepage` / `bugs` / `keywords` 与 `files` 的 `assets`；已知限制写明真实上游聊天返回 PARSE_ERROR「响应解析失败」（2026-12-16 20:40 前既有记录，2026-12-17 经 3426 复测非流式 502 / 流式空流）且未验证真机。未改插件代码与测试语义。

怎么验证：
- `node --test "tests/*.test.mjs"`：74 项全部通过，0 失败，exit 0。
- `node scripts/check.mjs`：107 项全部通过，exit 0（含语法检查）。
- `node scripts/doctor.mjs`：24 项全部通过，exit 0。
- 所有改动与新增 `.mjs` 文件 `node --check` exit 0。
- 补丁集（项目内部台账，不在仓库内）在 0.3.7 干净基线的临时副本上实测 `git apply -p1 --check`、apply、`reapply.ps1` 通过。
- 证据档位：单元/端到端 mock、静态审查；**实机未验证**。

未验证：
- 未执行 `magpie plugin off/on`、未重启网关；运行中的网关是否加载新代码未验证。
- 未发真实上游请求：真实 429/403 文案、`Retry-After`、SSE 真实帧结构/多行 data、模型回声真实值、目录接口失败形态、冷却与并发闸门在真实账号的表现、`X-Magpie-Catalog` 宿主是否透出均未复测。真实聊天仍返回 PARSE_ERROR「响应解析失败」（既有记录与 2026-12-17 经 3426 的复测），真机聊天不可用未验证已修复。
- 上游仓库 404 未处置；`export-accounts` 默认仍为明文（仅新增可选的脱敏导出）。

## 0.3.7 — 2026-12-16 模型目录对齐 live、视频宿主契约与能力修复

- 模型目录重建：文本 25 条改用上游真实 `value` 作键（如 `claude-sonnet-5`，显示名保留 `Claude Sonnet 5`），补 `cost: {input, output}` 与 `capabilities.temperature`（来自 `supportsTemperature`）；媒体 26 条由 live `listIntegrateModel/new` 按 `publicId` 去重（7 图片 + 19 视频），补齐 `HappyWan` / `HappyWan Prime`，4 个图片键补 `-image` 后缀以满足宿主供图路由；媒体不写 `limit`，视频能力按 I2V/V2V 约束写 `input.image` / `input.video`。
- 端点：`POST /v1/videos` 建任务返回 `{id,object,status,progress}`，`GET /v1/videos/{id}` 返回宿主状态枚举，`GET /v1/videos/{id}/content` 拉取并返回字节（不再 302）；`/images/edits` 明确 400，未实现端点 501（不再把未知路径交给全局 fetch）。
- 图片：`size` 映射 ratio/clarity，并按模型 `resolutionConfig`/`aspectRatioConfig` 允许值归一（修复 2K-only 模型 1K 报错）；聊天转发删除 `content-length` 避免映射后长度不符。
- 名称：`magpie.name` 与 `providers.ddesign.name` 统一为官网标题证据「堆友Agent」。
- 验证：`node --test "tests/**/*.test.mjs"` 36 项通过；`node scripts/check.mjs` 56 项通过；skill `check.mjs` 17 项通过。真实账号：工具调用非流/流式 200（`tool_calls` / `finish_reason`），tool 结果回传第二轮 200；`万相2.7-image (I2I)` 生图 200（10 堆豆）；`HappyWan` T2V 经 `/v1/videos` 200 建任务，约 4 分钟完成（`completed`/100），`/content` 返回 200 `video/mp4` 2,418,310 字节（MP4 `ftyp` 头），积分不变（`costPoint=0`/`isVipTrial=true`）。

## 0.3.6 — 2026-12-16 错误透传与模型字段补齐

- 新增 `src/errors.mjs`：非 2xx 原样透传状态码、正文与必要响应头（含 `Retry-After`）；HTTP 200 业务错误按语义映射状态码并保留上游原文；401 有登录失效证据才写 `X-Magpie-Sign-In: expired`，裸 401 不写头，402 写 `kept`，403/404/429 保留。
- 聊天、积分、媒体接口统一使用上游错误；图片/视频生成错误不再统一改写 502。
- 去掉无证据的套餐推导与默认回退（`个人版` / `团队版`），`plan` 只取上游明确返回的 `teamName` / `effectiveMemberName` 等字段；任务进度不再混入额度窗口。
- `readPointBalance` 缺 `amount` / `coinAmount` 返回 `null`，不再填 0。
- 模型条目补齐 `modalities`、`tool_call` / `capabilities.toolcall` 与 `capabilities.input`/`output` 五模态布尔字段；8 个上游声明视频输入的模型补 `input.video: true`，聊天模型不声明 `input.audio`。

### 验证

- `node --test "tests/*.test.mjs"`：32 项全过（新增错误透传、401/402 头、图片/视频错误、套餐字段与模型能力测试）。
- `node scripts/check.mjs`：44 项全过。
- 未做真实账号回归（本轮仅本地单测与 check）。

## 0.3.5 — 2026-12-12

- 额度卡片改为余额窗口：`{ name: "堆豆", balance, balanceText, unit }`，不再把余额当总量（旧写法 `limit = amount` 让进度条永远 0%，余额为 0 时显示「剩余 1 堆豆」）
- 数值按 8.0 归一：剥货币符号、千分位、空白，K/M 按 1024 进制换算；`balanceText` 是纯数字文本，不用 `toLocaleString`
- 积分接口返回非对象时返回 `{ error: <原始片段> }`，不造窗口；字段缺失时给「未提供额度数据」文字窗口
- 任务窗口去掉自造键 `textOnly`，改为 `aside: true`；任务列表为空时不出这个窗口
- 新增 `src/quota.mjs`（归一、余额文本、8.2 判定表），补 `tests/quota.test.mjs`

## 0.3.4 — 2026-12-09

- 新增「导出账号」卡片动作：把本渠道在 `plugin-auth.json` 里的账号导出成 OpenCode auth.json 兼容文件，落到 `~/Downloads/magpie-ddesign-accounts-<时间戳>.json`，权限 0o600。

## 0.3.3 — 2026-12-05

- 渠道元数据集中到 `package.json` 的 `magpie.providers`：ID、显示名、官网、并发一处维护
- `index.mjs`、context、config 都从这份清单读取，provider 名称不再写死
- provider 配置补 `website`。当前 Magpie 只在插件替换内置 provider 时显示该字段；自定义插件要等宿主支持

## 0.3.2 — 2026-12-05

- 每日签到已完成时返回 `claimed`，不再返回 `done`。宿主只在 `claimed` 时盖当天时间戳；旧返回会让卡片一直显示「立即签到」
- 签到先读一次任务列表，再交给每日签到与该轮任务领取使用，少一次 `queryPointTaskNew`
- 每日签到任务不存在时返回 `inactive`


## 0.3.1 — 2026-12-04

- 模型列表改用可读显示名作为 ID：文本用官方 label，图片/视频用「名称 (分组)」。loader 再映射回真实 modelId/publicId。
- 重名自动追加 ` #2`，保证 62 个模型 ID 唯一。

## 0.3.0 — 2026-12-04

- 接入图片生成：`/images/generations` → `integrateGenerate`，自动轮询，返回 OpenAI `data[].url`。实测 7.8 秒返回图片。
- 接入视频生成：`/videos/generations` → `integrateGenerateVideo`。
- 签到会尝试领取全部未完成任务，包括问卷与 Agent 体验；条件未达成时服务端不发放。

## 0.2.2 — 2026-12-04

- 用量卡片加入任务摘要：`未完成 7 / 9 个`。
- 任务列表来自 `/api/point/queryPointTaskNew`。

## 0.2.1 — 2026-12-04

- 提供商名改为「堆友」，图标换成网站 favicon。
- 账号名取 `/api/user/getUser` 的 `username`；套餐按前端逻辑从 `teamId` 判断：`DUIYOU` → 个人版。
- 加入每日签到：`EVERYDAY_LOGIN`，奖励 80 堆豆。
- 62 个模型全部保留，不再去重。

## 0.2.0 — 2026-12-04

- 加入全部 25 个文本模型（不管当前账号是否有权限）。
- 加入图片模型 7 个、视频模型 24 个（按 publicId 去重，共 49 个唯一模型）。
- 模型能力按 `/api/agent/v1/models` 与 `/api/v1/aigc/model/listIntegrateModel/new` 写入：上下文、输出、推理、工具、视觉、图片/视频输出。

## 0.1.0 — 2026-12-04

- 新建 `magpie-design`，供应商 `ddesign`，显示名「堆友 D.DESIGN」。
- 只支持浏览器登录，保存 Cookie 与 `XSRF-TOKEN`。
- 模型：FLAGSHIP / ECONOMY / Qwen3.8-Max / GLM-5.2 / DeepSeek-V4-Flash。
- 对话走 `https://d.design/api/agent/v1/chat/completions`。
