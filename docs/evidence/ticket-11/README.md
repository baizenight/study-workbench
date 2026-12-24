# Ticket 11：主页（控制台）验证记录

本文档记录 ticket 11 的实现范围、共享契约增量、自动化测试、真机 Electron 验证、截图证据与两轴 self-review。**未实际运行的验证不会标记为通过。**

## 1. 能力与接入点

- **主页入口（`src/renderer/pages/HomePage.tsx`）**：顶部大卡片保留冻结视觉基线（问候语「你好，今天想学什么？」、日期 + 当前模式 eyebrow、静态副标题、3 个置顶预设按钮、右侧「快速开始」），`eyebrow` / 副标题不再使用 `home-preview-data` 的日期与「期末冲刺」假数据；置顶按钮与快速开始调用新增的 `enterHomePreset` 动作后进入 `#/workspace` 并刷新对话快照。预设加载/错误有可读反馈与重试，入口请求中防止重复点击。`home-preview-data.ts` 已删除。
- **四张真实数据卡片**：
  - **待办卡**：复用既有真实 `TodoCard`（快速添加、勾选完成、标题链接进待办页、与待办页共享 `TodoProvider`）。
  - **计时器卡（`src/renderer/components/home/HomeTimerCard.tsx`）**：读取全局 `useTimerController()`，显示真实状态胶囊（`describeTimerStatus`）、模式与时间、番茄钟轮次/阶段、真实进度环（`TimerRing` 传入 `computeRingProgress`）、科目选择（`select[aria-label="选择计时科目"]`，运行/暂停时锁定）、正计时/倒计时/番茄钟切换、开始/暂停/继续与结束按钮；未选科目时禁用开始并提示（无科目时引导去计时页添加），操作错误展示 `role="alert"`；标题与「计时页」链接进计时页。
  - **统计卡（`src/renderer/components/home/HomeStatsCard.tsx`）**：基于 `useTimerController().records` 与 `shared/stats`（`buildStudyOverview` / `buildDailyStudySeries`）展示今日累计有效时长、学习天数、记录条数与最近 7 天真实趋势小图；`TrendChart` 改为接收 `points` props，按最大值归一化并带可访问标签 `最近 7 天每日学习时长趋势`；标题与「学习统计」链接进统计页。
  - **灵感卡**：复用既有真实 `InspirationCard`，标题改为可点击进入每日灵感页；保持既有 `InspirationProvider` 缓存/引导/换一批行为不变。
- **进入预设领域服务（`src/main/backend/home-preset-entry.ts`、`home-preset-ipc.ts`）**：
  - 请求 `EnterHomePresetRequest`：`{ presetId?: string | null }`；`undefined` / `null` 表示「快速开始」，字符串按 `requirePresetSelectionId` 校验（空串/非法 ID 报「预设选择无效」），不存在或已删除预设报「预设不存在」且在任何写入前失败。
  - 所有操作经 `SerialQueue` 串行化；通过注入端口（`store` / `presets` / `chat`）可单测。
  - 显式预设：扫描全部**备考**工作区（探索工作区完全不参与），按线程 `updatedAt`（毫秒 + 字符串降序）找最近使用该预设的线程；找到则切到备考模式、选中对应工作区并 `selectThread`；找不到则在最近使用的备考工作区（当前选中的备考工作区，否则按 `updatedAt` 最新）新建该预设线程；没有备考工作区时自动 `createWorkspace({ mode:'exam', name:'默认工作区' })` 再新建。
  - 快速开始：从全部备考线程按最近更新时间推导「最近一次使用的预设」（缺省 `presetId` 视为默认预设 `builtin-general`），跳过已删除/不存在的预设；全部失效时显式降级到默认预设，并在结果 `quickStart: { kind: 'recent' | 'default', skippedPresetIds }` 中可观察；连默认预设也不存在时拒绝且不写入。随后按与显式预设相同的规则跳转最近对话或新建对话。
  - 新建线程使用 `ChatService.createThreadWithPreset(input, presetId)`（新增方法，创建时原子写入 `presetId` 并设为 active，默认标题「新对话」，复用既有标题校验；不改变既有 `createThread` / `selectPreset` 契约与语义）。
- **共享契约（只增不改）**：
  - `src/shared/contract.ts`：`IPC_CHANNELS` 末尾新增 `enterHomePreset: 'workbench:enter-home-preset'`；新增 `EnterHomePresetRequest`、`EnterHomePresetQuickStart`、`EnterHomePresetResult`；`WorkbenchApi` 新增 `enterHomePreset(input)`。既有 86 个通道/方法签名未改动。
  - `src/preload/api.ts`：新增 `enterHomePreset` 转发方法。
  - `src/main/main.ts`、`home-preset-ipc.ts`：注册新通道，沿用 `isTrustedSender` 守卫（守卫先于输入校验），输入校验在领域服务内完成；`src/main/main.ts` 构造 `HomePresetEntryService` 并接线。
  - `tests/backend/ipc-contract.test.ts`、`tests/main/preload-exposure.test.ts`（动态派生）、`tests/helpers/workbench-harness.ts`、`scripts/smoke.mjs`：同步通道注册、真机 API 键与不受信任来源拒绝覆盖；`scripts/smoke.mjs` 补充缺失的 `onWorkspaceFilesChanged` 精确键。
- **应用接线**：`src/renderer/actions.ts` 新增 `enterHomePreset` 动作；`src/renderer/App.tsx` 将 `HomePage` 接入当前 `snapshot` 与 `actions`，动作调用后写回新快照，主页同时触发 `useChat().actions.reload()` 保证同工作区 active 线程与预设选择立即同步。

## 2. 自动化验证（真实执行结果）

环境：Windows PowerShell，Node v22.24.0，pnpm 11.22.0（`$env:Path = 'D:\devtools\node-v22.24.0-win-x64;' + $env:Path`）。

| 命令 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过 |
| `pnpm test` | 151 个测试文件、1566 个测试全部通过 |
| `pnpm verify` | 通过（typecheck + test + build；退出码 0，`dist-electron` 与 `dist/renderer` 正常生成） |
| `node scripts/verify-home-console.mjs --out-dir docs/ui/screenshots` | 通过（10/10 检查，退出码 0，耗时 8.5s / `durationMs: 8502`，视口 1512×982 @1x） |
| `node scripts/smoke.mjs --skip-build --screenshots-only --out <temp>` | 通过（25/25 检查，退出码 0；验证 `window.workbench` 89 个 API 键 = 86 IPC 通道 + 3 事件监听器） |

新增/更新测试：

- `tests/backend/home-preset-entry.test.ts`（领域单测 + 真实存储 harness 集成）：跨工作区选最近同预设线程、无匹配时在最近使用备考工作区新建、无备考工作区自动建「默认工作区」、探索模式工作区/线程不参与、快速开始取最近使用预设并跳到最近线程、最近线程预设已删除时跳过并回退次新有效预设、全部失效时显式降级默认预设并记录 `skippedPresetIds`、空线程列表、连默认预设也不存在时无写入拒绝、空/非法/不存在预设 ID 与非对象请求拒绝且无副作用、默认标题「新对话」与空标题拒绝、重复进入复用同一线程、跨重启持久化。
- `tests/renderer/home-console.test.tsx`：启动默认主页与真实入口、点击 3 个置顶预设进入对应工作区/新建或复用线程/选中预设、快速开始沿用最近使用的预设、跨工作区选最近同预设线程并忽略探索模式、进入预设失败时留在主页显示可读错误并恢复按钮可重试。
- `tests/renderer/home-cards.test.tsx`：待办卡快速添加/勾选与待办页一致并往返保持；统计卡真实今日时长/学习天数/趋势与统计页同源并可导航；灵感卡真实生成/缓存与每日灵感页一致、标题可导航且不重复调用模型。
- `tests/renderer/home-timer.test.tsx`：未选科目禁止开始并提示、选科目、切换番茄钟/倒计时/正计时、开始/暂停/继续/结束、与计时页表盘/状态/科目/模式一致、往返状态保持、结束后统计卡实时更新并落盘记录。
- 更新 `tests/renderer/home-skeleton.test.tsx`、`tests/renderer/home-pinned-presets.test.tsx`：改为真实数据与可用置顶预设断言，断言页面不再出现 `home-preview-data` 的假值，并保留置顶修改/重启持久化覆盖。
- `tests/backend/ipc-contract.test.ts`、`tests/main/preload-exposure.test.ts`：新通道注册顺序、preload 一一对应、不受信任来源在进入存储层前被拒绝、非法输入错误信息。
- `tests/smoke/home-console-verify-cleanup.test.ts`（返工新增）：真实验证收尾检查递归删除隔离临时目录并以 `access` 确认 ENOENT 后才标记 `tempRemoved`；`--keep-data` 保留目录且不误报；清理前目录不存在时清理检查失败、`evidence.ok` 为 `false` 且 `diagnostics.errors` 记录原因；失败兜底路径同样真实清理并写入 `evidence.cleanup`。

## 3. 真机 Electron 验证（1512×982）

脚本：`scripts/verify-home-console.mjs`（薄 CLI 入口，阶段拆分在 `scripts/lib/home-console-verify/`；复用 `scripts/lib/electron-harness.mjs`、`scripts/lib/digest-verify/runtime.mjs`、`scripts/lib/preset-verify/ui.mjs`；隔离数据目录与 Chromium profile，不访问外网、不使用真实 API Key）。构建证据：`docs/ui/home-console-evidence.json`。

运行命令：

```powershell
$env:Path = 'D:\devtools\node-v22.24.0-win-x64;' + $env:Path
npm run build
node scripts/verify-home-console.mjs --out-dir docs/ui/screenshots
```

本次真实执行结果：**10/10 项通过，`ok: true`，退出码 0，耗时 8.5 秒（`durationMs: 8502`），视口 1512×982 @1x，外部网络请求 0 条，无页面异常/控制台错误/日志错误/弹窗**（证据生成时间 `2026-12-24T06:57:38.577Z`）：

1. 校验 `dist/` 与 `dist-electron/` 构建产物存在且可加载。
2. 启动隔离真实 Electron 窗口，默认路由 `#/home` 并渲染主页。
3. 主页真实空态：h1 主页、问候语「你好，今天想学什么？」、eyebrow「12月24日 · 备考模式」、置顶「数学/语言/计算机」全部可用、快速开始可用、四卡标题齐全；无 `18:42` / `2h 45m` / `期末冲刺` / `期末备考中` / `雨声` / 预览假科目「微积分」；待办空态、计时 00:00/准备开始/开始禁用/添加科目提示、统计 0 秒与真实趋势标签、灵感无模型配置引导。
4. 待办卡：快速添加「背单词」→ 勾选完成 → 点击标题进待办页核对已完成 → 在待办页新增「复习英语」→ 返回主页，卡内状态为「背单词已完成 / 复习英语未完成」，进度 `1/2 完成`。
5. 预设入口：点「数学」→ 进入「默认工作区」，`activeMode=exam`，新建 1 条 `presetId=builtin-math` 的线程并选中；返回主页再次点「数学」复用同一线程（仍 1 条）；返回主页点「语言」→ 新建第 2 条 `builtin-language` 线程；返回主页点「快速开始」→ 选中最近使用的语言预设并复用到同一条语言线程。
6. 计时器卡：在计时页新增科目「微积分」并自动选中；回主页科目下拉可用、开始可用；切番茄钟显示 `25:00`；开始后状态「番茄钟 · 专注中」，运行到 `24:59` 后暂停显示「已暂停」；通过标题进计时页核对表盘 `24:59`、状态「已暂停」、科目「微积分」、模式「番茄钟」；计时页继续 → 返回主页仍在运行 → 主页结束；落盘记录 `subjectName=微积分, mode=pomodoro, effectiveSeconds=1`，主页统计卡实时显示 `1 秒`；点击统计卡标题进学习统计页，「当日累计」为 `1 秒`，趋势点 `2026-12-24` 的 `data-seconds=1`。
7. 灵感卡：无模型时显示「尚未配置默认模型…」引导且无假条目；点击标题进每日灵感页仍显示配置引导；返回主页待办完成状态与统计时长保持，灵感卡仍为真实引导。
8. 暗/亮主题切换按钮真实点击：`data-theme`、快照 `settings.theme` 与 body 背景色均匹配，截取暗/亮主页截图。
9. 优雅关闭 Electron（`window.close()` 退出码 0），真实递归删除隔离临时目录（删除前校验目录存在，删除后用 `access` 确认 ENOENT 才记录 `tempRemoved: true`），并已清理本机 `%TEMP%` 中 3 个旧残留目录（`...-PQSqTm`、`...-LFdBOo`、`...-cVj1Cd`）；本次重跑后确认 `%TEMP%` 无新增 `study-workbench-11-home-console-*` 残留。
10. 无外部网络请求、无页面异常/控制台错误/日志错误/弹窗，`diagnostics.errors` 为空。

截图证据（`docs/ui/screenshots/`，1512×982，PNG IHDR 校验与 SHA-256 见证据 JSON）：

- `docs/ui/screenshots/home-console-dark-1512x982.png`（暗色主页，真实待办/计时/统计/灵感状态；472,122 字节，SHA-256 `b85390c6d4916efd8a62d72a45f95973e2025d9fc70718744755e6d249c07598`）
- `docs/ui/screenshots/home-console-light-1512x982.png`（亮色主页，同上；484,504 字节，SHA-256 `df72e5b4d1d286d1897e331ead57dcdf3abec471e4c13d37d8fb4237d10779d7`）

补充冒烟：`node scripts/smoke.mjs --skip-build --screenshots-only --out <temp>` 25/25 通过（API 键精确匹配含新通道）。完整 `node scripts/smoke.mjs --skip-build --out <temp>` 为 41/42：唯一失败项是既有对话线程检查因冒烟环境未配置默认模型报「尚未配置默认模型…」，属于与 ticket 11 无关的既有冒烟脚本/模型配置前置问题；主页相关检查（路由、主题、工作区 CRUD、截图、亮色重启无闪回、API 键）均通过。

## 4. 两轴 self-review（Spec + Standards）

### Spec 轴（子代理独立审查，结论：PASS）

逐条验收项均有实现与可复核证据：

| 验收项 | 状态 | 证据 |
| --- | --- | --- |
| 启动进入主页；问候语、3 个置顶预设、快速开始 | 已实现 | `src/renderer/pages/HomePage.tsx`、`tests/renderer/home-skeleton.test.tsx`、`home-pinned-presets.test.tsx`、`docs/ui/home-console-evidence.json`（`home.initial`） |
| 预设按钮进入正确备考工作区/对话（跨工作区最近对话、新建、自动建默认工作区）并选中预设 | 已实现 | `src/main/backend/home-preset-entry.ts`、`tests/backend/home-preset-entry.test.ts`、`tests/renderer/home-console.test.tsx`、真机证据 `presets.math/language` |
| 快速开始使用最近一次使用的预设并走同规则 | 已实现 | `home-preset-entry.ts` 的 `quickStart` 规则与显式降级、后端单测、`home-console.test.tsx`、真机证据 `presets.quickStart` |
| 待办卡快速添加/勾选、与待办页一致、标题进入待办页 | 已实现 | 复用真实 `TodoCard` + `TodoProvider`、`tests/renderer/home-cards.test.tsx`、真机证据 `todo` |
| 计时器卡未选科目禁止并提示、选科目/切模式/开始暂停继续结束、与计时页一致、标题进入计时页 | 已实现 | `src/renderer/components/home/HomeTimerCard.tsx`、`tests/renderer/home-timer.test.tsx`、真机证据 `timer` |
| 统计卡与灵感卡展示与页面一致真实数据并可导航 | 已实现 | `HomeStatsCard.tsx`（`shared/stats` + `TimerContext.records`）、`InspirationCard.tsx`（共享 Provider）、`home-cards.test.tsx`、真机证据 `stats/inspiration` |
| 页面往返状态不丢失 | 已实现 | 待办/计时/灵感/统计往返测试与真机证据 |

- Testing Decisions：后端/领域单测覆盖跨工作区最近对话、新建、默认工作区自动创建、模式隔离、已删除/不存在预设、快速开始最近预设与显式降级、空 ID/空列表/空标题边界；renderer 集成测试覆盖启动默认主页、按钮/快速开始跳转与选中、四卡真实数据一致、计时未选科目禁用与提示、往返状态保持、非预览数据断言；契约只增不改且 `isTrustedSender` + 输入校验有测试；`pnpm verify` 与真机 Electron 证据齐备。
- Out of Scope：未改票文件；未改其它页面业务规则/schema、AgentRuntime/流式核心；未实现附件/@引用（19）或端到端打磨（22）；共享契约最小增量且未改既有签名；无票外重构（`scripts/smoke.mjs` 仅补既有事件监听键漂移与检查文案）。
- Spec 轴 P3 观察（非阻塞）：① 快速开始“最近使用”按线程 `updatedAt` 推导，与灵感取材语义一致；若未来要求“最后一次点击进入的预设”需独立使用日志；② `HomeStatsCard` 已补充加载/失败态（原先只读 `records` 直接显示 0 秒的问题已修复）；③ 主页入口失败路径已补充 renderer 错误注入测试（`home-console.test.tsx`），置顶预设为空/载入失败的渲染层错误注入仍未单独覆盖（沿用 PresetProvider 错误展示与重试逻辑）。
- 自查中另修复的两处真机/视觉问题：`TrendChart` 平滑曲线控制点未限制 Y 范围导致高波动数据时曲线越出基线下方（已 clamp 到 `TOP_Y..BASELINE_Y`）；真实置顶预设描述较长时英雄卡「快速开始」被挤到第二行，已在默认布局改为不换行并保留 ≤1000px 窄屏换行策略，恢复基线“一行 3 预设 + 右侧快速开始”。

### Standards 轴（子代理独立审查 + 主会话修复，结论：修复后通过）

Standards 子代理初审判定为 NEEDS REWORK（1 项 P1 + 8 项 P2 建议 + 若干 P3 nits），均已逐项处理或记录为非阻塞：

- **P1 已修复（阻塞项）**：`scripts/lib/home-console-verify/stages/inspiration.mjs` 原先硬编码 `pageHasGuidance: true`、`cardGuidance` 文案与 `cachedFileCreated: false`。现改为从真实 DOM 捕获 `cardGuidance`、由页面文本计算 `pageHasGuidance`、通过 `fs.access(dataRoot/inspiration.json)` 实际校验未生成缓存并断言；已重跑真机脚本重新生成 `docs/ui/home-console-evidence.json`（inspiration 证据为实测值）。
- **P2 已修复（高价值项）**：
  - `home-preset-entry.ts` 删除不可达的 `selectedWorkspaceForMode` 回退分支，直接读取 `selectedWorkspaceByMode.exam` 并在无效时按 `updatedAt` 选最新备考工作区，使「最近使用的备考工作区」语义与函数名一致；移除 `readExamThreads` 未使用的 `store` 参数。
  - 番茄钟轮次文案抽为 `TimerDial.tsx` 导出的 `describePomodoroRound`，由 `TimerDial` 与 `HomeTimerCard` 共用，消除重复实现及阶段回退分歧。
  - 抽出 `src/renderer/components/RouteLink.tsx`，统一主页计时/统计/灵感卡标题与页内链接的 `preventDefault + navigate` 行为，消除重复路由处理。
  - `HomeStatsCard` 用 `useMemo` 缓存 overview/points，`TrendChart` 改为 `memo` + `useMemo` 路径计算，避免计时 tick 期间重复计算统计与 SVG 路径。
  - 验证脚本已从 944 行单文件拆分为薄 CLI `scripts/verify-home-console.mjs`（122 行）+ `scripts/lib/home-console-verify/`（最大阶段模块 212 行，平均 <80 行），消除 >500 行混合职责模块。
  - `HomeStatsCard` 补充加载/失败态与重试；`TimerRing` 使用 `useId` 生成唯一定义 id 并兜底 `NaN` 进度；`HomeTimerCard` 未就绪时不再显示误导性缺科目提示；新增主页入口失败 renderer 测试与空标题断言。
- **记录为非阻塞（未在本票继续扩大改动）**：
  - `home-preset-entry.ts` 与既有 `inspiration-source.ts` 在「最近使用备考预设」取数语义上仍有各自实现（数据来源分别为 ChatSnapshot/文件扫描）；后续可统一为轻量线程索引，避免读取完整消息体。已记录为 backlog。
  - `HomePage` 进入预设后仍通过 `chat.actions.reload()` 重新拉取对话快照，而非直接采纳 `enterHomePreset` 返回的 `chat` 快照；功能与测试均正确，多一次 IPC 往返，后续可加 ChatProvider 同步方法。
  - renderer 主页测试间的 harness/`goHome`/假时钟辅助函数存在重复、`home-timer.test.tsx` 场景较长、`tests/backend/home-preset-entry.test.ts` 恰为 500 行；后续可抽 `tests/helpers/` 并拆分测试文件；`tests/backend/ipc-contract.test.ts` 的 home 预设接线重复在 3 处夹具中。
  - 真机脚本通用 monitor/URL 辅助复用 `chat-markdown-verify/helpers.mjs` 的既有位置；主页统计卡错误样式复用 timer 组件样式类（全站 CSS 已加载）。
- **通过项**：共享契约只增不改、信任守卫先于校验、输入校验无副作用；新增模块边界清晰、尺寸合理（`home-preset-entry` 243 行、`HomePage` 149 行、卡片 79-224 行、验证脚本各模块 <220 行）；真实数据接线彻底且 `home-preview-data.ts` 已删除；新样式仅消费设计令牌；测试以真实 harness/行为断言为主。

### 返工修复记录（Spec P1-1：验证脚本清理假通过）

- **根因**：`context.mjs` 的 `startSession` 创建 `ctx.tempRoot` 后把 `ctx.state.tempRoot` 置 `null`，导致 `cleanupRuntime` 从不删除；`finalize.mjs` 仅写 `.cleanup-marker` 并无条件写 `tempRemoved: true`；`pipeline.mjs` 仅当 `evidence.cleanup` 缺失才执行兜底，成功路径永不兜底。
- **修复**：新增 `scripts/lib/home-console-verify/cleanup.mjs` 统一成功/失败清理；`startSession` 把 `ctx.state.tempRoot = ctx.tempRoot`；清理前用 `stat` 断言目录存在，调用 `cleanupRuntime` 实际递归删除，清理后用 `access` 断言不存在/ENOENT 才允许 `tempRemoved: true`；删除 `.cleanup-marker` 与硬编码 `tempRemoved` 逻辑。清理失败（含目录缺失、仍存在、清理错误）会进入 `errors`，收尾检查抛出失败、`evidence.ok=false`、`cleanup.tempRemoved=false`，错误写入 `diagnostics.errors`；`fallbackCleanup` 走同一实现并在失败路径写入 `evidence.cleanup`。`--keep-data` 保留目录且 `tempRemoved: false`。
- **自检先行**：先写 `tests/smoke/home-console-verify-cleanup.test.ts` 4 项并用旧实现确认全部失败（红），修复后 4 项通过（绿），阻断“只靠总检查恒真”；完整 `pnpm verify` 151 文件 / 1566 测试全绿。
- **真机复验**：重跑 `node scripts/verify-home-console.mjs --out-dir docs/ui/screenshots` 通过（10/10，`ok:true`，`durationMs:8502`，`cleanup:{keptData:false,tempRemoved:true,errors:[]}`，`diagnostics.errors:[]`）；截图字节/哈希未变化（dark 472122 / light 484504，沿用原 SHA-256）。
- **复核结论**：Spec 轴 P1-1 已修复，无产品功能/7 项验收行为改动，无票外 P2 改动；Standards 轴保持通过（清理逻辑纯模块复用、无硬编码证据、无自证式检查）。

## 5. 遗留非阻塞项

- 完整 `scripts/smoke.mjs` 的既有对话线程检查缺少默认模型配置，失败与本票无关；本票仅同步其 API 键预期并验证 `--screenshots-only` 25/25 通过。
- `scripts/lib/preset-verify/stages/home.mjs`（ticket 04 专用真机脚本，不在 `pnpm verify` 内）仍按占位版主页断言置顶按钮禁用；按“不改其它票资产/不顺手改票外脚本”约束未修改，建议后续统一维护。
- 真机验证未配置模型，灵感卡只验证了无模型配置引导与页面一致性；真实模型生成/换一批由既有 ticket 10 真机验证与自动化测试覆盖。
- 预设「最近使用」按备考线程最近更新时间推断（与灵感取材既有语义一致），没有额外独立使用日志；仅浏览预设管理页不算使用。
