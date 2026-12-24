# 11: 主页（控制台）

**What to build:** 主页（控制台）按 spec §4.1 完整实现：顶部大卡片——文案「你好，今天想学什么？」，一行 3 个用户置顶的预设按钮 + 右侧「快速开始」；点击预设按钮：切到备考工作界面并选中该预设，直接跳转到最近的该预设对话（在备考模式内跨工作区查找）；没有则新建一条该预设的对话（落在最近使用的备考工作区；若无备考工作区自动创建「默认工作区」）；点击「快速开始」取最近一次使用的预设按同样规则跳转/新建。下方三列：左列待办卡片（标题 `待办` + `+` 快速添加、今日待办勾选列表、勾选即完成、点击标题进待办页）；中列计时器卡片（标题 `计时器`、圆形表盘显示当前模式与时间、开始/暂停/结束主按钮、表盘旁模式切换、显示当前科目或提示选择、未选科目必须先选、点击标题进计时页）；右列上统计卡片（今日总时长 + 最近多天趋势小图，点击进学习统计页）、右列下灵感卡片（今日灵感预览，点击进每日灵感页）。各卡片与对应页面的数据实时一致。

**Blocked by:** 04：预设系统与管理页；06：待办；07：计时器与科目；09：学习统计；10：每日灵感

**Status:** ready-to-merge

## Testing Decisions

- 先写会失败的后端/领域单测（可用临时 dataRoot 或内存仓库/测试 harness）：「进入预设」解析规则——在备考（exam）模式内跨工作区查找该预设最近更新的对话并选中/跳转；找不到时在最近使用的备考工作区新建该预设对话；没有任何备考工作区时自动创建「默认工作区」再新建；「快速开始」取最近一次使用的预设走同一规则（无最近使用预设时需有明确、可观察的降级行为）。同时覆盖模式隔离（探索/其它模式的工作区与对话不参与）、已删除/不存在的预设、空标题/空列表等边界。
- Renderer 集成测试（真实 Providers + fake workbench API / 现有 `tests/helpers/workbench-harness.ts`、`fake-window.ts`）：渲染 `HomePage` 并覆盖——启动默认路由即主页；3 个置顶预设按钮与快速开始触发正确的跳转、选中预设与线程状态；待办卡快速添加/勾选/点标题进待办页且与待办页数据一致；计时器卡未选科目时禁止开始并提示、选科目、切模式、开始/暂停/结束，并与计时页状态一致、点标题进计时页；统计卡与灵感卡渲染与对应页面同源的真实数据并可导航；主页↔各页往返后计时/待办/灵感等状态保持；不得依赖 `home-preview-data` 的预览值（删除或仅保留视觉壳所需的静态文案，测试断言真实数据源）。
- 契约只增不改：若需要新增 IPC/预加载方法，新增通道与类型并同步 `tests/backend/ipc-contract.test.ts`、`tests/main/preload-exposure.test.ts` 及 `scripts/smoke.mjs` 的 API 键预期；确保 `isTrustedSender` 守卫与输入校验覆盖新通道。若可复用现有 API（优先）则不应新增。
- 交付前运行 `pnpm verify`；在真实 Electron 中验证主页主要交互与跳转，保留亮/暗截图（1512×982，可沿用 `docs/ui/screenshots/` 约定）与命令/结果证据到 Comments 或交付报告。交付前做 Spec + Standards 两轴 self-review，逐条对照验收项与 Out of Scope。

## Out of Scope

- 不改变已冻结的视觉基线与外壳：沿用 master 现有设计令牌、布局和组件风格，不采纳新美术稿，不重做侧栏/标题栏/其它页面视觉。
- 不改待办、计时器、学习统计、每日灵感、预设管理页的既有业务规则与数据 schema；本票只做主页面板接线与导航联动（必要的小幅抽取/复用不改变既有行为）。不改对话 AgentRuntime/流式核心，不实现附件/@ 引用（19）或端到端验收打磨（22）。
- 不修改票文件；不在本票顺手重构票外模块或删除其它页面既有测试；需要改共享契约（`src/shared/contract.ts`、`src/preload/api.ts`、`src/main/main.ts`）时只做本票必需的最小增量，不得改/删已有通道与方法签名。

- [x] 启动进入主页；顶部显示问候语、3 个置顶预设按钮与快速开始
- [x] 点击预设按钮按规则进入正确的备考工作区与对话（含新建对话、自动创建默认工作区），并选中该预设
- [x] 「快速开始」使用最近一次使用的预设按同样规则跳转/新建
- [x] 待办卡可快速添加与勾选，与待办页数据一致；点击标题进入待办页
- [x] 计时器卡可显示状态、选科目、切模式、开始/暂停/结束，与计时页状态一致；点击标题进入计时页
- [x] 统计卡与灵感卡展示与对应页面一致的数据并可进入对应页面
- [x] 在主页与各页面间切换后状态不丢失

## Comments

### PM 2026-12-24 审核结论：退回返工（needs-rework）

审核对象：分支 `ticket/11-home-console`，HEAD `f143398`（`feat: wire home console to real data and preset entry (ticket 11)`），起点 `a37daa3`；diff 43 文件 +3598/-334；工作树干净，未改票文件/`package.json`/锁文件。按 `docs/agents/review-standards.md` 完成 Spec 轴与 Standards 轴审核。结论：**功能实现与 7 项验收行为基本达标，但 Spec 轴仍有 1 项 P1（真机验证脚本的清理检查自证式假通过并实际泄漏临时目录），Standards 轴通过（无 P1）**；总体退回返工，暂不合并；7 项验收保持未勾选。

**独立验证**

- 在 ticket 11 工作树、Node 22.24.0 下运行 `pnpm verify`：**通过（EXITCODE=0）**；150 个测试文件 / 1562 个用例全部通过（90.93s），`pnpm typecheck` 通过，`pnpm build` 通过（仅既有 Vite chunk 体积提示）。
- 独立运行 `node scripts/smoke.mjs --skip-build --screenshots-only --out <temp>`：**25/25 通过，EXIT=0**（8.8s，89 个 `window.workbench` API 键精确匹配）；完整 smoke 未跑，README 记录的 41/42（既有对话线程缺默认模型失败）与 11 无关，已披露。
- 证据核对：`docs/ui/home-console-evidence.json` 合法，`ok:true`、10/10 项检查通过，`durationMs: 8373`，视口 1512×982，`externalRequests: []`（仅 1 条 data: SVG），诊断空；2 张 PNG 的字节数与 SHA-256 均与 JSON/README 一致（dark 472122、light 484504）。但 `cleanup.tempRemoved: true` 与实际不符（见 P1-1）。
- 范围与契约：`src/shared/contract.ts` 仅在末尾增量追加 `enterHomePreset` 通道/类型/API 方法，preload/main/App/actions 均为本票最小接线；`isTrustedSender` 守卫与输入校验覆盖新通道；`home-preview-data.ts` 已删除；未改其它页面业务规则或数据 schema；未改票文件；commit 带 `(ticket 11)`。

**Spec 轴：需要返工（1 项 P1）**

**已满足部分（7 项验收行为）**

- 验收 1：启动进入主页、文案「你好，今天想学什么？」、3 个置顶预设按钮与快速开始（`HomePage.tsx:50-139`；`home-skeleton.test.tsx`；证据 `home.initial`）。
- 验收 2/3：`HomePresetEntryService` 在 exam 模式内跨工作区按 `updatedAt` 定位最近该预设对话并选中、无匹配在最近使用备考工作区新建、无备考工作区自动创建「默认工作区」、快速开始按最近线程预设去重并跳过已删除预设、降级 default；模式隔离、非法/不存在预设拒绝、重复复用与持久化有测试（`home-preset-entry.ts:132-243`；`home-preset-entry.test.ts`；`home-console.test.tsx`；真机 `presets.*`）。
- 验收 4：待办卡复用真实 `TodoCard`，快速添加/勾选/跳转/与待办页同步（`home-cards.test.tsx`、真机 `todo`）。
- 验收 5：计时器卡接 `useTimerController`，未选科目禁止开始并提示、模式切换、开始/暂停/继续/结束、与计时页同源（`HomeTimerCard.tsx`、`home-timer.test.tsx`、真机 `timer.*`）。
- 验收 6：统计卡与统计页同源 `TimerContext.records`，灵感卡复用 `InspirationProvider`，可导航到对应页面（`HomeStatsCard.tsx`、`TrendChart.tsx`、`InspirationCard.tsx`、真机 `stats/inspiration/themes`）。
- 验收 7：全局 Providers 保持状态，主页↔各页往返持久（`home-cards.test.tsx`、真机 `inspiration.mjs` 返回主页核对）。
- 视觉基线：沿用已冻结令牌/布局，新增 CSS 均消费既有令牌，截图结构与旧基线一致，无新美术稿重做。

**P1（阻塞，必须返工）**

- **P1-1｜验证脚本「清理隔离临时目录」检查自证式假通过，实际每次成功运行都泄漏临时目录**
  - 位置：`scripts/lib/home-console-verify/context.mjs:109-120` 在 `startSession` 创建 `ctx.tempRoot` 后，`:118` 把 `ctx.state.tempRoot = null`（创建的临时目录从未交给 `cleanupRuntime`）；`cleanupRuntime` 只在 `state.tempRoot && !state.keepData` 时删除（`scripts/lib/digest-verify/runtime.mjs:327`），故永不删除。`scripts/lib/home-console-verify/stages/finalize.mjs:10-25` 也未调用 `removeDirectory`：仅写入 `.cleanup-marker`（`:14`），随后 `:19` 无条件 `ctx.tempRemoved = true`、`:22` 直接写 `cleanup.tempRemoved: !ctx.options.keepData`，`:25` 只断言 `cleanupErrors.length === 0`（恒为空）。
  - `scripts/lib/home-console-verify/pipeline.mjs:35-37` 的兜底 `fallbackCleanup` 仅在 `!ctx.evidence.cleanup` 时运行；成功路径 `finalize` 已写入 `cleanup`，因此兜底也不会清理。
  - 实测本机 `%TEMP%` 残留 3 个先前运行目录：`study-workbench-11-home-console-PQSqTm`、`...-LFdBOo`、`...-cVj1Cd`，均含 `data/`、`profile/`、`.cleanup-marker`，时间分别 13:57、14:07、14:13（与 evidence `generatedAt` 06:13Z 对应）。这与 `docs/ui/home-console-evidence.json:295-299` 的 `"tempRemoved": true`、`docs/evidence/ticket-11/README.md:35,69` 宣称的「清理隔离临时目录/10/10 通过」不符。
  - **返工要求**：① 在 `startSession` 把 `ctx.state.tempRoot = ctx.tempRoot`（或让 `cleanupRuntime` 真正持有并删除），并在成功/失败两条清理路径都真正 `removeDirectory(ctx.tempRoot)`；② 删除前断言目录存在，删除后实际检查 `access(ctx.tempRoot)` 抛 `ENOENT` 才把 `tempRemoved` 置 true，检查项失败须令证据 `ok:false`，不得硬编码 `true`；③ 清理当前 `%TEMP%` 中 3 个残留目录；④ 重新运行 `node scripts/verify-home-console.mjs --out-dir docs/ui/screenshots`，更新 `docs/ui/home-console-evidence.json`、README 与截图（若哈希变化），并确认 `%TEMP%` 无新增 `study-workbench-11-home-console-*` 残留；⑤ 补一处能捕获该清理行为的测试/自检（或让脚本清理检查本身可失败），提交带 `(ticket 11)`，勿改票文件。

**Spec P2（非阻塞 backlog）**

1. 既有 ticket 04 真机脚本已失效：`scripts/lib/preset-verify/stages/home.mjs:76,170,184,228,247` 仍断言主页置顶按钮 `disabled === true`，与 11 新行为（按钮可用）冲突；已披露未改票外资产，建议 PM 另立/排期更新。
2. `scripts/smoke.mjs:55-61,440` 夹带 `onWorkspaceFilesChanged` 事件键同步（修复 ticket 17 遗留漂移），与本票新通道无直接关系但为 smoke 键精确匹配所需，已披露且改动微小，保留；后续评论注明归因。
3. 「最近一次使用预设 / 最近使用备考工作区」仅按线程 `updatedAt` 推导；`selectThread` 不刷新 `updatedAt`，先点开旧数学对话再快速开始可能仍按其它更新的预设；口径与既有 `inspiration-source.ts` 一致且 README 已说明，若产品要求「最后一次显式进入」需另立票据。
4. 测试小缺口：`home-timer.test.tsx` 未直接覆盖主页卡正计时/倒计时文案分支；「无备考工作区自动创建默认工作区」仅 fake store 覆盖；置顶预设加载失败/空置顶的主页级错误注入未新增主页用例。
5. `HomePage.tsx:41` `void chat.actions.reload()` 在导航跳转同时触发一次 reload（当前实现仅递增状态），忽略返回 Promise 且可能与跳转后加载重复；非阻塞，后续可简化。

**Standards 轴：通过（无 P1；P2 backlog）**

- 新增领域服务 `home-preset-entry.ts`（243 行）边界清晰、以端口注入 store/presets/chat 并用 `SerialQueue` 串行化；`HomePage` 拆出 `HomeTimerCard`/`HomeStatsCard`/`RouteLink` 并复用既有 `TodoCard`/`InspirationCard`/`TrendChart`；删除预览数据 `home-preview-data.ts`，无死代码残留；测试覆盖后端规则、renderer 集成与失败态；验证脚本拆为 context/expressions/pipeline/stages，模块规模合理；契约与共享文件最小增量、无越界重构。
- standards P2 backlog：`home-preset-entry.ts` 最近预设/最近工作区取数逻辑与 `inspiration-source.ts` 两套实现可后续统一；`home-preset-entry.test.ts` 500 行可拆分组；验证脚本清理检查应抽出可测试行为（与 Spec P1-1 一并修）；渲染层 `chat.actions.reload` 调用语义后续收紧。

**结论：Spec 轴未通过（验证脚本清理假通过并泄漏临时目录，证据 `tempRemoved` 失实），Standards 轴通过；总体退回返工（needs-rework），暂不合并。功能实现本身通过，返工范围仅修复清理逻辑、清理残留临时目录、重跑真机脚本更新证据/README/截图（如有变化）；返回后 PM 复审并决定合并。**

### PM 补充审核记录（Standards 轴详细 P2 backlog）

Standards 轴子代理复核确认唯一阻塞项与上述 Spec P1-1 相同（清理逻辑与证据真实性），无额外 P1；以下为补充 P2（非阻塞，与首轮已记项合并去重后可留待后续加固）：

1. **最近预设取数重复与全量快照**：`home-preset-entry.ts:57-96,150-173` 的 `compareThreadRecency`/`toThreadRef`/`uniquePresetCandidates` 与 `inspiration-source.ts:54-113,130-150` 重复；`:66-78` 对每个备考工作区调用 `chat.getSnapshot` 取元数据却携带全部消息体，建议抽共享纯函数或轻量线程摘要端口。
2. **入口多步写非原子**：`home-preset-entry.ts:175-242` 的 `setActiveMode` → `selectWorkspace` → `selectThread`/`createThreadWithPreset` 多步独立落盘，后步失败不回滚；`SerialQueue` 只串行入口自身；`:202-208` 靠新旧快照差集识别新建工作区在并发下可能选错，建议补偿回滚或单次 store 操作并补失败/并发测试。
3. **`enterHomePreset` 返回体过大且 Renderer 丢弃大部分字段**：`contract.ts:333-347` 返回完整 `chat: ChatSnapshot`，`App.tsx:124-128` 只消费 `snapshot`，`HomePage.tsx:40-42` 丢弃其余字段后仍 `chat.actions.reload()` 多走一次 IPC；可改为直接应用 `result.chat` 或收窄 Result 字段。
4. **`HomePage` 异步入口缺卸载/取消保护**：`HomePage.tsx:35-48` 在 `await actions.enterHomePreset(...)` 后无条件 `reload` + `navigate(workspace)`，期间用户切到其它页会被拉回；建议 mounted ref 或请求序号守卫。
5. **`HomeTimerCard` 死回退与 `TimerDial` 重复**：`HomeTimerCard.tsx:14-22` 的 `?? '第 1 轮 · 25:00 专注'` 不可达且硬编码 25:00；`:48-58,153-177` 的动作/文案分发与 `TimerDial.tsx:374-438` 重复，建议抽共享 view-model/动作辅助到 `timer/` 模块；两处模式切换可访问性模式（`aria-pressed` 分段 vs `tablist`）若有意保留应注释说明。
6. **测试资源泄漏、无效断言与关键边界漏测**：`tests/renderer/home-console.test.tsx:34-36,102` 与 `tests/renderer/home-cards.test.tsx:56-58,119` 在 `beforeEach` 创建 harness 后用例内又 `openHarness()` 覆盖，首个 harness 未 dispose、临时目录未删（`tests/helpers/workbench-harness.ts:346-354`）；`tests/backend/home-preset-entry.test.ts:422-424` 断言既有 `createChatThread` 空标题校验，与主页入口无关但 README 计为边界覆盖；漏测 `SerialQueue` 并发、中途失败状态、历史线程缺省 `presetId` 快速开始、计时卡倒计时/正计时与错误重试、主页预设空/失败/重试渲染态；小项：`home-cards.test.tsx:2` 未使用 `fireEvent`、`home-skeleton` 断言已不存在的预览文案、`home-timer.test.tsx` 单测过长及 CSS 类选择器偏实现细节。
7. **验证脚本表达式重复与证据字段**：`scripts/lib/home-console-verify/expressions.mjs:4-60` 与既有 `preset-verify` 的 DOM 表达式重复；stage 中多处使用脆弱类路径选择器（`todo.mjs:51`、`timer-stats.mjs:17,74,115,183`、`presets.mjs:96`），优先 role/aria-label/常量；`stages/presets.mjs:113` 记录 `workspaceId: language.workspaceId` 而非 `quick.workspaceId`；`context.mjs:131` 对已静态导入的 `electron-harness` 多余动态 `import`。
8. **文档与实现不一致**：根 `README.md:12,342,353,547-548` 仍写主页计时器/统计卡为「占位示意数据」、置顶按钮「展示态禁用」、`home-preview-data.ts` 仍存在；`docs/evidence/ticket-11/README.md:20` 写「既有 86 个通道未改动」实际为改前 85、新增后 86；`:43` 声称覆盖倒计时/正计时但测试仅切番茄钟；`:110`「平均 <80 行」实际 8 个 stage 共 659 行均值约 82.4；`:117` HomePage 149 行实际约 151 行；`docs/evidence/ticket-11/README.md:35,59,69` 的清理陈述随 P1-1 一并更正。

### PM 2026-12-24 复审结论：通过（ready-to-merge）

审核对象：分支 `ticket/11-home-console`，HEAD `feb8c91`（`fix: verify home console cleanup removes temp dirs (ticket 11)`），相对上一轮 `f143398` 仅 6 个文件 +302/-76；工作树干净，未改票文件/`package.json`/`pnpm-lock.yaml`/`docs/agents`，产品功能与 7 项验收行为未改。

**独立验证**

- 在 ticket 11 工作树、Node 22.24.0 下运行 `pnpm verify`：**通过（EXITCODE=0）**；151 个测试文件 / 1566 个用例全部通过（82.08s），typecheck、build 通过。README 记录的 151 文件 / 1566 用例及截图字节/哈希一致。
- 独立运行 `node scripts/verify-home-console.mjs --out-dir <temp> --json`：**退出码 0、`ok:true`、10/10 检查通过**，`cleanup:{keptData:false,tempRemoved:true,errors:[]}`，`diagnostics` 全空、`externalRequests:[]`；两张截图 472122/484504 字节及 SHA-256 与提交证据一致。运行后检查 `%TEMP%` 无 `study-workbench-11-home-console-*` 残留（随后按要求恢复临时覆盖的 evidence 文件，工作树保持 clean）。
- 提交证据 `docs/ui/home-console-evidence.json`：`ok:true`、10/10、`durationMs:8502`、`generatedAt:2026-12-24T06:57:38.577Z`、`cleanup.tempRemoved:true`、`cleanup.errors:[]`、`diagnostics.errors:[]`；此前 3 个旧残留目录（`...-PQSqTm`、`...-LFdBOo`、`...-cVj1Cd`）已不存在。

**Spec 轴：P1-1 已修复**

- `scripts/lib/home-console-verify/context.mjs:101-112` 已将 `ctx.state.tempRoot = ctx.tempRoot` 交给清理运行时。
- 新增 `scripts/lib/home-console-verify/cleanup.mjs:46-108` 统一成功/失败清理：删除前 `stat` 确认目录存在，调用 `cleanupRuntime` 实际递归删除，删除后 `access` 断言 ENOENT，才允许 `tempRemoved: true`；目录缺失、仍存在或清理错误进入 `errors`。
- `stages/finalize.mjs:8-21` 使用共用清理并检查 `result.errors` 与 `tempRemoved`，失败使检查失败并抛错；`pipeline.mjs:35-37` 失败路径走 `fallbackCleanup`（`context.mjs:114-133`）共用同一实现；`.cleanup-marker` 与硬编码 `tempRemoved` 已删除。
- 新增 `tests/smoke/home-console-verify-cleanup.test.ts` 4 项行为测试：成功清理并以 `access(ENOENT)` 确认、`--keep-data` 保留且不误报、目录缺失时检查失败/`evidence.ok=false`/记录 `diagnostics.errors`、失败兜底路径同样真实清理。
- 7 项验收项行为与上一轮审核一致，均通过；本轮未改产品代码，无回归。

**Standards 轴：通过**

清理逻辑抽为纯模块且成功/失败路径共用，自检为真实行为测试，无硬编码证据、无自证式恒真检查；改动范围克制，无票外重构。此前记录的 P2 backlog 继续保留为非阻塞，不要求本票处理。

**结论：复审通过，状态置 `ready-to-merge`，7 项验收项已勾选，进入 `finish` 门禁合并。**
