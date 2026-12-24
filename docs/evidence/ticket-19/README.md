# Ticket 19 附件、@ 引用与学习档案：实现与真机验收记录

> 记录实际执行过的检查与证据；未执行或受限项目明确标注，不把设计意图写成已通过。

## 范围与实现

1. **输入框附件**：`src/renderer/chat/ComposerAttachments.tsx` 提供 `+` 附件入口（隐藏 file input）、拖拽、粘贴截图/文件提取；`ChatProvider.tsx` 的 `addAttachmentFiles` 使用共享校验（`src/shared/attachments.ts`）限制类型（PNG/JPEG/WebP/GIF 图片、TXT/Markdown 文本）、单文件大小（图片 5 MB / 文本 1 MB）、总数 5 个与总大小 8 MB，失败给出可读错误并允许移除待发送附件。消息发送时附件字节随请求上送，主进程 `FileChatAttachmentStore`（`src/main/backend/attachment-store.ts`）写入 `<workspace>/attachments/<id>`，`ChatMessage.attachments` 仅持久化元数据（不含二进制/base64）；发送失败在落盘消息前清理已保存文件，跨工作区读取被拒绝。
2. **图片附件多模态**：`AgentRuntimeModelConfig.capabilities` 从 `WorkbenchStore.resolveChatModel` 透传；`ai-sdk-agent-runtime.ts` 的 `toModelMessages` 将图片附件转为多模态 content parts（经服务商编码为 `image_url` + `data:image/*;base64,...`），文本附件以带标签的文本片段进入本轮请求。未启用 `vision` 的模型在 `ChatRunManager`（resolveModel 之后、不调用执行器）与 AI SDK 适配器两处均给出统一可诊断错误 `模型「name」未启用视觉理解能力，无法理解图片附件，请在「个人 → 模型设置」中启用视觉理解或更换支持图片的模型`（`model-config`）。
3. **附件显式引用与出处**：`src/main/backend/material-references.ts` 只对显式 `@附件名` / `《附件名》` 或结构化引用（`kind: 'attachment'`）聚焦附件；复用 ticket 15 的 `createRetrievalTurn`（`library_search` 工具、不可信资料隔离提示 `untrusted: true`、`## 资料引用规则（本轮）`、`《资料名》· 定位` 与 `出处：` 兜底），预设关闭 `library-search` 时完全不列库、不注册工具、不追加规则；不存在的附件引用返回 `attachment-not-found` 领域错误。
4. **学习档案**：每个工作区初始化 `学习档案.md`（模板 `# 学习档案\n\n在这里记录你「学到哪了」。\n`，ticket 18 既有实现）；编辑复用 ticket 18 的 CodeMirror 编辑器与 `readMarkdownFile/saveMarkdownFile` 修订号机制；目录与修订号校验保证工作区隔离，测试覆盖 A 工作区编辑不影响 B 工作区。
5. **学习档案注入边界**：`detectExtraReferenceFocus` 只接受结构化 `kind: 'dossier'` / 正文 `@学习档案` / `《学习档案》`；未引用时不调用 `resolveDossier`、请求体不含档案内容与引用规则、不注册 `library_search`；即使正文明确要求“查资料库”（`allowAllEntries`），`allowedEntryIds` 也仅包含资料库条目，未引用的学习档案/附件不会被带入。引用时读取当前工作区档案进入合成资料，工具结果以不可信来源返回并输出 `《学习档案》· 定位` 出处；读取失败返回 `library-read-failed` 且不写入消息。
6. **统一 @ / 引用选择器**：`LibraryReferenceSelector.tsx` 在既有资料列表顶部加入「学习档案」，可选整份或段落；资料条目仍可选整份或消化产物段落。引用元数据 `ChatReference { kind?, entryId, locator? }` 持久化在用户消息上，发送时与文本一起进入本轮请求；消息气泡展示附件与引用元数据。

共享契约仅做加法：新增 `src/shared/attachments.ts`；`ChatReference` 增加可选 `kind`，`ChatMessage` 增加可选 `attachments`，`SendChatMessageRequest` 增加可选 `attachments`；`AgentRuntimeMessage` 增加可选 `attachments`，`AgentRuntimeModelConfig` 增加可选 `capabilities`；无新增 IPC 通道。`retrieval-turn.ts` 仅增加可选 `allowedEntryIds` 白名单参数（不改变原有调用语义）。

## 自动化测试

命令（工作树根目录，Node 22）：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
pnpm verify
```

实际结果（交付前执行，exit 0）：

- `tsc --noEmit`：通过。
- `vitest run`：**168 个测试文件 / 2538 个测试用例全部通过**（约 94s）。
- `build:main` + `build:renderer`：通过。
- 本票新增/调整的专项覆盖：
  - 后端附件存储/校验/清理/重试/持久化：`tests/backend/chat-attachments.test.ts`（7 个用例，423 行）。
  - 后端图片多模态与附件引用/权限门控：`tests/backend/chat-attachment-references.test.ts`（9 个用例，404 行）。
  - 后端学习档案注入边界/持久化重载/拒绝无效附件：`tests/backend/chat-dossier-references.test.ts`（9 个用例，467 行）。
  - 测试夹具：`tests/helpers/ticket19-chat-harness.ts`、`tests/helpers/ticket19-fixtures.ts`。
  - 渲染层真实 App + Workbench harness：`tests/renderer/chat-attachments-dossier.test.tsx`（4 个用例）——`+` 入口添加图片+文本附件并发送、请求携带字节与持久化元数据、拖拽文件与粘贴截图、非法类型/超限错误与移除、未引用学习档案不入请求 / 统一选择器引用第 2 段后进入请求并自动补齐 `《学习档案》· 第 2 段` 与 `出处：`、每个工作区学习档案模板与编辑隔离。
  - 既有测试更新：`tests/renderer/chat-workspace-layout.test.tsx` 与 `tests/renderer/chat-model-selector.test.tsx` 将“附件即将上线”占位改为可用的 `添加附件` 入口与新提示文案；`tests/renderer/chat-model-selector.test.tsx` 与 `tests/backend/workbench-chat-model.test.ts` 的 `request.model` / `resolveChatModel` 断言补上新增的 `capabilities` 字段。

## 真机 Electron 验收

先执行 `pnpm verify` 生成 `dist/` 与 `dist-electron/`，再运行：

```powershell
node scripts/verify-ticket19-ui.mjs --skip-build
```

实际结果（exit 0）：**5/5 项检查通过，3 张 1512x982 截图**；证据写入 `docs/ui/ticket19-evidence.json`，包含每个检查项、截图尺寸/字节/SHA-256、模拟服务请求体断言与诊断（无异常/控制台错误/日志错误/外部请求）。

检查项（全部通过）：

1. 构建并校验产物。
2. 创建本地 `openai` 兼容视觉模型配置并进入默认备考工作区；`学习档案.md` 初始模板存在；右侧栏打开学习档案后复用 CodeMirror 编辑器（截图 `ticket19-dossier-editor-dark-1512x982.png`）。
3. 经 `+` 附件入口（真实 file input + DataTransfer）添加 `screenshot.png` 并生成待发送附件 chip（截图 `ticket19-attachments-dark-1512x982.png`）；发送后本地 127.0.0.1 模拟服务捕获的请求体包含多模态图片 part 与 `data:image/png;base64,` / `image_url`；消息快照持久化 `attachments[0] = { name: 'screenshot.png', kind: 'image', ... }` 且不含 base64。
4. 写入学习档案私有内容后：未引用时发送“今天适合复习什么？”，模拟服务捕获请求体不含 `SECRET`、不含 `资料引用规则`、未注册 `library_search`；通过引用选择器选择「学习档案」→「第 2 段」，浅色主题下截图 `ticket19-reference-light-1512x982.png`；发送后系统提示词含 `资料引用规则`、注册 `library_search`，工具往返请求体包含 `SECRET` 与 `untrusted` 标记，助手回答包含 `《学习档案》· 第 2 段` 与 `出处：`，用户消息引用元数据持久化为 `{ entryId: 'dossier', kind: 'dossier', locator: '第 2 段' }`。
5. 页面无外部请求、异常、控制台错误、日志错误或意外对话框。

补充说明：

- Electron 真机脚本第 3 项实际通过 `+` 附件入口的真实 file input 注入 PNG 覆盖“附件入口 + 多模态请求体”；**系统剪贴板粘贴截图**由 `tests/renderer/chat-attachments-dossier.test.tsx` 的 paste 事件测试覆盖（Chromium 原生剪贴板内容无法在无头脚本中稳定注入，未在 Electron 脚本中重复）。
- 模拟服务使用 `scripts/lib/ticket19-verify/mock-openai.mjs`（仅监听 127.0.0.1，无真实网络/真实 Key）；当请求工具列表包含 `library_search` 时先返回 tool_call，再在工具结果回合返回带出处的最终回答，验证真实 `ToolLoopAgent` 工具往返与 `finalizeAnswer` 出处补齐。
- 运行期出现 AI SDK 官方 `AISDK_DEP_IMAGE_CONTENT_PART` 弃用警告（提示 `image` content part 未来改为 `file` part），当前仍正确生成 `image_url` + base64 图片内容；记录为遗留非阻塞项，未在运行期日志中产生错误（`diagnostics.logErrors = []`）。
- 学习档案应用内编辑的完整 CodeMirror 交互/保存/未保存保护/重启持久化已由 ticket 18 真机脚本 `scripts/verify-markdown-editor.mjs` 与既有测试覆盖；本票只复用既有编辑器与读写 IPC，未改动其实现。

## 两轴自审（Spec + Standards）

| 验收项 | 实现位置（文件:行） | 可复核测试/证据 | 状态 |
| --- | --- | --- | --- |
| 1. 附件入口/拖拽/粘贴/发送/持久化/校验/失败与取消/生命周期 | `src/shared/attachments.ts:81`、`src/main/backend/attachment-store.ts:49`、`src/main/backend/chat-service.ts:345`、`src/main/backend/chat-domain.ts:182`、`src/renderer/chat/ComposerAttachments.tsx:12,38`、`src/renderer/chat/ChatPanel.tsx:513,614`、`src/renderer/chat/ChatProvider.tsx:300` | 后端拆分后的附件测试（存储隔离、校验、清理、仅附件发送、无 store 失败、重试、重载持久化）；渲染层 `chat-attachments-dossier.test.tsx:143,185`；真机检查 3 | 已实现 |
| 2. 图片附件多模态与无能力模型可诊断 | `src/main/backend/ai-sdk-agent-runtime.ts:274`、`src/main/backend/agent-runtime.ts:107,112`、`src/main/backend/chat-run-manager.ts`（vision 门控）、`src/main/backend/workbench-store.ts:1351` | 后端多模态 HTTP 请求体测试（`image_url` + base64）、无 vision 抛 `model-config`、`ChatRunManager` 不调用执行器测试；真机检查 3 捕获真实 AI SDK 请求体 | 已实现 |
| 3. 显式引用附件按 ticket 15 规则带出处/隔离/权限/定位 | `src/main/backend/material-references.ts:46`、`src/main/backend/chat-service.ts:678`、`src/main/backend/retrieval-turn.ts`（`allowedEntryIds`） | 后端附件引用测试（文本/图片定位、`untrusted`、`library-search` 关闭门控、不存在附件 `attachment-not-found`、未引用附件不在允许来源）；渲染层测试；真机检查 4 工具往返 | 已实现 |
| 4. 每工作区学习档案可编辑持久化、复用编辑器、工作区隔离 | 模板与初始化（ticket 18 `workbench-store.ts`）、`src/main/main.ts:166` 接入 `readMarkdownFile`、`src/renderer/chat/LibraryReferenceSelector.tsx:65` | `chat-attachments-dossier.test.tsx:288`（模板/编辑/A 不污染 B）；真机检查 2 打开 CodeMirror 编辑器截图；ticket 18 既有测试与真机脚本 | 已实现（复用 ticket 18） |
| 5. 学习档案未引用不注入、引用才进入 | `src/main/backend/material-references.ts:46`、`src/main/backend/chat-service.ts:678`、`retrieval-turn.ts` allowedEntryIds | 后端测试（未提及不调用 `resolveDossier`、请求无内容/无工具；结构化/`《学习档案》`/allowAllEntries 边界/读取失败）；渲染层测试 `:220`；真机检查 4 检查请求体 | 已实现 |
| 6. 统一选择器（资料/消化段落/学习档案）与引用元数据持久化进请求 | `src/renderer/chat/LibraryReferenceSelector.tsx:130,236`、`src/renderer/chat/ChatProvider.tsx:241`、`src/shared/chat.ts:24`、`src/main/backend/chat-domain.ts`（`normalizeChatReferences` kind） | 渲染层测试 `:220`；后端引用元数据持久化/重载测试；真机检查 4 持久化 `references` 并进入工具回合 | 已实现 |

发现项与处理：

- P1：无。
- P2（已处理）：① 原 1530 行后端测试文件已按职责拆分为 `chat-attachments.test.ts`（423 行）、`chat-attachment-references.test.ts`（404 行）、`chat-dossier-references.test.ts`（467 行）与共享夹具 `tests/helpers/ticket19-fixtures.ts`，全部 25 个用例通过；② 附件读取失败路径曾重复调用清理，已用 `savedCleaned` 标记确保只清理一次；③ 旧占位测试假设“附件按钮永远禁用”，已更新为可用入口的新行为断言。
- P2（遗留非阻塞）：AI SDK 图片 content part 弃用警告（功能正确、测试与真机请求体均通过，升级 AI SDK 时可迁移为 `file` part）；`ChatService`/`ChatProvider` 为既有超 500 行文件，本次只在必要处增量修改，未做票外重构；引用选择器当前对资料/消化段落/学习档案统一选择，附件通过 `@附件名` 或引用元数据进入（选择器未列出附件，符合票面 6 的范围）。

## 证据路径

- 证据 JSON：`docs/ui/ticket19-evidence.json`
- 截图：`docs/ui/screenshots/ticket19-dossier-editor-dark-1512x982.png`、`ticket19-attachments-dark-1512x982.png`、`ticket19-reference-light-1512x982.png`
- 真机脚本：`scripts/verify-ticket19-ui.mjs`、`scripts/lib/ticket19-verify/mock-openai.mjs`
- 新增测试：`tests/backend/chat-attachments.test.ts`、`tests/backend/chat-attachment-references.test.ts`、`tests/backend/chat-dossier-references.test.ts`、`tests/renderer/chat-attachments-dossier.test.tsx`
