# 与堆友Agent 网页/接口的行为对齐

| # | 维度 | 上游行为 | 插件行为 | 差距 | 结论 |
|---|---|---|---|---|---|
| 1 | 登录态 | 浏览器 Cookie + `x-csrf-token` | 浏览器登录读 Cookie/CSRF 存 metadata | 无 | 已对齐 |
| 2 | 会话 | 请求级聊天，无服务端会话 ID | 透传 messages，无状态 | 无 | 已对齐 |
| 3 | 流式 | SSE `chat.completion.chunk`，要求请求带 `Accept: text/event-stream`（缺头时 HTTP 200 `PARSE_ERROR`「响应解析失败」）；正常流应带非空 `finish_reason` | `stream:true` 时强制 `Accept: text/event-stream`；逐行 SSE 变换：跨 chunk、保留 LF/CRLF/空行、多行 data 拼接、[DONE] 补齐/停读；干净结束时仍缺 `finish_reason` 则在 `[DONE]` 前补合成结束帧（`stop`，见过工具调用为 `tool_calls`；上游已有不重写，usage-only/空流不补，中途断流不补）；首包 60s / 空闲 120s 超时 | 合成 [DONE] 与缺失的 `finish_reason` 结束帧均为插件补发 | 已对齐（mock；合成结束帧 95 项测试通过，真实上游缺帧原因未复测） |
| 4 | 历史与上下文 | 25 个文本模型，各自 maxContextLength | `>=1,000,000` 统一写 `limit.context = 1,000,000` 且不写上下文 tag（已有非上下文 tag 剥离旧 `1M`/`256K`/`上下文` 片段后保留，如 `1M+256K·beta` → `beta`）；`<1,000,000` 保留真实值并写 `Math.round(context/1000)+"K"` tag（已有 tag 循环剥离所有旧上下文 token 后合并为紧凑 `上下文·原tag`，如 `256K·beta` → `262K·beta`、`上下文·229K·beta` → `262K·beta`，按代码点截断 ≤16 字不拆代理对）；不改写历史 | 原始快照在 `src/context.mjs` 不改（图片显示名追加 ` image` 满足 rawId，旧名留别名） | 已对齐 |
| 5 | 附件 | 图片/视频按 inputModalities | 透传 image_url/video_url；文件由宿主拍平 | 文件内容不到上游 | 宿主限制 |
| 6 | thinking | reasoning 字段与 reasoning_content | 保留上游字段并双写 `reasoning_content` ↔ `reasoning`（message/delta/根） | 上游两者都给且不同值时保持原样 | 已对齐（mock 验证） |
| 7 | 模型目录 | `/models` 账号可用文本模型 + 集成媒体目录 | 静态可用 49（24 文本 + 6 图片 + 19 视频，已知不可用的自由灵感模版与 deepseek-v4.1-flash-1017 始终不列）；`provider.models` 有 Cookie 时按账号 `/models` 与 `listIntegrateModel/new` 过滤（剔除 `visible:false` / `enable:false` / `"FALSE"` / `status:"DELETED"` / `已下架` 等隐藏/禁用/无权限/无图片约束条目，`status`/`state`/`permission`/`access`/`accessStatus` 同时检查顶层与 `presentation` 嵌套对象；套餐判定优先显式布尔/VIP 等级/effectiveMemberName，泛化 teamName 不算付费；`usageMultiplier` 才写 rate，不从 rate/coefficient/multiplier 猜），按 Cookie 哈希缓存 5 分钟；失败/空/无匹配回退静态可用 50 并标 `magpie.fellBack` + `magpie.fellBackWhy`；宿主 abort signal 传到媒体目录 `listIntegrateModels`/`createMediaClient`/`call`，abort 时挂起请求立即中止并回退；config 钩子只剔除已确认下架的静态模型，保留用户自定义条目；媒体目录 TTL 5 分钟 + single-flight + last-good，失败不缓存，静态兜底标 stale（`X-Magpie-Catalog`） | 真实 `/api/agent/v1/models` 字段名与权限字段未重新探测；媒体 id 仍保留上游 name/publicId（图片含 `-image` 满足宿主供图） | 已对齐（账号过滤 mock） |
| 8 | 工具调用 | Chat 原生 tools/tool_choice | 原样转发；流式/非流式 tool_calls、role:"tool"、finish_reason 保留 | 无 | 已对齐（实测） |
| 9 | 图片/视频生成 | `integrateGenerate` / `integrateGenerateVideo` + detail 轮询 | `/v1/images/generations`、`/v1/videos` CRUD + content 字节；建任务不重试 | 参考图/视频输入与 edits 未接 | 部分对齐（实测文生图/文生视频） |
| 10 | 额度 | `/api/point/getPoint` 堆豆余额 | 余额窗口 `balance` + `balanceText`，签到任务走 checkin | 无总量字段 | 已对齐 |
| 11 | 错误与重试 | 401/402/429/5xx 原文 | 401 有证据 expired、裸 401 不写；402 kept；429 解析并透传 Retry-After（秒/HTTP 日期）并账号冷却；403 拆 risk/content/permission + 中文 hint；499/504 分类；文案脱敏；仅输出前重试，429 不重试 | 403 由原文透传改为结构化 JSON（有意 deviation） | 有意偏离（已测） |
| 12 | 模型回显 | 上游可能回显目录显示名/apiId/raw id | 聊天补全 JSON/SSE 顶层 `model` 无条件改写为请求对应的公开 id（未知 raw id、换模型值、缺失 model 同样），`usage` 字段不改动（含 SSE 仅 usage 帧 `choices:[]`+`usage`），非聊天业务错误不注入；请求为 apiId 时也写公开 id | 宿主 3426 侧因唯一暴露的 `deepseek-v4.1-flash-1017` 被上游拒绝未复测（loader 直连 `qwen3.8-flash` 已见流式响应） | 已对齐（mock 验证） |
| 13 | 并发与风控 | 上游限流/风控按账号 | 本地闸门默认 1 并发 + 250ms 间隔；429 按 Retry-After、403 风控指数退避（封顶 30 分钟）冷却 | 宿主 maxConcurrency 实测值未知，未写清单 | 已对齐（本地闸门） |
| 14 | 签到 | 每日登录 + 问卷/体验等任务 | 默认只领每日签到；其余任务需 options/env 开关；captcha 如实报告不代解；不消耗积分 | 上游任务条件未逐一复测 | 已对齐（保守默认） |
| 15 | 账号导出 | —（插件附加动作） | 默认明文凭据导出（二次确认 + 0600 + ACL 提示）；可选脱敏导出 `[REDACTED]` | 默认仍为明文文件 | 已说明 + 可脱敏 |
| 16 | 观测/自检 | — | `scripts/check.mjs`、`doctor.mjs`（无凭据无网络）、`probe-live.mjs`（默认 dry-run，仅 3426 shim） | 实机探测需 `--confirm` 且消耗额度 | 已对齐 |
