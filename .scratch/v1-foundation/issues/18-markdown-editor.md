# 18: Markdown 编辑与渲染

**What to build:** 应用内 Markdown 编辑器（推荐 CodeMirror 6 或等价方案）：在当前工作区内新建、打开、编辑、保存 `.md` 文件（含 `学习档案.md`、产物与笔记类 `.md`）；提供编辑与渲染预览（渲染复用对话区的 Markdown + 数学公式渲染能力）；保存写回磁盘并触发右侧边栏与其他视图刷新；未保存改动有明确提示或保护；只能操作当前工作区文件；编辑器沿用亮/暗主题令牌与 spec §3.3 视觉基线。

**Blocked by:** 03a：对话线程与 AgentRuntime 最小闭环；03b：工作界面渲染与布局骨架；03c：真实运行时与模型切换；17：右侧边栏与实时文件查看

**Status:** ready-to-merge

- [x] 可在当前工作区新建、打开、编辑、保存 `.md`；重启后内容仍在
- [x] 编辑与渲染预览可用（标题/列表/表格/公式等）；保存后预览更新
- [x] 保存后右侧边栏自动刷新显示新内容
- [x] 未保存改动在切换文件或关闭时有明确提示/保护
- [x] 无法打开或写入工作区之外的路径
- [x] 亮/暗主题下编辑器样式可读

## Comments

### PM 2026-12-24 审核结论：退回返工（needs-rework）

审核对象：分支 `ticket/18-markdown-editor`，HEAD `656261c`（`40c3835` 实现、`f3af054` merge `master`、`2f0ac4a`/`7968de2` 文档、`656261c` 加固守卫），merge-base `ca9a7e6`；diff 46 files +5488/-57；工作树干净。按 `docs/agents/review-standards.md` 完成 Spec 轴与 Standards 轴审查。结论：**Spec 轴通过（无 P1），Standards 轴需要返工（2 项 P1）**，总体退回返工，暂不合并；6 项验收保持未勾选。

**独立验证**

- 在 ticket 18 工作树、Node 22.24.0 下运行 `pnpm verify`：**通过（EXITCODE=0）**；vitest **137 个测试文件 / 1461 个用例全部通过**，build 通过（仅 Vite chunk 体积提示，index js 约 2.46 MB）。
- 证据核对：`docs/ui/markdown-editor-evidence.json` 合法，`ok:true`、10 项 checks 全部通过，3 张 PNG 均 1512×982，字节数与 SHA-256 与 JSON 一致；diagnostics 为空；9 条 rejectedPaths 与路径安全测试一致。真机脚本未独立重放（只读审查），脚本断言已逐项核对。
- 范围与仓库：工作树干净；未改票文件、`docs/agents/*`；仅本票修改 `package.json`/`pnpm-lock.yaml`，新增 6 个 CodeMirror 精确版本依赖（`@codemirror/commands 6.11.2`、`lang-markdown 6.5.3`、`language 6.13.1`、`state 6.7.6`、`view 6.44.4`、`@lezer/highlight 1.2.3`），未改既有核心依赖，lock 为纯增量；commit 带 `(ticket 18)`。

**Spec 轴：通过（6 项验收全部满足，无 P1）**

1. 当前工作区新建/打开/编辑/保存 `.md`，重启仍在：通过。路径白名单为 `学习档案.md` 与 `artifacts/**` 的 `.md`/`.markdown`（`workspace-file-paths.ts:110-184`，与 GLOSSARY/spec §4.7 一致，文档可澄清）；`workspace-markdown.ts:111-197` 读写/新建/保存；IPC `contract.ts:117-119,454-456`、`preload/api.ts:288-293`、`workspace-files-ipc.ts:50-52`；UI 入口与保存流程见 `WorkspaceFilesSidebar.tsx:232-251,325-338`、`WorkspaceFilePreview.tsx:215-231`、`CreateMarkdownDialog.tsx:44-70`、`WorkspacePage.tsx:92-140`、`MarkdownEditorPanel.tsx`。
2. 编辑与渲染预览可用，保存后预览更新：通过。真实 CodeMirror 6（`codemirror.ts:52-87`）+ 复用 SafeMarkdown（`MarkdownEditorPanel.tsx:389-396`），保存后预览随状态更新。
3. 保存后右侧边栏自动刷新：通过。保存触发当前作用域重扫（`workspace-files.ts:162,177,409-412`），并有测试防止跨作用域泄漏。
4. 未保存改动在切换文件/关闭时有明确提示/保护：通过。守卫覆盖关闭编辑器/切文件/新建/切工作区模式/删除当前工作区/任意 hash 路由/应用关窗握手（关窗实现阻塞问题见 Standards P1）。
5. 无法操作工作区外路径：通过。拒绝对路径/盘符/UNC/反斜杠/控制字符/dot/隐藏段/冒号 ADS/临时文件/Windows 非法与保留名；`SafeStoreFs` 拒绝穿越/符号链接/junction/只读资料库；1 MB 上限、SHA-256 `expectedRevision` 冲突检测、硬链接/`COPYFILE_EXCL` 互斥新建、同目录 temp + rename 原子保存。
6. 亮/暗主题下样式可读：通过。主题令牌 41/41 定义、硬编码颜色 0；真机截图与证据核对通过（对比度精确计算见 P2）。

**Spec P2（非阻塞）**

1. `useHashRoute.ts:33-45` 在 `hashchange` 时先 `replaceState` 回旧路由，用户取消后未恢复原目标；浏览器 Back 后取消会覆写历史条目。测试只用 `location.hash` + 手动派发 `HashChangeEvent`，未测真实 `history.back/forward`，README 措辞偏宽。
2. 关窗 hold 活性与队列阻塞问题（与 Standards P1 同源）。
3. Windows 保留名正则 `workspace-file-paths.ts:148` 仅覆盖 `con/prn/aux/nul/com1-9/lpt1-9`，漏 `CONIN$`/`CONOUT$`/`CLOCK$`/`COM¹` 等。
4. 编辑器小缺口：外部删文件后保存仅报不存在无重建入口；冲突重载（`MarkdownEditorPanel.tsx:219-242`）可能直接替换未保存草稿且重载按钮在对话框后；保存中 `Ctrl+S` 返回旧在途 Promise；重载 `addToHistory=false` 但不清旧 undo 栈；每次渲染 `normalizeMarkdownLineEndings(value) !== savedContent` 与 `doc.toString()` 有全文开销，1 MB 无性能测试。
5. Sidebar 渲染期 setState 属轻微额外改动；README 删除工作区守卫措辞略宽；真机 `isReadable` 只判颜色不等未算对比度；README 顶部旧文案未更新。

**Standards 轴：需要返工（2 项 P1）**

**P1（阻塞，必须返工）**

- **P1-1｜关窗握手 `hold()` 清除唯一兜底且无活性/恢复路径，窗口可能永久无法关闭**
  - 位置：`src/main/timer-close.ts:7,84-104,107-118,124-128`、`src/main/main.ts:325-328`、`src/main/shutdown-coordinator.ts:127-139`、`src/renderer/timer/TimerContext.tsx:456-463`。
  - 问题：`hold()` 在 `closing=true` 时直接 `clearFallbackTimer` 且不重设；`begin()` 在 `closing=true` 时直接返回；`main.ts` 对所有 close 始终 `preventDefault`，无 `render-process-gone`/无响应清理。若 renderer 在 hold 后崩溃/卡死，或用户不触发 confirm/cancel，`activeHandshake` 永久 held，只能强杀进程。另有竞态：fallback 在 `await pauseStore`（最长 500ms）期间用户 cancel 并 re-begin，旧 fallback 的 finally `if (!held) finish()` 可能销毁新握手；`TimerContext.tsx:456-463` 在 `cancelAppClose` 失败后仍复位本地 `closingRef`，但主进程可能仍 closing/held 且 timer 为 null，下次 `begin()` 变空操作。
  - **返工要求**：改为带明确 attempt/generation 或可续租 lease 的状态机；健康 renderer 展示确认框期间不误关（现有真机 check 6 要求 hold 超 1900ms 不退出），但 renderer 崩溃/无响应/销毁或握手失活时必须恢复关闭或可重试，不能永久锁死；main/`ShutdownCoordinator` 接入恢复信号或租约看门狗；旧 fallback 捕获自身代号，不得影响新握手；`cancelAppClose` 失败需重试/上报/让主进程回到可关闭状态；清理定时器与监听器。补测试：hold 后无 confirm/cancel 但 renderer 崩溃/卸载/无响应恢复；健康 hold 不误关；hold 后超时/失活恢复；重复关闭、取消后再关闭、cancel 失败再关闭；fallback 与 cancel/re-begin 竞态；`pauseStore` 永不 resolve 时兜底仍可结束。
- **P1-2｜未保存守卫提示排在计时串行队列之后，hold 后队列阻塞导致无对话框且无兜底**
  - 位置：`src/renderer/timer/TimerContext.tsx:431-485`（`holdAppClose` 在 `:440` 同步，但 `guard.confirmLeave('close-app')` 在 `:454` 的 `enqueue` 任务内 `:477`）；测试 `tests/renderer/timer-close-guard.test.tsx:99-126`。
  - 问题：收到关窗请求后先清掉主进程 1500ms 兜底，却把提示排进计时串行队列；若队列前有挂起写盘/心跳，提示不会出现且无法再次关闭，窗口只能强杀。现有测试只检查 `holdAppClose` 先调用，未在队列放未完成任务；README `:12,37` 描述与实际不符。关窗协议继续堆进约 822 行混合职责的 `TimerContext.tsx`，含 `typeof api.holdAppClose === 'function'` 兼容判断和多布尔标记。
  - **返工要求**：收到 `onAppCloseRequest` 后立即停止 tick、必要时 hold，并在队列外立即调用 `guard.confirmLeave('close-app')` 展示提示；用户选择保存/放弃后再串行暂停落盘并 confirm，并为该等待提供有界超时/降级或可恢复取消路径，队列永久阻塞也不能停在「无兜底、无提示」的半开状态；用户取消立即 `cancelAppClose` 恢复可再次关闭；抽独立关窗协调模块/状态机/hook，由 TimerProvider 注入状态与 API，清理兼容分支。补真实测试：计时队列永久不 resolve 时提示立即出现、取消恢复、保存/放弃不永久卡死；hold 失败、hold 后任一步失败、保存失败、队列阻塞超时降级、无守卫正常关窗；重复关闭/取消后再关闭；同步更新 README 与测试描述。

**Standards P2（非阻塞 backlog）**

- 路径安全残余：硬链接绕过 `lstat`、revision 校验到写入的 TOCTOU、并发 `saveMarkdownFile` 无互斥；`parseEditableMarkdownPath` 允许任意深度 `artifacts` 与扫描器 `MAX_SCAN_DEPTH=8` 不一致。
- `.md`/`.markdown` 与白名单判定散落 5 处，通用路径模块侵入编辑器规则；冲突重载无确认、1 MB 文档重复全文计算/渲染开销；Sidebar 5 调用点手工 `confirmLeave` 易漏，`trackedSelectedId` 属额外改动。
- `scripts/verify-markdown-editor.mjs` 729 行混合职责，`isReadable` 仅颜色不等未算对比度；README 证据口径可加强。

**结论：Spec 轴通过，6 项验收均满足；但 Standards 轴存在 2 项 P1（关窗握手无活性/恢复路径、守卫提示排在阻塞队列后造成窗口卡死风险），总体退回返工（needs-rework），暂不合并。请施工会话按 P1-1、P1-2 修复、补测试与更新文档，重跑 `pnpm verify` 与 `node scripts/verify-markdown-editor.mjs` 更新证据，在分支提交（带 `(ticket 18)`，勿改票据文件），返回后 PM 按两轴复审。**

### PM 2026-12-24 复审结论：通过（ready-to-merge）

审核对象：分支 `ticket/18-markdown-editor`，HEAD `69349bc`（`fix: make close handshake recoverable and decouple guard from timer queue (ticket 18)`，父提交 `104d7bc`）；自上一轮审查基线 `104d7bc` 起 diff 共 13 个文件、+1394/-158，仅涉及关窗握手/协调器、对应测试、证据说明与截图。工作树干净；未改票据文件与 `docs/agents/*`，未发现范围外改动。按 `docs/agents/review-standards.md` 完成 Spec 轴与 Standards 轴复审。结论：**Spec 轴通过（无 P1），Standards 轴通过（上一轮 2 项 P1 均已闭环，无新增 P1）**，总体通过，6 项验收勾选，进入合并门禁（`finish`）。

**独立验证**

- 在 ticket 18 工作树、Node 22.24.0（`D:\devtools\node-v22.24.0-win-x64`）下运行 `pnpm verify`：**通过（EXITCODE=0）**；typecheck 通过，vitest **139 个测试文件 / 1491 个用例全部通过**，`build:main` 与 `build:renderer` 通过（仅 Vite chunk 体积提示）。与 `docs/evidence/ticket-18/README.md` 记录的 139/1491 一致。
- 证据核对：`docs/ui/markdown-editor-evidence.json` 已重新生成（`ok:true`、10 项 checks 全部通过、`durationMs:15041`，`appClose*` 事实均为 true，diagnostics 为空）；3 张 PNG 字节数与 JSON 一致（dark 220837、unsaved-dark 166801、light 230555）。真机脚本本轮未独立重放（只读审查，脚本 check 6 仍等待 1900ms 验证健康 hold 不被误关），已核对证据与脚本断言一致。

**Spec 轴：通过（6 项验收全部满足，无 P1）**

- 上一轮已逐项核对 6 项验收并判定通过；本轮返工未改变功能范围与验收项，仅修复关窗握手/守卫协调并同步测试、README 与证据，6 项验收继续满足。

**Standards 轴：通过（2 项 P1 已闭环，无新增 P1）**

- **P1-1 已解决｜关窗握手活性与恢复**
  - `src/main/timer-close.ts:103-257` 改为按 attempt 隔离的状态机，旧兜底只作用于自己的 attempt（`isCurrent` 在 `:138`，`runFallback` 在 `:140-175`），cancel 后再次 begin 不会被旧定时器误销毁；`hold()` 进入可续租租约（`APP_CLOSE_HOLD_LEASE_MS = 2500` 在 `:14`，续租在 `:224-233`），渲染层 `src/renderer/timer/app-close-coordinator.ts:4,93-104` 每 400ms 续租，健康弹窗等待超过旧 1500ms 兜底不会被误关。
  - 兜底 `pauseStore` 有独立 500ms 上限（`timer-close.ts:153-174`），即使永不 resolve 也会关窗；`pauseRunningTimerForClose` 在读写盘前后响应 `AbortSignal`，取消竞态下恢复原 running 会话（`:22-48`）。
  - `render-process-gone`/`unresponsive`/`destroyed` 接入恢复（`src/main/main.ts:332-337`），窗口 closed 时移除监听并 `release()`（`:345-355`）；`ShutdownCoordinator` 透传恢复与租约参数并在 release 时 `dispose()` 握手（`src/main/shutdown-coordinator.ts:112-127,136-157`）。
  - 取消 IPC 失败重试 3 次，全部失败时停止续租交由主进程租约到期做有界兜底，不再留下永久半开握手（`app-close-coordinator.ts:10,106-133`）。
  - 测试覆盖租约续租/过期、崩溃恢复、取消后重开、旧 fallback 竞争、`pauseStore` 永不 resolve、dispose 清理等：`tests/main/close-handshake-recovery.test.ts`、`tests/main/timer-close.test.ts`。
- **P1-2 已解决｜守卫提示与计时串行队列解耦**
  - 收到关闭请求后立即设置 closing、发起 hold 并启动续租，随后在队列外直接调用 `guard.confirmLeave('close-app')`（`app-close-coordinator.ts:186-223`，特别是 `:198` 与 `:212`），阻塞队列不再挡住提示。
  - 守卫放行后才经 `enqueue` 暂停计时（`src/renderer/timer/TimerContext.tsx:447-472`），并有 1200ms 有界超时：持有时超时取消并恢复窗口，无守卫时交由主进程兜底关闭（`app-close-coordinator.ts:135-171`）；取消后 token 失效，排空的过期任务在入口与写盘 await 后被 `isActive` 跳过。
  - 已抽独立协调模块 `src/renderer/timer/app-close-coordinator.ts`，删除 `TimerContext.tsx` 中旧内联流程与兼容分支；卸载时 `dispose()` 清理续租/超时定时器。测试覆盖队列永久阻塞立即弹窗、取消恢复、超时取消、取消 IPC 重试、hold/保存/确认失败、重复关闭与取消后重开等：`tests/renderer/app-close-coordinator.test.ts`、`tests/renderer/timer-close-guard.test.tsx`。README/测试描述已同步。

**非阻塞 P2（不阻止合并，后续 backlog）**

1. 超时取消与已开始写盘的窄竞态：`TimerContext.tsx:323,331,336` 在 await 之后才检查 `isStillCurrent`，若暂停任务已进入后端写盘且超过 1200ms 才超时取消，后端仍可能落盘而 UI snapshot 不更新；极端情况下跨倒计时完成边界可能基于旧 snapshot 再提交一次完成记录。后续可在取消恢复时做 snapshot 对账/重载，或在写盘前补最后取消校验。
2. 渲染进程崩溃/无响应恢复目前由主进程握手单测覆盖，尚未做真实 Electron 崩溃/挂起冒烟；现有真机证据 check 6 只覆盖健康 hold 等待 1900ms。后续可补实机故障注入证据。
3. 上一轮记录的 P2（`useHashRoute` 取消/回退历史、Windows 保留名遗漏 `CONIN$`/`CONOUT$`/`CLOCK$`/`COM¹`、编辑器若干边界、路径安全残余、`.md` 白名单分散、脚本职责等）不变，留在 backlog，不阻塞本票。

**结论：Spec 轴通过（6 项验收均满足），Standards 轴通过（上一轮 P1-1、P1-2 均已闭环，无新增 P1）；总体通过（ready-to-merge），6 项验收已勾选，可走 `ticket-worktree.ps1 finish 18` 合并。**
