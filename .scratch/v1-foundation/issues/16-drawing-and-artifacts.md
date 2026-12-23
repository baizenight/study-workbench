# 16: 绘图与产物文件

**What to build:** 对话内绘图能力：可输出 Mermaid 图、SVG 图、函数图、几何图并在消息中直接渲染；可将绘图或生成内容保存为工作区**产物文件**；产物文件持久化在工作区中，可被查看与导出。绘图与产物写入作为应用内工具接入 `AgentRuntime`，按预设工具权限（绘图、产物文件写入）控制是否可用；渲染依赖本地打包资源，离线可用。

**Blocked by:** 03a：对话线程与 AgentRuntime 最小闭环；03b：工作界面渲染与布局骨架；03c：真实运行时与模型切换

**Status:** ready-to-merge

- [x] 可生成并在对话中渲染 Mermaid、SVG、函数图、几何图
- [x] 可将绘图/生成内容保存为工作区产物文件，重新打开可渲染，重启后仍在
- [x] 预设关闭「绘图」或「产物文件写入」权限时对应工具不可用
- [x] 渲染不依赖网络（本地打包）
- [x] 各绘图类型有可验证样例（fixtures 或单测）

## Comments

### PM 2026-12-23 审核结论：退回返工（needs-rework）

审核对象：分支 `ticket/16-drawing-and-artifacts`，提交 `1e34315`（`52c3e42` + `1e34315`，基于旧 master `cacc185`，未同步当前 `master`）。按 `docs/agents/review-standards.md` 完成 Spec 轴与 Standards 轴审查。结论：**两轴均需返工**，存在 2 项 P1 阻塞，暂不合并。

**独立验证**

- 在 ticket 16 工作树、Node 22 下运行 `pnpm verify`：通过（typecheck、120 个测试文件 / 1324 个用例、build；Vite 仅 index chunk 体积提示）。
- 定向复核：Spec 轴 11 个测试文件 / 138 用例、Standards 轴 19 个测试文件 / 177 用例均通过。
- `git merge-tree --write-tree --messages master ticket/16-drawing-and-artifacts`：退出码 1，**9 个文件冲突**：`src/main/backend/agent-runtime.ts`、`chat-run-manager.ts`、`chat-service.ts`、`src/main/main.ts`、`src/preload/api.ts`、`src/renderer/chat/ChatPanel.tsx`、`src/shared/contract.ts`、`tests/backend/ipc-contract.test.ts`、`tests/helpers/workbench-harness.ts`（master 已合入 ticket 04 预设系统、ticket 17 右栏文件查看；分支未包含）。
- 证据核对：`docs/ui/drawing-evidence.json` 12 项 `ok:true`；4 张截图均为 1512×982，4 个 fixtures 的字节数与 SHA-256 均与 `docs/evidence/ticket-16/README.md` 一致。真机未覆盖项 README 已如实标注：原生导出对话框未真机点击、真实外部模型工具调用未真机跑（由本地 HTTP/SSE 与 mock runtime 测试覆盖）；本轮 PM 未重放真机脚本。
- 范围与规范：`git diff cacc185..HEAD -- .scratch docs/agents AGENTS.md` 为空，无票外改动、无 scope creep；commit 均带 `(ticket 16)`；新增源码文件均 <500 行，新增 CSS 无硬编码色，依赖仅新增 `mermaid@13.0.0`、`dompurify@3.5.2`。

**Spec 轴：需要返工（验收项 1、2、4、5 成立；验收项 3 不成立）**

1. 对话内生成/渲染 Mermaid、SVG、函数图、几何图：通过。`ChatPanel.tsx:107` 启用 `SafeMarkdown drawings`，`render.tsx:281-293` 路由到 `DrawingBlock`；Mermaid/SVG 经 `sanitizeSvgMarkup` 后以 data URL `<img>` 渲染，函数/几何为纯函数场景+内联 SVG；工具经 `AgentRuntime` 注入 AI SDK。错误回退与空态有测试；真实外部模型未真机验证（已标注）。
2. 保存为工作区产物文件、重新打开可渲染、重启后仍在：通过。`ChatPanel` 一键保存与 `save_artifact` 工具经 `artifact-ipc`/`ArtifactService` 写入 `workspaces/<mode>/<workspaceId>/artifacts/`；`ArtifactPanel` 读取并按 kind 重渲染；`artifacts-restart.test.ts` 与真机脚本第三次启动后 4 个产物仍在并可重渲染。原生导出对话框未真机点击（已标注）。
3. 预设关闭「绘图」或「产物文件写入」权限时对应工具不可用：**不通过（P1-1）**。工具门控逻辑与 `ChatService` fail-closed 本身正确，但生产接线写死全开权限，与真实预设无关。
4. 渲染不依赖网络：通过。`mermaid@13.0.0`、`dompurify@3.5.2` 本地打包；Mermaid `securityLevel:'strict'`；`SafeMarkdown` 不加载外链图片；真机证据 153 条/36 条请求均本地资源，`externalRequests: []`、`externalResources: []`。
5. 各绘图类型有可验证样例：通过。`tests/fixtures/drawings/` 四个 fixture 均被单测/渲染/重启测试与验收脚本使用，哈希与 README 一致。

**Standards 轴：需要返工**

模块拆分总体合格：`src/shared/drawing/*` 纯函数分层，`ArtifactService` 复用 `SafeStoreFs` 与 `SerialQueue`，验收脚本拆为 ≤131 行小模块，测试以行为/公共接口为主；但存在以下两项阻塞。

**P1（阻塞，必须返工）**

- **P1-1｜生产预设权限接线错误，且与 master 预设系统重复/冲突（Spec + Standards）**
  - `src/main/main.ts:85-89,107-108` 定义并注入 `DEFAULT_BUILTIN_PRESET_TOOLS = { tools: ['library-search','drawing','artifact-write'] }`，`resolveToolPermissions` 忽略 scope/threadId 永远返回全开权限；注释自认待 04 接入。真实应用中通过预设关闭 `drawing` 或 `artifact-write` 不会禁用任何工具，验收项 3 不成立。
  - 分支基于 `cacc185`，不含 master 的 ticket 04：`master:src/shared/presets.ts` 已有 `PRESET_TOOL_IDS`/`PresetToolId`/`isPresetToolId`/`normalizeTools`（缺失→[]、非法抛「工具权限无效」、去重），`master:src/main/backend/chat-service.ts` 已通过 `resolvePreset` / `resolvePresetForThread` 一次解析线程所选预设并用于系统提示词段、默认模型与 `request.preset`，`master:src/main/main.ts` 已注入真实 `activePresetStore.getPreset`。分支另造 `src/shared/tool-permissions.ts:6-44` 与独立 `resolveToolPermissions` 路径，形成两个权限真相源/两次预设解析，合并后默认回退可能不一致；机械合并还会丢失 ticket 04 的提示词/默认模型接线或分支的 `artifactStore`/工具权限接线。
  - 测试只自证注入 seam：`tests/backend/drawing-tools-integration.test.ts:60,123,145,189` 注入假 `resolveToolPermissions`，全仓无测试引用 `DEFAULT_BUILTIN_PRESET_TOOLS` 或生产 `createChatService`，无真实 `PresetStore`/线程 `presetId` 门控链路。`docs/evidence/ticket-16/README.md:11,95-99` 关于“主进程显式注入默认内置预设解析器/与 04 一致”的表述超出实际能力。
  - **返工要求（P1-1）**：
    1. 在 ticket 16 工作树 `git merge master`（Node 22 PATH），解决上述 9 个冲突：保留 ticket 04 预设系统（预设提示词段、输出约束、默认模型、`selectPreset`、预设存储生命周期）、ticket 17 右栏文件查看、ticket 20 `ModeRuntimeRegistry`/探索模式及现有测试；`contract.ts`/`preload/api.ts`/`ChatPanel.tsx`/`ipc-contract.test.ts` 同时保留双方新增项；`workbench-harness.ts` 同时接入 presetStore、workspace-files、artifactService 的创建/重启/dispose 生命周期；`ipc-contract` 动态通道测试须同时覆盖 preset/workspace-files/artifact 通道。
    2. 删除 `DEFAULT_BUILTIN_PRESET_TOOLS` 常量解析器；`main.ts` 的 `createChatService` 改为注入真实 `resolvePreset: (presetId) => activePresetStore.getPreset(presetId)` 与 `artifactStore`；`ChatService.sendMessage/retryMessage` 只解析一次 `preset = await resolvePresetForThread(threadBefore)`，由 `toolPermissions = preset ? toolPermissionsFromPreset(preset) : []` 派生权限（无解析器/无预设 fail-closed），与系统提示词、默认模型、`request.preset` 同一来源；移除独立 `resolveToolPermissions` 解析路径（确需兼容可仅留单一来源适配层）。
    3. 复用 master `presets.ts` 的工具 ID/类型/归一化（`PRESET_TOOL_IDS`/`PresetToolId`/`isPresetToolId`，必要时增量导出 `normalizeTools` 或把 `toolPermissionsFromPreset(normalizeToolPermissions)` 收到 `presets.ts`），删除 `src/shared/tool-permissions.ts` 中重复的常量与校验，只保留极小适配函数或直接删除。
    4. 修正与实现相反的 fail-closed 注释：`src/main/backend/chat-service.ts:48`（省略时默认全开）、`chat-run-manager.ts:37`、`agent-runtime.ts:60`（省略视为全部启用）统一改为“缺省视为全部关闭”。
    5. 新增走真实 `PresetStore` 与线程 `presetId` 的集成测试：选择 `tools: []`、仅 `drawing`、仅 `artifact-write`、全开的预设后分别发送与重试，断言注入 AgentRuntime 的工具名集合与工具执行结果；覆盖所选预设被删除/找不到时回退默认预设的权限；并保留 `drawing-tools-integration.test.ts` 的边界用例（改造为真实预设驱动或保留单元层+新增集成层）。
    6. 同步更新 `docs/evidence/ticket-16/README.md` 的权限接线与修复记录描述；必要时补真机/脚本预设权限验证。完成后重跑 `pnpm verify` 与相关真机脚本，在分支提交（commit 带 `(ticket 16)`），不要修改票据文件。

- **P1-2｜SVG 安全策略三处重复实现且已发生漂移（Standards）**
  - 主进程 `src/main/backend/svg-safety.ts:6-44,72-161,201-228,239-265`、渲染端 `src/renderer/drawing/sanitize.ts:8-94,96-136,174-180` 各复制一套 `FORBIDDEN_TAGS`/`FORBIDDEN_ATTRS`、`isSafeUri`、XML 实体解码、CSS 转义/规范化/`hasOnlySafeCssUrls`、属性清理；共享校验 `src/shared/drawing/source-validation.ts:13-18,38-51` 又维护第三套 SVG 正则预检（`<script>`、`on*=`、`javascript:`、`foreignObject`、`iframe|object|embed`）。
  - 已观察到的漂移：主进程 `parseAttributes` 同时检查小写全名与 `localName`（`svg-safety.ts:201-208`，如 `xlink:onload`、`foo:action` 被拒），渲染端 `sanitize.ts:101-110` 只检查小写全名；主进程拒绝除 `xmlns:xlink` 外任意 `xmlns:*`（`svg-safety.ts:212-215`），渲染端不清除非标准 `xmlns:*`；不安全 `<style>`/`<image>` 主进程整份拒绝（`svg-safety.ts:239-265`），渲染端删除后接受（`sanitize.ts:174-180`）——同一 SVG 在保存/打开/导出与聊天渲染可能得到不同判定；`source-validation.ts` 的 `/\son[a-z]+\s*=/i`、`/javascript\s*:/i` 会误伤合法文本内容（如 `<text>javascript: 是协议</text>`），且仍是主进程完整规则的真子集。
  - 影响：安全边界需同时改三处，漏改即产生判定分叉或绕过风险；虽然当前 SVG 最终置于 `<img data:>` 且经 DOMPurify，未发现可直接执行脚本的利用链，仍属安全/架构阻塞项。
  - **返工要求（P1-2）**：抽出平台无关的单一共享策略模块（如 `src/shared/svg-policy.ts`），集中禁用标签/属性、`isSafeSvgUri`、实体解码、CSS 规范化与 URL 检查、命名空间/事件属性判定；主进程 `svg-safety.ts` 与渲染端 `sanitize.ts` 只调用该模块，不再各自复制规则；`source-validation.ts` 仅保留空值/NUL/长度/基本 `svg` 标签等输入约束，删除第三套正则安全规则（结构安全交给统一策略 + XML 解析/DOMPurify）；补跨端一致性回归测试（命名空间事件属性 `xlink:onload`/`foo:action`、`xmlns:foo`、不安全 `<style>`/`<image>`、含 `javascript:` 的合法文本、默认安全 SVG），断言主进程校验与渲染消毒采用同一口径，并跑通 `pnpm verify`。

**P2（非阻塞 backlog，本轮不要求完成）**

1. 输入校验重复：`src/main/backend/builtin-tools.ts:345-359` 的 `save_artifact` 校验与 `artifact-service.ts:106-132` 的 `normalizeSaveInput` 重复；`artifact-ipc.ts:48-55` 的 `parseScopePayload` 与 `artifact-service.ts:75-86` 的 `parseScope` 严格度不同。抽到共享 helper。
2. 类型标签映射在 `ArtifactPanel.tsx:12-18`、`ChatPanel.tsx:35-40`、`DrawingBlock.tsx:9-14` 多处维护，可收口到 `shared/artifacts.ts`/`shared/drawings.ts`。
3. `src/renderer/artifacts/artifacts.css:1-36` 复制了 `src/renderer/styles/app.css:2152-2177` 的 modal 样式，建议复用基础类。
4. 测试假产物存储重复（`builtin-tools-safety.test.ts:11-27`、`drawing-tools-integration.test.ts:35-55`、`builtin-tools.test.ts`、`mock-agent-runtime-tools.test.ts`），可抽 `tests/helpers/fake-artifact-store.ts`；`tests/shared/drawings.test.ts` 约 707 行混合五类测试，建议按职责拆分。
5. 错误回显可能带本地绝对路径：`artifact-service.ts:181,289,336` 未捕获的 FS 异常与 `artifact-ipc.ts:118` 拼接的 `shell.openPath` 失败详情，经 `getUserFacingErrorMessage` 仍可能直接展示；建议在服务层映射领域错误并清洗路径。
6. `MermaidDiagram.tsx:68-81` 每个实例在 `document.documentElement` 挂一个 `MutationObserver`（N 个图 N 个 observer，任意 class/style 变化触发全部重渲染）；`:83-118` 流式未闭合代码块每个 token 都触发 `mermaid.initialize/render`。建议共享主题监听/防抖渲染，并补增量流式 chunk 测试（现有 `chat-drawings.test.tsx` 仅单 chunk 完整 Markdown）。
7. 异步竞态：`DrawingBlock.tsx:65-84` 的 `handleSave` 与 `ArtifactPanel.tsx:184-244` 的 `handleExport`/`handleOpen` 无请求令牌/卸载/作用域切换保护，旧 Promise 完成可能写入错误状态，建议接入 request id 并可补测试。
8. `FunctionGraphView.tsx:31-52` 与 `GeometryFigureView.tsx:35-57` 先用解析函数归一化一次，`scene.ts:27-30,119-122` 内部又归一化/编译一次，可传已归一化 spec。
9. 产品边界待 PM 明确：聊天 UI 手动「保存为产物」按钮始终注入（`ChatPanel.tsx:91-103,107`），`DrawingBlock.tsx:70,93-104` 有回调即显示，`artifact-ipc.ts`/`artifact-service.ts` 不校验预设 `artifact-write`；AgentRuntime 工具本身已受控，符合验收项字面，但需决定关闭产物写入是否也禁止手动保存/导出。
10. 无活动线程时产物面板入口不可达：`ChatPanel.tsx:317-330` 的「产物文件」按钮只在 `activeThread !== null` 的 header 渲染（面板 `:493-499` 仅依赖 scope），删光线程后无法查看已有产物，建议入口提升到工作区级。
11. UI 保存使用固定通用标题（`ChatPanel.tsx:35-40,97`），忽略函数/几何 JSON 内 `title`，多张图只靠 `-2/-3` 后缀区分；函数表达式不支持隐式乘法、`π`/`×`/`÷`/全角符号，`builtin-tools.ts:136-189` 工具描述未说明，易导致真实模型调用失败，建议补充描述或增加兼容。

**结论：功能主体（验收项 1、2、4、5）通过，但 P1-1 使验收项 3 生产不成立，P1-2 为 SVG 安全策略重复漂移；两轴均需返工，暂不合并。请施工会话按 P1-1、P1-2 返工范围修复并在分支提交（带 `(ticket 16)`，勿改票据文件），返回后 PM 按两轴复审。**

### PM 2026-12-23 复审结论：两轴通过（ready-to-merge）

复审对象：分支 `ticket/16-drawing-and-artifacts` 提交 `328b764`（`fix: merge master and resolve P1-1/P1-2 rework (ticket 16)`），已合并当前 `master`（`7088329`），`git merge-tree --write-tree master HEAD` 无冲突；`git merge-base master HEAD` = `7088329`。相对 master：87 文件 +11876/-58，全部属于本票与其必要集成/证据；`git diff master..HEAD -- .scratch docs/agents AGENTS.md` 为空，票文件与流程文档未改；工作树干净，commit 带 `(ticket 16)`。

**独立验证**

- 在 ticket 16 工作树、Node 22 下运行 `pnpm verify`：**通过（EXITCODE=0）**；`tsc --noEmit` 通过；vitest **130 个测试文件 / 1418 个用例全部通过**（88.03s）；renderer build 通过（仅既有大 chunk 体积提示）。
- 定向复核 P1-1：`DEFAULT_BUILTIN_PRESET_TOOLS` 与旧 `resolveToolPermissions` 路径已删除，`src/shared/tool-permissions.ts` 已删除；`shared/presets.ts` 为工具 ID/类型/归一化单一来源（增量导出 `ToolPermissions`、`ALL_TOOL_PERMISSIONS`、`normalizeTools`、`toolPermissionsFromPreset`、`isToolPermissionEnabled`）；`main.ts` 注入真实 `resolvePreset: (presetId) => activePresetStore.getPreset(presetId)` 与 `artifactStore`，保留 ticket 04 预设存储/IPC/生命周期、ticket 17 右栏与 ticket 20 模式运行时；`chat-service.ts` 在 `sendMessage`/`retryMessage` 各仅解析一次 `resolvePresetForThread`，由 `preset.tools` 派生 `toolPermissions`（无解析器/无预设 fail-closed），与系统提示词、默认模型、`request.preset` 同源；三处 fail-closed 注释已修正。`tests/backend/drawing-tools-integration.test.ts` 改为真实 `openPresetStore` + 线程 `presetId` 驱动，覆盖未注入解析器 fail-closed、`tools: []`、仅 `drawing`、仅 `artifact-write`、全开、删除预设回退默认预设、重试前更新预设权限等 7 个用例；`tests/backend/ipc-contract.test.ts` 覆盖 preset/workspace-files/artifact 全通道；`workbench-harness.ts` 接入 artifact 服务与导出/重启/dispose 生命周期。
- 定向复核 P1-2：新增平台无关 `src/shared/svg-policy.ts`（228 行）作为 SVG 安全策略单一来源；主进程 `svg-safety.ts`（181 行）与渲染端 `sanitize.ts`（121 行）均只调用共享策略，渲染端改为 DOMParser 预检 + DOMPurify + 复检、不合规返回 null（不再静默删除后接受），与主进程判定口径一致；`shared/drawing/source-validation.ts` 删除第三套 SVG 正则安全规则，仅保留类型/空/NUL/长度/基本 `<svg>` 结构校验，不再误伤合法文本中的 `javascript:`；新增 `tests/renderer/svg-policy-consistency.test.tsx`（104 行）跨端断言 `xlink:onload`、`foo:action`、`xmlns:foo`、不安全 `<style>`/`<image>`、危险 style 属性等双向拒绝，安全 SVG 与含 `javascript:` 文本双向接受；全仓无重复安全常量/规则定义。
- 证据核对：`docs/evidence/ticket-16/README.md` 已更新（自动化 130 文件/1418 用例、真机 12/12、返工修复记录及未覆盖项）；`docs/ui/drawing-evidence.json` 为 `ok:true`、12 项 checks；4 张 1512×982 截图字节数与 SHA-256 均与 README 一致；JSON 中 `externalRequests: []`、`externalResources: []`。

**验收项复核（全部通过）**

1. 可生成并在对话中渲染 Mermaid、SVG、函数图、几何图：通过（`SafeMarkdown drawings` → `DrawingBlock` 四类视图；工具经 `AgentRuntime` 注入 AI SDK；本地 HTTP/SSE 与 mock runtime 测试、真机证据 12/12）。
2. 保存为工作区产物文件、重新打开可渲染、重启后仍在：通过（聊天一键保存与 `save_artifact` → `ArtifactService` 写入 `workspaces/<mode>/<workspaceId>/artifacts/`；`ArtifactPanel` 按 kind 重渲染；`artifacts-restart.test.ts` 与真机第三次启动验证持久化；导出取消/失败路径由 IPC/测试覆盖，原生对话框未真机点击已在 README 标注）。
3. 预设关闭「绘图」或「产物文件写入」权限时对应工具不可用：通过（**P1-1 已修复**；生产 `main.ts` 接入真实预设解析，`ChatService` 发送/重试由同一次 `resolvePresetForThread` 的 `preset.tools` 派生工具权限，真实 `PresetStore`+线程 `presetId` 集成测试验证各权限组合与重试更新）。
4. 渲染不依赖网络：通过（本地打包 `mermaid@13.0.0`、`dompurify@3.5.2`；`securityLevel:'strict'`；`SafeMarkdown` 不加载外链图片；真机证据外部请求 0）。
5. 各绘图类型有可验证样例：通过（4 个 fixtures 与单测/渲染/重启/验收脚本覆盖，哈希与 README 一致）。

**Standards 轴复核：通过**

P1-1 重复契约/双解析路径已消除并与 master 预设系统、模式运行时、右栏查看整合，冲突全部解决，`ipc-contract`/`workbench-harness` 生命周期完整；P1-2 三份 SVG 安全策略已收口为共享 `svg-policy.ts` 并有跨端一致性回归。上一轮 P2 backlog 仍作为非阻塞项记录在下方，不阻塞本票合并。真机未覆盖项（原生导出对话框未点击、真实外部模型工具调用未真机跑、预设权限门控仅集成测试未做真机探测）已如实标注，不影响验收。

**结论：两轴均通过，勾选全部验收项，状态改为 ready-to-merge，进入合并关闭流程。**
