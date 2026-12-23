# 17: 右侧边栏与实时文件查看

**What to build:** Codex 式右侧边栏（位于对话工作界面右侧，可与中栏并排）：由对话区右上角按钮折叠/展开；宽度可调。**实时查看当前工作区文件**：图片、Markdown 文档（渲染视图）、HTML 文件（沙箱预览）、工作区产物文件、`学习档案.md`，以及资料库资料/消化产物预览。实时性：文件在磁盘上被应用外修改，或在应用内编辑保存后，列表与预览自动刷新；文件新增、重命名、删除时同步更新。HTML 预览在隔离沙箱中渲染，禁止 Node 集成与任意本地文件访问。除 Markdown 编辑（见下一票）外预览为只读。通过本地后端文件监听 + IPC 推送实现；路径严格限制在当前工作区；亮/暗主题走设计令牌，视觉按 spec §3.3 基线。

**Blocked by:** 03a：对话线程与 AgentRuntime 最小闭环；03b：工作界面渲染与布局骨架；03c：真实运行时与模型切换；12：资料库基础与源文件操控

**Status:** needs-rework

- [ ] 右侧边栏可折叠/展开、可调宽
- [ ] 可预览图片、Markdown 渲染、HTML（沙箱）、工作区产物、学习档案与资料库资料/消化产物
- [ ] 应用外修改工作区文件后预览/列表自动刷新；应用内保存后同样刷新；新增/重命名/删除同步
- [ ] HTML 预览无法访问 Node、无法读取任意本地文件（有安全验证用例）
- [ ] 切换工作区时边栏切到对应工作区内容；不显示其他工作区文件
- [ ] 工作区之外的路径不可被查看

## Comments

### PM 2026-12-23 审核结论：退回返工（needs-rework，不合并）

审核对象：分支 `ticket/17-right-sidebar-file-viewer`，提交 `8477b2b`（基于旧 master `e574415`）。Spec 轴与 Standards 轴均已检查；存在 1 项阻塞功能缺陷（P1）和 2 项返工要求，暂不验收。

**阻塞问题**

- **P1｜PDF 预览为空白（违反验收标准 2「工作区产物、资料库资料预览」）**
  - `src/main/main.ts:237-242` 的 `will-frame-navigate` 全局拦截非主帧导航，仅放行 `about:blank` / `about:srcdoc`；`src/renderer/components/WorkspaceFilePreview.tsx:277-281` 对 `pdf` 类型使用 `<iframe src={blobUrl}>`。该 `blob:` 子帧导航被主进程拦截，PDF 永远无法进入预览。
  - PM 额外真机复现（临时 CDP 脚本，不提交）：在 `artifacts/paper.pdf` 写入有效 PDF 后点击右侧栏条目，`iframe.workspace-file-pdf` 的 `src` 为 `blob:file:///...`，但 `contentWindow.location.href` 仍为 `about:blank`，右侧预览区为空白矩形。
  - 后端与类型层明确支持 PDF（`src/shared/workspace-files.ts:19,113`、`tests/backend/workspace-files.test.ts:190,192`），资料库源资料 PDF 是资料库导入的常见输入，因此不是可选优化。
  - 建议修复：在 `will-frame-navigate` 中仅放行应用自身生成的 `blob:` 子帧（如校验 `blob:` 协议且 origin 与当前应用页一致），继续拦截 `http/https/file/data` 与外部 URL；HTML 沙箱仍保持 `sandbox=""`、无同源、无脚本与现有 CSP。修复后需确认 HTML 沙箱安全用例仍全部通过。也可采用其他不触发该拦截的安全 PDF 内嵌方案。
- **P2｜真机验证脚本未覆盖 PDF，导致上述回归漏检**
  - `scripts/verify-right-sidebar.mjs` 的 9 项检查与 `docs/ui/right-sidebar-evidence.json` 覆盖了 Markdown/图片/HTML/资料库 MD/实时刷新/调宽/主题，但没有任何 PDF（或音视频）预览用例；`ok: true` 不能证明验收标准 2 中的全部预览类型可用。
  - 返工时请在 `scripts/verify-right-sidebar.mjs` 增加真实 PDF 预览检查（至少确认 iframe 已离开 `about:blank` / 实际渲染出 PDF 内容，并检查截图），更新 evidence 后重跑。
- **P2｜分支落后于当前 master，合并冲突与回归保护待处理**
  - 当前 `master`（`273e532`）已合并 ticket 20，`WorkspacePage.tsx` / `chat.css` / 相关渲染测试已改为探索模式统一壳。本分支仍基于 `e574415`，直接合并会冲突；且本分支 `WorkspacePage.tsx` 的探索模式分支没有 ticket 20 要求的右侧边栏壳与切换按钮。
  - 返工时请先合并/同步当前 `master`，解决冲突：保留 ticket 20 的探索模式空态中栏、无输入框/预设/模型选择、右上角右侧栏开关与右侧栏壳；接入 ticket 17 的文件侧栏时如改变探索模式右侧栏内容（占位 → 文件列表），需同步调整并说明测试断言，但不得放宽 ticket 20 的验收约束。合并后重跑完整 `pnpm verify`。

**Spec 轴（其余部分通过）**

1. 右侧边栏折叠/展开、调宽：通过。`WorkspacePage.tsx:156-207` 实现默认展开、折叠、指针与键盘调宽及宽度持久化；`tests/renderer/right-sidebar-behavior.test.tsx` 与真机脚本第 6、8 项覆盖。
2. 预览类型：部分通过。图片/blob、Markdown 渲染（`parseMarkdown`/`SafeMarkdown`）、HTML 沙箱、`学习档案.md`、资料库来源/消化/INDEX 均通过真机与单测；**PDF 阻塞（见 P1）**。
3. 实时刷新：通过。`src/main/backend/workspace-files.ts`（`fs.watch` + 轮询兜底、防抖、指纹去重、陈旧 token 防护）与 IPC 推送；`tests/backend/workspace-files.test.ts`、`workspace-files-integration.test.ts` 覆盖外部修改/重命名/删除/应用内导入资料刷新；真机第 4、5 项通过。应用内 Markdown 编辑保存属下一票，当前通过既有 IPC/监听机制可衔接。
4. HTML 安全：通过。`workspace-html-sandbox.ts` 注入 CSP；`sandbox=""`、无 `src`、`srcdoc` 渲染；`tests/renderer/workspace-files-preview.test.tsx` 及真机 `securityCases`（htmlSandboxAttributeEmpty / htmlNoSrcAttribute / htmlCspPresent / htmlScriptBlocked / htmlCrossOriginIsolated）全部为 true；运行期 0 外网请求、0 未捕获异常。
5. 工作区隔离：通过。`WorkspacePage.tsx` 以 `key`/作用域切换重新订阅；`WorkspaceFilesSidebar` 丢弃不匹配作用域事件；真机第 7 项通过。
6. 路径边界：通过。`src/main/backend/workspace-file-paths.ts` 严格 POSIX 相对白名单、拒绝越界/隐藏/临时/反斜杠/绝对路径；`workspace-file-scan.ts` 与读取链路拒绝符号链接/目录逃逸；后端单测覆盖非法路径、符号链接、超大文件与错误脱敏。

**Standards 轴**

- 模块边界清晰：共享契约/路径白名单/扫描/服务/IPC/preload/渲染预览分层，`resolveWorkspaceRoot` 注入、事件 sink 作用域化、`dispose`/`releaseScope` 清理 watcher 与定时器，无全局可变状态；测试覆盖后端服务、IPC、渲染组件与行为。
- 设计令牌与亮/暗主题符合要求；真机截图（右侧栏展开、调宽、切换工作区、明暗主题）视觉正常。
- 无需结构性重构；P3 备注（不阻塞）：`docs/ui/right-sidebar-evidence.json` 在脚本失败时也可能被重写，可改为仅在通过后写入；宽度内联 CSS 变量可接受；大测试文件后续可按模块拆分。

**已执行的独立验证**

- 在 ticket 17 工作树、Node 22（`D:\devtools\node-v22.24.0-win-x64`）下运行 `pnpm verify`：通过（typecheck；105 个测试文件 / 1195 个测试；build）。
- 运行 `node scripts/verify-right-sidebar.mjs --skip-build --out-dir <临时目录>`：通过 9/9 项、4 张截图、0 运行期异常/外网请求；已恢复工作树 `docs/ui/right-sidebar-evidence.json` 改动。
- 额外真机 PDF 复现如上，确认 P1。

**返工交付要求**

1. 修复 P1 并补充 PDF 的真机验证用例与证据（P2）。
2. 合并当前 `master` 并解决冲突，保留 ticket 20 探索模式验收约束，重跑 `pnpm verify` 与真机脚本（P2）。
3. 在施工分支提交（commit message 含 `(ticket 17)`），不要修改票据文件；完成后回复 PM 重新审核。
