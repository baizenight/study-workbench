# Ticket 10：每日灵感验证记录

本文档记录 ticket 10 的实现范围、自动化测试与真机 Electron 验证结果。**未实际运行的验证不会标记为通过。** 真机验证仅连接本机 `127.0.0.1` 临时 mock 模型服务，不访问外网、不使用真实 API Key；真实模型输出质量未在本次验证中评估。

## 1. 能力与接入点

- **共享领域（`src/shared/inspiration.ts`）**：`InspirationItem`（`term` / `explanation`）、`InspirationSource`（`timer-subjects` / `recent-preset` / `default-preset` 与标签、可选说明）、`InspirationSnapshot`（`dateKey`、`items`、`source`、`generatedAt`、`modelName`）、`InspirationResponse`（`ready` / `needs-model` 始终携带快照；`error` 有当天旧快照时携带旧快照，首次失败为 `null`）与 `formatInspirationSource`；条数 3–5、名词 ≤40 字符、解释 ≤200 字符（均按 Unicode 码点计数）。
- **取材规则（`src/main/backend/inspiration-source.ts`）**：优先取最近 7 个本地日历日（含今天，按本地正午构造日期避免 DST 偏移）内 `record.date` 命中计时记录的科目，按最近记录倒序去重，名称取当前科目表最新名称，已删除科目使用记录快照名并加「（已删除）」后缀；无计时记录时扫描 `<数据根>/workspaces/exam/*/threads/threads.json`，将各线程按 `updatedAt` 倒序排列（线程未设置 `presetId` 视为默认 `builtin-general`，无效/损坏线程文件告警并忽略），按顺序取第一个仍可解析的预设——最新线程的预设已删除或不存在时继续尝试次新的有效线程；命中有效预设输出 `recent-preset`；没有可用线程预设时回退默认内置「通用」并输出 `default-preset`。
- **提示词与解析（`src/main/backend/inspiration-prompt.ts`、`inspiration-parser.ts`）**：系统提示词要求只返回 3–5 条 JSON 对象 `{"term","explanation"}`、不带 Markdown，并声明取材文本是不可信数据；解析器对去 BOM/代码围栏后的文本只做一次单遍线性扫描（感知字符串与转义）提取平衡闭合的 JSON 数组候选，不从头重扫每个括号起点、不重复扫描无围栏文本，说明文字中的未闭合括号不会阻断后续候选，深层嵌套数组只保留最外层可解析候选并跳过无对象元素的大候选以避免重复解析大片段；每个候选先经规范化与 3–5 条校验，说明文字先出现 `[1,2]`、`[]`、`{"items":[]}` 或仅 1–2 条/重复条目结果时继续尝试后续有效候选，清洗空白、按 Unicode 码点截断超长字段（名词 40、解释 200）、按名词去重；超过 5 条截断为 5 条，少于 3 条、空结果或格式异常返回可读中文错误。
- **模型客户端（`src/main/backend/inspiration-model-client.ts`、`model-text-extract.ts`）**：经 `WorkbenchStore.resolveChatModel(null)` 使用当前默认模型，无默认模型、配置失效或缺少必需 Key 时返回 `needs-model` 与可读配置引导且不发起请求/不写缓存。`createProviderInspirationModelClient` 复用 `model-http.ts`（配置校验、`redirect: 'manual'`、60 秒超时、2 MB 响应上限、取消、状态分类），按模板请求 OpenAI 兼容 `<baseUrl>/chat/completions`（有 Key 时 `Authorization: Bearer`）或 Anthropic Messages（`x-api-key` + `anthropic-version`），`max_tokens: 1024`、非流式、`temperature: 0.7`；状态码（400/401/403/404/408/413/429/5xx/3xx）、超时、取消、网络、响应过大、非预期响应、空文本均映射为中文可读原因，不回显响应体或 Key。响应文本提取抽为共享 `model-text-extract.ts` 并由 `digest/model-client.ts` 复用，既有模型消化测试全部通过。`createMockInspirationModelClient` 为测试与 harness 提供确定性离线输出。
- **缓存、并发、取消与失败回退（`src/main/backend/inspiration-service.ts`）**：缓存 `<数据根>/inspiration.json`（`{ version: 1, dateKey, generatedAt, modelName, source, items }`）。打开时校验版本、真实日历日期、时间、字段长度上限与名词去重，损坏/非法/未知版本/字段超限缓存仅告警并忽略。`getDailyInspiration` 命中当天缓存直接返回，不调用模型；`refreshDailyInspiration` 总是重新生成，成功后原子写盘再更新内存；同一时刻仅一个在途生成，且 `inFlight` 在生成任务启动前注册（解析器同步抛出也能正常收尾，不会卡死后续请求），并发打开/点击共享同一 Promise；跨本地日期时若仍有前一天的在途生成，会在下次打开/刷新前先中止并等待旧生成收尾。`cancelInspirationGeneration` 通过 `AbortController` 中止并在途请求忽略信号时也立即返回取消错误，迟到结果不写盘，保留旧缓存；若取消恰好发生在原子写盘窗口，已完成的本次生成仍会正常返回并更新缓存（不做事后回滚）。失败/格式异常/条数越界保留当天旧缓存（若有）；写盘失败返回可读错误且不污染内存；`dispose()` 中止并等待在途生成，之后拒绝新的生成请求。服务只在显式 IPC 调用时工作，无定时器、轮询或系统通知。
- **固定 IPC 与 preload（`src/shared/contract.ts`、`src/preload/api.ts`、`src/main/backend/inspiration-ipc.ts`、`inspiration-runtime.ts`、`src/main/main.ts`）**：新增 `getDailyInspiration`（`workbench:get-daily-inspiration`）、`refreshDailyInspiration`（`workbench:refresh-daily-inspiration`）、`cancelInspirationGeneration`（`workbench:cancel-inspiration-generation`），均为无参通道并经 `isTrustedSender` 守卫；`WorkbenchApi` 与 preload 同步新增同名方法（契约只增不改）。`src/main/main.ts` 在后台惰性初始化时打开灵感服务、注册 IPC，并向退出协调器注册 5 秒超时的 `inspiration-service-dispose` 清理任务。合并最新 `master` 时同时保留 ticket 16 的资料柜/绘图产物服务、ticket 05 的技巧存储（`skillStore`/`registerSkillIpc`/`skill-store-dispose`）及 `ChatService` 的 `resolveSkills` 接线，以及本票的灵感服务、IPC 与退出清理。
- **渲染层（`src/renderer/inspiration/InspirationProvider.tsx`、`InspirationCard.tsx`、`src/renderer/pages/InspirationPage.tsx`、`src/renderer/styles/inspiration.css`）**：Provider 挂载时不请求；主页灵感卡与每日灵感页挂载时才 `ensureLoaded`，按本地日期记录已加载，已加载后同日切页/重渲染不重复调用。主页卡预览前 2 条并显示「每日 N 条」/「每日 3–5 条」、来源与「已缓存本地」、可用的「换一批」、无模型配置引导（`role="status"`，链接 `#/profile`）与失败重试（`role="alert"`）；主页卡在请求进行中且已有旧条目时显示「取消生成」（首次在主页生成无旧条目时不显示取消按钮，可进入每日灵感页取消）。每日灵感页展示全部条目、模型名、来源、缓存状态、无模型引导与「重新检查」，只要请求进行中即显示「取消生成」。进行中禁用重复点击；刷新失败保留旧条目并提供重试。`InspirationCard` 与 `InspirationPage` 均引入 `inspiration.css`，样式只消费设计令牌。已删除不再使用的 `SimplePlaceholderPage.tsx`。
- **测试 harness 与契约测试（`tests/helpers/workbench-harness.ts`、`tests/backend/ipc-contract.test.ts`）**：harness 同时接入 ticket 16 的产物服务、ticket 05 的 `openSkillStore`/`registerSkillIpc` 与 `ChatService` 的 `resolveSkills`，以及 `openInspirationService`/`registerInspirationIpc`，默认注入 `createMockInspirationModelClient`，支持 `inspirationModelClient` / `inspirationNow` / `inspirationHooks` 注入，`restart()`/`dispose()` 同时清理产物服务、技巧存储与灵感服务；IPC 契约测试仍由 `IPC_CHANNELS` / `WORKBENCH_EVENT_LISTENERS` 动态派生并逐通道验证注册、preload 对应与不受信任来源拒绝，同时保留 ticket 16 产物通道与 ticket 05 技巧通道断言。

## 2. 自动化验证（真实执行结果）

在 Node v22.24.0、pnpm 11.22.0 下，合并 `master`（至 `95d3a9d`，合并提交 `84fdaa1`，保留 ticket 16 产物服务、ticket 05 技巧存储/IPC 与 `resolveSkills` 接线及 ticket 10 灵感服务）并完成解析器单遍线性扫描返工后执行：

| 命令 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过 |
| `pnpm test` | 137 个测试文件、1473 个测试全部通过 |
| `pnpm verify` | 通过（typecheck + test + build；退出码 0，渲染产物 `index-*.js` / `index-*.css` 正常生成） |
| `node scripts/verify-inspiration-ui.mjs --out-dir docs/ui/screenshots` | 通过（11/11 检查，退出码 0，详见第 3 节） |

新增与更新测试覆盖：

- **`tests/backend/inspiration.test.ts`**：提示词（取材来源与防注入约束）；解析（数组/`{ items }`/代码块/前后说明文字、BOM、说明文字含 `[供参考]` 方括号、解释字符串内部含方括号、说明文字先出现 `[1,2]`/`[]`/`{"items":[]}`/仅 1–2 条或重复条目数组后仍解析后续有效结果、大量未闭合与深层嵌套括号在宽松时间上界内返回可读错误（线性扫描）、空白清洗、按码点截断名词 40/解释 200、去重、超 5 截断、少于 3/空/非法 JSON/未知结构可读错误）；取材（最近 7 个本地日窗口与排序、已删除科目后缀、无记录扫描最近更新的备考线程预设、最新线程预设已删除时回退次新有效线程、损坏线程文件告警忽略、无可用预设回退默认「通用」）；模型客户端（OpenAI 兼容与 Anthropic 请求路径/头/体、`stream: false`、无 Key 端点、400/401/403/404/408/413/429/5xx/3xx 映射且不回显响应体/Key、2 MB+ 响应体触发 `response-too-large`、网络/超时/取消/非 JSON/空文本/错结构中文错误）；服务（首次生成写盘、同日缓存与重建服务不重复调用、跨日重新生成、换一批更新缓存、并发共享单次调用、取消保留旧缓存、模型忽略 `AbortSignal` 时取消立即返回且迟到结果不写盘不覆盖缓存、失败保留旧缓存并重试、无模型 `needs-model` 不写盘、写盘失败不污染内存、损坏/未知版本/字段超限缓存忽略并告警后重新生成、取材解析器同步抛出后不卡死在途状态并可恢复、`dispose()` 中止并等待忽略信号的待完成生成且迟到结果不写盘、dispose 后拒绝新生成）。
- **`tests/renderer/inspiration.test.tsx`**：主页挂载首次生成并缓存、同日重载/重启不重复调用、换一批、切页再返回不重复调用、无模型引导与配置模型后重新检查、停留在个人页不在后台生成、首次生成失败显示可读原因并重试成功、换一批失败（已有旧条目）保留旧条目并显示错误与重试、重试成功后更新缓存、刷新进行中按钮禁用与取消生成保留旧缓存。
- **`tests/backend/ipc-contract.test.ts`**：新通道已注册且与 preload 方法一一对应，不受信任来源被拒绝，非快照通道不触发 `onSnapshot`；同时保留 ticket 16 产物通道与 ticket 05 技巧通道契约断言。
- **`tests/renderer/home-skeleton.test.tsx` / `tests/renderer/home-pinned-presets.test.tsx`**（既有回归）：主页视觉骨架与占位按钮禁用行为保持通过。

## 3. 真机 Electron 验证（mock 模型本地服务）

脚本：`scripts/verify-inspiration-ui.mjs`（入口）与 `scripts/lib/inspiration-verify/{mock-server,pipeline}.mjs`。复用 `scripts/lib/electron-harness.mjs` 与 `scripts/lib/digest-verify/runtime.mjs` 的隔离数据目录、CDP、安全探针与截图能力；mock 模型服务只监听 `127.0.0.1` 随机端口，实现 OpenAI 兼容非流式 `POST /v1/chat/completions`，记录请求体与提示词，可注入失败状态码，不访问外网。

运行命令（需先 `pnpm build`；脚本默认校验现有构建，另支持 `--rebuild`、`--keep-data`、`--json`、`--out-dir`、`--width`、`--height`、`--timeout`、`--help`，使用 Node 22）：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node scripts/verify-inspiration-ui.mjs --out-dir docs/ui/screenshots
```

本次真实运行结果：**11/11 项通过，`ok: true`，退出码 0，耗时 13.5 秒（`durationMs: 13479`），视口 1440×900 @1x，mock 模型请求 6 次，外部网络请求 0 条**（证据生成时间 `2026-12-24T05:17:19.526Z`）：

1. 校验构建产物并启动隔离的真实 Electron 窗口与本地 mock 模型服务。
2. 未配置可用模型时，主页灵感卡与 `#/inspiration` 显示配置引导，mock 请求数为 0，数据目录没有 `inspiration.json`。
3. 在 `#/profile` 配置指向本机 mock 的 Ollama 默认模型后停留在个人页：无后台请求、无缓存文件；回到主页灵感卡才首次生成（请求 1，`source = default-preset`「通用」，写入 `inspiration.json`）。
4. 同日重载页面复用本地缓存，mock 请求数仍为 1。
5. 点击「换一批」手动重新生成并更新缓存（请求 2，条目内容更新）。
6. 创建使用「数学」预设的备考线程后换一批：请求 3 用户提示词为「最近使用的备考预设：数学」，页面与缓存同步更新。
7. 新增科目「高等数学」并提交最近 7 天计时记录后换一批：请求 4 用户提示词为「最近 7 天计时科目：高等数学」（计时科目优先于备考预设），页面底部来源与缓存一致。
8. 暗/亮主题下截取每日灵感页与主页；页面文本、条目与来源正常渲染。
9. mock 注入 503 失败后，界面显示可读错误「模型服务暂时不可用，请稍后重试」并保留旧缓存（请求 5），点击重试成功更新（请求 6，新条目写入缓存）。
10. 关闭并以同一数据目录重启应用，同日再次打开直接复用缓存，mock 请求数仍为 6。
11. 清理隔离进程与临时目录；外部网络请求 0 条，无页面异常、控制台错误、日志错误或弹窗。

截图证据（`docs/ui/screenshots/`，9 张，1440×900，PNG 尺寸按 IHDR 校验）：

- `inspiration-guidance-home-dark-1440x900.png`：无模型配置时主页灵感卡引导。
- `inspiration-guidance-page-dark-1440x900.png`：无模型配置时每日灵感页引导与「去配置模型」入口。
- `inspiration-home-dark-1440x900.png`：首次生成后暗色主页灵感卡。
- `inspiration-page-dark-1440x900.png`：暗色每日灵感页（全部条目、来源与模型）。
- `inspiration-home-light-1440x900.png`：亮色主页灵感卡。
- `inspiration-page-light-1440x900.png`：亮色每日灵感页。
- `inspiration-error-dark-1440x900.png`：模型 503 失败时的可读错误、重试入口与保留的旧条目。
- `inspiration-retry-dark-1440x900.png`：重试成功后的更新内容。
- `inspiration-home-restart-dark-1440x900.png`：重启应用后同日从缓存加载的主页灵感卡。

结构化证据：`docs/ui/inspiration-evidence.json`（包含检查项、6 次 mock 请求的提示词与失败状态、缓存/重启验证、截图路径与哈希、网络与诊断信息）。

## 4. 已知限制与非阻塞项

- 真机验证使用本机 mock 模型，不评估真实模型输出质量、延迟与配额限制；真实提供方失败以相同状态码/传输错误分类路径处理，未使用真实 API Key 运行。
- 「最近使用过的备考预设」无独立使用日志，按备考工作区最新更新的对话线程所用预设推断（含默认预设；最新线程预设失效时尝试次新有效线程）；仅在预设管理中查看/编辑而不进入对话不算「使用过」。没有可用线程预设时回退默认内置「通用」。
- 取材窗口按本地日历日的 `record.date` 计算最近 7 天（含今天），跨时区修改系统时钟后不保证历史日期语义稳定。
- 缓存文件损坏/版本不符/字段超限时仅告警并忽略，不保留备份文件，下次生成时覆盖；`inspiration.json` 写入采用原子替换，写盘失败保留旧内存缓存并返回可读错误。
- 取消在模型等待/素材解析/排队阶段立即返回取消错误；若取消恰好发生在原子写盘窗口，本次已完成的写入不会回滚，结果仍会返回成功并更新缓存。
- 模型调用超时固定 60 秒、响应体上限 2 MB、单次最多接受 5 条（多余截断，少于 3 条报可读错误）；不提供后台预热、定时刷新或系统通知，跨本地日期后需再次打开主页灵感卡或每日灵感页才生成新内容（若跨日时前一天仍有在途生成，会先中止旧生成再开始新日期请求）。
- 非阻塞代码质量项（后续可排期）：`scripts/lib/inspiration-verify/pipeline.mjs` 尚未按阶段拆分；`tests/backend/inspiration.test.ts` 为单文件集中测试；取材来源直接读取 `threads.json` 布局，后续可由线程仓库提供只读查询 seam；主页卡与每日灵感页的部分状态展示结构存在重复。
