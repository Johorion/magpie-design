# NOTICE

本仓库基于 **baijiu666/magpie-design** 0.3.7（提交 `6e6a41d`，上游仓库已 404）的本地冻结副本，在其上做第三轮本地打磨与文档整理、第四轮公开模型 id 清理与回显归一，以及第五轮上下文封顶/K tag、账号可用模型过滤与回显统一改写：

- `src/context.mjs`：文本 6 个模型公开 id 改干净 slug 与对应显示名（`kimi-k2.7-code`、`minimax-m3`、`claude-sonnet-5-bedrock`、`claude-sonnet-5-vertex`、`deepseek-v4-flash-0731`、`gemini-3-pro-preview`）；`apiId` 保留上游真实 id；4 个改 id 的模型用 `aliases` 记录旧公开 id；能力、上下文、费用等元数据不变；保留 2026-12-16 原始上下文快照
- `src/hooks.mjs`、`src/catalog.mjs`：`>=1,000,000` 上下文统一写 `1,000,000` 且不写上下文 tag，已有非上下文 tag 循环剥离旧 `1M`/`256K`/`上下文` 片段后保留（如 `1M+beta`→`beta`、`1M+256K·beta`→`beta`）；`<1,000,000` 保留真实值并写 `Math.round(context/1000)+"K"` tag（已有 tag 循环剥离所有旧上下文 token 后紧凑合并 `上下文·原tag`，不重复残留，按代码点安全截断 ≤16 字）；`config` 钩子用新目录刷新旧 `limit/tag`，只剔除已确认下架的静态模型并保留用户自定义条目；`provider.models` 有 Cookie 时按账号 `/api/agent/v1/models` 与 `listIntegrateModel/new` 过滤（含可见性/权限/图片约束，兼容 `enable:false` / `"FALSE"` / `status:"DELETED"` / `已下架` 等大小写字段变体，`status`/`state`/`permission`/`access`/`accessStatus` 同时检查顶层与 `presentation` 嵌套对象；套餐判定优先显式布尔/VIP 等级/effectiveMemberName，泛化 teamName 不算付费；上游 `maxContextLength`、`maxOutputLength`、`costInput`、`costOutput`、`usageMultiplier`、`free` 有值才覆盖，`rate` 只认 `usageMultiplier`），按 Cookie 哈希缓存 5 分钟，失败/空/无匹配回退静态可用目录并标 `magpie.fellBack`；宿主 abort signal 传到媒体目录 `listIntegrateModels` / `createMediaClient` / `call`，abort 时挂起请求立即中止并回退（不等 30 秒超时）；始终剔除已知不可用的 `自由灵感模版 (I2I)-image`（默认可用 50 个）；带 `-image` 的图片显示名追加 ` image` 满足前端 rawId 规则，旧名留别名
- `src/catalog.mjs`、`src/echo-model.mjs`、`src/hooks.mjs`：新增 `publicModelIdOf` 归一公开 id；`apiIdOf` / `catalogModelOf` / `staticMediaModelOf` / `equivalentEchoModelSet` 支持 `aliases` 别名与 `::` 前缀；聊天补全 JSON/SSE 顶层 `model` 统一改写为请求对应的公开 id（未知 raw id、换模型值、缺失 model 同样），无 choices 的业务错误不注入
- `src/echo-model.mjs`、`src/sse.mjs`：新增（聊天 JSON/SSE 回显修正、reasoning 双写、SSE 逐行变换）
- `src/hooks.mjs`（2026-12-20）：聊天 `stream:true` 时强制 `Accept: text/event-stream`；d.design 缺这个头会回 `PARSE_ERROR`「响应解析失败」，非流式不改。
- `src/http.mjs`、`src/gate.mjs`、`src/catalog.mjs`：新增（超时/中止工具、每账号并发闸门与冷却、媒体目录缓存）
- `src/redact.mjs`：新增（错误文案、摘要与响应头脱敏）
- `src/errors.mjs`、`src/hooks.mjs`、`src/checkin.mjs`、`src/export-accounts.mjs`、`src/media.mjs`、`src/points.mjs`、`src/credential.mjs`、`index.mjs`：错误分类、超时重试、目录缓存接入、签到默认只签每日、脱敏导出、Cookie 哈希缓存键
- `scripts/`：新增 `doctor.mjs`（无凭据无网络自检）、`probe-live.mjs`（默认 dry-run，仅经本机 3426 shim）；`check.mjs` 扩到 127 项、`doctor.mjs` 35 项（含公开 id/显示名/apiId、旧 id 不入表、rawId/tell（含图片与 raw apiId 泄漏检查）、1M 封顶、K tag、tag≤16、config 保留自定义条目与 README 同步检查）
- `tests/`：11 个离线 mock 测试文件共 92 项（含 `model-ids.test.mjs`、`catalog-filter.test.mjs`：公开 id 映射、rawId/tell、旧别名、1M 封顶与 K tag 合并（1M 保留非上下文 tag、旧上下文片段循环剥离、代理对安全）、账号目录过滤/字段变体（含 `presentation` 嵌套与 `已下架`）/权限/回退、媒体目录挂起 fetch+abort 立即中止回退、rate 只认 usageMultiplier、usage 字段保留与 SSE 仅 usage 帧、回显统一改写、流式请求头 `Accept: text/event-stream`）
- `docs/`、`README.md`、`CHANGELOG.md`、`assets/`、`.gitattributes`、`.github/workflows/test.yml`：协议说明、对齐表与文档整理

本仓库是非官方插件，与 堆友 / D.DESIGN 及其权利人没有隶属或合作关系。接口与模型目录来自 2026-12-16 真实账号访问记录与网页行为；响应只保存字段摘要，不含凭据。

安全说明：

- 插件不内置任何凭据；Cookie 与 `XSRF-TOKEN` 由使用者在 magpie 中通过浏览器登录提供，只保存在 magpie 账号库。
- 错误文案、响应摘要与错误 JSON 经 `src/redact.mjs` 脱敏；目录缓存键使用 Cookie 的 SHA-256 短哈希，不存明文。
- 导出账号默认写入明文凭据（二次确认 + `0600` + Windows ACL 提示）；可改用 `exportRedact` 或 `DDESIGN_EXPORT_REDACT=1` 导出脱敏副本。
- 签到默认只领每日签到，其余任务需显式开启；遇到 captcha 如实报告，不代解验证码。
- 除用户主动触发的聊天、媒体生成、额度/签到/登录请求与账号模型目录读取外，插件不向第三方上报数据，也不发起其它网络连接。

原项目：baijiu666/magpie-design 0.3.7（提交 `6e6a41d`，上游仓库 404，本地冻结），MIT License，版权归原作者所有；本仓库沿用 MIT 许可，全文见 `LICENSE`。新增模块与脚本均为本副本自写，未复制第三方实现，未新增外部依赖。上游名称与商标归其权利人所有。
