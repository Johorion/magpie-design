# 与堆友Agent 网页/接口的行为对齐

| # | 维度 | 上游行为 | 插件行为 | 差距 | 结论 |
|---|---|---|---|---|---|
| 1 | 登录态 | 浏览器 Cookie + `x-csrf-token` | 浏览器登录读 Cookie/CSRF 存 metadata | 无 | 已对齐 |
| 2 | 会话 | 请求级聊天，无服务端会话 ID | 透传 messages，无状态 | 无 | 已对齐 |
| 3 | 流式 | SSE `chat.completion.chunk` | 原样返回；非流式原样 JSON | 无 | 已对齐 |
| 4 | 历史与上下文 | 25 个文本模型，各自 maxContextLength | 按上游字段写 limit，不改写历史 | 无 | 已对齐 |
| 5 | 附件 | 图片/视频按 inputModalities | 透传 image_url/video_url；文件由宿主拍平 | 文件内容不到上游 | 宿主限制 |
| 6 | thinking | reasoning 字段与 reasoning_content | 原样保留 reasoning_content | 无 | 已对齐 |
| 7 | 模型目录 | `/models` 25 文本 + 集成媒体 26 唯一模型 | 同步生成静态目录；文本键用真实 value；媒体按 publicId 去重 | 目录变更需重生成 | 已对齐（2026-12-16 快照） |
| 8 | 工具调用 | Chat 原生 tools/tool_choice | 原样转发；流式/非流式 tool_calls、role:"tool"、finish_reason 保留 | 无 | 已对齐（实测） |
| 9 | 图片/视频生成 | `integrateGenerate` / `integrateGenerateVideo` + detail 轮询 | `/v1/images/generations`、`/v1/videos` CRUD + content 字节 | 参考图/视频输入与 edits 未接 | 部分对齐（实测文生图/文生视频） |
| 10 | 额度 | `/api/point/getPoint` 堆豆余额 | 余额窗口 `balance` + `balanceText`，签到任务走 checkin | 无总量字段 | 已对齐 |
| 11 | 错误与重试 | 401/402/429/5xx 原文 | 非 2xx 原样透传；401 有证据 expired；402 kept | 无 | 已对齐 |
