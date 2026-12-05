# 更新记录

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
