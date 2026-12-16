# 更新记录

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
