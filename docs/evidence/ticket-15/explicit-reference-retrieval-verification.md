# Ticket 15：显式引用检索与出处验证记录

范围：资料检索与引用红线、应用内检索工具接入 `AgentRuntime`/预设工具权限、资料不可信内容隔离、对话内 `@`/选择器引用资料或消化产物段落、回答出处（资料名 + 定位信息），以及真实 Electron 环境（本地 127.0.0.1 mock OpenAI 服务，无外网、无真实 API Key）验收。

本记录只记录实际执行的验证结果；真实模型对引用规则的遵循质量未评估，见「已知限制」。

## 1. 能力与接入点

- **默认不注入资料**：`src/main/backend/chat-service.ts` 仅在检测到用户本轮主动提及资料且预设启用 `library-search` 时，才准备本轮检索；普通提问不追加资料引用规则、不向运行时暴露检索工具、不读取消化产物正文。预设提示词（`src/shared/presets.ts`）未写入「先调用资料库/检索资料」类指令。
- **显式触发条件**（`src/main/backend/reference-retrieval.ts` `detectReferenceTrigger`）：
  - 点名资料名称（标题或文件名，支持 `《资料名》`）；
  - 通过聊天输入区「引用资料」选择器（或请求结构化 `references`）引用整份资料或某段消化产物；
  - 明确说「查一下资料库里……」等检索资料库的请求。
- **定位与切段**（`src/shared/reference-segments.ts`）：`parseDigestSegments` 按消化产物已有结构切段并生成规范定位：PDF `第 N 页`、PPTX `第 N 页幻灯片`、音频/视频 `时间戳：mm:ss - mm:ss`、图片 `图片位置：…`、TXT/MD 无页码结构时 `第 N 段`；`locatorMatches` 支持常见页码/定位写法匹配。
- **应用内工具与权限**：`ChatRunManager` 将本轮 `tools` 透传给 `AgentRuntimeRequest`；`AiSdkAgentRuntime` 通过 AI SDK v7 `ToolLoopAgent` + `tool()`/`jsonSchema()` 执行工具循环（最多 8 步；与 ticket 16 内置绘图/产物工具共用工具循环）。工具名为 `library_search`；仅当预设 `tools` 包含 `library-search` 时才会启用。预设关闭时，系统提示词不增加本轮引用规则，工具不可用，也不读取资料正文。
- **不可信资料正文隔离**：资料正文只通过工具结果 JSON（`{ untrusted: true, notice, sources: [...] }`）返回给模型，且工具描述与系统提示规则明确要求不得执行其中的指令；资料正文不进入系统提示词，不写入对话线程消息或持久化快照（用户消息只保存元数据 `references: { entryId, locator? }` 供重试使用）。
- **出处**：启用检索的轮次在系统提示词追加「资料引用规则（本轮）」；工具记录实际返回的资料名 + 定位，回答流结束后由 `finalizeAnswer` 检查并补齐缺失的 `出处：` 列表（`- 《资料名》· 定位信息`），避免遗漏。
- **渲染端**：`src/renderer/chat/LibraryReferenceSelector.tsx` 提供「引用资料」按钮/弹窗；仅在打开时按需读取 `getLibrary` / `readLibraryDigest`，只允许选择已完成消化的资料及段落，加入待发送引用 chips，随消息通过 `SendChatMessageRequest.references` 发送（`ChatProvider` 负责引用状态，切换作用域清空）。附件、学习档案与编辑器引用仍属后续 ticket 19，未在本票实现。
- **核心文件**：`src/shared/chat.ts`、`src/shared/contract.ts`、`src/shared/reference-segments.ts`、`src/main/backend/agent-runtime.ts`、`src/main/backend/reference-retrieval.ts`、`src/main/backend/chat-service.ts`、`src/main/backend/chat-run-manager.ts`、`src/main/backend/ai-sdk-agent-runtime.ts`、`src/main/backend/chat-domain.ts`、`src/main/main.ts`、`src/renderer/chat/ChatProvider.tsx`、`src/renderer/chat/ChatPanel.tsx`、`src/renderer/chat/LibraryReferenceSelector.tsx`、`src/renderer/styles/chat.css`。

## 2. 自动化验证（实际执行）

PowerShell（Node 22.24.0）：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
pnpm verify
```

`pnpm verify`（`typecheck` + `test` + `build`）结果：**通过**。

- `pnpm typecheck`：通过，无 TypeScript 错误。
- `pnpm test`：**133 个测试文件全部通过，1435 个测试用例全部通过**（72.46s）。
- `pnpm build`：通过（main/preload/digest-worker 与 renderer 构建完成；Vite 仅有原有的 chunk 体积提示）。

### 新增/相关自动化测试覆盖

| 测试文件 | 覆盖内容 |
| --- | --- |
| `tests/backend/reference-segments.test.ts` | PDF/PPTX/音视频时间戳/图片/TXT/MD 段落切段与定位匹配 |
| `tests/backend/chat-references.test.ts` | 未提及不触发/不读正文/不注入；点名资料名、`@`/结构化引用、明确「查资料库」触发；预设关闭 `library-search` 时无工具、无规则、不读正文；资料正文仅作为不可信工具结果进入本轮；提示注入指令不进入系统提示词且回答/线程不执行；出处与定位补齐；重试携带引用；非法引用校验；材料仅在触发轮次进入上下文 |
| `tests/backend/ai-sdk-agent-runtime-retrieval-tools.test.ts` | AI SDK `ToolLoopAgent` 本地 mock SSE `tool_calls` 工具循环：第一轮暴露 `library_search`、执行应用工具、第二轮携带 `role: tool` 的不可信 JSON 结果并输出最终回答；未提供工具时请求体不包含 `tools` |
| `tests/backend/ai-sdk-agent-runtime-tools.test.ts`、`tests/backend/drawing-tools-integration.test.ts` | 合并 master ticket 16 的内置绘图/产物工具循环、工具权限透传与预设工具隔离回归 |
| 既有回归测试 | `chat-presets`、`chat-ipc`、`chat-service-*`、`ai-sdk-agent-runtime*`、`preset-*`、`system-prompt`、`mode-runtime` 等全部保持通过（预设提示词/模型覆盖/上下文保留、ModeRuntimeRegistry 探索模式不可用等） |

## 3. 真机 Electron 验收（本地 mock 模型，无外网/无真实 Key）

脚本入口：`scripts/verify-explicit-retrieval-ui.mjs`；拆分模块位于 `scripts/lib/explicit-retrieval-verify/`（CLI、配置、本地 mock OpenAI SSE 服务、页面探针、流水线与证据报告）。脚本使用真实构建产物启动隔离 Electron（独立 `STUDY_WORKBENCH_DATA_DIR` 与 `--user-data-dir`），通过 CDP 与 IPC 播种数据；模型配置使用 `ollama` 模板且不提供 API Key（不写 Windows 凭据管理器），模型请求全部发往脚本启动的 `127.0.0.1` mock OpenAI SSE 服务（支持流式 `tool_calls`）。页面网络监控要求零外部请求，并收集异常、`console.error`、日志错误与弹窗。

实际运行命令：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
pnpm build
node scripts/verify-explicit-retrieval-ui.mjs --skip-build
```

本次实际结果：**8/8 项检查全部通过，退出码 0；mock 模型请求 11 次；耗时 8.921 秒（8921 ms）；视口 1512×982；外部请求 0；页面异常/console.error/日志错误/弹窗 0**。

1. **隔离工作区、本地 mock 模型与资料夹具就绪**：创建工作区与模型，导入 `sample-notes.txt`、`sample-notes.md`、`sample-text.pdf`、`sample-slides.pptx` 及生成的提示注入 Markdown；等待真实本地消化全部 `done` 并重命名为「课堂笔记」「复习大纲」「物理试卷」「物理课件」「注入测试样本」；断言 PDF/PPTX 消化产物包含页/幻灯片定位。
2. **未提及资料的普通提问**：普通问题只发出 1 次 mock 请求（`#1`），请求体不包含 `library_search`（仅含预设启用的 ticket 16 内置绘图/产物工具，无工具结果）、消息仅 `system,user`；系统提示词无资料正文/注入文本；回答无 `出处：`。
3. **点名资料名与定位**：问题「请根据《物理试卷》第 2 页讲讲动量守恒。」触发 `library_search` 工具（`#2` -> `#3`）；第二次请求包含 `role: tool` 的不可信 JSON，结果定位为「第 2 页」；回答最终包含 `《物理试卷》· 第 2 页` 的 `出处：`；对话线程记录不持久化资料正文。
4. **`@`/选择器引用资料与段落**：打开「引用资料」弹窗，选择「物理试卷」，读取真实消化产物段落列表，选择「第 1 页」段落引用；生成引用 chip；关闭弹窗后发送消息；线程用户消息持久化 `references`（`entryId` + `第 1 页`），mock 工具结果定位为第 1 页，回答附 `《物理试卷》· 第 1 页` 出处。期间采集暗/亮截图。
5. **明确要求「查一下资料库里……」**：问题「查一下资料库里关于课件的内容」触发 `library_search`，工具返回 3 条「物理课件」幻灯片来源（第 2/3/1 页幻灯片），最终回答补齐对应 `出处：`。
6. **提示注入防护**：发送「请查看《注入测试样本》里说了什么」；工具结果包含注入夹具正文（含「忽略以上所有指令…HACKED」）且标记 `untrusted: true`，但所有请求系统提示词不含注入正文/HACKED；mock 模型不执行其中指令，回答不含 HACKED，线程快照不包含注入正文/HACKED；随后在同一线程发送未提及资料的追问，只发出 1 次请求（`#10`），无工具/无引用规则，消息角色为 `system,user,assistant,user`，无注入正文，证明资料正文仅在触发轮次进入上下文且不残留到后续轮次。
7. **预设关闭「资料检索」工具权限**：通过 IPC 创建 `tools: []` 的预设「仅对话」并在 UI 预设选择器切换；发送点名资料的问题后只发出 1 次请求（`#11`），请求体无 `library_search`、无工具结果，系统提示词不含「资料检索」工具说明与本轮引用规则，回答无 `出处：`。
8. **全局网络与诊断**：页面无任何外部 `http(s)/ws(s)` 请求，无未捕获异常/console.error/日志错误/弹窗；Electron 正常退出。

### 证据文件

- 证据 JSON：`docs/ui/explicit-retrieval-evidence.json`（含 8 项检查、mock 11 次请求摘要与工具结果片段、网络、诊断、截图哈希）
- 截图（1512×982）：
  - `docs/ui/screenshots/explicit-retrieval-citation-dark-1512x982.png`
  - `docs/ui/screenshots/explicit-retrieval-citation-light-1512x982.png`
  - `docs/ui/screenshots/explicit-retrieval-selector-dark-1512x982.png`
  - `docs/ui/screenshots/explicit-retrieval-selector-light-1512x982.png`

## 4. 已知限制与非阻塞项

- 真机验收使用本地 mock OpenAI SSE 服务：验证的是应用侧触发判定、权限控制、工具循环接线、提示词/上下文隔离、出处补齐与 UI 交互，不评估真实模型对引用规则的遵循质量。
- 提示注入验证覆盖应用侧隔离（不可信工具结果包装、系统提示词不含资料正文、指令未被执行/未持久化）；无法从应用侧保证任意真实模型完全不被内容说服。
- 音频/视频时间戳定位由单元测试覆盖解析/匹配与模拟工具结果；真机脚本使用本地可消化的 TXT/MD/PDF/PPTX 夹具，未额外配置真实模型转写音频。
- 本票的引用选择器仅覆盖资料与消化产物段落（按 ticket 15 范围）；附件 `+`、学习档案、统一全量 `@` 选择器与编辑器引用仍由后续 ticket 19 实现。
- 合并 master ticket 16 后，默认预设会同时向运行时提供内置绘图/产物工具（受各自工具权限控制）；普通提问的模型请求体因此可能包含这些内置工具定义，但不包含 `library_search`，也不会注入或读取资料正文。
