# 11: 主页（控制台）

**What to build:** 主页（控制台）按 spec §4.1 完整实现：顶部大卡片——文案「你好，今天想学什么？」，一行 3 个用户置顶的预设按钮 + 右侧「快速开始」；点击预设按钮：切到备考工作界面并选中该预设，直接跳转到最近的该预设对话（在备考模式内跨工作区查找）；没有则新建一条该预设的对话（落在最近使用的备考工作区；若无备考工作区自动创建「默认工作区」）；点击「快速开始」取最近一次使用的预设按同样规则跳转/新建。下方三列：左列待办卡片（标题 `待办` + `+` 快速添加、今日待办勾选列表、勾选即完成、点击标题进待办页）；中列计时器卡片（标题 `计时器`、圆形表盘显示当前模式与时间、开始/暂停/结束主按钮、表盘旁模式切换、显示当前科目或提示选择、未选科目必须先选、点击标题进计时页）；右列上统计卡片（今日总时长 + 最近多天趋势小图，点击进学习统计页）、右列下灵感卡片（今日灵感预览，点击进每日灵感页）。各卡片与对应页面的数据实时一致。

**Blocked by:** 04：预设系统与管理页；06：待办；07：计时器与科目；09：学习统计；10：每日灵感

**Status:** needs-rework

## Testing Decisions

- 先写会失败的后端/领域单测（可用临时 dataRoot 或内存仓库/测试 harness）：「进入预设」解析规则——在备考（exam）模式内跨工作区查找该预设最近更新的对话并选中/跳转；找不到时在最近使用的备考工作区新建该预设对话；没有任何备考工作区时自动创建「默认工作区」再新建；「快速开始」取最近一次使用的预设走同一规则（无最近使用预设时需有明确、可观察的降级行为）。同时覆盖模式隔离（探索/其它模式的工作区与对话不参与）、已删除/不存在的预设、空标题/空列表等边界。
- Renderer 集成测试（真实 Providers + fake workbench API / 现有 `tests/helpers/workbench-harness.ts`、`fake-window.ts`）：渲染 `HomePage` 并覆盖——启动默认路由即主页；3 个置顶预设按钮与快速开始触发正确的跳转、选中预设与线程状态；待办卡快速添加/勾选/点标题进待办页且与待办页数据一致；计时器卡未选科目时禁止开始并提示、选科目、切模式、开始/暂停/结束，并与计时页状态一致、点标题进计时页；统计卡与灵感卡渲染与对应页面同源的真实数据并可导航；主页↔各页往返后计时/待办/灵感等状态保持；不得依赖 `home-preview-data` 的预览值（删除或仅保留视觉壳所需的静态文案，测试断言真实数据源）。
- 契约只增不改：若需要新增 IPC/预加载方法，新增通道与类型并同步 `tests/backend/ipc-contract.test.ts`、`tests/main/preload-exposure.test.ts` 及 `scripts/smoke.mjs` 的 API 键预期；确保 `isTrustedSender` 守卫与输入校验覆盖新通道。若可复用现有 API（优先）则不应新增。
- 交付前运行 `pnpm verify`；在真实 Electron 中验证主页主要交互与跳转，保留亮/暗截图（1512×982，可沿用 `docs/ui/screenshots/` 约定）与命令/结果证据到 Comments 或交付报告。交付前做 Spec + Standards 两轴 self-review，逐条对照验收项与 Out of Scope。

## Out of Scope

- 不改变已冻结的视觉基线与外壳：沿用 master 现有设计令牌、布局和组件风格，不采纳新美术稿，不重做侧栏/标题栏/其它页面视觉。
- 不改待办、计时器、学习统计、每日灵感、预设管理页的既有业务规则与数据 schema；本票只做主页面板接线与导航联动（必要的小幅抽取/复用不改变既有行为）。不改对话 AgentRuntime/流式核心，不实现附件/@ 引用（19）或端到端验收打磨（22）。
- 不修改票文件；不在本票顺手重构票外模块或删除其它页面既有测试；需要改共享契约（`src/shared/contract.ts`、`src/preload/api.ts`、`src/main/main.ts`）时只做本票必需的最小增量，不得改/删已有通道与方法签名。

- [ ] 启动进入主页；顶部显示问候语、3 个置顶预设按钮与快速开始
- [ ] 点击预设按钮按规则进入正确的备考工作区与对话（含新建对话、自动创建默认工作区），并选中该预设
- [ ] 「快速开始」使用最近一次使用的预设按同样规则跳转/新建
- [ ] 待办卡可快速添加与勾选，与待办页数据一致；点击标题进入待办页
- [ ] 计时器卡可显示状态、选科目、切模式、开始/暂停/结束，与计时页状态一致；点击标题进入计时页
- [ ] 统计卡与灵感卡展示与对应页面一致的数据并可进入对应页面
- [ ] 在主页与各页面间切换后状态不丢失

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
