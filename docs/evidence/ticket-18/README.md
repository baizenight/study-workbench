# Ticket 18 Markdown 编辑与渲染：实现与真机验收记录

> 记录实际执行过的检查与证据；未执行或受限项目明确标注，不把设计意图写成已通过。

## 范围

- 应用内 Markdown 编辑器：`src/renderer/editor/`（CodeMirror 6 `@codemirror/state@6.7.6`、`@codemirror/view@6.44.4`、`@codemirror/commands@6.11.2`、`@codemirror/language@6.13.1`、`@codemirror/lang-markdown@6.5.3`、`@lezer/highlight@1.2.3`）负责编辑区；渲染预览直接复用现有 `SafeMarkdown` / `parseMarkdown` / KaTeX 管线，不引入第二套 Markdown 渲染器。
- 打开/新建/保存入口：工作区页（`WorkspacePage.tsx`）中间栏在打开编辑器时保留右侧栏可见；右侧栏文件卡片增加「编辑」按钮，标题行增加「新建 Markdown 文件」按钮（`CreateMarkdownDialog`）。支持 `学习档案.md` 与 `artifacts/**` 下的 `.md`/`.markdown`。
- 安全读写：共享类型与错误文案在 `src/shared/markdown-editor.ts`；主进程 `workspace-file-paths.ts` 的 `parseEditableMarkdownPath` 校验白名单、扩展名与 Windows 非法/保留文件名；`workspace-markdown.ts` 复用 `SafeStoreFs` 拒绝绝对路径、穿越、反斜杠、符号链接/重解析点、越界路径与只读资料库路径。新建采用临时文件 + 硬链接（或 `COPYFILE_EXCL`）互斥写入；保存采用同目录临时文件 + `rename` 原子替换并校验 `expectedRevision`（UTF-8 字节 SHA-256）防止覆盖磁盘外部修改；大小上限 1 MB，缺失/冲突/过大/权限错误均返回固定可读中文。
- IPC/预加载：`src/shared/contract.ts` 仅新增 `readMarkdownFile` / `createMarkdownFile` / `saveMarkdownFile` 三个工作区通道与 `holdAppClose` / `cancelAppClose` 两个关窗握手通道；preload 与主进程注册保持一一对应，全部校验可信来源。`WorkbenchApi` 与既有通道未改名/删除。
- 保存后刷新：`WorkspaceFileService` 写入成功后主动触发当前活动作用域重扫，叠加既有 `fs.watch` + 轮询与指纹去重，推送 `workspace-files-changed` 事件，右侧栏列表/预览自动刷新。
- 未保存保护：`src/renderer/unsaved-guard.tsx` 注册表由 `App` 同时提供给 `TimerProvider` 与侧边栏/编辑器；关闭编辑器、切换文件、切换工作区、切换模式、删除/新建工作区前均调用 `confirmLeave()`；路由切换统一由 `useHashRoute` 守卫，覆盖侧边栏链接、浏览器前进/后退与任何 hash 变更；`UnsavedChangesDialog` 提供「保存并继续 / 放弃修改 / 取消」，保存失败保持对话框并显示错误，头部保存进行中会禁用对话框操作并在保存成功后自动放行关闭。应用关闭由独立协调模块 `src/renderer/timer/app-close-coordinator.ts` 处理，不占用计时串行队列：收到请求立即停止 tick；存在未保存守卫时立即调用 `holdAppClose()` 并在等待主进程应答后立即在队列外调用 `guard.confirmLeave('close-app')` 显示对话框（守卫提示不被队列中挂起的写盘/心跳阻塞），hold 等待确认期间每 400ms 续租一次；hold 失败不弹对话框并立即 `cancelAppClose()` 恢复。用户选择保存/放弃后，才把计时暂停落盘排入串行队列并等待最多 1200ms，成功才 `confirmAppClose()`；队列超时或计时落盘失败时重试 `cancelAppClose()`（最多 3 次）恢复窗口并可再次关闭，且排队的关闭暂停任务携带有效性检查（`isActive`），超时/取消后才从阻塞队列排空也不会再暂停或写盘正在运行的计时；用户取消同样重试取消并恢复可再次关闭；若取消 IPC 重试全部失败则停止续租并提示，由主进程租约到期兜底回收，不会留下无兜底半开握手。无未保存守卫时沿用正常暂停落盘 + confirm 流程（落盘失败不确认，由主进程兜底关闭）。主进程 `src/main/timer-close.ts` 为每次关闭创建独立 attempt/代号并持有各自定时器：兜底超时 1500ms；`hold()` 切换为可续租租约（`APP_CLOSE_HOLD_LEASE_MS = 2500ms`），渲染层续租期间不会误关，租约到期（渲染进程卡死/失联）自动执行 `pauseStore` 有界兜底（500ms）并销毁；`pauseStore` 接收 AbortSignal，fallback 等待期间被 cancel 会中止信号，`pauseRunningTimerForClose` 在取消与兜底写盘竞态时把主存储恢复为原 running 会话，避免主存储已暂停而渲染层继续运行的状态脱节；`ShutdownCoordinator` 在 Electron `render-process-gone`、`unresponsive`、`destroyed` 信号下调用 `recover()` 立即执行有界兜底；`cancel()` 仅取消当前 attempt，旧 fallback 捕获自身代号不会销毁 cancel 后重新发起的新握手；窗口 `closed` 时 `release()` 释放监听并 `dispose()` 清理全部定时器。
- 主题与布局：`src/renderer/styles/markdown-editor.css` 全部颜色/阴影/圆角引用 `tokens.css` CSS 变量（无组件硬编码颜色）；暗色/亮色均实际验证可读且无横向溢出。
- 既有能力保持：右侧栏 HTML 沙箱、PDF 画布预览、Markdown/图片/资料库预览、探索模式空状态壳（无对话框/模型选择器）、预设管理与产物面板等均保留；合并 `master`（`ca9a7e6` ticket 16 绘图与产物、`f43d76d` 审核记录）后重新验证。

## 自动化测试

命令（工作树根目录，Node 22）：

```powershell
$env:Path = "D:\devtools\node-v22.24.0-win-x64;" + $env:Path
pnpm verify
```

实际结果（合并 `master` 后执行，exit 0）：

- `tsc --noEmit`：通过。
- `vitest run`：**139 个测试文件 / 1491 个测试用例全部通过**（约 65–80s）。
- `build:main` + `build:renderer`：通过；CodeMirror 6 与 Mermaid/DOMPurify 均本地打包（Vite 仅提示 chunk 大小，不影响离线运行）。
- 本票新增/调整的专项覆盖：
  - `tests/backend/markdown-editor-files.test.ts`：路径白名单与非法文件名、穿越/绝对路径/反斜杠/只读资料库拦截、符号链接（junction）拒绝、缺失/过大/非法 UTF-8 可读错误、CRLF 读取归一化且修订号对应磁盘原始字节、底层权限/写满/缺失错误映射为固定中文、嵌套新建与互斥不覆盖、原子保存与修订号、外部修改冲突不覆盖、写入触发当前作用域刷新事件且不泄漏到其它作用域、IPC 固定通道与不受信任来源拒绝。同时把 `tests/backend/workspace-files.test.ts`、`workspace-files-integration.test.ts` 的固定通道断言从 4 个更新为 7 个并保持可信来源检查。
  - `tests/main/timer-close.test.ts`、`tests/main/app-close-hold.test.ts` 与 `tests/main/close-handshake-recovery.test.ts`：正常关窗暂停落盘与空闲/暂停不改写；hold 在有效租约内暂停兜底、续租重置到期时间、健康渲染层持续续租超过兜底/租约仍不误关；租约到期（渲染进程卡死/失联）走有界兜底销毁（含 `pauseStore` 永不 resolve）；`recover()` 及协调器 `recoverActiveWindowClose()` 立即有界兜底、非关窗期间不误销毁；旧 fallback 等待 `pauseStore` 时 cancel/re-begin 不销毁新握手、fallback 中 cancel 会中止 pauseStore 的 AbortSignal 并恢复可再次关闭；`pauseRunningTimerForClose` 在兜底写盘期间被取消时恢复原 running 会话、取消信号已中止时完全不读写存储；重复 begin 被忽略、`dispose()`/`release()` 清理定时器且不再响应 confirm/hold、fallback 等待期间 `dispose()` 中止 pauseStore 信号并清空全部定时器；`cancel`/cancel 失败相关接线、timer IPC 回调与不受信任拒绝。
  - `tests/renderer/markdown-editor-codemirror.test.tsx`：真实 CodeMirror 6 挂载、受控同步、变更回调、Ctrl+S 保存快捷键、CRLF 初始文档在编辑器内归一化为 LF 且不误触发变更。
  - `tests/renderer/markdown-editor-panel.test.tsx`（Mock Surface）：载入/实时预览标题/列表/表格/KaTeX 公式、保存携带修订号与状态更新、Ctrl+S、CRLF 载入不误判脏且保存写回 LF、冲突错误与重新载入磁盘内容、保存失败可读错误、视图切换、关闭确认三选项（含应用关闭专用文案）、保存失败对话框保留、头部保存中关闭对话框禁用放弃并在保存成功后自动放行、共享守卫注册与外部分支放行/拒绝。
  - `tests/renderer/markdown-editor-integration.test.tsx`（真实 App + 真实 Workbench harness + 真实后端）：打开学习档案编辑保存后写盘且右侧栏刷新；新建验收笔记、Ctrl+S 保存、右侧栏出现并可预览；未保存时切换工作区取消/放弃；切换编辑文件取消/放弃；切换模式取消保持原模式；直接 hash 变更与侧边栏链接离开工作区时路由守卫先提示并保留草稿；真实 CodeMirror 输入链路。
  - `tests/renderer/markdown-editor-sidebar.test.tsx`：右侧栏仅对 `学习档案.md` 与 `artifacts/**` Markdown 显示编辑按钮，资料库来源/消化产物/索引 Markdown 保持只读无编辑入口。
  - `tests/renderer/app-close-coordinator.test.ts`（独立关窗协调状态机 + fake timers）：hold/询问在队列外立即发起、守卫等待期间每 400ms 续租且放行前不调用 `pauseTimer`、confirm/cancel/超时后停止续租与清理定时器；无守卫正常关窗；hold 失败不询问守卫并 cancel；取消 IPC 失败重试成功恢复、重试全部失败停止租约续期并报可读错误；守卫放行后计时队列永久阻塞时 1200ms 有界超时取消并恢复、迟到任务不影响后续关闭；守卫等待期间 pauseTimer 阻塞不影响提示；hold 后计时落盘失败/确认失败/守卫抛错均走取消恢复；无守卫落盘失败保留主进程兜底语义；dispose 后迟到结果不再触发任何 IPC。
  - `tests/renderer/timer-close-guard.test.tsx`（真实 TimerProvider + 队列阻塞集成）：无脏状态直接 confirm 不 hold/cancel；收到关窗请求立即 hold 再询问并传入 `close-app`，重复关闭被忽略、等待期间按间隔续租；hold 失败不询问守卫且立即 cancel；hold 后暂停落盘失败 cancel 并恢复再次关闭；守卫取消后 cancel 不 confirm 且恢复关闭能力；守卫放行后 confirm；故意让初始 `getTimerSnapshot` 永不 resolve 占满计时串行队列，验证未保存提示仍立即出现、取消可恢复并再次关闭；运行中计时存在时阻塞队列并让守卫放行，1200ms 超时取消后队列稍后恢复，过期关闭任务不会保存/暂停仍在运行的会话；以及守卫放行后等待暂停落盘在 1200ms 超时取消、可再次关闭；cancel IPC 瞬时失败重试后恢复并再次关闭成功。

## 真机 Electron 验收

命令：

```powershell
$env:Path = "D:\devtools\node-v22.24.0-win-x64;" + $env:Path
node scripts/verify-markdown-editor.mjs
```

实际结果（合并 `master` 后执行 `--skip-build`，exit 0）：**10/10 项检查通过，3 张 1512x982 截图**；证据写入 `docs/ui/markdown-editor-evidence.json`（仅全部通过时覆盖）。

检查项（全部通过）：

1. 打开学习档案进入 CodeMirror 编辑器，载入磁盘内容，编辑器/预览/右侧栏同时可见。
2. 通过 CDP `Input.insertText` 真实输入编辑，实时预览渲染标题、表格与 KaTeX 公式；保存写盘且右侧栏自动刷新显示新内容与公式。
3. 通过界面新建 `artifacts/验收笔记.md`，Ctrl+S 保存并出现在右侧栏，预览新内容。
4. 关闭编辑器未保存提示：取消保留、放弃关闭且不写盘。
5. 用界面新建第二工作区后切换：取消停留默认工作区并保留草稿，放弃后切换且不写盘。
6. 应用关闭未保存提示：调用 `window.windowControls.close()` 后对话框出现；等待 1900ms（超过原 1500ms 兜底超时，期间渲染层持续续租 hold 租约）应用仍存活且对话框仍在；取消后进程存活且内容保留；再次关闭选择「保存并继续」写盘并退出。
7. 用相同数据目录/Profile 重启 Electron：学习档案与验收笔记内容持久化，编辑器重新载入并再次渲染公式/表格。
8. 越界路径直接 API 拒绝并返回可读中文：`../escape.md`、`artifacts/../../escape.md`、绝对路径、反斜杠、只读资料库、非 Markdown 扩展名；`saveMarkdownFile` 越界拒绝；junction 符号链接路径拒绝；新建对话框输入 `../ui-escape.md` 展示可读错误且不打开编辑器；检查外部目录无任何生成文件。
9. 亮/暗主题编辑器实际计算样式对比度（文字色与背景色不同）、无横向溢出并截图；亮色经主题切换 + 页面重载后重新打开编辑器验证。
10. 运行期渲染进程无未捕获异常、控制台错误、日志错误、意外对话框或外部请求。

截图（`docs/ui/screenshots/`）：

- `markdown-editor-dark.png`（暗色编辑 + 预览 + 右侧栏刷新）
- `markdown-editor-unsaved-dark.png`（应用关闭未保存确认对话框）
- `markdown-editor-light.png`（亮色编辑 + 预览 + 右侧栏）

补充说明：

- 回归确认：在同一合并后构建上另执行 `node scripts/verify-right-sidebar.mjs --skip-build`，结果 `右侧栏真机验证通过：10/10 项检查，5 张截图`（exit 0）；该脚本的证据文件未改动，保持 ticket 17 原证据。
- 第 8 项负向 API 检查故意触发主进程拒绝；Electron 主进程 stderr 会输出 `Error occurred in handler for 'workbench:create-markdown-file' / 'workbench:save-markdown-file'` 的预期错误日志（渲染进程只收到固定中文错误，不会收到堆栈/路径）；这些不是失败，渲染层诊断为零错误，见证据 `diagnostics`。
- 第 8 项符号链接用 Windows 目录 junction 验证，实际创建成功并拒绝（证据 `securityCases.symlinkRejected = true`）；无权限环境会跳过并在 `facts.symlinkCaseSkipped` 标记。
- 未执行人工长时间编辑/超大文档性能压测；1 MB 编辑上限由单元测试覆盖。

## 证据路径

- 证据 JSON：`docs/ui/markdown-editor-evidence.json`
- 截图：`docs/ui/screenshots/markdown-editor-dark.png`、`markdown-editor-unsaved-dark.png`、`markdown-editor-light.png`
- 真机脚本：`scripts/verify-markdown-editor.mjs`、`scripts/lib/markdown-editor-verify/helpers.mjs`
