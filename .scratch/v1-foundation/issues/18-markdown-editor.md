# 18: Markdown 编辑与渲染

**What to build:** 应用内 Markdown 编辑器（推荐 CodeMirror 6 或等价方案）：在当前工作区内新建、打开、编辑、保存 `.md` 文件（含 `学习档案.md`、产物与笔记类 `.md`）；提供编辑与渲染预览（渲染复用对话区的 Markdown + 数学公式渲染能力）；保存写回磁盘并触发右侧边栏与其他视图刷新；未保存改动有明确提示或保护；只能操作当前工作区文件；编辑器沿用亮/暗主题令牌与 spec §3.3 视觉基线。

**Blocked by:** 03a：对话线程与 AgentRuntime 最小闭环；03b：工作界面渲染与布局骨架；03c：真实运行时与模型切换；17：右侧边栏与实时文件查看

**Status:** needs-rework

- [ ] 可在当前工作区新建、打开、编辑、保存 `.md`；重启后内容仍在
- [ ] 编辑与渲染预览可用（标题/列表/表格/公式等）；保存后预览更新
- [ ] 保存后右侧边栏自动刷新显示新内容
- [ ] 未保存改动在切换文件或关闭时有明确提示/保护
- [ ] 无法打开或写入工作区之外的路径
- [ ] 亮/暗主题下编辑器样式可读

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
