# 03c: 真实模型适配、模型切换与错误恢复

**What to build:** 为 `AgentRuntime` 提供 AI SDK 7 `ToolLoopAgent` 真实适配器并接入已配置的模型（ticket 02 的模型配置 + Windows 凭据管理器中的 API Key，Key 只在主进程使用、绝不进入渲染层/日志/错误）；按 ADR-0001 的用户确认方案采用 AI SDK 7 + assistant-ui（若 assistant-ui 集成遇到阻塞风险，先报告 PM 再决定回退，不绕过 `AgentRuntime`）。支持真实模型流式对话、对话中切换模型后后续消息使用新模型且保留上下文、重试得到新回答。系统提示词装配留出预设/技巧扩展点（本票只提供可组合的装配口与测试，不实现 04/05 的真实预设/技巧内容）。把网络、鉴权失败、模型不存在、缺少配置/Key 等错误映射为可读中文错误并可重试；补齐 Composer 的模型选择器（列出已配置模型与默认模型，并按线程/会话保存当前选择）。

**Blocked by:** 03a：对话线程与 AgentRuntime 最小闭环；03b：工作界面渲染与布局骨架

**Status:** ready-to-merge

## Testing Decisions

- 适配器：不依赖真实网络/真实 Key，通过注入 mock 的 AI SDK 提供者或本地 mock 协议端点测试流式增量、完成、取消、错误分类；验证真实适配器与 Mock 运行时都实现同一 `AgentRuntime` 接口且可互换。
- 模型切换：捕获发送给运行时的请求，验证切换前使用旧模型、切换后请求使用新模型且消息历史/上下文完整保留；默认模型来自用户配置。
- 系统提示词装配：单测覆盖基础提示 + 空扩展点（预设/技巧占位）组合顺序与边界，确认没有把学习档案或资料库内容自动注入上下文。
- 错误恢复：覆盖网络错误、401/403 鉴权、404/模型不存在、缺少模型配置/Key、用户主动停止（停止不显示为错误）；错误信息不包含 API Key 或响应体敏感内容，重试可重新发起请求。
- 渲染层：模型选择器列出快照中的配置、切换后后续消息携带新模型；未配置模型时显示配置引导且不影响其它功能；真机/组件测试无需真实 Key。
- `pnpm verify` 通过；若新增依赖，版本精确锁定且 `pnpm install` 后构建通过，不升级已锁定 Electron/核心依赖。

## Out of Scope

- 预设/技巧管理页与真实预设/技巧数据（04/05）；本票只留扩展接口。
- 资料检索/引用、绘图/产物写入等应用内工具及工具权限（15/16）。
- 附件/截图发送与多模态输入（19）；每日灵感生成（10）；右侧栏文件查看（17）。
- 按 ADR-0001 接入 AI SDK 7 + assistant-ui（用户已确认）；如集成遇到版本/API 阻塞，先停下报告 PM 决策是否自绘回退，不得绕过 `AgentRuntime` 或破坏 03b 的令牌/布局测试。

## 验收标准

- [x] 配置真实模型（OpenAI 兼容与 Anthropic 模板至少各有一条适配路径或等价统一适配）时可流式对话；API Key 只在主进程经凭据存储读取，渲染层/日志/错误中无明文
- [x] 对话中切换模型后，后续消息使用新模型且保留之前上下文；线程/会话保存当前模型选择，重启后仍可继续
- [x] 系统提示词装配有清晰扩展口（预置基础提示 + 预设/技巧占位扩展可组合），并经 Mock 捕获请求验证进入运行时；不自动注入学习档案或资料库内容
- [x] 网络错误、鉴权失败、模型不存在、缺少配置/Key 均显示可读中文信息且可重试；用户停止不显示为错误
- [x] 所有模型调用只经 `AgentRuntime`；AI SDK 7 `ToolLoopAgent` 适配器与 Mock 运行时实现同一接口、可互换，测试覆盖两者
- [x] 未配置模型时给出配置引导，应用其余部分正常；不影响 03a/03b 的线程持久化、流式、停止、重试与 Markdown/公式渲染
- [x] `pnpm verify` 通过；测试覆盖适配器流式/取消/错误分类、模型切换上下文保留、系统提示词装配、模型选择器与配置引导

## Comments

### 审核记录（2026-12-23，PM，审核基点 `master...3cd1b19`）

**结论：Spec 轴需要返工（1 个阻塞 P1）；Standards 轴需要返工（1 个阻塞 P1）；整体需要返工，只修两轴阻塞项。**

#### 验证记录

- 在 03c 工作树运行 `pnpm verify`：通过（typecheck、98 个测试文件 / 1129 个测试全部通过、build 成功）。主进程 `main.js` 约 2.8 MB，渲染层 JS 约 976.60 kB。
- 在 03c 工作树重跑 `node scripts/verify-chat-model-ui.mjs --out-dir <临时目录> --json`：退出码 0，8 项真机检查全部通过（无模型引导、创建模型配置、默认模型发送、切换模型、上下文保留、暗/亮主题与截图、Electron 重启后模型选择与历史保留、无外部网络与诊断错误），并恢复了被脚本改写的 `docs/ui/chat-model-evidence.json`。
- 复核了 `ai-sdk-agent-runtime.ts`、`system-prompt.ts`、`chat-service.ts`、`chat-run-manager.ts`、`workbench-store.ts`、`ChatProvider.tsx`、`ChatPanel.tsx` 及相关测试与 ADR-0001。

#### Standards 轴

**P1（阻塞，必须返工）真实对话网络层绕过仓库既有模型 HTTP 安全边界：禁止自动重定向**

- 证据：`src/main/backend/ai-sdk-agent-runtime.ts:100-139`（尤其 118、127、133-137）将 `options.fetchImpl ?? globalThis.fetch` 直接传给 `createOpenAI` / `createAnthropic`，仅额外做了无 Key 时剥离 `Authorization`；AI SDK 提供者发起请求时未设置 `redirect: 'manual'`，也不拒绝 3xx。
- 既有边界：`src/main/backend/model-http.ts:215-243` 的 `performModelRequest` 明确使用 `redirect: 'manual'`、不跟随重定向、只读取 2xx 响应体、非 2xx 丢弃响应体；`README.md:267,371` 也记录 BYOK 模型请求不自动跟随重定向。
- 风险：恶意/被劫持端点返回 302 时，Fetch 的跨源重定向会剥离 `Authorization`，但不会剥离 Anthropic 的 `x-api-key`；重定向还可能绕过 `normalizeBaseUrl` 对链路本地/云元数据/内网目标的限制，并读取任意外部响应。
- 返工范围：为真实适配器使用的 fetch 增加统一重定向策略（`redirect: 'manual'`、拒绝 3xx、不跟随且不把响应体/凭据带入错误），尽量复用 `model-http.ts` 的语义与错误映射/超时约定；补充可重复测试：OpenAI 兼容与 Anthropic 路径遇到 302 均不跟随、重定向目标收不到任何请求、`Authorization`/`x-api-key` 不外泄、3xx 映射为可读中文错误可重试。不要顺手改动票据范围外模块。

**P2（非阻塞，记录 backlog，不混入本轮返工）**

1. `resolveChatModel`（`workbench-store.ts:1263-1338`）与 `resolveDigestModel`（`:1345-1403`）、模型连接测试（`:1191-1256`）重复模型配置/凭据解析逻辑且已漂移（聊天的 `:1314` 会 trim 已存 Key，其它两处不 trim；文案不同）。建议后续抽共享解析器并拆分过大的 `workbench-store.ts`。
2. `ai-sdk-agent-runtime.ts:66-97, 188-213` 与 `model-http.ts:20-47, 61-73, 141-158` 重复校验与错误分类逻辑，粒度已不一致（redirect/bad-request/payload-too-large/rate-limited）。建议复用共享分类/校验辅助。
3. `chat-run-manager.ts:156-172` 与 `:205-221` 重复错误结果映射，可抽 `toErrorOutcome(error, fallbackCode)`。
4. `workbench-store.ts:1290-1301` 为不可达的防御分支（`requireProviderTemplate` 返回静态模板且 `requiresApiKey` 为 boolean），可简化。
5. 模型存在性校验双源/TOCTOU：`main.ts:78-82` 扫描快照、`workbench-harness.ts:148-168` 复制闭包、`chat-service.ts:177-185` 的 `hasModelConfig` 又与 `resolveChatModel` 的存在性校验重叠（文案不同）。建议单一来源放在 `WorkbenchStore`，测试复用生产接线。
6. assistant-ui 集成过薄：`ChatProvider.tsx:11-18, 132-159, 298-327, 344-347` 仅用 `AssistantRuntimeProvider` + `useExternalStoreRuntime` 包了一层，当前 UI 仍由 `ChatPanel.tsx` 自绘；`convertChatMessage`/`onNew`/`onCancel` 未被真实 UI 调用，`defaultModelConfigId` 在上下文中无消费者，流式每个增量重建 adapter。后续应决定真实接入 assistant-ui 渲染原语或清理死字段并明确桥接边界，不要简单删除依赖。
7. 已删除模型配置的线程 UI 状态不一致：`ChatPanel.tsx:97-101, 177-191, 341-363` 在配置被删除后把选择器显示回「默认模型」，但线程仍保存失效 ID，发送时才报「所选模型配置已失效…」，且再次选择已显示的默认项不会触发 change。建议保留无效选项提示或删除配置时清理线程引用。
8. 真机脚本与测试脚本清理：`scripts/lib/chat-model-verify/support.mjs:1-41`、`pipeline.mjs:5-41` 等存在重复文件头与大量未使用 import/辅助函数，建议清理。
9. 白盒测试偏实现：`tests/backend/workbench-chat-model.test.ts:184-187, 305-318` 直接强转私有 `defaultModelConfigId` / `modelConfigs[].providerTemplateId`；`tests/backend/system-prompt.test.ts:12-15` 仅断言未出现不存在的字符串，证明力弱。建议优先经持久化文件/公共行为构造场景。
10. README 文档漂移：`README.md:351` 仍写默认 `createMockAgentRuntime()`（实际 `main.ts` 已用 `createAiSdkAgentRuntime()`）；`:293,360` IPC 列表缺 `selectChatModel`/`workbench:select-chat-model`；`:282-288,400` 目录树缺 `ai-sdk-agent-runtime.ts`、`system-prompt.ts`；`:513` 脚本表缺 `verify-chat-model-ui.mjs`；也缺 03c 截图/证据章节。后续文档同步。

#### Spec 轴

**需要返工（1 个阻塞 P1，非阻塞 P2 见下）**。逐条对照验收标准：

**P1（阻塞，必须返工）assistant-ui 仅挂载了未被消费的 Provider，实际界面/交互仍为自绘，且无 PM 批准的回退记录**

- 票面依据：本票第 3 行「按 ADR-0001 的用户确认方案采用 AI SDK 7 + assistant-ui（若 assistant-ui 集成遇到阻塞风险，先报告 PM 再决定回退，不绕过 `AgentRuntime`）」；Out of Scope 第 23 行「按 ADR-0001 接入 AI SDK 7 + assistant-ui（用户已确认）；如集成遇到版本/API 阻塞，先停下报告 PM 决策是否自绘回退，不得绕过 `AgentRuntime` 或破坏 03b 的令牌/布局测试」。ADR-0001:3 明确「前端用 React + AI SDK 7 + assistant-ui」。
- 证据：AI SDK 7 与 `ToolLoopAgent` 已真实使用（`ai-sdk-agent-runtime.ts:253-291`、`main.ts:75`）；但 assistant-ui 仅在 `ChatProvider.tsx:11-18, 298-327, 344-347` 挂载了 `useExternalStoreRuntime` 与 `<AssistantRuntimeProvider>`。`ChatPanel.tsx:1-7` 无 assistant-ui 引用，消息渲染、流式、停止/重试、Composer、模型选择器全部在 `ChatPanel.tsx:29-79, 227-412` 自绘并直接读取 `useChat()` 快照；全仓仅 `ChatProvider.tsx` 引用 `@assistant-ui` 包。`convertChatMessage`/`onNew`/`onCancel` 未被实际 UI 消费，属无批准的自绘回退。
- 返工范围：二选一并留记录——(a) 让 assistant-ui 真正承接对话渲染/运行时交互，同时保持 03b 设计令牌、布局与 Markdown/公式渲染测试通过；或 (b) 若集成确有版本/API 阻塞，按票面要求停下向 PM 报告阻塞证据并取得明确的自绘回退批准，获批后再清理/明确定位无实际消费的 assistant-ui 壳层。不得未报告就直接保留自绘回退。

逐条验收：

- 「真实模型 OpenAI 兼容 + Anthropic 可流式对话；Key 只在主进程凭据存储读取」：已实现。`ai-sdk-agent-runtime.ts:123-139` 分别构造 `@ai-sdk/anthropic` `messages` 与 `@ai-sdk/openai` `chat` 并流式产出；`workbench-store.ts:1263-1338` 经 `credentialStore.getSecret` 读取 Key，仅返回主进程运行配置；`main.ts` 接入真实适配器，无 Mock 回退。测试 `ai-sdk-agent-runtime.test.ts` 覆盖 OpenAI/Anthropic 协议与流式；`workbench-chat-model.test.ts` 覆盖配置/Key 解析、凭据失败脱敏及磁盘/快照无明文；渲染层测试与 `chat-model-evidence.json` 确认 DOM/快照无 Key。
- 「对话中切换模型保留上下文并持久化，重启可继续」：已实现。`chat-service.ts` `selectModel` 校验线程/配置并持久化 `thread.modelConfigId`；`chat-model-switch.test.ts` 覆盖切换、清回默认、重启、文件仓储、生成中拒绝切换；`chat-model-selector.test.tsx` 覆盖选择器展示/切换/重启；真机脚本验证 Electron 重启后仍用模型 B 且携带历史。
- 「系统提示词装配有扩展口且不自动注入档案/资料库」：已实现。`system-prompt.ts:1-70` 提供基础提示、预设与技巧扩展点及顺序组合；`chat-service.ts` 在发送与重试时装配并传入请求；`system-prompt.test.ts` 与 `chat-model-switch.test.ts:260-281` 经 Mock 捕获请求验证扩展内容进入运行时且未自动注入档案/资料库。
- 「错误可读中文可重试；停止不算错误」：已实现。`ai-sdk-agent-runtime.ts:180-224` 将 401/403、404、网络/429/5xx、缺配置/Key 等映射为固定中文错误；`chat-run-manager.ts:155-222` 将停止归为 `stopped`、错误保留错误码/信息；`chat-model-switch.test.ts:192-258` 覆盖解析失败后重试成功、未知异常脱敏；`chat-ipc.test.ts` 覆盖错误与停止/重试；UI `ChatPanel.tsx:12-76` 对停止显示「已停止生成」，对最新 error/stopped 提供重试按钮。
- 「所有模型调用只经 `AgentRuntime`，真实与 Mock 适配器同一接口可互换」：已实现。`main.ts:75` 统一使用 `createAiSdkAgentRuntime()`；两者均实现 `AgentRuntime`，真实适配器使用 AI SDK 7 `ToolLoopAgent`，Mock 运行时保留并在大量对话测试中使用。
- 「未配置模型引导且不影响其它功能/03a/03b 回归」：已实现。`ChatPanel.tsx:365-371` 未配置模型时显示引导且选择器禁用；`chat-model-selector.test.tsx:149-181` 验证未配置模型时 Mock 对话仍可完成且不泄露密钥；`pnpm verify` 98 文件 / 1129 测试通过，覆盖既有线程持久化、流式、停止、重试与 Markdown/公式渲染。
- 「`pnpm verify` 通过；测试覆盖适配器流式/取消/错误分类、模型切换上下文、提示词装配、选择器与配置引导」：测试覆盖完整；PM 复审时已在工作树独立执行 `pnpm verify`（98 文件 / 1129 测试，build 成功）并重跑真机脚本（8 项通过），验证证据见上「验证记录」。此项不构成阻塞。

范围检查：分支未修改票文件；依赖为 ADR-0001 所需的精确锁定版本，未升级 Electron/React 等核心依赖；契约仅新增 `model-config`、`ChatThread.modelConfigId`、`SelectChatModelRequest`/IPC/preload 字段，无票外功能混入。

**Spec P2（非阻塞）**：

1. 失效模型选择的 UI 回落：线程 `modelConfigId` 指向已删除配置时，`ChatPanel.tsx:97-101` 显示为「默认模型」，但 `:177-191` 的比较逻辑使直接选「默认模型」不触发 change，需先选其它模型再切回默认才能清除（发送时会得到可读 `model-config` 错误，可恢复）；另「默认模型」选项未显示默认配置实际名称（`ChatPanel.tsx:351-358`）。
2. 真机覆盖缺口：`scripts/lib/chat-model-verify/pipeline.mjs:102-113, 153-209` 只用无 Key 的 `ollama` 模板验证成功路径；未验证真实 Electron + Windows 凭据管理器的带 Key `/Authorization` 头（`mock-openai-server.mjs:54` 记录了 `authorizationPresent` 但未断言）、Anthropic 真机路径、错误/重试/停止及流式渐进展示。后端单元/组件测试与既有 `smoke:keyring` 已分别覆盖。
3. README 陈旧：分支未改 `README.md`；`:15,287,302` 仍称 03c/AI SDK 适配器未实现，`:293,360` 通道清单缺 `selectChatModel`，`:40-58` 脚本表缺 `verify-chat-model-ui.mjs`，`:282-288,400` 目录树缺新模块，且缺 03c 证据章节。
4. 模型错误分类边缘：部分 OpenAI 兼容厂商对不存在模型返回 400/422，会被归为 `unknown`（`ai-sdk-agent-runtime.ts:196-204`）；当前仅 404 映射为 `model-not-found`。
5. 系统提示词扩展口边界：`SystemPromptContext` 仅 `{ threadId }`（`system-prompt.ts:13-15`），尚未携带预设/技巧选中态与优先级语义；本票只要求占位扩展口，04/05 后续需扩展。
6. 双运行时共享契约测试：无同一套契约用例同时跑 Mock 与真实适配器（目前靠 TypeScript 同一接口、分层测试与真机链路保障），不阻塞。
7. `pnpm-workspace.yaml` 新增 `minimumReleaseAgeExclude` 放行 `ai@7.1.18` / `@ai-sdk/gateway@4.0.179`，与安装所需相关，无行为风险，备案。

#### 返工范围与后续

- 只修两轴阻塞项：
  1. Standards P1：真实适配器 fetch 重定向安全策略（`redirect: 'manual'`、拒绝 3xx、不泄露 Key/响应体、可读中文错误）+ 回归测试。
  2. Spec P1：让 assistant-ui 真正承接渲染/交互并保持 03b 令牌/布局/Markdown 测试通过；若确遇阻塞，先停下向 PM 报告证据并取得明确回退批准，再清理/定位无消费的 assistant-ui 壳层。
- 修复后重跑 `pnpm verify` 与 `node scripts/verify-chat-model-ui.mjs`，并在交付中记录结果与截图/证据是否需要刷新。
- 其余 P2 全部留作 backlog，本轮不得顺手扩散重构。
- 状态置为 `needs-rework`，验收项保持未勾选；返工交付通过复审后再更新为 `ready-to-merge` 并合并。

### 返工复审记录（2026-12-23，PM，基点 `3cd1b19..0a7b452`）

**结论：Standards 轴 PASS（无阻塞 P1）；Spec 轴 PASS（无阻塞 P1）；整体通过，可合并。** 上一轮两轴各 1 个阻塞 P1 均已关闭，无新增阻塞项。

#### 验证记录

- 03c 工作树 `pnpm verify`：通过（typecheck、100 个测试文件 / 1142 个测试全部通过、build 成功）。主进程 `main.js` 2.8 MB；渲染层 JS 1,038.95 kB（gzip 314.68 kB，含 >500 kB 提示），未超过上一轮已知量级，记录为非阻塞包体提示。
- 独立重跑 `node scripts/verify-chat-model-ui.mjs --out-dir <临时目录> --json`：退出码 0，8 项真机检查全部通过；暗/亮/无模型引导三张截图哈希与提交内证据一致，提交的 `docs/ui/chat-model-evidence.json` 中 `ok: true`、三张截图 SHA-256 与文件逐一校验一致、无外部请求与诊断错误。脚本运行后已恢复被改写的证据文件，工作树保持干净。
- Spec/Standards 两轴子代理分别只读复核 diff、实现、测试与证据；`git diff --check` 无问题，分支仅 11 个文件（实现、2 个新测试、`tests/setup.ts` 的 jsdom `ResizeObserver` 垫片、刷新后的证据与截图），未改票文件、依赖或无关模块。

#### Standards 轴：PASS

- 上一轮 P1（重定向安全边界）关闭：`model-http.ts:169-183` 新增 `createNoRedirectFetch`，强制 `redirect: 'manual'`，3xx 取消/丢弃响应体并抛 `ModelHttpError('redirect')`；`ai-sdk-agent-runtime.ts:126-147` 同时包装 Anthropic 与 OpenAI 路径（含无 Key `stripAuthorizationHeader` 包装顺序正确）；`:197-205, 246-259` 将重定向映射为固定中文可重试错误，不含 Key/响应体；`tests/backend/ai-sdk-agent-runtime-redirect.test.ts:186-267` 覆盖两协议 × 301/302/303/307/308，真实 HTTP 断言不跟随、目标 0 请求、错误及 stack 无密钥、无 `console.error`。
- assistant-ui 已真正承接消息、Composer 与交互：`ChatPanel.tsx:10-18, 99-151, 291-457` 使用 `ThreadPrimitive`/`MessagePrimitive`/`ComposerPrimitive`/`useAuiState`，Markdown/KaTeX 仍走 `MarkdownErrorBoundary + SafeMarkdown`；`ChatProvider.tsx:324-359, 392` 的 `onNew/onCancel/convertMessage` 被真实消费；`chat-assistant-ui.test.tsx` 以行为断言覆盖发送、流式、停止、重试、IME、失败保留草稿。
- 新增非阻塞 P2（记入 backlog）：
  1. `ChatPanel.tsx:64-78, 104-106` 消息状态在 `status` 与 `metadata.custom.chatStatus` 双写，回落分支为死代码，且 `metadata.custom` 无默认值直接强转；建议单一真源并容错。
  2. `ChatPanel.tsx:172, 184, 198-201` 本地 `actionError` 与 Provider `runtimeError` 合并展示但清理点分散；发送开始未清除旧 `actionError`，可能残留旧错误或遮蔽新的发送错误（Spec 轴同步记录）。
  3. 测试对 assistant-ui 内部 `data-aui-*` / `data-message-id` 属性有一定耦合；`tests/setup.ts` 的 `ResizeObserver` 空实现使自动滚动在 jsdom 不可验证（真机已覆盖）。
  4. 重定向测试未单独覆盖无 Key/Ollama 路径（代码确认已包装）；`createModel` 注入接口绕过 fetch 包装，建议注释明确仅测试/调用方自担。
  5. 上一轮记录的 10 项历史 P2 继续保留 backlog，本轮未处理。

#### Spec 轴：PASS

- 上一轮 P1（assistant-ui 未接入）关闭：消息列表/消息体/Composer 均由 assistant-ui 原语承载，`onNew/onCancel/convertMessage` 被真实消费；测试验证真实发送、流式、停止、重试、IME 与失败保留草稿，且 03b Markdown/公式/布局/令牌测试与截图保持通过，无未经批准的自绘回退。
- 逐条验收全部通过：真实 OpenAI 兼容 + Anthropic 流式与主进程 Key；模型切换保留上下文并跨重启持久化；提示词扩展口与不自动注入档案/资料库；中文错误可读可重试且停止不算错误；统一经 `AgentRuntime` 且 Mock/真实实现可互换；无模型配置引导不影响其余功能与 03a/03b 回归；`pnpm verify`、定向测试与真机证据齐全。
- 新增非阻塞 P2：发送路径不经原 `handleSend`，旧 `actionError` 可能残留或遮蔽新的发送错误（与 Standards P2 #2 同一问题）；既有 10 项 P2 继续留 backlog。

#### 验收结论

- 状态置为 `ready-to-merge`，验收项勾选；历史与新增 P2 均不阻塞合并，后续按 backlog 安排。
