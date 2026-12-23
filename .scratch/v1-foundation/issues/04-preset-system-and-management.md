# 04: 预设系统与管理页

**What to build:** 预设系统与「预设与技巧管理」的预设页签：字段含名称、描述（可选图标）、学习策略提示词（Markdown）、工具权限（应用内内置工具开关，至少含资料检索、绘图、产物文件写入）、输出约束（长度与输出内容限制、风格、必含/禁止项）、默认模型覆盖（可选，留空跟随全局/对话选择）。内置 5 个预设（通用、数学、语言、计算机、水课，策略符合 spec §4.9；可复制、编辑、恢复默认，不可删除）；用户可新建、复制、编辑、删除（内置除外）、导入导出本地文件。对话中切换预设即时生效且不丢上下文；预设策略、输出约束、工具权限、默认模型覆盖进入运行时请求。主页置顶 3 个预设可配置（默认数学、语言、计算机，最多 3 个，持久化）。

**Blocked by:** 03a：对话线程与 AgentRuntime 最小闭环；03b：工作界面渲染与布局骨架；03c：真实运行时与模型切换

**Status:** ready-to-merge

- [x] 管理页预设页签展示并可编辑全部字段
- [x] 5 个内置预设不可删除，可复制、编辑、恢复默认；策略内容体现 §4.9 的学科差异
- [x] 可新建、复制、编辑、删除自定义预设，并导入导出为本地文件
- [x] 对话中切换预设即时生效且不丢上下文；预设的默认模型覆盖生效
- [x] 预设提示词、输出约束与工具权限进入运行时请求（mock 请求可验证）
- [x] 主页置顶预设可选 1–3 个，默认数学/语言/计算机，选择持久化
- [x] 术语使用 GLOSSARY 词汇；单测覆盖 CRUD、内置保护、导入导出、置顶数量校验

## Comments

### PM 2026-12-23 审核结论：退回返工（needs-rework，仅需解决集成冲突后复验）

审核对象：分支 `ticket/04-preset-system-and-management`，提交 `e05bceb`（`feat: implement preset system and management (ticket 04)`，基于旧 master `e574415`，未同步当前 `master`）。功能、Spec 轴与 Standards 轴均已检查并通过；唯一阻塞项为分支与当前 master 的架构冲突，需由施工会话合并 master 并解决后再复审，暂不合并。

**阻塞问题**

- **P2｜分支未同步当前 master，`chat-service.ts` 存在合并冲突（无法直接 finish）**
  - 当前 `master`（`9cc1cc0`，已包含 ticket 17/20）的 `src/main/backend/chat-service.ts` 已切换为 `ModeRuntimeRegistry`（`modes` + `modeChat.executor`，探索模式不开放对话，`chat-run-manager` 的 `StartChatRunInput.executor` 等）；本分支仍基于旧版 `thread`/`runtime` 结构并加入 `resolvePreset` / `selectPreset` 等改动。
  - PM 执行 `git merge-tree --write-tree master HEAD` 返回冲突（content），仅 `src/main/backend/chat-service.ts` 冲突，其余文件可自动合并。按 `docs/agents/parallel-workflow.md`，合并冲突必须由 ticket 作者在工单工作树 `git merge master` 解决并重跑验证，PM 不代为解冲突。
  - 返工要求：在 ticket 04 工作树执行 `git merge master`（Node 22 PATH），解决 `chat-service.ts` 冲突，并确保：
    1. 采用 master 的 `ModeRuntimeRegistry` / 模式运行时结构，保留 ticket 20 全部行为（探索模式 9 类对话操作被拒绝且不触发执行器，备考模式执行器与模式预设授权，workspace delete 释放作用域等）；
    2. 将预设解析接入新的模式运行时路径：`resolvePreset` 通过模式运行时或 `createDefaultModeRegistry` 的预设/扩展点注入，`sendMessage`/`retryMessage` 在 `modeChat.executor` 路径上仍组装预设系统提示词段（策略、输出约束、工具权限）并传入 `preset` 与默认模型覆盖；`selectPreset` 的校验/活跃运行拒绝/上下文保留行为不变；`main.ts` 的 `createDefaultModeRegistry` 配置与 `presetStore` 装配正确衔接；
    3. 保留 ticket 17 的 file sidebar / ticket 20 的探索模式布局（本分支不触碰这些文件时也应通过现有测试），同步后不允许出现任何回归；
    4. 更新/补充必要的冲突相关测试（特别是 `src/main/backend/mode-runtime.ts` 与既有 `tests/backend/chat-presets.test.ts` 的协同，确保探索模式拒绝与预设提示词都能在测试中验证）。
  - 完成后运行 `pnpm verify`（必须通过）与 `node scripts/verify-presets-ui.mjs --out-dir <临时目录>`（真实 Electron 23 项检查与 mock 请求验证），在分支提交（commit message 含 `(ticket 04)`），不要修改票据文件；回复 PM 重新审核。除合并冲突涉及的集成适配外，无需改动已验证通过的预设 CRUD/表单/导入导出/置顶功能。

**Spec 轴（7 项全部通过）**

1. 管理页预设页签展示并可编辑全部字段：通过。`PresetManagementPage.tsx` 的预设/技巧页签与占位、内联创建/编辑表单 `PresetForm.tsx` 覆盖名称/描述/图标/学习策略提示词/工具权限三开关/输出约束（长度上限、内容限制、风格、必含、禁止项）/默认模型覆盖（留空跟随全局）；验证脚本管理页 6 项检查及 `tests/renderer/preset-management.test.tsx`（879 行）通过。
2. 5 个内置预设不可删除、可复制/编辑/恢复默认、策略体现 §4.9 差异：通过。`src/shared/presets.ts:74-180` 定义通用/数学/语言/计算机/水课及各自学习策略、输出约束（水课上限 800 字）；`preset-store.ts:173-209` 禁止删除内置并仅允许内置恢复默认（`preset-domain.ts:127-145` 还原默认内容且保留 `createdAt`）；`preset-domain.ts:147-194` 加载时补齐缺失内置并强制内置标记；卡片/真机与 `preset-store.test.ts` 覆盖。
3. 自定义新建/复制/编辑/删除与本地文件导入导出：通过。`preset-store.ts:109-248` 实现 CRUD、唯一副本/导入重名处理、原子写入、损坏备份恢复；`preset-file.ts` 以 Blob URL `<a download>` 触发本地下载并在缺失时回退 data URL，`PresetManagementPage.tsx:176-202` 通过真实文件输入读取并限制 256 KiB；真机导出下载文件与导入本地文件内容一致、重名生成「（导入）」并持久化；`preset-store.test.ts` / `preset-ipc.test.ts` 覆盖格式校验、越权、非法导入。
4. 对话切换即时生效且不丢上下文、默认模型覆盖生效：通过。`src/main/backend/chat-service.ts` 的 `selectPreset` 在无活跃运行时更新线程 `presetId` 且不改消息；`sendMessage`/`retryMessage` 每次按线程预设解析，`thread.modelConfigId ?? preset.defaultModelConfigId` 使显式对话模型优先于预设默认、未选对话模型时采用预设默认；`tests/backend/chat-presets.test.ts` 覆盖切换保留消息、提示词切换、预设模型优先于全局且可被对话模型覆盖、活跃运行拒绝、删除后回退默认预设；真机 mock 请求第 2/3 轮消息数 2→4→6 且携带数学预设提示词。
5. 预设提示词、输出约束与工具权限进入运行时请求：通过。`preset-prompt.ts:46-67` 渲染 `preset:strategy`、`preset:output-constraints`（长度/内容/风格/必含/禁止）、`preset:tools`（启用工具或未启用声明），不自动注入资料库/档案；`chat-service.ts` 将 `preset` 注入 `SystemPromptAssembler` 上下文与 `StartChatRunInput`，`agent-runtime.ts`/`chat-run-manager.ts` 透传至运行时请求；`chat-presets.test.ts` 与真机 3 个 mock 请求均验证 `systemHasPresetSection`，第 2/3 轮 `systemHasMathPreset` 为 true。
6. 主页置顶 1–3 个、默认数学/语言/计算机、持久化：通过。`presets.ts:187-191` 默认置顶，`:401-412` 校验 1–3 且唯一，`preset-store.ts:211-220` 校验存在性，`preset-domain.ts:182-192` 加载时修复非法/缺失置顶；`PresetManagementPage.tsx:117-136` 客户端限制 1–3；`HomePage` 通过 `usePresets().pinnedPresets` 展示；`tests/renderer/home-pinned-presets.test.tsx` 与真机置顶校验/重启持久化检查通过。主页置顶按钮保持禁用属 ticket 11（首页控制台，0 4 为其前置）范围，README 已注明，本票通过。
7. 术语使用 GLOSSARY 词汇、单测覆盖：通过。`GLOSSARY.md` 已有「预设」「工具权限」「输出约束」等词并与实现/README 一致，无新术语冲突；`preset-store.test.ts`、`preset-ipc.test.ts`、`chat-presets.test.ts`、`preset-management.test.tsx`、`home-pinned-presets.test.tsx` 覆盖 CRUD、内置保护、导入导出、置顶数量校验、提示词与模型覆盖。

**Standards 轴（通过）**

- 领域/存储/IPC/渲染分层清晰：`presets.ts` 共享契约与校验、`preset-domain.ts` 持久化解析、`preset-store.ts` 串行队列+原子写+损坏备份恢复、`preset-prompt.ts` 独立提示词渲染、`preset-ipc.ts` 固定通道与可信发送者校验；无全局可变状态，`resolvePreset`/`PresetProvider` 注入清晰。
- 资源与错误边界完整：`SerialQueue` 串行化写入失败不发布内存状态，损坏文件先备份后重置，导入大小/格式校验，内置 ID 防伪，导出文件名清洗；`PresetForm` 有 mounted 防卸载后更新；单测含故障注入与非法输入。
- 设计令牌与亮/暗主题、权限/管理页视觉符合既有风格；无需结构性重构。P3 备注（不阻塞）：预设 `defaultModelConfigId` 仅校验安全 ID 不校验模型存在性，导入/已删除模型会显示「未知模型」并在运行时按模型配置错误处理而非回退全局（可在后续票补校验或回退）；ChatPanel 模型选择在未显式选择时显示「默认模型/跟随全局」，即使预设默认模型实际生效，后续可优化提示；删除/恢复默认无二次确认；这些不影响本票验收。

**已执行的独立验证**

- 在 ticket 04 工作树、Node 22（`D:\devtools\node-v22.24.0-win-x64`）下运行 `pnpm verify`：通过（typecheck；106 个测试文件 / 1179 个测试；build）。
- 独立运行 `node scripts/verify-presets-ui.mjs --out-dir <临时目录>`：通过 23/23 项检查、9 张截图、0 外部请求、0 异常/控制台/日志错误/弹窗；3 个 mock 模型请求均携带预设系统段，第 2/3 轮携带数学预设策略/约束/工具与 2→4→6 条消息；已恢复工作树 `docs/ui/presets-evidence.json` 改动。
- `git merge-tree --write-tree master HEAD`：仅在 `src/main/backend/chat-service.ts` 冲突，确认 P2。

**结论：功能与代码质量通过，暂因 master 合并冲突退回返工；解决冲突并复验后即可验收。**

---

### PM 2026-12-23 复审结论：通过（ready-to-merge）

审核对象：分支 `ticket/04-preset-system-and-management`，Merge commit `89d8b53`（`merge: sync master for ticket 04 (ticket 04)`，包含功能提交 `e05bceb` 与当前 master `65f7804`，已包含 ticket 17/20）。工作树干净；`git merge-tree --write-tree master HEAD` 无冲突；分支未修改 `.scratch/` 票据文件。

**原 P2 阻塞项已关闭**

- 已合并当前 master。`src/main/backend/chat-service.ts` 冲突已按 ticket 20 的 `ModeRuntimeRegistry` 结构解决：保留 `modes: ModeRuntimeRegistry<Mode>`、`modes.requireChat` 拒绝探索模式对话、`modeChat.executor` 执行运行时、按模式组装基础提示词；同时保留 `resolvePreset` / `resolvePresetForThread`（删除预设时回退 `builtin-general`）、`selectPreset` 持久化 `thread.presetId` 且不丢消息、`modelConfigId = thread.modelConfigId ?? preset.defaultModelConfigId` 优先级，以及 `preset` 透传到系统提示词与 `StartChatRunInput`。
- `main.ts` 同时保留 `workspaceFiles` 服务与新增 `presetStore` / `registerPresetIpc` / shutdown dispose，`createDefaultModeRegistry({ examExecutor: createAiSdkAgentRuntime() })` 与 `resolvePreset: activePresetStore.getPreset` 正确衔接。
- 新增集成回归测试「保留 ModeRuntimeRegistry 模式提示词扩展并与预设提示词合并，探索模式仍不可对话」（`tests/backend/chat-presets.test.ts`），验证模式基础提示词/模式预设/全局预设/技能扩展顺序与探索模式拒绝提示；`tests/renderer/chat-workspace-layout.test.tsx` 更新为实际启用的「预设选择」combobox。ticket 17 右侧栏与 ticket 20 探索模式壳/测试保留。
- 独立验证：Node 22（`D:\devtools\node-v22.24.0-win-x64`）下运行 `pnpm verify` 通过（typecheck；111 个测试文件 / 1236 个测试；build）；独立运行 `node scripts/verify-presets-ui.mjs --out-dir <临时目录>` 通过 23/23 项检查、9 张截图、0 外部请求、0 异常/控制台/日志错误/弹窗，3 次 mock 请求均携带预设系统段，第 2/3 轮携带数学预设与 2→4→6 条消息；工作树已恢复干净。合并后的 `docs/ui/presets-evidence.json` 与 `docs/ui/screenshots/presets-chat-*.png` 已反映 ticket 17/20 当前界面（右侧栏工作区文件 + 预设选择器）。

**Spec 轴与 Standards 轴**

- 7 项验收标准全部通过（详见上一轮审核记录的逐项文件/测试证据，本轮无功能回退）：管理页字段编辑；5 个内置预设不可删除、可复制/编辑/恢复及 §4.9 差异；自定义 CRUD 与本地文件导入导出；对话切换即时生效/保留上下文/默认模型覆盖；预设策略、输出约束、工具权限进入运行时请求；主页置顶 1–3 与默认/持久化；GLOSSARY 词汇与单测覆盖。
- Standards 轴通过：分层清晰（共享契约与校验 / 持久化解析 / 串行队列+原子写+损坏恢复 / 提示词渲染 / 固定 IPC 通道 / Provider 与受控表单），无全局可变状态，资源清理与错误校验完整，设计令牌与亮暗主题符合规范；合并适配复用模式运行时扩展点，未复制或旁路新结构。
- P3 备注（不阻塞，后续票可优化）：预设 `defaultModelConfigId` 仅校验安全 ID，不校验模型是否存在；ChatPanel 未显式选模型时展示「默认模型/跟随全局」，但预设默认模型可能已生效；删除/恢复默认无二次确认框；主页置顶按钮点击发起对话仍归 ticket 11。

**结论：通过（ready-to-merge），可以合并。**
