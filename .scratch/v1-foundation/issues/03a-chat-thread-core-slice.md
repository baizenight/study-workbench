# 03a: 对话线程与 AgentRuntime 最小闭环

**What to build:** 备考工作区的对话内核最小端到端垂直切片：每个工作区可新建、切换、重命名、删除多个对话线程，线程与消息历史持久化到该工作区的 `threads/threads.json` 并跨重启保留，严格按工作区/模式隔离。定义统一的 `AgentRuntime` 接口与可注入的确定性 Mock 运行时（支持流式增量、取消/停止、重试、可模拟网络/鉴权/模型不存在错误），主进程通过该接口生成回复；渲染层把当前备考工作区的占位页替换为最小可用对话界面（消息列表、文本输入、发送、流式展示、停止、重试、可读错误），并把侧边栏现有的对话线程占位接到真实线程列表（新建/切换；重命名/删除可在本票或 03b 补全界面入口）。

**Blocked by:** 01：应用骨架与工作区；02：个人设置与模型配置（BYOK）

**Status:** ready-to-merge

## Testing Decisions

- 后端线程仓库：纯 Node 单元测试覆盖 CRUD、按工作区/模式隔离、重启重载、损坏/非法 `threads.json` 的安全恢复（备份/不静默覆盖）、写入失败不污染内存。
- `AgentRuntime` 与 Mock 运行时：单元测试覆盖流式增量顺序、取消中止、重试产生新回答、确定性错误（网络/鉴权/模型不存在）；渲染层/后端都只依赖接口。
- IPC 契约：按现有动态派生方式校验新增通道、preload 方法、发送方校验与参数校验，不写死通道总数；新增流式事件使用固定事件通道（不暴露任意通道名）。
- 渲染层：使用可注入 mock 运行时的测试 harness，覆盖线程新建/切换/重命名/删除、发送后流式出现文本、停止后不再追加、重试得到新回答、错误文案可读且可重试；无需 API Key。
- 全部通过 `pnpm verify`（typecheck + test + build），并确认设计令牌测试仍通过（新样式不硬编码颜色）。

## Out of Scope

- Markdown/数学公式渲染、Codex 完整布局与右栏折叠壳、Composer 的附件/预设/模型选择占位（归 03b）。
- AI SDK 7 `ToolLoopAgent` 真实适配器、真实模型流式对话、模型切换、真实鉴权/模型错误映射、系统提示词预设/技巧扩展点（归 03c；本票只冻结接口与 Mock）。
- 预设/技巧 CRUD（04/05）、附件与 @ 引用（19）、绘图/工具调用（15/16）、右侧文件查看（17）、学习档案（19）、探索模式可用对话（20）。

## 验收标准

- [x] 备考工作区可新建、切换、重命名、删除对话线程；操作持久化到该工作区 `threads/threads.json`，重启/重载后线程与消息历史仍在
- [x] 对话线程与消息按工作区隔离，切换工作区或模式互不可见；探索模式仍保持现有「探索模式 · 即将上线」占位
- [x] 底部输入框发送消息后得到流式输出（文本逐步出现）；可中途停止；停止后可重试并得到新的回答
- [x] 使用 Mock 运行时、无需 API Key 即可自动化验证发送、流式、停止、重试与错误可读提示
- [x] 所有模型调用只经 `AgentRuntime` 接口；Mock 可通过依赖注入替换，渲染层与线程仓库不直接依赖具体提供者
- [x] 发送/停止/重试通过固定 IPC 通道与固定主进程→渲染层事件通道传输，具备发送方与参数校验；不新增任意通道订阅
- [x] 模型错误（至少网络、鉴权、模型不存在三类）以可读中文错误呈现，并可重试
- [x] 新界面只消费现有设计令牌、无硬编码颜色；不破坏 01/02/06/07/12 既有功能与测试
- [x] `pnpm verify` 通过；测试覆盖后端线程持久化、Mock 运行时、IPC 契约与渲染层对话流程

## Comments

- 2026-12-22 PM 审核（基于 `ticket/03a-chat-thread-core-slice` @ `4fedd19`，两轴并行子审查 + PM 复跑，按 `docs/agents/review-standards.md`）：**需返工（两轴均阻塞）**。做得好的方面：范围控制干净，未越界实现 03b（Markdown/公式/完整布局/右栏壳/Composer 选择占位）与 03c（AI SDK 适配器/真实模型/系统提示词）；`AgentRuntime` 接口 + 可注入 Mock、固定 IPC 8 通道 + 固定 `CHAT_STREAM_EVENT`、发送方/参数校验、动态派生契约测试、设计令牌、探索占位、ThreadRepository 复用现有 `fs-utils`、渲染层最小流程与错误重试均已落地；术语合规。阻塞项：
  - **P1-1 遗留 `streaming` 消息重启后线程永久卡死**：发送前先把助手消息以 `status: 'streaming'` 落盘（`chat-service.ts:286-297`），`normalizeLoadedState`（`:65-75`）加载时不结算遗留 streaming；终态写盘失败或崩溃后磁盘仍 streaming，重启后 `ChatPanel.tsx:80,185-186` 因 `isStreaming` 永久禁用输入/发送，`stopMessage`（`chat-service.ts:371-383`）无活动 run 直接返回，UI 又不给 streaming 消息显示重试（`ChatPanel.tsx:29`），只能删线程。要求加载时把遗留 `streaming` 规范化为可重试的 `stopped`/可读错误终态并持久化；补种子 streaming 加载恢复与终态写盘失败重启测试。
  - **P1-2 删除工作区未中止活跃流，已删目录被重建**：`main.ts:71-92` 未向 `ChatService` 注册工作区删除联动；`workbench-store.ts:595-620` 直接 `fs.rm`；运行中的流仍在 `finalizeRun`（`chat-service.ts:551-604`）经 `thread-repository.ts:129-146` → `fs-utils.ts:51` 自动 mkdir 重建 `workspaces/<mode>/<deletedId>/threads/threads.json`，缓存与事件继续泄漏。要求删除工作区时中止该作用域所有活跃 run 并等待结算、清理缓存/事件，`finalizeRun` 写盘前确认工作区仍存在或标记墓碑禁止落盘；补“生成中删除工作区后目录/文件不被重建”测试，并处理普通发送/重试与删除并发竞态。
  - **P1-3 重试旧消息上下文错位**：`retryMessage`（`chat-service.ts:311-368`）允许重试任意历史 `error/stopped` 消息并把新助手消息追加在线程末尾，却把 `nextThread.messages.slice(0, -1)`（`:354`）全部送入运行时；重试第 1 轮时运行时看到后续第 2 轮用户消息（Mock 取最后一条用户消息回答），导致回答对象与 `replyToMessageId` 错位；`chat-service.test.ts:1077-1099` 恰好测了该场景却未断言运行时 `messages` 掩盖了缺陷。要求明确策略：仅允许重试最新助手消息（UI 隐藏旧消息重试/后端拒绝并给中文原因），或截断上下文到目标用户轮次并正确定位新回答；补断言运行时收到 `messages` 的测试。
  - **P1-4 终态写盘失败一致性错误（补丁式回写缓存）**：`chat-service.ts:145-150` 注释承诺写盘失败不污染内存，但流式增量原地改缓存（`:544-549`），终态写失败 catch（`:575-592`）又手工逐字段回写缓存并广播 `message-updated` 终态（`:597-603`）；磁盘仍 streaming 空内容而内存/渲染显示 complete，`chat-service.test.ts:1267-1301` 还把该行为固化为期望（自证测试）。要求统一运行结算/提交模型：失败时回滚到已持久化状态或进入可恢复失败/停止终态并广播一致事件，不得保留手工字段回写补丁；重写测试验证内存/磁盘/广播三者一致。
  - **P2-1 ChatService 642 行混合职责与缓存竞态**：`chat-service.ts` 同时承担校验、规范化、线程 CRUD、运行时消息构造、流式状态机、Abort/停止/重试、作用域锁、缓存、事件广播；`finalizeRun` 在锁内 `await repository.write` 期间，同作用域其他线程的 `applyDeltaToCache` 仍原地修改旧缓存对象，写回 `next` 快照会覆盖期间另一线程增量造成 `getSnapshot` 回退/漏字符。要求重构为小而深的模块（校验/领域、run 生命周期与队列、状态提交/存储端口分离，单文件不超 500 行混合职责），统一缓存提交语义（不可变/版本化合并），删除失败回写补丁，并说明与 ticket 23 共享 fs-store/备份/队列的关系，不新增重复变体。
  - **P2-2 测试结构臃肿与重复 harness**：`tests/backend/chat-service.test.ts` 1336 行超过 1000 行参考线，新增测试约 3636 行超生产代码；`chat-service.test.ts` 与 `chat-ipc.test.ts` 复制 MemoryThreadRepository/chunkedRuntime/failingRuntime 等脚手架，`workbench-harness.ts` 又第三次组装；大量 `sleep/waitFor` 轮询与 `streamStartDelayMs` 测试钩子绑定实现，负载下易抖。要求抽共享 `tests/helpers/chat-harness.ts`，按 CRUD/持久化、流式/停止、重试/错误、dispose/事件拆分测试文件，去掉自证测试与脆弱轮询，补上述 P1 边界测试及完整重启历史恢复测试。
  - **P1-5 README 未同步**：分支未改 README，`README.md:15` 仍写「AI 对话…尚未实现，对应页面目前是占位」，`:88` 仍写 `threads.json # 对话线程数据占位`，本地后端架构/安全问题清单/`window.workbench` 方法清单/目录结构/测试覆盖/smoke 说明/截图清单均缺 chat 后端、Mock、IPC/事件、`renderer/chat/*`、`chat.css`；需同步本票相关段落，不缓存易过期计数。
  - **P1-6 verify 稳定性**：PM 单独复跑 `pnpm verify`：typecheck 通过、53 文件中 52 文件 673/674 用例通过、build 通过，但既有 `tests/renderer/timer-controller.test.tsx:680` 番茄钟时序断言失败（并发审查时也曾出现 library/todo/workspace 超时）；子审查报告 `--maxWorkers=2` 时 53 文件 674 用例全过。不能据此宣称绿；需在稳定环境复跑 `pnpm verify` 至全绿并记录，若确为新增测试加重并行负载导致既有测试抖动，调整测试并发/超时配置或排查耗时根因（不得弱化断言）。
  - **非阻塞建议（backlog，可顺手处理）**：删除线程加确认；切换线程/工作区清空或按作用域保存草稿；无线程时禁用发送或自动建线程；`normalizeContent` 不要 `trim()` 改写用户消息原文（只做空白校验，保留缩进/首尾换行）；未知流事件/事件先于快照时触发快照重同步；鉴权文案「登录状态」与 v1 无账号不符；`parseThreadState` 对可选字段（如 `attempt` 类型）、重复/空 id 做完整校验；preload 事件载荷最小校验；`Sidebar` 载入中显示“正在载入…”而非“暂无对话线程”；`ChatPanel` 仅在用户接近底部时自动滚动；清理 `App.tsx` JSX 缩进与无配置的 `eslint-disable` 注释。
  - 返工范围以上述阻塞项为准；完成后 commit 带 `(ticket 03a)`，不改票文件，不合并 master，先在工作树内 `git merge master` 读取最新票与审核标准。

- 2026-12-22 PM 审核（第二轮，基于 `ticket/03a-chat-thread-core-slice` @ `af4fbaf`，对比 master @ `0bf380d`，两轴并行子审查 + PM 复核）：**需返工（仅剩 1 项 P1）**。前轮大部分问题已解决：
  - P1-2 删除工作区已补 `beforeWorkspaceDelete` 联动：`discardWorkspaceScope` 中止并等待 run 结算、清理缓存与事件，`finalizeRun` 写盘前校验墓碑/工作区仍存在；
  - P1-3 重试仅允许最新 `error/stopped` 助手消息，旧消息重试被后端拒绝并给出中文原因，运行时收到的 `messages` 上下文正确截断；
  - P1-4/P2-1 已拆分 `chat-domain.ts`（303 行）、`chat-state-store.ts`（189 行）、`chat-run-manager.ts`（284 行）、`chat-service.ts`（322 行）、`thread-repository.ts`（148 行），采用 committed 状态 + live delta 模型，删除手工字段回写补丁与失败回滚补丁；
  - P2-2 已抽共享 `tests/helpers/chat-harness.ts`，拆分 6 个测试文件，去除脆弱 `sleep` / `streamStartDelayMs` 钩子；
  - P1-5 README / smoke 说明已同步；P1-6 复跑 `pnpm verify` 通过（typecheck + 59 文件 702 用例 + build），`vitest.config.ts` 配置 `maxWorkers:4`、`testTimeout:20s`，`tests/setup.ts` 设置 `asyncUtilTimeout:5s` 以稳定既有并行抖动；
  - 03b/03c 拆分边界清晰，未出现越界实现。
  - 剩余阻塞项：**R1（P1）** 终态写盘失败后的恢复仍是补丁式回写，且遗留/孤儿 `streaming` 未覆盖：`rollbackAfterFailedCommit`（`chat-run-manager.ts:213-241`）手工逐字段回写缓存；遗留 `streaming` 在 `chat-state-store.ts:66-73` 的加载归一化与 `stopMessage`（`chat-service.ts:254-265`）对无活动 run 的孤儿 streaming 处理不完整；UI `ChatPanel.tsx:35-36,87,192-193,300-311` 的 `isStreaming` 与重试入口未与恢复终态对齐；相关测试 `chat-service-recovery.test.ts:235-242`、`chat-service-concurrency.test.ts:220-227` 与 `README.md:88,106,251,252,261` 需同步。要求：在状态存储层统一实现恢复终态——终态写盘失败时将 streaming 消息转为可重试的 `error`/`stopped` 终态并保留部分内容，内存、磁盘、广播事件与快照一致；再次写盘失败时提供可自愈方案，重启加载能归一化为 `stopped`；`stopMessage` 能修复无活动 run 的孤儿 streaming；UI 解锁输入并显示可读错误与重试；补恢复成功/双写失败/重启/并发/孤儿修复测试；不得引入手工字段回写补丁。非阻塞 backlog 保留（如 `fs.rm` 写盘前竞态细节、`ChatProvider` 跨 scope 清理、孤儿 streaming 防御设计、`SAFE_CHAT_ID` 等校验完善、删除确认/草稿/自动滚动等体验项）。返工后 commit 带 `(ticket 03a)`，不改票文件，不合并 master，先在工作树内 `git merge master`，交付前 `pnpm verify` 全绿。
  - （原始记录于 2026-12-22 提交 `656313d` 时因编码损坏变成 `?`，本条由 PM 于 2026-12-23 按原审核要点与提交历史重构整理，审核结论与返工要求不变。）

- 2026-12-23 PM 审核（第三轮，基于 `ticket/03a-chat-thread-core-slice` @ `a8e3ff3`，对比 master @ `eb90ead`，两轴并行子审查 + PM 独立复核）：**需返工（仅 Standards 轴 1 项 P1；Spec 轴通过）**。
  - **Spec 轴：通过（无阻塞项）**。逐项核验 R1：终态写盘失败改走 `ChatStateStore.recoverStreaming` 统一恢复（`chat-run-manager.ts:193-256`），不再手工字段回写；单次恢复成功时写盘成功后才更新 committed 并清理 live delta/覆盖层，内存、磁盘、广播与快照一致；恢复终态再次写盘失败时使用 `ScopeEntry.recoveredMessages` 覆盖层（`chat-state-store.ts:143-202,249-268`），跨读保持、重试/后续写入基于 `viewOf` 合并落盘、重启时遗留 streaming 归一化为 stopped；`stopMessage`（`chat-service.ts:254-267`）对无活动 run 的孤儿 streaming 修复为 stopped 并广播；其他线程 live delta 不丢失（`chat-service-concurrency.test.ts`）；UI `ChatPanel.tsx:35-36,87,192-193,300-311` 在恢复 error 后解锁输入并显示可读错误与重试；`tests/renderer/chat-write-failure.test.tsx` 用真实 App + FileThreadRepository 钩子验证失败后输入可用、无停止按钮、可重试得到第 2 条助手消息；README 已同步恢复/双写失败/重启归一化/孤儿停止行为。作用域删除并发 tombstone/`ScopeDeletedError` 测试通过。
  - **Standards 轴：需返工**。R1 实现方向正确：恢复终态收口在状态存储层，`ChatService` 仅新增接线，模块规模受控（`chat-state-store.ts` 约 275 行、`chat-run-manager.ts` 313 行、`chat-service.ts` 323 行、`chat-service-recovery.test.ts` 681 行），无硬编码颜色、未改票文件、commit 带 `(ticket 03a)`；`workbench-harness.ts` 仅透传 `chatRepositoryHooks`，复用共享 harness。
  - 阻塞项 **P1-1（Standards）**：`tests/backend/chat-service-recovery.test.ts:447-463` 的孤儿 streaming 测试通过 `as unknown as { store: { entries: Map<...> } }` 直接读写 `ChatService` 私有 `store.entries`，并复制 `ScopeEntry` 内部结构（`committed` / `liveDeltas` / `recoveredMessages`）及 scope key 格式，属于新增的白盒内部细节绑定；store 内部重构时编译期无法发现，测试实际伪造了公开 API 无法到达的内存状态。要求通过公共接口构造并验证：例如用 `MemoryThreadRepository` + 真实 `ChatStateStore`，经公开的 `store.mutate(scope, ...)` 写入无活动 run 的 streaming 消息，再经 `ChatRunManager.recoverOrphanStreaming`（或显式可选依赖注入的 `ChatService` 接线）验证磁盘/快照/广播一致；若确认为不可达的防御分支，应显式按防御分支设计，而非注入私有状态。
  - 非阻塞 backlog（P2）：渲染层测试 `chat-write-failure.test.tsx:29-41,72-73` 按 `writeCalls === 3` 注入故障，耦合精确写序列，且 `writeCalls >= 4` 未真正证明恢复时二次尝试写盘；建议统一 `FileThreadRepositoryHooks.beforeWrite` 与 `MemoryThreadRepository.beforeWrite` 载荷（提供 state），按内容注入。后端测试 `chat-service-recovery.test.ts:220-221`、`chat-service-concurrency.test.ts:181-182` 的精确写次数断言可放宽为 `>=`。终态迁移逻辑（`chat-state-store.ts:169-181` 与 `chat-run-manager.ts:196-211`）、提交清理逻辑（`chat-state-store.ts:108-111` 与 `:185-188`）、恢复流程 try/catch 形状存在重复，可抽共享 helper 或提交 helper。`RecoveredStreamingResult.state` 调用方未使用。README.md:109「磁盘、内存与广播事件保持一致」表述与双写失败时磁盘仍为 streaming 的描述略矛盾，建议明确「可落盘路径一致；双写失败时以内存覆盖层自愈，并在下次成功写盘/重启归一化时收敛」；`README.md:107` 孤儿停止写盘失败时的行为可补一句。`chat-service-recovery.test.ts` 后续可拆分。Spec 子审查另观察 `tests/renderer/library-page.test.tsx:462` 在并行全量测试时偶发抖动、单跑通过，属既有并行负载稳定性 backlog。
  - 验证记录：PM 在工作树内运行 `pnpm verify`：typecheck 通过、build 通过；另跑全量 `pnpm test`：78 个测试文件、861 个用例全部通过（33.63s）；Spec 轴子审查单独运行 typecheck、11 个对话相关测试文件 72 用例全通过。分支未修改任何 `.scratch` 票文件。
  - 返工范围（只修阻塞项）：移除 `tests/backend/chat-service-recovery.test.ts:447-463` 对私有 `store.entries` / `ScopeEntry` 的 `as unknown as` 穿透，改为公共接口层（或显式依赖注入）构造并验证孤儿 streaming 修复。要求不改生产行为、不顺手处理 P2 backlog；完成后 commit 带 `(ticket 03a)`，不改票文件，不合并 master；先在工作树内 `git merge master`，交付前运行 `pnpm verify` 并报告全量测试结果。

- 2026-12-23 PM 审核（第四轮，基于 `ticket/03a-chat-thread-core-slice` @ `18e1868`，对比 master @ `7f120f1`，两轴复核）：**通过（ready-to-merge）**。上轮唯一阻塞项 P1-1 已修复：`tests/backend/chat-service-recovery.test.ts` 的孤儿 streaming 用例不再穿透 `ChatService` 私有 `store.entries` 或复制 `ScopeEntry` 内部结构，改为通过公开 `store.mutate` 写入孤儿 streaming 状态，并给 `ChatServiceOptions` 增加显式可选 `store` 注入，经真实 `ChatService.stopMessage` 验证修复后的消息（`stopped`、保留部分内容、清除 error 字段、`attempt`/`replyToMessageId` 保留）、`thread.updatedAt`、磁盘持久化、快照与唯一 `message-updated` 广播完全一致；生产行为未改变，仅新增可选依赖注入字段，符合契约只增不改。前两轮 Spec 闭环保持，分支已合入 master @ `7f120f1` 且未改任何票文件、工作树干净。验证：PM 在工作树运行 `pnpm verify` 全绿（typecheck 通过 + **85 个文件、1025 个用例全部通过** + build 通过，39.60s；其中 `chat-service-recovery.test.ts` 7 用例单独复跑通过）。九项验收标准全部勾选。残留非阻塞 P2 backlog（渲染层/后端测试的写次数耦合、终态迁移/提交/恢复 helper 去重、`RecoveredStreamingResult.state` 未使用、README:109 双写失败表述精度、测试文件后续拆分等）记录在案，不阻塞合并。状态置为 `ready-to-merge`，随后走 `finish` 门禁合并。
