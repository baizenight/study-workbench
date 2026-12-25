# Ticket 22 端到端整合验收与打磨：验收记录

- 验收日期：2026-12-25
- 环境：Windows 11；Node **v22.24.0**；pnpm **11.22.0**；Electron **44.10.2**（锁定版本）；1512×982 为基线视口
- 分支/工作树：`ticket/22-e2e-integration-and-polish`（从 `97ab2f4 docs: start ticket 22` 起）
- 真机方式：真实 Electron 44 生产构建 + CDP；每次运行使用独立临时数据目录与 Chromium profile；模型请求走本机 `127.0.0.1` mock，不访问外部网络、不使用真实 API Key。

## 结论

v1 的 spec §1–§5 已逐条核对：范围内页面与能力均已实现，**未发现阻断级缺陷**。最终构建上：

- `pnpm verify`：typecheck 通过；**172 个测试文件 / 2564 个用例全部通过**；build 成功（退出码 0）。
- **16 / 16 个 `verify-*.mjs` 真机验收脚本退出码 0**（总计约 146s；检查项见下表）。
- **完整 `smoke.mjs`：43 / 43 检查通过**（退出码 0）。
- **`smoke-keyring.mjs`：ok=true**（真实 Windows 凭据管理器；退出码 0）。

走查发现的问题均已修复并补回归（第 4 节）；已知限制见第 5 节。机器可读结果见同目录 `verification-summary.json`；多数脚本的最新证据 JSON 与截图在 `docs/ui/`，`verify-digest-ui`/`verify-model-digest-ui` 的结果在终端摘要与截图，`smoke` 无 evidence JSON。

## 1. 最终验证结果

### 1.1 静态检查、单测与构建

| 命令 | 结果 | 摘要 |
| --- | --- | --- |
| `pnpm verify` | **exit 0** | `tsc --noEmit` 通过；`vitest run`：**172 files / 2564 tests passed**；`build:main` + `vite build` 成功。本次运行约 110s。测试数会随代码变化，以实际输出为准，不在 README 当前操作说明中写死。 |

### 1.2 16 个真机 verify 脚本（最终构建，2026-12-25）

执行顺序同下；除特别注明外，均按脚本支持的参数加 `--skip-build`（复用刚由 `pnpm verify` 生成的 `dist/` 与 `dist-electron/`）；`verify-home-console`、`verify-skills-ui`、`verify-presets-ui`、`verify-inspiration-ui` 默认复用现有构建。全部为 `exit 0`。

| 脚本 | 结果 | 耗时 | 关键覆盖 |
| --- | --- | --- | --- |
| `verify-home-console.mjs` | 10/10，exit 0 | 8.6s | 主页四卡真实数据；待办卡↔待办页；置顶预设/快速开始→备考工作区线程；计时卡→计时页/统计；灵感无模型引导；暗/亮截图；无外部请求 |
| `verify-chat-markdown-ui.mjs` | 32/32，exit 0 | 6.0s | 真实 KaTeX DOM/字体、行内与块级公式、危险 DOM 与外部请求为 0、暗/亮截图 |
| `verify-chat-model-ui.mjs` | 8/8，exit 0 | 7.5s | A/B 模型创建与切换、上下文保留、重启后模型选择与历史恢复、截图 |
| `verify-digest-ui.mjs` | 48/48，exit 0 | 9.1s | TXT/MD/PDF/PPTX 导入即消化、索引、结构化消化稿安全渲染、复制原文、恶意 MD 防护、扫描件失败态可重新消化 |
| `verify-skills-ui.mjs` | 8/8，exit 0 | 7.6s | 技巧页签/启停/导入导出、模型自动工具调用、手动技巧入口、重启持久化 |
| `verify-drawing-ui.mjs` | 12/12，exit 0 | 10.5s | Mermaid/SVG/函数图/几何图真机渲染、保存为工作区产物、磁盘读取与重启持久化 |
| `verify-presets-ui.mjs` | 23/23，exit 0 | 16.7s | 主页可点击置顶、预设 CRUD、内置保护/恢复默认、置顶 1–3、导入导出、对话切换预设保留上下文、重启后持久化（9 张截图） |
| `verify-inspiration-ui.mjs` | 11/11，exit 0 | 13.9s | 无模型引导零请求、配置后停留个人页不后台生成、主页首次生成、同日重载/重启不重复、换一批、取材规则（预设→近 7 天计时科目）、503 重试与旧缓存保留、零外网 |
| `verify-explicit-retrieval-ui.mjs` | 8/8，exit 0 | 10.2s | 未提及不检索/不注入；点名、`@`/选择器段落引用、明确查库触发；真实 PDF/PPTX 定位出处；防 prompt injection；预设关闭检索权限；正文不落线程 |
| `verify-ticket19-ui.mjs` | 5/5，exit 0 | 5.9s | 附件 `+` 入口与图片多模态请求、学习档案 CodeMirror 编辑、显式 `@` 附件触发检索与出处、未引用档案不进入请求 |
| `verify-model-digest-ui.mjs` | 7 项检查通过，exit 0 | 5.6s | 本机 mock 视觉/转写；扫描 PDF 图片 OCR 路径、无能力失败可读原因、启用能力后转写失败重试、定位与截图 |
| `verify-data-management.mjs` | 8/8，exit 0 | 3.8s | 数据目录展示/打开；脱敏备份归档（无明文 Key）；备份失败可读错误；二次确认重置与恢复初始态；原生日志/对话框边界 |
| `verify-markdown-editor.mjs` | 10/10，exit 0 | 14.9s | 新建/打开/编辑/保存工作区 Markdown（含学习档案）、渲染预览、未保存保护、冲突/越界拒绝、重启持久化、暗/亮 |
| `verify-right-sidebar.mjs` | 10/10，exit 0 | 9.3s | 工作区文件列表/实时刷新（外部新增/改/删/重命名）、Markdown/图片/PDF/HTML 沙箱预览、调宽、探索与跨工作区隔离 |
| `verify-exploration-ui.mjs` | 5/5，exit 0 | 5.0s | 探索模式骨架、仅「即将上线」占位、不创建对话；两模式工作区/资料/线程隔离与后端预留接口 |
| `verify-white-noise.mjs` | 13/13，exit 0 | 11.5s | 空态、多选导入/跳过非法、播放/切换、音量含 0 静音、损坏 WAV 可读错误、暂停/恢复、切页与真实最小化后计时推进、删除、重启保留、删除当前曲目 |
| `smoke.mjs`（完整模式） | 43/43，exit 0 | 8.7s | 启动/首帧主题/无闪回、CSP 与 preload 暴露面、工作区 CRUD/布局、完整对话（修复后用本地 mock 模型）、亮暗截图、重启校验 |
| `smoke-keyring.mjs` | ok=true，exit 0 | 11.0s | 真实 Windows 凭据管理器写入/读回/清除/删除；界面不回显；数据目录与日志无明文 Key；`ipcMethodCount=93` |

`docs/ui/*-evidence.json` 的 `ok` 均为 `true`、失败 0（最新 `generatedAt` 为 2026-12-25T04:11–04:13Z）；截图与 JSON 哈希一致。

### 1.3 可复核命令

在仓库根目录、Node 22 位于 PATH 首位后：

```powershell
pnpm verify
node scripts/verify-home-console.mjs
node scripts/verify-chat-markdown-ui.mjs --skip-build
node scripts/verify-chat-model-ui.mjs --skip-build
node scripts/verify-digest-ui.mjs --skip-build
node scripts/verify-skills-ui.mjs
node scripts/verify-drawing-ui.mjs --skip-build
node scripts/verify-presets-ui.mjs
node scripts/verify-inspiration-ui.mjs
node scripts/verify-explicit-retrieval-ui.mjs --skip-build
node scripts/verify-ticket19-ui.mjs --skip-build
node scripts/verify-model-digest-ui.mjs --skip-build
node scripts/verify-data-management.mjs --skip-build
node scripts/verify-markdown-editor.mjs --skip-build
node scripts/verify-right-sidebar.mjs --skip-build
node scripts/verify-exploration-ui.mjs --skip-build
node scripts/verify-white-noise.mjs --skip-build
node scripts/smoke.mjs --skip-build
node scripts/smoke-keyring.mjs
```

这些脚本会校验并回写 `docs/ui/` 下的部分证据/截图：多数 `verify-*.mjs` 有 `*-evidence.json`，`verify-digest-ui`/`verify-model-digest-ui` 主要写截图与终端摘要，`smoke` 只写截图、`smoke-keyring` 只输出 JSON 摘要；只想复跑不产生工作树变化时请在临时副本运行（见 README）。

## 2. spec §1–§5 逐条核对

### §1 产品原则

| 条款 | 结论 | 实现与可复核证据 |
| --- | --- | --- |
| §1.1 用户主动驱动：不提醒、不主动生成、不强制流程 | PASS | 无 Notification/Tray 调用（`tests/renderer/app-shell.test.tsx`、`todo.test.tsx`、`system-prompt.test.ts`）；灵感仅在主页灵感卡/灵感页挂载时 ensureLoaded，配置后停留个人页零请求（`verify-inspiration-ui` 检查 + `tests/renderer/inspiration.test.tsx`）；`tests/renderer/app-shell` 断言启动无引导；预设提示词无「先检索资料库」 |
| §1.2 用户可控：预设/技巧可选、可切预设/模型、置顶与科目由用户 | PASS | `verify-presets-ui`（置顶/切换/保留上下文）、`verify-skills-ui`、`verify-chat-model-ui`、`home-console` 真机；`tests/backend/preset-store.test.ts`、`chat-model-selector.test.tsx` |
| §1.3 本地优先、BYOK、多配置 | PASS | 数据存本机 JSON/工作区目录；`smoke-keyring.mjs` ok=true 证实 Key 进 Windows 凭据管理器且不外泄；`tests/backend/personal-settings.test.ts`、`provider-adapter.test.ts`、`verify-chat-model-ui`。限制：未用真实厂商 Key 做质量验证（见 §5） |
| §1.4 导入即消化、索引、仅显式引用带出处 | PASS | `verify-digest-ui` 48/48、`verify-model-digest-ui`、`verify-explicit-retrieval-ui` 8/8、`verify-ticket19-ui` 5/5；`tests/backend/reference-trigger.test.ts` 等 |
| §1.5 可扩展边界（模式/预设/技巧/工作区） | PASS | `AgentRuntime` 接口、`mode-runtime.ts`、`tests/backend/mode-runtime.test.ts`、`agent-runtime.test.ts`；`verify-exploration-ui` 5/5 |

### §2 v1 范围

| 条款 | 结论 | 证据 |
| --- | --- | --- |
| Electron 桌面应用、本地前后端、亮/暗主题 | PASS | 上述 smoke / chat-markdown（真实 `dataset.theme`、首帧无闪回）；`tests/main/window-*`、`theme-first-paint` |
| 固定侧栏 + 全部页面 | PASS | 路由表（`src/renderer/router.ts`）、`tests/renderer/app-shell.test.tsx`、`sidebar-visual.test.tsx`、home-console 真机导航 |
| 两模式完全隔离（工作区/线程/资料/产物/档案） | PASS | `tests/backend/mode-runtime.test.ts`、`chat-workspace-lifecycle.test.ts`、`workspace-and-theme.test.tsx`、`verify-exploration-ui`、`verify-right-sidebar` 的跨工作区隔离检查 |
| 对话全套（多线程/流式/停止/重试/Markdown/公式/切预设模型/绘图产物/附件） | PASS | `chat-markdown` 32/32、`chat-model` 8/8、`presets`、`skills`、`drawing` 12/12、`ticket19` 5/5、`smoke` 对话检查；`tests/backend/chat-service-*`、`tests/renderer/chat-*` |
| 预设 5 内置 + CRUD/导入导出/置顶；技巧 10 内置+自建两类触发 | PASS | `verify-presets-ui` 23/23、`verify-skills-ui` 8/8、`preset-store`/`skill-store` 等 backend 测试 |
| 资料库多格式导入、消化、索引、检索与出处 | PASS | `verify-digest-ui` 48/48、`verify-model-digest-ui`、`verify-explicit-retrieval-ui` 8/8、`tests/backend/library-*`/`digest-*`；真实模型 OCR/ASR 质量限制见 §5 |
| 个人页（昵称头像、统计、模型、外观、数据管理、关于） | PASS | `tests/renderer/profile.test.tsx`、`profile-study-stats.test.tsx`、`profile-data-management.test.tsx`、`verify-data-management` 8/8、`smoke-keyring` |
| 计时（三模式、科目、白噪音、统计、待办、每日灵感） | PASS | `verify-white-noise` 13/13、`verify-home-console`、`verify-inspiration-ui` 11/11、`tests/renderer/timer-*`、`todo*`、`stats-page.test.tsx`、`inspiration.test.tsx` |

### §3 信息架构与视觉

| 条款 | 结论 | 证据 |
| --- | --- | --- |
| §3.1 侧栏顺序、更多三子项、工作区/线程操作、模式切换、全局/隔离数据 | PASS | `Sidebar.tsx` 结构；`tests/renderer/sidebar-visual.test.tsx`（含可访问名/真实未完成徽标）、`chat-sidebar.test.tsx`、`workspace-and-theme.test.tsx`、`home-console`/`exploration` 真机 |
| §3.1 切页不中断计时与白噪音 | PASS | `tests/renderer/timer-integration.test.tsx`、`white-noise-integration.test.tsx`、`verify-white-noise` 的切页与真实最小化检查 |
| §3.2 启动直达主页、无引导/通知 | PASS | `router.ts` 默认 `#/home`；`verify-home-console`/smoke 初始路由与无 dialog/外部请求断言 |
| §3.3 暗默认、亮暗令牌、无边框全幅、自定义标题栏、卡片体系 | PASS | `tests/renderer/design-tokens.test.ts`（无硬编码颜色、对比度 ≥4.5:1）、`title-bar.test.tsx`、`window-controls.test.ts`、各票暗/亮截图。口径：按 2026-12-22 已确认的全幅无圆角外框基线（`home.jpg`/`home-light.jpg`），不再有圆角窗口外壳 |

### §4 页面与交互

| 条款 | 结论 | 关键实现/测试/真机证据 |
| --- | --- | --- |
| §4.1 主页控制台（英雄卡、1–3 置顶预设、快速开始、待办/计时/统计/灵感四卡真实数据） | PASS | `HomePage.tsx` + `HomeTimerCard`/`HomeStatsCard`/`TodoCard`/`InspirationCard`；`verify-home-console` 10/10（真实点击置顶→工作区、快速开始复用最近预设、计时→统计联动）；`tests/backend/home-preset-entry.test.ts` 覆盖跨工作区/自动建区语义（jsdom/backend） |
| §4.2 待办（增删改、按天、跨日顺延、跨日刷新、不提醒） | PASS | `tests/shared/todo.test.ts`、`tests/renderer/todo.test.tsx`、`todo-midnight.test.tsx`、`todo-completion-history.test.tsx`、`home-console` 真机快速添加/勾选/待办页同步；顺延/历史日期为 jsdom/领域测试（见 §5） |
| §4.3 计时三模式、到点提示响铃、科目管理、白噪音、切页/最小化、记录 | PASS | `tests/backend/timer-engine.test.ts`、`timer-controller.test.tsx`、`timer-page.test.tsx`、`timer-integration.test.tsx`；`verify-home-console`（番茄钟开始/暂停/继续/结束、记录 1 秒落盘）、`verify-white-noise`（13/13，真实最小化计时推进）；倒计时自然到点与真实响铃未做新的真机听测（见 §5） |
| §4.4 学习统计（仅计时记录、7/30 天折线、日期科目占比、空态/加载/错误） | PASS | `src/shared/stats.ts` + `tests/shared/stats.test.ts`（只收 records、补零/闰年/已删科目）；`tests/renderer/stats-page.test.tsx`（7/30、日期切换、空态、加载失败重试）；`verify-home-console` 真机「结束后统计卡与 #/stats 当日累计一致」；30 天/日期切换为 jsdom（见 §5） |
| §4.5 每日灵感（3–5 条、取材、每日缓存、换一批、无模型/失败态、不后台、不通知） | PASS | `verify-inspiration-ui` 11/11（无模型零请求→配置后停留个人页不生成→主页首次生成→同日重载/重启不重复→换一批→预设/7 天计时取材→503 重试保留旧缓存）；`tests/backend/inspiration.test.ts`、`tests/renderer/inspiration.test.tsx` |
| §4.6 工作界面（Codex 布局、流式/停止/重试、Markdown+公式、绘图与产物、Composer 附件/预设/模型/技巧、右栏、线程、学习档案、探索） | PASS | `verify-chat-markdown-ui` 32/32、`verify-chat-model-ui` 8/8、`verify-drawing-ui` 12/12、`verify-presets-ui` 23/23、`verify-skills-ui` 8/8、`verify-ticket19-ui` 5/5、`verify-right-sidebar` 10/10、`verify-markdown-editor` 10/10、`verify-exploration-ui` 5/5、`smoke` 43/43；对话流式/停止/重试/线程命名/删除由 `tests/backend/chat-service-*` 与 `tests/renderer/chat-*` 覆盖 |
| §4.7 资料库（当前工作区隔离、多格式导入、源文件操作、导入即消化、INDEX.md、详情安全渲染/复制、显式检索与出处） | PASS | `verify-digest-ui` 48/48、`verify-model-digest-ui`、`verify-explicit-retrieval-ui` 8/8、`tests/backend/library-*`、`tests/renderer/library-page.test.tsx`、`tests/backend/reference-*`；源文件打开/定位用 fake shell 和 UI 测试（见 §5） |
| §4.8 个人页（本地资料、统计入口、模型设置/测试连接/默认模型、Key 安全、外观、数据管理/备份/重置、关于） | PASS | `tests/renderer/profile.test.tsx`、`profile-study-stats.test.tsx`、`profile-data-management.test.tsx`、`tests/backend/personal-settings.test.ts`、`provider-adapter.test.ts`、`verify-data-management` 8/8、`smoke-keyring` ok=true |
| §4.9 预设与技巧（字段、5 内置 + CRUD/导入导出/置顶、10 内置技巧、两类触发、预设输出约束/工具权限优先） | PASS | `verify-presets-ui` 23/23、`verify-skills-ui` 8/8、`preset-store`/`skill-store`/`skill-prompt`/`ai-sdk-skill-tools` 测试；`tests/backend/chat-presets.test.ts` 等 |
| §4.10 右侧边栏与 Markdown 编辑（折叠/调宽、实时刷新、图像/Markdown/PDF/HTML 沙箱、仅当前工作区文件、编辑保存/冲突/未保存保护） | PASS | `verify-right-sidebar` 10/10、`verify-markdown-editor` 10/10、`tests/backend/workspace-files*`、`tests/renderer/workspace-files-preview.test.tsx`、`right-sidebar-behavior.test.tsx`、`tests/backend/markdown-editor-files.test.ts` |

### §5 工程约束

| 条款 | 结论 | 证据 |
| --- | --- | --- |
| Electron + React + AI SDK 7 `ToolLoopAgent` + `AgentRuntime` 抽象 / 可注入 Mock | PASS | `package.json` 精确锁定 `ai@7.1.18`、`electron@44.10.2`、`react@19.3.1`；`src/main/main.ts` 默认 `createAiSdkAgentRuntime()`；`mock-agent-runtime.ts`、`agent-runtime.ts`、`tests/backend/ai-sdk-*` |
| 安全红线：不开放裸 bash/任意文件、受限工作区/导入文件、Key 只进 Windows 凭据管理器 | PASS | `tests/main/window-security.test.ts`、`preload-exposure.test.ts`、`tests/backend/safe-fs.test.ts`、`ipc-contract.test.ts`、`tests/backend/builtin-tools-safety.test.ts`、`smoke-keyring`（无明文 Key、凭据真实写入/读回/删除）；smoke 的 CSP/preload 暴露面/导航拦截检查 43/43 |
| 资料正文不可信、防 prompt injection、仅在显式引用时注入 | PASS | `verify-explicit-retrieval-ui` 8/8 全部直接断言；`tests/backend/chat-reference-permissions.test.ts`、`reference-trigger.test.ts` |
| 依赖精确锁定、Node 22、Vitest、本地 JSON + 工作区目录 | PASS | `package.json`（无 `^`/`~`）、`pnpm-lock.yaml`、`.nvmrc` 无（README 说明 Node 22 在 PATH）；`vitest.config.ts`；`pnpm verify` 通过；数据目录布局与 `tests/backend/*` 持久化测试 |
| ADR 记录关键决策 | PASS | `docs/adr/0001-v1-desktop-shell-and-agent-runtime.md`、`0002-pdf-local-parsing.md`、`0003-fs-store-and-shutdown-coordinator.md` |

### Ticket 22 验收项

- [x] 按 spec §1–§5 逐条核对并记录通过/未通过与证据 —— 本文件 §2；未验证项列入 §5 限制。
- [x] 关键用户路径端到端走通，结果记录在案 —— §1.2 全部脚本通过；跨票路径见 §3。
- [x] 所有单测与类型检查通过；mock 模式下自动化验收可重复执行 —— `pnpm verify` exit 0；16 个 verify 真机脚本 + smoke 全绿，可重复运行。
- [x] 无阻断级缺陷；主要空状态与错误态齐全 —— 走查发现的问题已修复（§4）；无阻断缺陷；已知非阻断项见 §5。
- [x] README 能让新会话/用户按步骤启动与测试 —— README 已按当前实现重写，含全量验收总览与演示数据隔离路径（§6）。
- [x] 验收记录产出 —— 本文件。

## 3. 跨票关键用户路径（端到端结果）

| 路径 | 执行/结果 |
| --- | --- |
| 启动 → 主页 → 待办卡/待办页 → 快速添加/勾选/返回状态保持；主页 → 置顶预设（新建/复用线程）/快速开始 → 备考工作区 | `verify-home-console` 10/10（真实点击与 IPC） |
| 主页计时卡 → 科目/番茄钟开始/暂停/继续/结束 → 计时记录 → 统计卡/`#/stats` 当日累计一致；灵感卡无模型引导 ↔ 灵感页 | `verify-home-console` 10/10 |
| 计时运行 + 白噪音播放 → 切页/最小化 → 计时继续推进、播放不中断 → 删除/重启后保留 → 空态 | `verify-white-noise` 13/13 + `verify-home-console` 计时卡 |
| 资料导入（TXT/MD/PDF 文字层/PPTX/恶意 MD/扫描件失败）→ 等待消化 → 索引 → 详情渲染/复制原文/失败态可重读 | `verify-digest-ui` 48/48 |
| 视觉能力/音频转写 mock 消化 → 扫描 PDF/图片/音视频失败可读原因/重试 → 定位与截图 | `verify-model-digest-ui`（exit 0） |
| 资料导入 → 未提及不检索/不注入 → 点名/`@` 选择器/明确查库 → 出处 → 资料库权限关闭 → 注入不执行 | `verify-explicit-retrieval-ui` 8/8 |
| 对话：模型 A 首轮 → 切模型 B 次轮保留上下文 → 重启后仍为 B → 第三轮携带历史 | `verify-chat-model-ui` 8/8 |
| 预设：默认置顶可点击 → 管理页 CRUD/置顶/导入导出 → 对话切预设保留消息 → 切数学模板/约束进入请求 → 重启持久化 | `verify-presets-ui` 23/23 |
| 技巧：管理页启停/导入导出 → 模型自动工具调用 → 手动技巧入口 → 重启持久化 | `verify-skills-ui` 8/8 |
| 附件：`+` 选图/文本 → 图片多模态请求 → 学习档案可编辑 → `@` 档案/附件引用 → `library_search` → 出处 → 未引用不进入请求 | `verify-ticket19-ui` 5/5 |
| 绘图：四类绘图渲染 → 保存为产物 → 读取预览 → 重启仍在 | `verify-drawing-ui` 12/12 |
| 右栏：外部新增/修改/重命名/删除文件 → 列表与预览实时刷新 → PDF/Markdown/HTML 沙箱 → 调宽/隔离 | `verify-right-sidebar` 10/10 |
| Markdown：新建/编辑/保存 → 渲染预览/公式 → 未保存保护 → 冲突/越界拒绝 → 重启保留 | `verify-markdown-editor` 10/10 |
| 数据管理：显示数据位置 → 打开目录 → 导出脱敏备份 → 错误可读 → 二次确认重置 → 初始态 | `verify-data-management` 8/8 |
| 探索模式：两模式隔离、不创建对话、只显示「即将上线」占位与预留接口 | `verify-exploration-ui` 5/5 + `tests/backend/mode-runtime.test.ts` |
| 凭据：创建配置 → 真实凭据管理器写入/读回 → 测试连接返回预期 network（证明读到了 Key）→ 清除/删除条目 → 全文无明文 | `smoke-keyring.mjs` ok=true |

## 4. 本次走查发现并修复的问题

1. **`verify-digest-ui` 的公式断言已过时**：ticket 03b 改用真实 KaTeX（`output:'html'`）后，`role="math"` 的 `textContent` 是排版字形，原始 LaTeX 在 `aria-label`；旧断言只看 `textContent`，导致 47/48。修复：`scripts/lib/digest-verify/selectors.mjs` 同时采集 `aria-label`，`expectations.mjs` 接受两处任一的精确公式；新增 `tests/backend/digest-verify-expectations.test.ts`。重跑 **48/48**。
2. **`verify-presets-ui` 仍断言主页置顶按钮禁用**，且对话“第 N 轮”的模拟回复序号被 ticket 11 后主页自动生成每日灵感的请求推偏，造成 10 项级联失败。修复：`stages/home.mjs`/`persistence.mjs` 把 6 处断言改为可点击并同步描述/证据字段；`mock-openai-server.mjs` 新增可选 `roundIndex`（默认行为不变，chat-model 保持原契约），preset 验收按本轮用户消息数编号，`context.mjs` 的 `chatRequests(ctx)` 只统计带「当前预设：」的聊天请求。重跑 **exit 0，23/23，9 张截图**；`verify-chat-model-ui` 8/8 仍通过。
3. **完整 `smoke.mjs` 对话检查在真实运行时下缺默认模型**（旧流程预期 Mock 运行时，真实主进程为 AI SDK 7）。修复：对话阶段临时启动本机 `127.0.0.1` mock OpenAI 服务、创建默认模型、跑真实 AI SDK 流式对话，结束后删除临时模型并关闭服务；断言改为 mock 模型的真实输出。`smoke --skip-build` 重跑 **43/43，exit 0**。
4. **`smoke-keyring.mjs` 在本环境启动即超时**：当前会话环境带 `ELECTRON_RUN_AS_NODE=1`，脚本直接继承 `process.env`，使 Electron 被当成普通 Node 运行、主进程立刻崩溃；此外 API 键集合只预期 `+ onAppCloseRequest`，落后于现在的 `onChatStream`/`onWorkspaceFilesChanged`。修复：改用共享 `buildElectronEnv(process.env, {dataDir})`（自动剔除 `ELECTRON_RUN_AS_NODE` 等），补齐三个事件订阅方法。重跑 **ok=true，exit 0**（真实 Windows 凭据管理器）。
5. **合法的无工作区引导误显示「占位页面」徽标**（`ComingSoonPanel` 默认 badge）。修复：去掉默认占位徽标（无 badge 不渲染），资料库/备考无工作区调用处传入中性「工作区」标签；回归见 `tests/renderer/library-page.test.tsx` 与 `app-error-boundary.test.tsx`。
6. **整窗渲染错误无兜底、产物预览可致白屏**：新增 `AppErrorBoundary` 包住 `App`（可读错误页 +「重新载入」）；给 `ArtifactPanel` 预览加局部 `MarkdownErrorBoundary`（只降级预览），不因单个产物渲染异常卸载整棵树。整窗兜底由 `tests/renderer/app-error-boundary.test.tsx` 覆盖；局部 boundary 的回退能力由既有 `tests/renderer/safe-markdown-boundary.test.tsx` 覆盖，`ArtifactPanel` 注入渲染抛错的直接用例列为非阻断 backlog。
7. **数据位置读取失败仍显示“正在读取存储位置…”**：`DataManagementCard` 增加失败分支显示「暂无法读取」，重试后恢复。`profile-data-management.test.tsx` 新增拒绝/重试用例。
8. **白噪音列表加载失败同时显示“还没有导入白噪音”空态**：`WhiteNoisePanel` 仅在无 load error 时显示空态；`white-noise-ui.test.tsx` 更新断言。
9. **README 严重过时**：已按当前实现重写顶部状态、主页/技巧/右栏/运行时等过时段落，补全 16 个 verify 脚本与全量验收总览、文件/证据索引、演示数据隔离路径与已知限制。详见 README 的「测试与验收基础」。

已记录但不阻断验收的次要观察（未在本票扩大范围修改，纳入后续 backlog）：

- 部分局部加载态与空态同时出现（如侧栏线程/预设列表）；“引用资料”弹窗的焦点陷阱/Escape 与分段读取失败重试不完整；无模型引导只按配置数为 0 判定（有配置但 Key 失效时由后端给可读错误）。
- 独立评审 P2：`smoke.mjs` 的临时模型删除与 mock 关闭结果未显式断言（失败时会被吞；本次实跑干净）；`AppErrorBoundary` 兜底页没有自定义标题栏窗口控制（无边框窗口只能 Alt+F4 或重新载入）；`ArtifactPanel` 局部 boundary 缺直接抛错用例；`verify-presets-ui` 的主页截图中的灵感卡会出现通用 mock 返回非预期响应导致的红色提示（是脚本夹具噪音，不是产品缺陷；灵感专门验收 `verify-inspiration-ui` 11/11 通过）；`verify-skills-ui` 运行期间也会向通用 mock 发出额外灵感请求，但其三张截图不含主页、未留下主页红提示截图。

## 5. 已知限制与未验证项

- **真实厂商模型/真实 Key**：本票所有模型路径均为本机 127.0.0.1 mock（chat-markdown/chat-model/presets/skills/drawing/ticket19/explicit-retrieval/inspiration/model-digest 等）或 `smoke-keyring` 的死端口（仅证明凭据读取）。未验证真实厂商的视频/扫描 OCR/转写质量、限流/兼容性差异；应用侧的请求结构、失败态、重试、权限与防注入已由 mock 真机和单测覆盖。
- **可听性**：白噪音与响铃经真实 Web Audio 节点/状态/计时验证，但未做人工听测（`verify-white-noise` 证据自述 `audibleListening:false`）。`verify-home-console` 的计时器用真实 Electron 记录 1 秒并验证统计联动；倒计时自然到点/番茄钟自动轮转与真实响铃的纯 UI 行为由 jsdom + 假时钟 + 注入 chime 覆盖，未另做新的真机到点听测。
- **操作系统级交互**：OS 文件拖入/系统剪贴板截图、原生导出/备份保存对话框的成功/取消路径、系统默认应用打开/资源管理器定位主要用 jsdom 合成事件、环境变量旁路或 fake shell 测试；真机脚本覆盖了应用自身的 click/enter/file-input 与本地 Blob 预览。
- **跨日/规模**：待办顺延、统计 7/30/日期切换、空态与错误态由 jsdom/领域测试覆盖（`verify-home-console` 只真机验默认 7 天单点）；跨午夜自动刷新、超长 Markdown/长会话性能未做真机压测；灵感/统计在页面一直打开跨午夜时不会自动刷新（需再次进入主页/灵感页，符合“不后台主动生成”）。
- **置顶预设数量**：实现与既有 ticket 04 口径为 1–3 个（至少 1 个）；spec 的“最多选定 3 个”按该口径验收。
- **视觉基线**：按 2026-12-22 已确认的全幅、无外层圆角外壳基线（`docs/ui/home.jpg`/`home-light.jpg`）验收；与 spec §3.3 更早的“圆角无边框窗口”字面有差异，这是已确认的返工口径。
- **`pnpm verify` 不含 Electron**：它只执行 typecheck + Vitest + build；真机见第 1.2 节独立脚本。
- **证据刷新**：`docs/ui/` 的 evidence 与截图已随本票最终构建刷新（`generatedAt` 2026-12-25）；旧 ticket 文档中的历史数字保留为当时记录，不作为当前失败证据。

## 6. 演示数据与运行说明

README 的「环境要求」「安装依赖」「常用脚本」「测试与验收基础」给出 Node 22.24.0 前置、`pnpm install`、`pnpm verify`、`pnpm start`/`pnpm dev`/`pnpm smoke` 与 16 个 verify 的命令与注意事项；并新增“演示数据与演示路径（隔离数据目录）”：用 `STUDY_WORKBENCH_DATA_DIR` 指向临时目录启动 `pnpm start`，借助内置的 5 个预设、10 个技巧与 `tests/fixtures/digest/` 下的样例资料（`sample-notes.md`、`sample-text.pdf`、`sample-slides.pptx` 等）在界面内创建演示待办/科目计时/导入消化/对话，不写入正式用户数据，也不内置假待办/假计时。

## 7. 复跑与证据索引

- 本文件 §1.3 的命令即最终构建上实际执行的命令；执行时 Node v22.24.0 位于 PATH 首位（本机 `D:\devtools\node-v22.24.0-win-x64`），在仓库根目录运行。
- 最新真机证据：`docs/ui/*-evidence.json`（`ok:true`、`checks` 全部通过）与 `docs/ui/screenshots/`；`verify-digest-ui` 的检查数来自 stdout（48/48）；`verify-model-digest-ui` stdout（exit 0）。
- 历史票的实现与验收细节：`docs/evidence/ticket-10`, `11`, `13`, `14`, `15`, `16`, `18`, `19`, `21` 与 `.scratch/v1-foundation/issues/*.md` 的 Comments。
- 复跑只读注意：多数 verify 脚本会写回 `docs/ui/` 的证据/截图；如需零改动复跑，请复制工作树或提交后另起临时副本（README 已注明）。
