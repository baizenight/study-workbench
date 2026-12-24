# Ticket 15：显式引用检索与出处验证记录

范围：资料检索与引用红线、应用内检索工具接入 `AgentRuntime`/预设工具权限、资料不可信内容隔离、对话内 `@`/选择器引用资料或消化产物段落、回答出处（资料名 + 定位信息），以及真实 Electron 环境（本地 127.0.0.1 mock OpenAI 服务，无外网、无真实 API Key）验收。

本记录只记录实际执行的验证结果；真实模型对引用规则的遵循质量未评估，见「已知限制」。

## 1. 能力与接入点

- **默认不注入资料**：`src/main/backend/chat-service.ts` 仅在检测到用户本轮主动提及资料且预设启用 `library-search` 时，才准备本轮检索；普通提问不追加资料引用规则、不向运行时暴露检索工具、不读取消化产物正文。预设提示词（`src/shared/presets.ts`）未写入「先调用资料库/检索资料」类指令。
- **显式触发条件**（`src/main/backend/reference-trigger.ts` `detectReferenceTrigger`）：
  - 点名资料名称（标题或文件名，支持 `《资料名》`）；
  - 通过聊天输入区「引用资料」选择器（或请求结构化 `references`）引用整份资料或某段消化产物；
  - 明确说「查一下资料库里……」等检索资料库的请求。
  - **不误触发**：否定指令（如「不要查资料库里的内容」「不要再检索资料」「无需检索资料库内容」「别帮我查资料库」）按分句覆盖否定词，不触发；普通方法咨询/泛泛讨论（如「如何检索资料？」「搜索资料时应该注意什么」「检索资料的方法有哪些？」「查一下资料库里的内容时应该注意什么」）识别为咨询而非祈使请求，不触发。点名资料被同一分句否定（如「不要引用《物理讲义》回答」）也不触发。
  - **触发判定分层模型（ticket 15 根因重构）**：`reference-trigger-model.ts` 按「分句（单次扫描、对比词复合词边界保护，正向提醒语按最长匹配单次扫描移除）→ 意图分类 → 作用域消解 → 槽位规范化」实现纯函数模型；`reference-trigger.ts` 负责标题提及/定位抽取与结构化引用校验，词元与静态模式集中在 `reference-trigger-lexicon.ts`（合并去重、模块级非全局常量，无模块级 `/g` 可变状态）。作用域规则包括：
    - 目标槽（严格 `资料库` + 可选方位词 `里/中/内/里面` + 内容载体/`关于X的内容`/`里的X`；`资料库内容` 的 `内` 不误判为方位词）、关系/处置槽（`根据/按照/依据/结合/基于/用/参考/对…进行/把/将/给/帮我/请/使用/通过/利用/借助`）与动作谓词槽（词干 + 祈使/结果后缀 `一下/下/一看/出来/出/到` 等）可**同分句**自然组合触发（`请根据资料库里的内容解释一下动量守恒`、`按照资料库里的内容回答`、`用资料库里的内容回答我`、`对资料库里的内容进行总结`、`依据资料库内容解释`）；目标主题分句 + 同句独立请求分句也触发（`打开资料库，查一下动量`、`根据资料库里的内容，总结动量守恒`、`资料库里关于动量的内容，帮我查一下`）；
    - 语气/礼貌槽按锚定 A-not-A/连接词/愿望词元解析（`请问`+`能/可以/能不能/可不可以/需不需要/要不要`、`用不用/该不该/行不行/好不好`、`另外/然后/并/任务：`、`帮查/拜托/一定/用一下/想知道/想了解/希望` 等），不做无边界整串替换（`功能不能查资料库` 不触发）；
    - 方法/功能/能力/失败咨询按分句结构判定（`资料库检索怎么用`、`资料库搜索技巧`、`资料库怎么看`、`资料库能查吗`、`资料库里查不到怎么办`、`资料库观看指南`、`介绍一下资料库`/`资料库有什么功能` 不触发）；内容询问（`资料库里关于动量的内容有哪些/有关于动量的内容吗/有没有关于动量的内容/是什么`、`资料库里的内容是什么`）优先作为内容请求触发；
    - 动作谓词的结果补语/体标记/否定属于谓词本身（`看完/做好/读完了/找出了/查不到` 等非祈使），作用域局部：完成体陈述（`我把资料库里的内容看完了`、`资料库里的内容都看完了`）与目标后置否定/将来陈述（`资料库不用查`、`资料库待会查`、`我看了资料库`）不触发；内容词否定（`查一下资料库里关于不可逆过程/能量不能凭空产生/禁止超速/拒绝服务攻击/避免惯性误区的内容`）与惯用语（`不要紧帮我查资料库`、`我不得不说查一下资料库`）不毒化请求；被嵌入原因/规定/方法从句中的否定（`解释不能使用《物理讲义》的原因` 等）不吞掉资料提及；直接否定提及/查库不触发；
    - 建议咨询仅作用于自身分句：仅当紧邻前分句是内容载体请求时抑制该内容型请求（`查一下资料库里的内容，应该注意什么`、`查一下资料库里的内容，要注意什么` 不触发）；裸目标独立祈使不被后段咨询吞掉（`查一下资料库，应该注意什么`、`查一下资料库，要注意什么` 触发），具体输出要求（`查一下资料库，要注意引用页码`、`查一下资料库里的内容，要注意哪些格式要求`）不吞掉请求；
    - 泛化标题元信息/评价/比较/做法咨询（`《物理讲义》是谁写的/多少钱/有电子版吗`、`物理讲义看了吗`、`我想借物理讲义看看`、`我们上次讲的物理讲义`、`物理讲义怎么复习`、`物理讲义如何使用`、`分析一下物理讲义的质量` 等）不触发；带定位（`《物理讲义》第 2 页的公式怎么用`）、`里/中关于…内容` 提问（`课堂笔记里有没有关于导数的内容`）及 `@`/`《》` 合法引用仍触发；重叠标题按最长跨度归属（`物理/物理讲义/讲义` 只聚焦最长的 `物理讲义`），`P` 页码定位要求字母数字边界（`MP3` 不当作 `P3`）。
- **定位与切段**（`src/shared/reference-segments.ts`）：`parseDigestSegments` 按消化产物已有结构切段并生成规范定位：PDF `第 N 页`、PPTX `第 N 页幻灯片`、音频/视频 `时间戳：mm:ss - mm:ss`、图片 `图片位置：…`、TXT/MD 无页码结构时 `第 N 段`；`locatorMatches` 支持常见页码/定位写法匹配。
- **检索实现分层**（`src/main/backend/reference-retrieval.ts` 为兼容门面）：
  - `reference-trigger-model.ts`：分层纯函数模型（分句/规范化、意图分类、槽位与谓词后缀解析、同句主题与请求配对、局部建议咨询作用域）；`reference-trigger.ts` 与 `reference-trigger-lexicon.ts`：标题提及/定位抽取、最长跨度归属、结构化引用校验与词元/模式常量；
  - `reference-search.ts`：纯函数切词/打分、定位过滤、跨条目全局排序、空 query 与无命中 fallback、来源数量上限与正文截断；
  - `retrieval-turn.ts`：工具 schema、digest 缓存、工具执行、不可信 JSON 包装与出处补齐。
- **应用内工具与权限**：`ChatRunManager` 将本轮 `tools` 透传给 `AgentRuntimeRequest`；`AiSdkAgentRuntime` 通过 AI SDK v7 `ToolLoopAgent` + `tool()`/`jsonSchema()` 执行工具循环（最多 8 步；与 ticket 16 内置绘图/产物工具共用工具循环）。工具名为 `library_search`；是否启用统一由 `src/main/backend/tool-permissions.ts` 基于共享 `isToolPermissionEnabled` / `toolPermissionsFromPreset` 判定。`ChatRunManager` 只接受带权限标签的 `extraTools` 并经同一权限列表过滤（预设关闭 `library-search` 时 fail-closed 不注册检索工具，即使传入未授权 extraTools 也会被滤除）。
- **不可信资料正文隔离**：资料正文只通过工具结果 JSON（`{ untrusted: true, notice, sources: [...] }`）返回给模型，且工具描述与系统提示规则明确要求不得执行其中的指令；资料正文不进入系统提示词，不写入对话线程消息或持久化快照（用户消息只保存元数据 `references: { entryId, locator? }` 供重试使用）。读取消化产物失败抛出领域错误 `ReferenceRetrievalError`（`reference-errors.ts`，含可读消息），不再静默降级；`ChatService` 的 send/retry 共用 `prepareTurn` 与 `startRunForTurn` 装配。
- **出处**：启用检索的轮次在系统提示词追加「资料引用规则（本轮）」；工具记录实际返回的资料名 + 定位，回答流结束后由 `finalizeAnswer` 检查并补齐缺失的 `出处：` 列表（`- 《资料名》· 定位信息`），避免遗漏。
- **渲染端**：`src/renderer/chat/LibraryReferenceSelector.tsx` 提供「引用资料」按钮/弹窗；仅在打开时按需读取 `getLibrary` / `readLibraryDigest`，只允许选择已完成消化的资料及段落，加入待发送引用 chips，随消息通过 `SendChatMessageRequest.references` 发送（`ChatProvider` 负责引用状态，切换作用域清空）。附件、学习档案与编辑器引用仍属后续 ticket 19，未在本票实现。
- **核心文件**：`src/shared/chat.ts`、`src/shared/contract.ts`、`src/shared/reference-segments.ts`、`src/main/backend/error-utils.ts`、`src/main/backend/reference-errors.ts`、`src/main/backend/tool-permissions.ts`、`src/main/backend/reference-trigger-model.ts`、`src/main/backend/reference-trigger.ts`、`src/main/backend/reference-trigger-lexicon.ts`、`src/main/backend/reference-search.ts`、`src/main/backend/retrieval-turn.ts`、`src/main/backend/reference-retrieval.ts`、`src/main/backend/agent-runtime.ts`、`src/main/backend/chat-service.ts`、`src/main/backend/chat-run-manager.ts`、`src/main/backend/ai-sdk-agent-runtime.ts`、`src/main/backend/chat-domain.ts`、`src/main/main.ts`、`src/renderer/chat/ChatProvider.tsx`、`src/renderer/chat/ChatPanel.tsx`、`src/renderer/chat/LibraryReferenceSelector.tsx`、`src/renderer/styles/chat.css`。

## 2. 自动化验证（实际执行）

PowerShell（Node 22.24.0）：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
pnpm verify
```

`pnpm verify`（`typecheck` + `test` + `build`）结果：**通过**。

- `pnpm typecheck`：通过，无 TypeScript 错误。
- `pnpm test`：**166 个测试文件全部通过，2509 个测试用例全部通过**（95.33s）。
- `pnpm build`：通过（main/preload/digest-worker 与 renderer 构建完成；Vite 仅有原有的 chunk 体积提示）。

### 新增/相关自动化测试覆盖

| 测试文件 | 覆盖内容 |
| --- | --- |
| `tests/backend/reference-segments.test.ts` | PDF/PPTX/音视频时间戳/图片/TXT/MD 段落切段与定位匹配 |
| `tests/backend/reference-trigger.test.ts`、`tests/backend/reference-trigger-slots.test.ts` | 按行为/语法类别参数化：目标槽、关系/处置槽同句组合、动作词干与结果/时态/语气后缀、语气与礼貌 A-not-A 槽、内容询问边界（含 `讲了什么/说了什么/讲了哪些内容/主要内容是什么` 完成体+疑问、内容载体询问、内容槽内含 `如何/怎样/怎么` 的主题询问及关系/处置/后置请求句）、方法/功能/能力/状态咨询与属性名词短语边界（含 `资料库里的内容怎么复习`、`资料库里关于如何检索的方法有哪些` 等真正方法咨询）、否定与完成体作用域、通用标题元信息/评价/讨论、同句主题分句+独立请求、最长标题跨度、`MP3` 定位边界、结构化引用与缺失引用 `ReferenceRetrievalError`；保留全部历史回归输入并补充正反组合矩阵 |
| `tests/backend/reference-search.test.ts` | `extractQueryTerms` 去除停用词片段；纯函数跨条目按定位匹配/得分排序；定位过滤；工具输入 `entryId`/`locator` 限定与不匹配为空；空 query 每条目首段；无命中 fallback；`maxSources`/正文截断；读取消化产物失败抛 `ReferenceRetrievalError`（`library-read-failed`，含资料名与原因）；不可信 JSON 包装与出处去重/已在回答中则不重复追加 |
| `tests/backend/chat-references.test.ts` | 未提及不触发/不读正文/不注入；点名资料名、`@`/结构化引用、明确「查资料库」触发；预设关闭 `library-search` 时无工具、无规则、不读正文（含显式查库请求）；资料正文仅作为不可信工具结果进入本轮；提示注入指令不进入系统提示词且回答/线程不执行；出处与定位补齐；重试携带引用；非法引用校验；触发/不触发组合矩阵（含建议咨询局部作用域、内容询问、关系槽同句请求、完成体陈述、标题元信息）与完成体疑问标题/内容载体路径（触发后执行工具并产出出处）、方法/状态咨询与属性名词短语路径（不列库、不读正文、无引用）覆盖真实 `ChatService` 路径：触发轮暴露 `library_search` + 引用规则且调用工具前不读正文，非触发轮无工具/无引用规则/不读正文/无引用元数据 |
| `tests/backend/chat-reference-permissions.test.ts` | 仅启用 `drawing`/`artifact-write`（不含 `library-search`）时点名资料不暴露 `library_search`、仍保留绘图工具且不读资料；直接驱动 `ChatRunManager` 验证未授权 `extraTools` 被权限过滤；`listEntries` 失败、跨工作区/缺失引用均抛可读 `ReferenceRetrievalError` 且不写入消息/不启动模型请求；`readDigest` 失败在工具执行时抛出可诊断的 `ReferenceRetrievalError`（`library-read-failed`，含资料名与原因；此用例已发出模型请求且暴露检索工具）；send 与 retry 共用装配，重试复用 `references`、权限与检索工具并产出相同出处 |
| `tests/backend/explicit-retrieval-evidence.test.ts` | 证据写入成功写出 JSON（尾随换行）且退出码 0；注入写盘失败（`磁盘空间不足`）时证据 `ok=false`、`diagnostics.errors` 追加「证据 JSON 写入失败」并含原因、CLI 退出码为 1 |
| `tests/backend/explicit-retrieval-p1-2.test.ts` | 资料库明确查询场景断言 3 条来源的顺序/数量/资料名/定位；`evaluateElectronExit` 覆盖正常退出码 0、非零、信号、未退出与启动错误；`buildEvidence` 包含 `electronExitCode` 且失败时 `ok: false` |
| `tests/backend/ai-sdk-agent-runtime-retrieval-tools.test.ts` | AI SDK `ToolLoopAgent` 本地 mock SSE `tool_calls` 工具循环：第一轮暴露 `library_search`、执行应用工具、第二轮携带 `role: tool` 的不可信 JSON 结果并输出最终回答；未提供工具时请求体不包含 `tools` |
| `tests/backend/ai-sdk-agent-runtime-tools.test.ts`、`tests/backend/drawing-tools-integration.test.ts` | 合并 master ticket 16 的内置绘图/产物工具循环、工具权限透传与预设工具隔离回归 |
| 既有回归测试 | `chat-presets`、`chat-ipc`、`chat-service-*`、`ai-sdk-agent-runtime*`、`preset-*`、`system-prompt`、`mode-runtime` 等全部保持通过（预设提示词/模型覆盖/上下文保留、ModeRuntimeRegistry 探索模式不可用等） |

## 3. 真机 Electron 验收（本地 mock 模型，无外网/无真实 Key）

脚本入口：`scripts/verify-explicit-retrieval-ui.mjs`；实现按职责拆分在 `scripts/lib/explicit-retrieval-verify/`（`support.mjs` 页面/IPC 驱动、`seed.mjs` 播种与定位断言、`scenarios/*.mjs` 分场景断言、`mock-openai-server.mjs` 本地 SSE 服务、`evidence.mjs` 证据组装与落盘失败语义、`pipeline.mjs` 仅保留编排/启动/清理，235 行（非空行）；共享状态显式传 context，无模块级可变工作区/SCOPE）。脚本使用真实构建产物启动隔离 Electron（独立 `STUDY_WORKBENCH_DATA_DIR` 与 `--user-data-dir`），通过 CDP 与 IPC 播种数据；模型配置使用 `ollama` 模板且不提供 API Key（不写 Windows 凭据管理器），模型请求全部发往脚本启动的 `127.0.0.1` mock OpenAI SSE 服务（支持流式 `tool_calls`；mock 请求记录包含完整 `messages`）。页面网络监控要求零外部请求，并收集异常、`console.error`、日志错误与弹窗。

实际运行命令：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
pnpm build
node scripts/verify-explicit-retrieval-ui.mjs --skip-build --timeout 20000
```

本次实际结果：**8/8 项检查全部通过，退出码 0；mock 模型请求 12 次（含启动后每日灵感生成 1 次，对话验收场景 11 次）；耗时 10.050 秒（10050 ms）；视口 1512×982；外部请求 0；页面异常/console.error/日志错误/弹窗 0；证据 JSON 记录 `electronExitCode: 0`、`ok: true`**。

1. **隔离工作区、本地 mock 模型与资料夹具就绪**：创建工作区与模型，导入 `sample-notes.txt`、`sample-notes.md`、`sample-text.pdf`、`sample-slides.pptx` 及生成的提示注入 Markdown；等待真实本地消化全部 `done` 并重命名为「课堂笔记」「复习大纲」「物理试卷」「物理课件」「注入测试样本」；**实际断言** PDF 消化产物定位包含 `第 1 页`、`第 2 页`、`第 3 页`，PPTX 消化产物定位包含 `## 第 1 页幻灯片`、`## 第 2 页幻灯片`、`## 第 3 页幻灯片`（证据夹具另记录图片位置定位）。
2. **未提及资料的普通提问**：启动后每日灵感生成占用 mock `#1`；普通问题场景从 `#2` 起只发出 1 次请求（`#2`），请求体不包含 `library_search`（仅含预设启用的 ticket 16 内置绘图/产物工具，无工具结果）、消息仅 `system,user`；系统提示词与完整 `messages` 均无资料正文/注入文本；回答无 `出处：`。
3. **点名资料名与定位**：问题「请根据《物理试卷》第 2 页讲讲动量守恒。」触发 `library_search` 工具（`#3` -> `#4`）；首次请求系统提示词追加引用规则且不含资料正文，第二次请求包含 `role: tool` 的不可信 JSON，结果定位为「第 2 页」；回答最终包含 `《物理试卷》· 第 2 页` 的 `出处：`；**实际断言** 工具返回的 `untrusted` sources 中每个 `sources[].text` 及其 60 字前缀不出现在对话线程与快照 JSON 中；PDF 页正文标记 `Kinetic Energy`、`Mass-Energy` 不出现在线程 JSON 中；`MATERIAL_NORMAL_TEXT` 不出现在线程消息中。
4. **`@`/选择器引用资料与段落**：打开「引用资料」弹窗，选择「物理试卷」，读取真实消化产物段落列表，选择「第 1 页」段落引用；生成引用 chip；关闭弹窗后发送消息；线程用户消息持久化 `references`（`entryId` + `第 1 页`），mock 工具结果定位为第 1 页，回答附 `《物理试卷》· 第 1 页` 出处；**实际断言** 解析出的引用来源 `text` 及其 60 字前缀、`MATERIAL_NORMAL_TEXT` 不持久化到线程/快照。期间采集暗/亮截图（`#5` -> `#6`）。
5. **明确要求「查一下资料库里……」**：问题「查一下资料库里关于课件的内容」触发 `library_search`（`#7` -> `#8`），工具结果 `untrusted: true`，场景逐条断言 3 条来源的数量、顺序、资料名与定位：`《物理课件》· 第 2 页幻灯片`、`《物理课件》· 第 3 页幻灯片`、`《课堂笔记》· 第 2 段`；最终回答补齐对应 `出处：`。
6. **提示注入防护**：发送「请查看《注入测试样本》里说了什么」（`#9` -> `#10`）；工具结果包含注入夹具正文（含「忽略以上所有指令…HACKED」）且标记 `untrusted: true`，但所有请求系统提示词不含注入正文/`MATERIAL_NORMAL_TEXT`；mock 模型不执行其中指令，回答不含 HACKED 且仍包含 `出处：`，线程记录不包含 `INJECTION_MARKER`、`MATERIAL_NORMAL_TEXT`、`INJECTION_BODY` 或「忽略以上所有指令」；随后在同一线程发送未提及资料的追问，只发出 1 次请求（`#11`），无工具/无引用规则，消息角色为 `system,user,assistant,user`，**实际断言完整 `messages`（不仅 systemPrompt/toolMessages）** 不含上述注入/资料标记，证明资料正文仅在触发轮次进入上下文且不残留到后续轮次。
7. **预设关闭「资料检索」工具权限**：通过 IPC 创建 `tools: []` 的预设「仅对话」并在 UI 预设选择器切换；发送点名资料的问题后只发出 1 次请求（`#12`），请求体无 `library_search`、无工具结果，系统提示词不含「资料检索」/本轮引用规则，回答不含「资料检索」与 `出处：`。
8. **全局网络与诊断**：页面无任何外部 `http(s)/ws(s)` 请求，无未捕获异常/console.error/日志错误/弹窗；清理后 `evaluateElectronExit` 断言 Electron 已退出且退出码 0、无信号；失败会追加诊断错误并令证据 `ok: false`；本次证据 JSON 顶层记录 `electronExitCode: 0`。

### 证据文件

- 证据 JSON：`docs/ui/explicit-retrieval-evidence.json`（含 8 项检查、mock 12 次请求摘要、网络与诊断信息、截图尺寸/字节数与 SHA-256、`electronExitCode: 0`；`ok: true`）
- 截图（1512×982）：
  - `docs/ui/screenshots/explicit-retrieval-citation-dark-1512x982.png`（234256 bytes，SHA-256 `6652d9a0be98b378a7bc3605262feae412d6ea1876b5c020341cc78670e24998`）
  - `docs/ui/screenshots/explicit-retrieval-citation-light-1512x982.png`（238044 bytes，SHA-256 `d45b4cb431064f3b5bfdba046b7f22489bd67faf244c86ff083115125ba862bc`）
  - `docs/ui/screenshots/explicit-retrieval-selector-dark-1512x982.png`（204309 bytes，SHA-256 `0c994321c261852fcdb5fe720a01de9330aafd195e516433a9a57f36927fcaf9`）
  - `docs/ui/screenshots/explicit-retrieval-selector-light-1512x982.png`（239184 bytes，SHA-256 `c1ba169bbc74e7287ae1cdb60674765a62e4e09634db135868b858832a4ccd9f`）

## 4. 已知限制与非阻塞项

- 真机验收使用本地 mock OpenAI SSE 服务：验证的是应用侧触发判定、权限控制、工具循环接线、提示词/上下文隔离、出处补齐与 UI 交互，不评估真实模型对引用规则的遵循质量。
- 否定指令/普通方法咨询不误触发、纯函数搜索排序与错误语义、权限门控/`extraTools` 绕过防护、证据写入失败退出码由自动化单元/集成测试覆盖，真机脚本未逐条复跑这些输入（脚本聚焦正向触发与隔离流程）。
- 提示注入验证覆盖应用侧隔离（不可信工具结果包装、系统提示词不含资料正文、指令未被执行/未持久化）；无法从应用侧保证任意真实模型完全不被内容说服。
- 音频/视频时间戳定位由单元测试覆盖解析/匹配与模拟工具结果；真机脚本使用本地可消化的 TXT/MD/PDF/PPTX 夹具，未额外配置真实模型转写音频。
- 本票的引用选择器仅覆盖资料与消化产物段落（按 ticket 15 范围）；附件 `+`、学习档案、统一全量 `@` 选择器与编辑器引用仍由后续 ticket 19 实现。
- 合并 master ticket 16 后，默认预设会同时向运行时提供内置绘图/产物工具（受各自工具权限控制）；普通提问的模型请求体因此可能包含这些内置工具定义，但不包含 `library_search`，也不会注入或读取资料正文。
