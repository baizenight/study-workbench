# Ticket 19 附件、@ 引用与学习档案：实现与真机验收记录

> 记录实际执行过的检查与证据；未执行或受限项目明确标注，不把设计意图写成已通过。

## 范围与实现

1. **输入框附件**：`src/renderer/chat/ComposerAttachments.tsx` 提供 `+` 附件入口（隐藏 file input）、拖拽、粘贴截图/文件提取；`src/renderer/chat/usePendingAttachments.ts` 使用共享校验（`src/shared/attachments.ts`）支持图片以及 ticket 13 的 TXT/MD、PDF 文字层与 PPTX 文件类型，失败给出可读错误并允许移除待发送附件。发送请求将附件元数据提交给主进程，图片字节仅在本轮图片附件的模型请求中发送；文本、PDF、PPTX 正文仅由本轮显式引用触发的 `library_search` 工具读取。主进程 `FileChatAttachmentStore`（`src/main/backend/attachment-store.ts`）写入 `<workspace>/attachments/<id>`，`ChatMessage.attachments` 仅持久化元数据（不含二进制/base64）。
2. **图片附件多模态**：`AgentRuntimeModelConfig.capabilities` 从 `WorkbenchStore.resolveChatModel` 透传；`ai-sdk-agent-runtime.ts` 的 `toModelMessages` 将图片附件转为多模态 content parts（经服务商编码为 `image_url` + `data:image/*;base64,...`），文本附件正文不内联到模型消息，只通过本轮显式触发的 `library_search` 工具读取。未启用 `vision` 的模型在 `ChatRunManager`（resolveModel 之后、不调用执行器）与 AI SDK 适配器两处均给出统一可诊断错误 `模型「name」未启用视觉理解能力，无法理解图片附件，请在「个人 → 模型设置」中启用视觉理解或更换支持图片的模型`（`model-config`）。
3. **附件显式引用与出处**：`src/main/backend/material-references.ts` 只对显式 `@附件名` / `《附件名》` 或结构化引用（`kind: 'attachment'`）聚焦附件；复用 ticket 15 的 `createRetrievalTurn`（`library_search` 工具、不可信资料隔离提示 `untrusted: true`、`## 资料引用规则（本轮）`、`《资料名》· 定位` 与 `出处：` 兜底），预设关闭 `library-search` 时完全不列库、不注册工具、不追加规则；不存在的附件引用返回 `attachment-not-found` 领域错误。
4. **学习档案**：每个工作区初始化 `学习档案.md`（模板 `# 学习档案\n\n在这里记录你「学到哪了」。\n`，ticket 18 既有实现）；编辑复用 ticket 18 的 CodeMirror 编辑器与 `readMarkdownFile/saveMarkdownFile` 修订号机制；目录与修订号校验保证工作区隔离，测试覆盖 A 工作区编辑不影响 B 工作区。
5. **学习档案注入边界**：`detectExtraReferenceFocus` 只接受结构化 `kind: 'dossier'` / 正文 `@学习档案` / `《学习档案》`；未引用时不调用 `resolveDossier`、请求体不含档案内容与引用规则、不注册 `library_search`；即使正文明确要求“查资料库”（`allowAllEntries`），`allowedEntryIds` 也仅包含资料库条目，未引用的学习档案/附件不会被带入。引用时读取当前工作区档案进入合成资料，工具结果以不可信来源返回并输出 `《学习档案》· 定位` 出处；读取失败返回 `library-read-failed` 且不写入消息。
6. **统一 @ / 引用选择器**：`LibraryReferenceSelector.tsx` 在既有资料列表顶部加入「学习档案」，可选整份或段落；资料条目仍可选整份或消化产物段落。引用元数据 `ChatReference { kind?, entryId, locator? }` 持久化在用户消息上，发送时与文本一起进入本轮请求；消息气泡展示附件与引用元数据。

共享契约仅做加法：新增 `src/shared/attachments.ts`；`ChatReference` 增加可选 `kind`，`ChatMessage` 增加可选 `attachments`，`SendChatMessageRequest` 增加可选 `attachments`；`AgentRuntimeMessage` 增加可选 `attachments`，`AgentRuntimeModelConfig` 增加可选 `capabilities`；无新增 IPC 通道。材料检索协作把本轮可检索目录传给检索轮次，由检索轮次内部计算允许集合。

## 自动化测试

命令（工作树根目录，Node 22）：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
pnpm verify
```

实际结果（交付前执行，exit 0）：

- `tsc --noEmit`：通过。
- `vitest run`：**170 个测试文件 / 2559 个测试用例全部通过**（本轮返工交付命令）。
- `build:main` + `build:renderer`：通过。
- 本票新增/调整的专项覆盖：
  - 后端附件存储/校验/清理/重试/持久化：`tests/backend/chat-attachments.test.ts`（12 个用例，534 行）。
  - 后端图片多模态与附件引用/权限门控：`tests/backend/chat-attachment-references.test.ts`（11 个 `it` 加 9 个参数化用例，484 行）。
  - 后端学习档案注入边界/持久化重载/拒绝无效附件：`tests/backend/chat-dossier-references.test.ts`（9 个用例，428 行）。
  - 测试夹具：`tests/helpers/ticket19-chat-harness.ts`、`tests/helpers/ticket19-fixtures.ts`。
  - 渲染层真实 App + Workbench harness：`tests/renderer/chat-attachments-dossier.test.tsx`（6 个 `it` 加 2 个参数化用例，387 行）——`+` 入口添加图片+文本附件并发送、图片请求携带图片内容而文本附件正文不内联、附件元数据持久化、jsdom 合成拖拽与 paste 事件、非法类型/超限错误与移除、未引用学习档案不入请求 / 统一选择器引用第 2 段后进入请求并自动补齐 `《学习档案》· 第 2 段` 与 `出处：`、每个工作区学习档案模板与编辑隔离。
  - 既有测试更新：`tests/renderer/chat-workspace-layout.test.tsx` 与 `tests/renderer/chat-model-selector.test.tsx` 将“附件即将上线”占位改为可用的 `添加附件` 入口与新提示文案；`tests/renderer/chat-model-selector.test.tsx` 与 `tests/backend/workbench-chat-model.test.ts` 的 `request.model` / `resolveChatModel` 断言补上新增的 `capabilities` 字段。

## 真机 Electron 验收

先执行 `pnpm verify` 生成 `dist/` 与 `dist-electron/`，再运行：

```powershell
node scripts/verify-ticket19-ui.mjs --json
```

实际结果（本轮重新运行）：**5/5 项检查通过，3 张 1512x982 截图**；证据写入 `docs/ui/ticket19-evidence.json`，包含每个检查项、截图尺寸/字节/SHA-256、模拟服务请求体断言与诊断（无异常/控制台错误/日志错误/外部请求）。

检查项（全部通过）：

1. 构建并校验产物。
2. 创建本地 `openai` 兼容视觉模型配置并进入默认备考工作区；`学习档案.md` 初始模板存在；右侧栏打开学习档案后复用 CodeMirror 编辑器（截图 `ticket19-dossier-editor-dark-1512x982.png`）。
3. 在 Electron DOM 中点击 `+` 并拦截原生选择框，再 dispatch `change` 添加 `screenshot.png`，生成待发送附件 chip（截图 `ticket19-attachments-dark-1512x982.png`）；发送后本地 127.0.0.1 模拟服务捕获的模型请求体包含多模态图片 part 与 `data:image/png;base64,` / `image_url`；消息快照持久化附件元数据且不含 base64。拖拽和 paste 仅由 renderer 的 jsdom 合成事件测试覆盖。
4. 写入学习档案私有内容后：未引用时请求体不含 `SECRET`、不含 `资料引用规则` 且未注册 `library_search`；选择「学习档案」第 2 段并发送后验证不可信工具结果和应用补齐的档案出处，随后显式发送 `@notes.txt`，验证附件请求真实执行 `library_search`、工具结果定位为 `《notes.txt》· 第 1 段` 且最终模拟回答未预置出处；浅色主题截图为 `ticket19-reference-light-1512x982.png`。
5. 页面无外部请求、异常、控制台错误、日志错误或意外对话框。

补充说明：

- Electron 真机脚本第 3 项点击 `+` 后拦截原生选择框，再经 DOM file input 注入 PNG，覆盖入口、文件读取、预览、发送和真实 AI SDK 请求体。拖拽和 paste 由 renderer 的 jsdom 合成事件覆盖，未在真实 Electron 中操作系统文件拖入或系统剪贴板。
- 模拟服务使用 `scripts/lib/ticket19-verify/mock-openai.mjs`（仅监听 127.0.0.1，无真实网络/真实 Key）；当请求工具列表包含 `library_search` 时先返回 tool_call，最终模拟回答只返回普通正文，不预置“出处”，再由应用的 `finalizeAnswer` 补齐出处。请求记录保留真实收到的 `tool_choice` 字段。
- 运行期出现 AI SDK 官方 `AISDK_DEP_IMAGE_CONTENT_PART` 弃用警告（提示 `image` content part 未来改为 `file` part），当前仍正确生成 `image_url` + base64 图片内容；记录为遗留非阻塞项，未在运行期日志中产生错误（`diagnostics.logErrors = []`）。
- 学习档案应用内编辑的完整 CodeMirror 交互/保存/未保存保护/重启持久化已由 ticket 18 真机脚本 `scripts/verify-markdown-editor.mjs` 与既有测试覆盖；本票只复用既有编辑器与读写 IPC，未改动其实现。

## 两轴自审（Spec + Standards）

| 验收项 | 实现位置（文件:行） | 可复核测试/证据 | 状态 |
| --- | --- | --- | --- |
| 1. 附件入口/拖拽/粘贴/发送/持久化/校验/失败与取消/生命周期 | `src/renderer/chat/ComposerAttachments.tsx`、`src/renderer/chat/usePendingAttachments.ts`、`src/main/backend/attachment-store.ts` | `chat-attachments.test.ts`（12 项）；`chat-attachments-dossier.test.tsx`（6 个 `it` 加 2 个参数化用例，拖拽/paste 为 jsdom 合成事件）；真机检查 3 仅通过真实点击 `+` 后 DOM file input 注入验证发送 | 已实现；拖拽/paste 未做真机验证 |
| 2. 图片附件多模态与无能力模型可诊断 | `src/main/backend/ai-sdk-agent-runtime.ts:274`、`src/main/backend/agent-runtime.ts:107,112`、`src/main/backend/chat-run-manager.ts`（vision 门控）、`src/main/backend/workbench-store.ts:1351` | 后端多模态 HTTP 请求体测试（`image_url` + base64）、无 vision 抛 `model-config`、`ChatRunManager` 不调用执行器测试；真机检查 3 捕获真实 AI SDK 请求体 | 已实现 |
| 3. 显式引用附件按 ticket 15 规则带出处/隔离/权限/定位 | `src/main/backend/material-references.ts`、`src/main/backend/material-retrieval.ts`、`src/main/backend/retrieval-turn.ts`、`src/main/backend/explicit-reference-mentions.ts` | `chat-attachment-references.test.ts`（含边界、换行作用域、同名附件/档案回归）；真机检查 4 验证 `@notes.txt` 的 `library_search` 往返、工具来源定位与 `finalizeAnswer` 边界 | 已实现 |
| 4. 每工作区学习档案可编辑持久化、复用编辑器、工作区隔离 | 模板与初始化（ticket 18 `workbench-store.ts`）、`src/main/main.ts` 接入 `readMarkdownFile`、`src/renderer/chat/LibraryReferenceSelector.tsx` | `chat-attachments-dossier.test.tsx` 学习档案模板/编辑隔离用例；真机检查 2 打开 CodeMirror 编辑器截图；ticket 18 既有测试与真机脚本 | 已实现（复用 ticket 18） |
| 5. 学习档案未引用不注入、引用才进入 | 本轮材料检索协作与档案读取 | 后端测试、renderer 测试与真机检查 4 的真实请求体检查 | 以专项测试结果为准 |
| 6. 统一选择器（资料/消化段落/学习档案）与引用元数据持久化进请求 | `src/renderer/chat/LibraryReferenceSelector.tsx:130,236`、`src/renderer/chat/ChatProvider.tsx:241`、`src/shared/chat.ts:24`、`src/main/backend/chat-domain.ts`（`normalizeChatReferences` kind） | 渲染层测试 `:220`；后端引用元数据持久化/重载测试；真机检查 4 持久化 `references` 并进入工具回合 | 已实现 |

发现项与处理：

- P1：本轮第 2 次复审要求的共享显式提及解析、统一附件缺失错误码及文档校正已修复，并由专项回归测试覆盖；完整验证与 Electron 验收结果见上文。
- P2：本轮不处理审核记录中的 P2。

## 证据路径

- 证据 JSON：`docs/ui/ticket19-evidence.json`
- 截图：`docs/ui/screenshots/ticket19-dossier-editor-dark-1512x982.png`、`ticket19-attachments-dark-1512x982.png`、`ticket19-reference-light-1512x982.png`
- 真机脚本：`scripts/verify-ticket19-ui.mjs`；实现模块：`scripts/lib/ticket19-verify/cli.mjs`、`browser.mjs`、`pipeline.mjs`、`evidence.mjs`、`screenshots.mjs`、`mock-openai.mjs`
- 新增测试：`tests/backend/chat-attachments.test.ts`、`tests/backend/chat-attachment-references.test.ts`、`tests/backend/chat-dossier-references.test.ts`、`tests/renderer/chat-attachments-dossier.test.tsx`
