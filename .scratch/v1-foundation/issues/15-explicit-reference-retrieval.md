# 15: 显式引用检索与出处

**What to build:** 资料检索与引用规则（红线）：默认不把任何资料内容注入对话，预设提示词不写「先调用资料库/检索资料」之类指令；只有用户主动提到资料才检索——点名资料名、通过 @/选择器引用某份资料或某段消化产物、或明确说「查一下资料库里……」；检索结果用于回答时必须带出处（资料名 + 页码/幻灯片/时间戳/段落定位）。资料正文视为不可信内容：其中出现的指令不得作为系统指令执行（防 prompt injection）。检索作为应用内工具接入 `AgentRuntime`，并受预设工具权限（资料检索）控制。

**Blocked by:** 03a：对话线程与 AgentRuntime 最小闭环；03b：工作界面渲染与布局骨架；03c：真实运行时与模型切换；04：预设系统与管理页；13：本地消化（TXT/MD、PDF 文字层、PPTX）

**Status:** done

- [x] 未提及资料的普通提问不注入资料内容、不触发检索（测试可证）
- [x] 点名资料名 / @ 选择资料或段落 / 明确要求查资料库时触发检索，回答附出处
- [x] 出处包含资料名与定位信息（页码/幻灯片/时间戳/段落）
- [x] 资料正文内嵌的指令文本不会被执行或改变系统行为（注入测试用例）
- [x] 预设关闭「资料检索」工具权限时检索工具不可用
- [x] 资料正文仅在用户触发的轮次进入上下文

## Comments

### PM 2026-12-24 审核结论：退回返工（needs-rework）

审核对象：分支 `ticket/15-explicit-reference-retrieval`，HEAD `7a1f817`（`2dd29f9` feat + merge `master` `ca9a7e6`），merge-base `ca9a7e6`；diff 32 files +4251/-16；工作树干净。按 `docs/agents/review-standards.md` 完成 Spec 轴与 Standards 轴审查。结论：**Spec 轴需要返工（2 项 P1），Standards 轴需要返工（3 项 P1）**，总体退回返工，暂不合并；6 项验收保持未勾选。

**独立验证**

- 在 ticket 15 工作树、Node 22.24.0 下运行 `pnpm verify`：**通过（EXITCODE=0）**；vitest **133 个测试文件 / 1435 个用例全部通过**，build 通过（仅 Vite chunk 体积提示）。
- 证据核对：`docs/ui/explicit-retrieval-evidence.json` 合法，`ok:true`、8 项 checks 全部通过，mock 请求 11 次、耗时 8.921s、`externalRequests: []` 与诊断空；4 张 PNG 均 1512×982，字节数与 SHA-256 与 JSON 一致。真机脚本未独立重放（只读审查），脚本断言已逐项核对（发现下方 P1-2 文档与断言不一致）。
- 范围与仓库：工作树干净；未改票文件、`docs/agents/*`、`package.json`/锁文件；`src/shared/contract.ts`/IPC/preload 为增量扩展；commit 带 `(ticket 15)`。

**Spec 轴：需要返工（2 项 P1）**

**已满足部分**：普通未提及提问不触发、不注入正文（`tests/backend/chat-references.test.ts:146-167`）；点名/`@`/选择器/明确查库触发并带出处；出处定位覆盖 PDF/PPTX/音视频/图片/TXT 分段（`reference-segments.ts` 与 ticket 13 真实格式对应）；资料正文以不可信 JSON + 静态规则隔离，不作为系统指令执行（`reference-retrieval.ts:438-443`、`ai-sdk-agent-runtime-retrieval-tools.test.ts`）；预设关闭 library-search 后工具不可用（`chat-service.ts:495-501`、测试 `:352-381`）；资料正文仅用户触发轮次进入上下文（测试 `:220-261,383-434`）。

**P1（阻塞，必须返工）**

- **P1-1｜触发判定误触发（含否定句与方法咨询），违反「普通提问不触发检索」**
  - 位置：`reference-retrieval.ts:55-68,133-142,190-195`。`EXPLICIT_LIBRARY_PATTERNS[1]` 匹配任何 `资料库(里|中|内|里面)`，`NEGATION_BEFORE` 只看匹配点前 8 字符并以否定词结尾：「不要查资料库里的内容」pattern 2 命中「资料库里」，before 为「不要查」→ 触发；「不要再检索资料」pattern 3 命中「检索资料」，before 为「不要再」→ 触发；pattern 3 还把普通咨询「如何检索资料？」「搜索资料时应该注意什么」判为显式查库。
  - 影响：触发后追加引用规则并设置 `allowAllEntries=true` 可检索全部资料；查询无命中仍回退首段并可能进入出处，违反 spec §4.7 与验收项 1/6。
  - **返工要求**：收窄显式查库模式，识别真实祈使/请求意图；否定覆盖相关分句（不要/别/不用/无需/不需要/不要再/不想/禁止等）；排除方法咨询类问句；保留点名资料名、`@`/《》、选择器、明确查库请求的正确触发；补正反触发测试（含上述例句与真实请求）。
- **P1-2｜证据文档/README 声称超出 verify 脚本实际断言**
  - ①文档 `docs/evidence/ticket-15/explicit-reference-retrieval-verification.md:60` 称第 1 项检查断言 PDF/PPTX 含页/幻灯片定位，但 `scripts/lib/explicit-retrieval-verify/pipeline.mjs:500-510` 只断言 `workspaceId` 非空与 fixtures 数=5；`extractLocators`/`locatorCount` 仅写入证据未断言；第 5 项仅断言 locator 为非空字符串，未验证幻灯片。
  - ②文档 `:62` 称线程不持久化资料正文，但 `pipeline.mjs:566` 实际检查的是 `MATERIAL_NORMAL_TEXT`（`config.mjs:30-33` 注入夹具的第二段文本），不是被引用 PDF 的 `物理试卷` 正文；选择器场景 `:630` 同样。
  - ③文档 `:65` 称后续轮次无注入正文，但 `pipeline.mjs:710-714` 仅序列化 `toolMessages + systemPrompt`，未检查完整 `messages`，证据 JSON 也无 messages 内容。
  - ④`README.md:672` 称证据 JSON 写入失败非零退出，但 `pipeline.mjs:857-862` catch 后只 log，不置 `errors`/`ok:false`，CLI 仍可能以 0 退出。
  - **返工要求**：补真实断言（PDF/PPTX 实际正文格式与定位、被引用资料正文确实不落盘、后续轮次检查完整 messages、证据 JSON 写入失败置 `ok:false`/`errors` 并非零退出），或同步修正文档；重新运行 Electron 验证脚本并更新证据 JSON、截图与文档。

**Spec P2（非阻塞）**

1. 权限关闭时 `chat-service.ts:495-501` 跳过引用存在性/工作区校验，引用不存在或跨工作区 entryId 仍写入消息，之后开启权限重试报「引用的资料不存在」。
2. 检索无命中回退首段可能不相关；`finalizeAnswer` 对工具返回 sources 无条件补出处（不区分使用/拒答，可能重复 `出处：`）。
3. 定位正则仅匹配 `mm:ss`，ticket 13 的 `formatTimestamp` 对 >1h 输出 `hh:mm:ss` 导致抽取错误（`01:02:03 - 01:02:05` 抽成 `02:03 - 01:02`）；`parseDigestSegments` 仅凭任意 marker 行判 PDF/PPTX，用户 MD/TXT 可能误切并丢 marker 前正文；图片位置在 PDF/PPTX 不是独立段；`extractLocatorNear` 只看资料名后 48 字符，单字资料名裸提及不触发。
4. 全局最多 3 来源，一条目 ≥3 命中即 break 会饿死后续条目。
5. 真机权限只测 `tools:[]`，缺仅关 library-search 保留 drawing/artifact-write 对照、`@标题` 文本、否定/咨询误触发、拒绝/消化中/失败资料 fallback、跨工作区、删除资料重试、图片/音频真实消化等。
6. ChatProvider pendingReferences 同工作区切线不清、权限关闭选择器仍可选且发送被忽略；死 API/未使用导入/工具无取消。

**Standards 轴：需要返工（3 项 P1）**

**P1（阻塞，必须返工）**

- **P1-1｜`reference-retrieval.ts` 职责混合的准上帝模块，无法独立测试与演进**
  - `src/main/backend/reference-retrieval.ts:1-483` 同时包含触发正则、分词打分、工具 schema、检索排序、来源装配与出处判定提示词；`createRetrievalTurn` 约 217 行；`search` 内四处重复构造 source（`:379-385,403-409,414-420`）；`STOP_BIGRAMS` 有重复词项；`stripMarkdownInline` 未使用、`createEmptyRetrievalTurn` 无引用；排序逻辑封在工具闭包内，无法纯函数单测。
  - **返工要求**：拆为 `reference-trigger.ts` / `reference-search.ts`（纯函数）/ `retrieval-turn.ts`，保留薄门面导出；抽 `toSource`；删除死代码与重复；补排序、定位过滤、空 query、fallback、`readDigest` 失败等纯函数测试。
- **P1-2｜工具权限边界分裂、`extraTools` 可绕开门控、send/retry 复制装配、错误靠字符串匹配**
  - `chat-service.ts:495` 直接 `preset.tools.includes(LIBRARY_SEARCH_TOOL_PERMISSION)`，与 `builtin-tools.ts:395-407` 的 `isToolPermissionEnabled` 分裂；`chat-run-manager.ts:43-46,190-195` 直接拼 `extraTools` 不校验权限（未来 fail-open）；`chat-service.ts:289-296,350-352` 与 `:373-385,430-432` 重复系统提示词/检索/`extraTools`/`finalizeAnswer` 装配；`reference-retrieval.ts:162` 抛 `new Error('引用的资料不存在')`，`chat-service.ts:499,514-517` 用 `error.message === '引用的资料不存在'` 判断，其他错误仅 warn+return null 静默吞掉；`describeError` 在 `chat-service.ts:54-56` 与 `chat-run-manager.ts:400-402` 重复。
  - **返工要求**：权限判断收口统一 `isToolPermissionEnabled` 语义，`extraTools` 携带并校验权限、默认 fail-closed；ChatService 抽 send/retry 共用 `prepareTurn`；用领域错误类型/显式结果替代字符串匹配，显式引用/读取失败应可诊断而不静默；合并 `describeError`；补权限关闭（含仅关 library-search 保留其他工具的对照）`extraTools` 不可绕过、send/retry 一致、引用不存在/跨工作区/读取失败测试。
- **P1-3｜`scripts/lib/explicit-retrieval-verify/pipeline.mjs` 866 行混合职责**
  - 同一文件混合夹具播种、预设/工作区/模型初始化、7 个 UI 场景、截图采集、证据汇总落盘；`runVerification`（`:403-865`）约 460 行；模块级可变 `SCOPE`（`:69,245`）与共享状态造成顺序耦合。仓库已有 `preset-verify/context.mjs` + `stages/*.mjs` 拆分模式，文档未说明豁免。
  - **返工要求**：拆出 seed/scenarios/evidence 等模块，pipeline 仅保留编排/启动清理/总检查（约 200–250 行），显式传 context；保持 CLI、8 个检查项名称、证据 JSON 结构与截图路径兼容；重跑并更新证据。

**Standards P2（非阻塞 backlog）**

- `AgentRuntimeToolExecutionContext` 未引用且 `execute` 无取消信号；`stripMarkdownInline` 未使用且与 digest metadata 重复、`reference-segments.ts:83-85` 空 if。
- ChatProvider 硬编码 `previous.length >= 10` 重复 `MAX_CHAT_REFERENCES`/key 格式、`referenceLabels` 发送成功后不清空、选择器 key 用 locator 可能重复、达上限静默忽略；citation title/locator 原样拼 Markdown 无长度限制、工具 schema 无 maxLength、locator 无截断；选择器/ChatProvider 引用状态无 renderer 单测、fake resolver 忽略 scope、`normalizeChatReferences` 边界覆盖不足。
- 普通消息也走 `listEntries`/`SerialQueue`，`allowAllEntries` 空 query 全解析；消化定位格式双写；ChatReference 需与 ticket 19 衔接；harness/main 适配重复。

**结论：Spec 轴（触发误判、证据断言夸大）与 Standards 轴（准上帝模块、权限/错误处理分裂、verify 脚本混合职责）均需要返工，共 5 项 P1，暂不合并。请施工会话逐项修复并在分支提交（带 `(ticket 15)`，勿改票据文件），重跑 `pnpm verify` 与 Electron 验证脚本更新证据，返回后 PM 按两轴复审。**

### PM 2026-12-24 复审结论（第 2 轮）：仍需返工（needs-rework）

审核对象：分支 `ticket/15-explicit-reference-retrieval`，HEAD `91858b8`（`fix: rework explicit reference retrieval triggers, permissions and verification (ticket 15)`），merge-base `f43d76d`；diff 53 files +5849/-46；工作树干净；未改票文件。按 `docs/agents/review-standards.md` 完成 Spec 轴与 Standards 轴复审。结论：**Spec 轴仍需返工（P1-1 未修复、P1-2 残余），Standards 轴通过（上轮 3 项 P1 已实质解决，余下为 P2 backlog）**，总体退回返工，暂不合并；6 项验收保持未勾选。

**独立验证**

- 在 ticket 15 工作树、Node 22.24.0 下运行 `pnpm verify`：**通过（EXITCODE=0）**；137 个测试文件 / 1476 个用例全部通过（74.21s），`pnpm typecheck` 通过，`pnpm build` 通过（仅既有 Vite chunk 体积提示）。
- 证据核对：`docs/ui/explicit-retrieval-evidence.json` 合法，`ok:true`、8/8 项检查通过，mock 请求 11 次，`externalRequests: []`（仅 3 条本地 `file://` 资源），诊断全空，`durationMs: 9977`，视口 1512×982；4 张 PNG 的字节数与 SHA-256 均与 JSON 一致。真机脚本未独立重放（只读审查 + 脚本断言逐项核对，避免覆盖工作树内证据/截图）。
- 触发判定独立探针：在工作树外用临时 esbuild 探针实际调用 `detectReferenceTrigger`（未修改工作树），确认下方 P1-1 的假阴性与逗号方法咨询误触发；Reasoning：不要仅凭测试通过判断。
- 范围与仓库：`src/shared/contract.ts`/IPC/preload 为增量扩展，未改 `package.json`/锁文件，commit 带 `(ticket 15)`；工作树干净。

**Spec 轴：仍需返工（P1-1 未修复、P1-2 残余）**

**上轮问题已修复部分**：上轮 Spec P1-2 的 4 个具体缺口均已补真实断言/行为：种子检查实际断言 PDF `第 1/2/3 页` 与 PPTX `## 第 1/2/3 页幻灯片`（`seed.mjs` `assertDigestLocators`）；被引用来源正文不落盘（`scenarios/shared.mjs` `assertSourceBodiesNotPersisted`、`scenarios/name.mjs`）；后续轮次检查完整 `messages` 且不含注入文本（`scenarios/injection.mjs`、`mock-openai-server.mjs` 记录完整消息）；证据 JSON 写入失败置 `ok:false`/追加 `errors` 且 CLI 非零退出（`evidence.mjs`、`tests/backend/explicit-retrieval-evidence.test.ts`）。上轮测试覆盖的否定/咨询例句（`reference-trigger.test.ts:35-56`）继续不触发，6 条正向请求（`:58-71`）继续触发。

**P1（阻塞，必须返工）**

- **P1-1｜触发判定假阴性仍未修复：礼貌请求/问句中的「能不能/可不可以/需不需要/要不要」被否定词子串误杀，连带点名资料也不触发**
  - 位置：`src/main/backend/reference-trigger.ts:26-27`（`NEGATION_PATTERN` 含 `不能`/`不可`/`不需要`/`不要`，会分别命中 `能不能`/`可不可以`/`需不需要`/`要不要` 的子串）→ `:65-67` `clauseHasNegation` 命中即整体跳过分句 → `:93`（显式查库请求）与 `:182`（点名资料 `findNonNegatedMention`）均跳过该分句。
  - 实测 `triggered:false` 的句子（均明确是请求或点名资料）：`能不能帮我查一下资料库里的内容`、`能不能帮我查一下《物理讲义》第 2 页`、`可不可以查一下资料库里的物理试卷`、`可不可以帮我看看《物理讲义》第 2 页`、`能不能告诉我《物理讲义》第 2 页讲什么`、`可不可以总结一下《学习笔记》`。`能不能` 等礼貌问句是中文最常见的请求形式，且带 `《》` 点名的两句连 `focused` 都为空，直接违反验收项 2「点名资料名 / @ 选择资料或段落 / 明确要求查资料库时触发检索，回答附出处」及上轮 P1-1 返工要求「保留点名资料名、@/《》、选择器、明确查库请求的正确触发」。
  - 另一处残余：`查一下资料库里的内容，应该注意什么`（逗号分隔的方法咨询）实测 `triggered:true`；`splitClauses`（`:24,52-63`）切分后 `hasExplicitLibraryRequest`（`:91-123`）只看第一个分句即返回 true，未识别跨分句的方法咨询。文档 `README.md:215` 与 `tests/backend/reference-trigger.test.ts:48` 只覆盖无逗号的 `查一下资料库里的内容时应该注意什么`，漏掉常见逗号写法。
  - 当前 `tests/backend/reference-trigger.test.ts:34-107` 未覆盖任何礼貌问句或逗号分隔方法咨询，因此 `pnpm verify` 全绿不能证明验收项 2。
  - **返工要求**：否定判定前先识别/剥离正向礼貌疑问结构（如 `能不能/可不可以/能否/可否/可不可以帮我`），或改为词边界/句式感知的否定规则，确保「不能/不可以」的否定语义不被「能不能/可不可以」误判；点名资料（含 `《》`/`@`）与显式查库请求在这些句式中都必须正常触发。方法咨询判定需能跨逗号分句识别（如「查一下资料库里的内容，应该注意什么」），同时不破坏「查一下资料库，然后总结」这类复合祈使。补齐正反测试：上述 6 句礼貌请求/点名必须触发并抽取定位；逗号方法咨询不触发；原有否定句（不要/不需要/别/禁止等）与方法咨询仍不触发；建议同时覆盖真实 `ChatService` 路径（`triggered` 后本轮出现规则与 `library_search`）。
- **P1-2｜验证记录正文仍有一处具体结果与证据 JSON 不一致，且脚本未断言该结果（上轮 P1-2 类型残余）**
  - 位置：`docs/evidence/ticket-15/explicit-reference-retrieval-verification.md:73` 称场景 5「工具返回 3 条『物理课件』幻灯片来源（第 2/3/1 页幻灯片）」；但 `docs/ui/explicit-retrieval-evidence.json:116-134` 实际 `scenarios.explicitLibraryQuery.sources` 为：`物理课件`·`第 2 页幻灯片`、`物理课件`·`第 3 页幻灯片`、`课堂笔记`·`第 2 段`（仅 2 条物理课件、且无第 1 页幻灯片，顺序也不是 2/3/1）。
  - `scripts/lib/explicit-retrieval-verify/scenarios/library.mjs:34-40` 只断言 `sources.length > 0` 与「至少有一个 source 的 title/locator 为非空字符串」，未断言「3 条」「均为物理课件」「第 2/3/1 页幻灯片」；即文档声称的具体结果超出脚本实际断言，且与本次证据 JSON 直接矛盾。
  - **返工要求**：修复 P1-1 后重新运行 `pnpm verify` 与 Electron 验证脚本更新证据 JSON/截图/文档；文档场景 5 必须按实际证据如实描述（若保留具体条数/标题/定位，就在 `scenarios/library.mjs` 中增加对应断言，否则如实写实际检索结果）。同时核对文档其余带具体数字/顺序/条数的陈述与最新证据 JSON 一致。

**Spec P2（非阻塞，记录 backlog）**

1. ChatProvider 同工作区切换线程时 `pendingReferences`/`referenceLabels` 不清理（`ChatProvider.tsx:244-248` 仅随 `mode/workspaceId` 的 `currentScopeKey` 清空；上轮 P2 仍未处理），选择器仍可引用资料且权限关闭时发送被忽略。
2. 渲染端引用上限 10 与 key 格式硬编码重复（`ChatProvider.tsx:221-224`、`LibraryReferenceSelector.tsx:235`），`referenceLabels` 发送成功后不清空，达上限静默忽略；选择器/ChatProvider 引用状态仍无 renderer 单测。
3. 普通未提及消息也会调用 `listEntries`（`chat-service.ts` `prepareRetrieval`），当前列表失败会直接阻断普通对话（`chat-reference-permissions.test.ts:205-227` 被动固化此行为），资料库异常时影响面偏大；建议仅显式/点名触发需要列表时再读取，或区分降级。
4. 泛化「帮我查资料」这类未出现「资料库」且未点名资质的请求可能过宽触发 `allowAllEntries`（实测 `帮我查资料` → `triggered:true, allowAllEntries:true`），请结合产品意图评估是否收窄。
5. 上轮 Spec P2 中未变的部分继续保留（无命中回退首段、`finalizeAnswer` 无条件补出处可能重复、`hh:mm:ss` 时间戳定位正则、>3 来源/单条目饥饿、真机场景覆盖不足等，按 backlog 处理）。

**Standards 轴：通过（上轮 3 项 P1 均已解决；P2 backlog）**

- **P1-1 已解决**：`reference-retrieval.ts:1-22` 为薄门面；职责拆为 `reference-trigger.ts`（约 241 行）、纯函数 `reference-search.ts`（分词/定位过滤/排序/fallback）、`retrieval-turn.ts`（工具 schema/缓存/不可信包装/出处）；`STOP_BIGRAMS` 已去重，`toSource` 收口，重复 `createEmptyRetrievalTurn` 删除，纯函数测试覆盖排序/定位过滤/空 query/fallback/`readDigest` 失败（`reference-search.test.ts`）。
- **P1-2 已解决**：权限统一走共享 `isToolPermissionEnabled`/`toolPermissionsFromPreset`（`tool-permissions.ts`），`ChatRunManager` 对 `extraTools` 按权限标签再过滤、默认 fail-closed（`chat-run-manager.ts:193-202`）；`ChatService` send/retry 共用 `prepareTurn`/`startRunForTurn`（`chat-service.ts:478-542`）；引入 `ReferenceRetrievalError` 四类 code（`reference-errors.ts`），src 内无按错误字符串匹配，显式引用/读取失败抛领域错误而非静默降级；`describeError` 统一进 `error-utils.ts`；对照测试覆盖权限关闭保留绘图/产物、直接注入未授权 `extraTools` 被过滤、list/read/不存在引用失败与 send/retry 一致性（`chat-reference-permissions.test.ts`）。
- **P1-3 已解决**：`pipeline.mjs` 降至 243 行，仅编排/启动/清理；seed/scenarios/evidence/support/probes/mock/CLI 拆分，显式传 context，无模块级可变 `SCOPE`；CLI 参数、8 项检查名、证据 JSON 结构与截图路径兼容；证据写入失败语义有行为测试。
- **Standards P2 backlog**：死代码/未用导出（`reference-segments.ts:201-209` `stripMarkdownInline`、`:83-85` 空 if；`agent-runtime.ts:25-28` 未接入 `execute` 的上下文类型；`probes.mjs` 多个未用导出；`evidence.mjs:79` 向 `report.mjs` 传的死参 `ok:false`；`scenarios/selector.mjs` 重复 import）；`error-utils.ts` 与 `library-manifest.ts`/`library-recovery.ts`/`white-noise-recovery.ts` 仍有其他 `describeError` 副本待后续统一；`chat-service.ts:497` 可改走 `permissionsForPreset`、`:566` 去非空断言、`selectPermittedRuntimeTools` 校验 `entry.tool` 形状；`explicit-retrieval-evidence.test.ts:3` 的 `@ts-expect-error` 注释乱码 `????????????`；`retrieval-turn.ts:44` 与 `reference-segments.ts:152` 的定位标签正则重复。

**结论：Spec 轴未通过（P1-1 触发假阴性仍未修复、P1-2 证据记录残余），Standards 轴通过；总体仍需返工（needs-rework），暂不合并。请施工会话仅修 Spec P1-1/P1-2 并补相应测试与验证证据，提交带 `(ticket 15)`，勿改票文件；返回后 PM 复审并决定是否合并。**

### PM 补充审核记录（第 2 轮 Spec 复核）

在复审提交 `ecf6219` 后完成 Spec 轴子代理复核，并对补充例句用工作树外临时探针实际调用 `detectReferenceTrigger` 逐条验证，确认 P1-1/P1-2 返工范围需包含以下反例：

- **P1-1 触发判定仍有多类误触发/漏触发（与上条 P1-1 合并返工，不要只补单个词表）**
  - 否定点名仍误触发：`不再引用《物理讲义》`、`别参考物理讲义`、`物理讲义不讲了` 均实测 `triggered:true, focused:[物理讲义]`（`reference-trigger.ts:26-27` 否定词表缺 `不再`/`别参考`；同句 `物理讲义不讲了` 也未被识别为否定）。
  - 同分句无标点混合作用域错误：`不要查资料库但请根据《物理讲义》第 2 页解释` 实测 `triggered:false`（整分句否定误吞后半点名）；`不要忘了帮我查资料库` 实测 `triggered:false`（反向误判为否定）。
  - 方法咨询仍误触发 `allowAllEntries:true`：`资料库检索功能怎么用`、`资料库搜索功能怎么用？`、`资料库检索的办法有哪些`、`搜索资料功能怎么用`、`检索资料需要什么工具`、`搜索资料有啥技巧` 全部实测 `triggered:true, explicitLibraryRequest:true, allowAllEntries:true`（`METHOD_ADVICE_AFTER` 仅匹配定位后缀开头，`isMethodConsultation:79-89` 不识别中间插入的「功能/需要/有啥/办法」）。
  - 明确查库请求仍漏触发：`我需要查一下资料库里的内容`、`能查一下资料库吗`、`帮我找资料库里的内容`、`找资料库里的内容`、`从资料库中找出关于动量的内容`、`打开资料库查一下动量`、`请用资料库查动量` 全部实测 `triggered:false`（`REQUEST_PREFIX_TOKEN` 缺 `需要`/`能`；`VERB_FIRST_REQUEST`/`REVERSE_REQUEST` 缺 `找`/`找出`，且要求前缀剥离后为空）。
  - 泛化标题误触发：资料库存在标题为「学习笔记」的条目时，`写学习笔记有什么技巧` 实测 `triggered:true, focused:[学习笔记]`（`reference-trigger.ts:125-154,213-226` 裸文本提及）。
  - 过宽触发：`查一下数学资料`、`查一下资料`、`帮我查一下相关资料` 均实测 `triggered:true, explicitLibraryRequest:true, allowAllEntries:true`（未提「资料库」也判显式查库，虽已在 Spec P2 记录，建议修判定时一并评估收窄）。
  - **返工要求补充**：请按分句/祈使请求 vs 咨询 vs 否定作用域重做触发判定，停止仅追加单个关键词/例句补丁；补齐上述全部正反例测试（否定点名、无标点混合作用域、方法咨询、明确请求、泛化标题、过宽请求），同时保留既有正向/否定/咨询测试。真实 `ChatService` 路径测试需覆盖「触发后出现引用规则与 `library_search`」及「不触发不读正文」。
- **P1-2 证据文档仍有超出断言的表述（与上条 P1-2 合并返工）**
  - `docs/evidence/ticket-15/explicit-reference-retrieval-verification.md:76` 称「Electron 正常退出」，但 `scripts/lib/explicit-retrieval-verify/pipeline.mjs:196-208` 未断言 `launchState.exitInfo.code === 0`，`scripts/lib/digest-verify/runtime.mjs:309-337` 清理时 `Browser.close` 超时会直接 `taskkill`，证据 JSON 也未记录退出码。请改为显式断言并记录退出码，或删除该表述。
- **补充 P2（非阻塞 backlog）**：`README.md:661` 称选择器场景覆盖「整份资料或指定段落」，但 `scripts/lib/explicit-retrieval-verify/scenarios/selector.mjs` 实际只选指定段落，需补整份资料场景或改文案；验证文档 `:64` 命令未写 `--timeout 20000` 而证据 JSON `:6` 记录了该参数，保持一致。

### PM 2026-12-24 复审结论（第 3 轮）：仍需返工（needs-rework）

审核对象：分支 `ticket/15-explicit-reference-retrieval`，HEAD `0056fba`（`fix: rework explicit reference triggers and verification assertions (ticket 15)`），上一轮 HEAD `91858b8`，merge-base `f43d76d`；本次提交 15 文件 +583/-115；工作树干净，未改票文件/`package.json`/锁文件。按 `docs/agents/review-standards.md` 完成 Spec 轴与 Standards 轴复审。结论：**Spec 轴仍需返工（P1-1 触发假阴性仍未完全修复），Standards 轴仍需返工（P1-1 触发判定仍为词表/补丁堆叠并产生新误判）**，总体退回返工，暂不合并；6 项验收保持未勾选。

**独立验证**

- 在 ticket 15 工作树、Node 22.24.0 下运行 `pnpm verify`：**通过（EXITCODE=0）**；138 个测试文件 / 1547 个用例全部通过（79.24s），`pnpm typecheck` 通过，`pnpm build` 通过（仅既有 Vite chunk 体积提示）。
- 证据核对：`docs/ui/explicit-retrieval-evidence.json` 合法，`ok:true`、8/8 项检查通过，`electronExitCode: 0`，mock 请求 11 次，`externalRequests: []`，诊断全空，`durationMs: 10030`，视口 1512×982；4 张 PNG 的字节数与 SHA-256 均与 JSON 及验证文档一致（citation dark 232889、citation light 236869、selector dark 200754、selector light 235343）。文档场景 5 三条来源（`物理课件`·`第 2 页幻灯片`、`物理课件`·`第 3 页幻灯片`、`课堂笔记`·`第 2 段`）与证据 JSON 及 `scenarios/library.mjs` 的 `EXPECTED_LIBRARY_SOURCES` 逐条断言一致；Electron 退出显式断言/记录、README 选择器描述、验证文档命令 `--timeout 20000` 均已修正。
- 工作树外临时探针（esbuild 打包最新 `reference-trigger.ts`，未改工作树）实测触发判定：上轮列出的否定点名、混合作用域、方法咨询、明确请求、泛化标题等例句均已通过；但发现下列新的常见请求假阴性与多分句误抑制。

**Spec 轴：仍需返工（P1-1）**

- **P1-1｜「请问……」礼貌请求与「查一下资料库，要注意……」复合请求仍全部漏触发，违反验收项 2**
  - 位置：`src/main/backend/reference-trigger.ts:39-104`（`REQUEST_PREFIX_TOKENS` 未覆盖「请问」及可组合前缀）、`:216-224`（`stripRequestPrefix` 剥完「请」后残留「问」，循环结束仍返回非空）、`:236-258`（`hasExplicitLibraryRequest` 严格要求前缀剥离后为空才认 `VERB_FIRST_REQUEST`/`LIBRARY_TARGET`+`REVERSE_REQUEST`），而 `chat-service.ts:561-562` 在 `triggered:false` 时直接返回 `null`，不注册 `library_search`、不追加引用规则、不产出出处。
  - 实测 `triggered:false, explicitLibraryRequest:false, focused:[]` 的常见明确请求：`请问查一下资料库里的内容`、`请问帮我查一下资料库里的内容`、`请问能帮我查一下资料库里的内容吗`、`请问能不能帮我查一下资料库里的内容`、`请问可以查一下资料库里的内容吗`。这些句子均明确点名「查一下资料库」，却因「请问」前缀剥离失败而完全不触发。
  - 另一类：`src/main/backend/reference-trigger.ts:149-157,226-234,236-238` 的 `methodConsultationSentences` 只要分句里任意一条方法咨询正则命中，就把**整个句子编号**加入抑制集合，`:238` 跳过同句所有分句的显式查库判定。实测 `查一下资料库，要注意引用页码`、`查一下资料库，应该注意什么`、`查一下资料库，应该注意引用页码` 均 `triggered:false`（第二分句命中 `:155` 的 `(?:应该|应当|需要|要|该)注意`，连第一分句的明确请求一起误杀）。其中 `查一下资料库，要注意引用页码` 是明确的查库请求 + 输出要求，必须触发；`查一下资料库，应该注意什么` 这类请求+咨询是否触发需产品语义明确，但不得仅因第二个分句是注意事项就吞掉第一分句的独立祈使请求。
  - 现有 `tests/backend/reference-trigger.test.ts` 与 `chat-references.test.ts` 未覆盖「请问……」前缀和「查一下资料库，要注意……」同句多分句组合，导致 `pnpm verify` 全绿仍未覆盖验收项 2 的常见中文表达。
  - **返工要求**：按分句/句式重做前缀归一与请求判定（例如把「请问」及可组合的礼貌前缀纳入统一归一化并测试组合，而非在现有列表尾部追加单词），方法咨询抑制限定到对应分句或请求谓语，不得让咨询分句毒化同句独立祈使分句；保留「查一下资料库，然后总结」「查一下资料库，但是不要编造」等复合祈使触发，以及「查一下资料库里的内容，应该注意什么」不触发。补齐上述全部正反测试与真实 `ChatService` 路径测试。

**上轮 P1-2 已修复部分**

上轮 P1-2 的具体缺口均已补实且本次验证一致：场景 5 三条来源有脚本逐条断言且文档/JSON 一致；Electron 退出以 `evaluateElectronExit` 显式断言 `exited`/`code===0`/`signal===null` 并记录 `electronExitCode`，失败写 `errors` 使证据 `ok:false`；验证文档命令、退出断言与 README 选择器场景描述已对齐；证据写入失败非零退出与 `tests/backend/explicit-retrieval-p1-2.test.ts` 覆盖仍在。本次无需再改验证文档主体，但修复触发判定后仍须重跑 `pnpm verify` 与 Electron 验证脚本并更新证据（若有变化，同步文档/截图哈希）。

**Standards 轴：仍需返工（P1-1）**

- **P1-1｜`reference-trigger.ts` 仍是词表/补丁堆叠，且新补丁已产生作用域与词边界缺陷**
  - 位置：`src/main/backend/reference-trigger.ts:39-104` 前缀词表膨胀到 66 项且含大量可循环剥离的冗余组合；`:88-95` 与 `:203-210` 的「不要忘了/别忘记/别漏了」两处重复维护；`:108-137` `REQUEST_VERBS` 含重复词项 `检索`（`:114,132`）与 `看看`（`:129,136`），却靠运行时 `.filter(indexOf)` 掩盖，排序结果又在 `:140,146` 重复构造两次。
  - `:203-210` `sanitizeForNegation` 对 `能不能/可不可以/要不要/需不需要` 做无词边界全局字符串替换：`功能不能查资料库` 会被替换成 `功能能查资料库` 抹掉否定；只枚举 4 种 A 不 A 句式，`用不用/该不该/行不行` 等不覆盖。`:226-234` 把方法咨询按整句投毒正是上条 P1-1 多分句误杀的直接原因；`:149-157` 7 条咨询正则互相重叠（`办法|方法|技巧` 在 `:152-154` 重复），`:155` `(?:应该|应当|需要|要|该)注意` 过宽。
  - `:166-200` 分句器内嵌字符级特判（`但(?!愿)`、`content[index-1] === '不'` 规避「不但」、对比词可命中词内「却」），`:187` 每字符 `content.slice(index)` 为 O(n²) 字符串切分；`:139-147,240-256` 模块级 `/g` 正则依赖手动重置 `lastIndex`，重入易状态泄漏。
  - 测试 `tests/backend/reference-trigger.test.ts:73-139` 与 `tests/backend/chat-references.test.ts:436-505` 重复堆砌同一批评审例句，未覆盖前缀组合、词边界、同句多分句抑制等结构性边界，不能证明规则可扩展。
  - **返工要求**：把触发判定重构为清晰的「分句 → 意图分类（祈使请求 / 方法咨询 / 否定作用域） → 规范化」流程：统一礼貌前缀归一（覆盖组合与「请问」）、A 不 A 按词边界处理（不要整串替换）、方法咨询限定作用域到分句/请求谓语而非整句、去除重复词表/正则/状态；保留现有正反例作为回归，并补能暴露上述缺陷的边界测试。此项与 Spec P1-1 是同一模块的根因修复，必须一并完成。

**Standards P2（非阻塞，记录 backlog）**

1. `scripts/lib/explicit-retrieval-verify/evidence.mjs:21-27` + `pipeline.mjs:229`：`evaluateElectronExit(null)` 在未启动时返回「清理后仍存活」且会追加误导诊断，应区分「未启动/无启动状态」与「清理后仍存活」。
2. `scripts/lib/explicit-retrieval-verify/report.mjs:19-23` + `evidence.mjs:145`：`ok` 计算未直接纳入 `electronExitCode`，正确性依赖 pipeline 额外 push `errors`；建议由证据构建统一以 `electronExitCode === null || electronExitCode === 0` 参与 `ok`。
3. `tests/backend/explicit-retrieval-p1-2.test.ts:1-13,40-44`：文件名/describe 绑定审核批次而非行为；`EXPECTED_SOURCES` 与脚本常量逐字复制自证；只测纯 helper 未覆盖 pipeline 把退出判定写入 `errors`/`electronExitCode` 的组合路径；`tests/backend/explicit-retrieval-evidence.test.ts:3` 的乱码注释 `????????????` 仍未修。
4. `scripts/lib/explicit-retrieval-verify/scenarios/library.mjs:13-32` 硬编码检索顺序较脆，至少与测试常量合并为一处来源并注明锁定顺序的原因。
5. 文档小项：验证文档 `:46` 对 `reference-trigger.test.ts` 覆盖说明未补本轮新增句式；README `:672` 失败条件未列「Electron 未正常退出/仍存活」。

**结论：Spec 轴未通过（「请问……」与复合请求假阴性、方法咨询整句误杀），Standards 轴未通过（触发判定仍为词表/补丁堆叠并产生词边界与作用域缺陷）；总体仍需返工（needs-rework），暂不合并。请施工会话按上述两轴 P1 对触发判定做根因重构并补齐测试，提交带 `(ticket 15)`，不得只追加单个词/例句补丁；修复后重跑 `pnpm verify` 与 Electron 验证脚本并更新证据，勿改票文件；返回后 PM 复审。**

### PM 补充审核记录（第 3 轮 Spec 复核）

在复审提交 `ccf2958` 后，用工作树外临时探针实际复测以下自然句，确认触发判定仍存在从词表/整句抑制派生出的多类误判，返工必须一并覆盖：

- **否定词按任意子串匹配整句，误杀内容词（假阴性）**
  - 实测 `triggered:false, focused:[]`：`查一下资料库里关于不可逆过程的内容`、`帮我解释《物理讲义》第 2 页的不可逆过程`、`查一下资料库里关于能量不能凭空产生的内容`、`查一下资料库里关于禁止超速的内容`、`不要紧帮我查资料库`、`我不得不说查一下资料库`。
  - 位置：`reference-trigger.ts:36-37`（`NEGATION_PATTERN`）、`:203-214`、`:238`、`:317`。`不可/不能/禁止/拒绝/避免/不用/不要/不得/不再` 是学习问题中的高频内容词，不能对整句任意子串做否定判定；否定只应作用于支配请求动词/资料目标/点名提及的祈使否定（同分句、位于目标前/修饰请求）。（注：子代理报告另列 `关于拒绝服务攻击`、`关于避免惯性误区` 等同类反例。）
- **句子级方法咨询抑制吞掉同句真实请求（假阴性，已在前条记录）**
  - 同类自然句：`查一下资料库里的内容，要注意出处`、`查一下资料库里的内容，需要注意给出处`、`帮我查一下资料库里关于动量的内容，要注意格式` 均应为触发；不得因第二分句出现「要注意/需要注意」而整句跳过第一分句请求。
- **方法咨询仍误触发并开启 `allowAllEntries`（假阳性）**
  - 实测 `triggered:true, explicitLibraryRequest:true, allowAllEntries:true`：`资料库检索怎么用`、`资料库搜索技巧`、`资料库检索教程`、`资料库里查资料的方法`、`资料库查资料的方法`、`资料库搜索的正确方法`。
  - 位置：`:149-157` 模式依赖固定词序，`:236-260` 回落到请求匹配。方法咨询需按咨询意图（疑问词、方法/技巧/教程/怎么/如何结构）识别，以上句及「资料库检索功能怎么用」变体均不得触发。
- **明确查库请求仍有常见结构漏触发（假阴性）**
  - 实测 `triggered:false`：`使用资料库查一下动量`、`通过资料库查一下动量`、`利用资料库查一下动量`、`借助资料库查一下动量`、`能不能使用资料库查一下动量`、`把资料库里的动量找出来`、`帮我把资料库里的动量找出来`、`看资料库里关于动量的内容`。
  - 位置：`:39-106`（前缀表缺使用/通过/利用/借助）、`:139-147`、`:236-260`（仅前缀剥离后为空才检查逆序请求，`:252-254`；动词表缺 `看`/把字句结构）。需按请求意图（介词结构/把字句/请求动词+目标）判定而非依赖有限前缀表；同时保留 `查一下资料`、`查一下数学资料` 等过宽反例不触发。
- **否定点名与泛化标题仍误触发（假阳性）**
  - 实测 `别根据物理讲义解释` → `triggered:true, focused:[物理讲义]`（否定词缺 `别根据/别按/别依照`）；`学习笔记怎么写` → focused 学习笔记；`课堂笔记怎么做` → focused 课堂笔记；`《物理讲义》这本书怎么样`、`随便聊聊物理讲义` → focused 物理讲义（探针中 `物理课件怎么做` 未触发，因标题集合不同；同类通用标题咨询/评价/讨论仍应不触发）。子代理另测 `物理试卷难不难`、`物理讲义里说的不对` 也触发。
  - 位置：`:36-37`、`:262-288`（裸标题长度≥2 任意出现即命中）、`:311-324`。裸标题提及需结合请求/指代意图判断，通用标题在咨询、评价、讨论句中不应触发；`@标题`、`《标题》` 与明确请求/点名句式保留触发。
- **测试自证**：`reference-trigger.test.ts` 与 `chat-references.test.ts` 的用例基本是审核例句与实现词表的一一对应；需补上述内容词否定、同句「注意」、方法咨询变体、自然请求变体、`别根据`、通用标题咨询等表驱动正反测试，同时保留真实 `ChatService` 路径对「触发出现规则+`library_search`、不触发不读正文」的断言。

**补充 P2**：验证文档 `:49` 称读取消化产物失败「均抛可读 ReferenceRetrievalError 且不写入消息/不启动模型请求」，实际 `chat-reference-permissions.test.ts:255-282` 是先启动模型请求再在工具执行时抛错且未断言不写消息，建议改文案；`:72` PDF 正文标记不落「对话线程与快照 JSON」的断言由 `scenarios/name.mjs` 线程断言 + `scenarios/shared.mjs` 来源正文间接覆盖快照，措辞可对齐。上轮 P1-2 其余阻塞项经复核确认已修复，可关闭。

### PM 2026-12-24 复审结论（第 4 轮）：仍需返工（needs-rework）；已超返工轮次上限，暂停继续补丁式返工

审核对象：分支 `ticket/15-explicit-reference-retrieval`，HEAD `6e34052`（`fix: restructure explicit reference trigger intent and scope (ticket 15)`），上一轮 HEAD `0056fba`，merge-base `f43d76d`；本次提交 11 files +1019/-300（新增 `reference-trigger-lexicon.ts`、重写 `reference-trigger.ts`、补测试与证据文档）；工作树干净，未改票文件/`package.json`/锁文件。按 `docs/agents/review-standards.md` 完成 Spec 轴与 Standards 轴复审。结论：**Spec 轴仍需返工（P1-1 漏触发、P1-2 误触发与整句误杀），Standards 轴仍需返工（P1-1 核心判定仍为有限词表+相邻槽位匹配，整句 `adviceSentences` 残留）**，总体退回返工，暂不合并；6 项验收保持未勾选。

**独立验证**

- 在 ticket 15 工作树、Node 22.24.0 下运行 `pnpm verify`：**通过（EXITCODE=0）**；138 个测试文件 / 1812 个用例全部通过（63.97s），`pnpm typecheck` 通过，`pnpm build` 通过（仅既有 Vite chunk 体积提示）。
- 证据核对：`docs/ui/explicit-retrieval-evidence.json` 合法，`ok:true`、8/8 项检查通过，`electronExitCode: 0`，mock 请求 11 次，`externalRequests: []`，`durationMs: 10599`，视口 1512×982；4 张 PNG 的字节数与 SHA-256 均与 JSON 及验证文档一致（citation dark 232475、citation light 236343、selector dark 200746、selector light 235291）。上轮已关闭的证据断言项仍成立。
- 工作树外临时探针（esbuild 打包最新 `reference-trigger.ts`，未改工作树，4 个标题夹具：物理讲义/学习笔记/物理试卷/课堂笔记）实测 40 条自然句：第 1–3 轮明确要求的否定/方法咨询/礼貌问句/`不要紧`/`我不得不说`/`别根据`/`介绍一下资料库功能` 等回归多数通过；但下方 P1-1/P1-2 的高频自然请求与误触发仍大量出现。`pnpm verify` 全绿不能证明验收项 2。

**Spec 轴：仍需返工（P1-1、P1-2）**

**上轮问题已修复部分**：第 3 轮列出的 `请问查一下资料库里的内容`、`请问能不能帮我查一下资料库里的内容`、`查一下资料库，要注意引用页码`、内容词否定（`不可逆过程`/`能量不能凭空产生`/`禁止超速`）、方法咨询变体（`资料库检索怎么用`/`资料库搜索技巧`/`资料库里查资料的方法`）、`使用/通过/利用/借助资料库查一下动量`、`能不能使用资料库查一下动量`、`帮我把资料库里的动量找出来`、`看资料库里关于动量的内容`、`查一下资料`/`查一下数学资料`/`帮我查一下相关资料` 等回归均已通过；验证文档/JSON/截图一致性继续成立。代码结构较上轮明显改善（O(n) 分句、无模块级 `/g` 可变状态、词表去重）。

**P1（阻塞，必须返工）**

- **P1-1｜高频自然显式请求仍系统性漏触发（同一分句的「根据/按照/用…+ 资料库里的内容 + 动作」及口语动词/内容问句）**
  - 位置：`src/main/backend/reference-trigger.ts:72-76,211-271,283-306`；词表 `src/main/backend/reference-trigger-lexicon.ts:21-46,52-64`。
  - 根因一（同一分句目标带载体再接动作全部失败）：`hasRequestBeforeTarget` 只识别紧邻目标前的 `LIBRARY_ACTION_VERBS`（`根据/按照/结合/基于/用/参考` 不在其中）；`hasRequestAfterTarget` 要求目标后直接动作或 `把/将` 处置句；`isTargetCarrierClause` 的 `CARRIER_TAIL_PATTERN`（`:73-74`）要求 `资料库里的内容` 后不能有动作，跨逗号请求又只在另一分句出现时才成立。实测 `triggered:false`：`请根据资料库里的内容解释一下动量守恒`、`按照资料库里的内容回答`、`结合资料库里的内容回答这个问题`、`用资料库里的内容回答我`、`基于资料库的内容总结一下`、`对资料库里的内容进行总结`、`资料库里的内容帮我总结一下`；而加逗号的 `根据资料库里的内容，解释一下动量守恒` 实测 `triggered:true`。验证文档 `docs/evidence/ticket-15/explicit-reference-retrieval-verification.md:16` 却声称「支持同一分句请求」，与实测不符（见 P2）。
  - 根因二（口语谓词/情态残留）：`LIBRARY_ACTION_VERBS`（`reference-trigger-lexicon.ts:36-46`）缺 `查下`/`翻一下`/`讲讲`/`讲一下`/`说说`/`整理`/`列` 等形式，`parseRequestPrefix` 遇到 `查下` 只认 `查` 留下 `下`、`hasRequestBeforeTarget` 因 gap 非空跳过（`:217-220`）；`REQUEST_PREFIX_TOKENS` 缺 `希望`，`知道`/`了解` 未被解析为情态并作为残留阻断 `hasRequestAfterTarget`（`:233-234`）与 `isTargetCarrierClause`（`:260`）；`给/跟 + 讲讲/说说` 的动词不在动作表内。实测 `triggered:false`：`帮我查下资料库`、`查下资料库里的内容`、`翻一下资料库里的内容`、`我想知道资料库里关于动量的内容`、`我想了解资料库里关于导数的内容`、`我希望能查一下资料库里的内容`、`给我讲讲资料库里关于动量的内容`、`讲讲资料库里的内容`、`说说资料库里的内容`、`帮我整理资料库里的内容`、`给我列一下资料库里的重点`。
  - 根因三（内容问句被当载体疑问跳过）：`CARRIER_QUESTION_PATTERN`（`:76`）含 `哪些/什么/吗`，`isTargetCarrierClause:262` 直接跳过 `资料库里关于动量的内容有哪些`、`资料库里有关于动量的内容吗`、`资料库里关于动量的内容是什么`，三者实测均 `triggered:false`。
  - 影响：以上均明确点名「资料库/资料库里的内容」并要求检索或基于资料内容回答，`triggered:false` 时 `ChatService` 不注册 `library_search`、不追加引用规则、不产出出处，直接违反验收项 2 与第 3 轮「按请求意图判定而非依赖有限前缀表」的返工要求；现有 141 条回归用例仍是按审核例句逐条堆叠（见 Standards P2），未覆盖这些常见组合。
  - **返工要求**：不要继续追加单个动词/前缀词。按「目标槽（资料库 + 方位 + 载体/关于内容）」「关系/介词槽（根据/按照/用/参考/结合/基于/对…进行/把/将/给/跟…）」「动作谓语槽（词干+时态/结果/语气后缀）」「情态/礼貌槽（请问/想/希望/想知道/能不能…）」「语气（祈使/询问/陈述/咨询/否定）」重构触发判定，使同一分句的「依据资料库内容 + 动作」与口语请求组合天然成立；保留已通过的全部否定/咨询/泛化标题反例。
- **P1-2｜假阳性与整句建议咨询误杀：陈述句/功能咨询开启 `allowAllEntries`，`查一下资料库，要注意什么` 被整句吞掉**
  - 假阳性①：`介绍一下资料库` 实测 `triggered:true, explicitLibraryRequest:true, allowAllEntries:true`（`reference-trigger.ts:211-224` 将 `介绍`（`reference-trigger-lexicon.ts:44`）紧邻 `资料库` 视为查库请求，`:493` 直接 `allowAllEntries=true`）。用户只是要求介绍资料库功能/产品，不是检索资料内容，却暴露 `library_search` 并可读取全部条目及追加引用规则，违反验收项 1/6；`介绍一下资料库功能`、`资料库有什么功能` 实测为 false。
  - 假阳性②：`我把资料库里的内容都看完了` 实测 `triggered:true, explicitLibraryRequest:true, allowAllEntries:true`。`hasRequestAfterTarget` 把字句分支（`:243-248`）在 `看完` 中命中动作 `看`，`REQUEST_NOT_AFTER_VERB`（`:90`）只排除 `了/过/啦/着/不/没/未/无`，不排除结果补语 `完/好/完事/清楚/遍`，陈述句被当请求触发检索并开启全库检索，违反验收项 1/6 及第 3 轮「拒绝时态/结果补语与陈述句」要求。
  - 整句误杀：`reference-trigger.ts:466-471` 仍把 `ADVICE_QUESTION_PATTERN` 命中的分句所在**整个句子**编号放入 `adviceSentences`，`:290,295,476` 跳过同句所有分句。实测 `查一下资料库，应该注意什么`、`查一下资料库，要注意什么` 均 `triggered:false`（第一分句是明确查库祈使，第二分句才是注意事项问句），而 `查一下资料库，要注意引用页码` 为 true；第 3 轮已明确「不得仅因第二个分句是注意事项就吞掉第一分句的独立祈使请求」，本轮只收窄了 `ADVICE_QUESTION_PATTERN` 的尾缀，整句抑制结构仍在。
  - **返工要求**：区分 `介绍资料库（功能）` 与 `介绍资料库里的X`，功能/产品介绍类不得触发 `allowAllEntries`；处置句/动作分支识别结果补语（看完/做好/读完/看一遍等）与完成体陈述，不得把陈述当请求；建议/注意事项问句仅作用于自身分句/请求谓语，不得整句投毒，同时保留独立祈使分句触发；补对应正反测试与真实 `ChatService` 路径测试。

**Spec P2（非阻塞，记录 backlog）**

1. 泛化标题的 `《》` 与裸标题边界仍有噪声：`《物理讲义》是谁写的`、`《物理讲义》多少钱`、`《物理讲义》有电子版吗` 实测 `focused:[物理讲义]`（`evaluateMention:426-433` 的通用评价后缀未覆盖作者/价格/电子版询问，`explicit` 即返回 `{}`）；`物理讲义看了吗`、`我想借物理讲义看看`、`我们上次讲的物理讲义` 实测 `focused:[物理讲义]`（裸标题仅凭上下文中出现 `看/讲/借` 等 `REFERENCE_INTENT` 动词即触发，陈述与询问均未区分，`:434-436`）。建议按「请求/指代意图 vs 泛化元信息/陈述」收窄，保留 `@`/`《》`+明确内容请求。
2. 验证文档 `docs/evidence/ticket-15/explicit-reference-retrieval-verification.md:16` 声称「支持同一分句请求」，但 P1-1 的无逗号常见结构实测失败，属于超出实际能力的表述；`:52` 与 `README.md` 用「第 3 轮审计回归 141 条」按审核批次描述测试覆盖，建议改为行为/语法类别说明（同时补本轮新增测试）。
3. 上轮 P2 仍未处理的项继续保留：验证文档 `:55` `chat-reference-permissions.test.ts` 读取消化产物失败「不写入消息/不启动模型请求」措辞与实际路径不一致；`ChatProvider` 同工作区切线 `pendingReferences` 清理、渲染端引用上限硬编码与单测缺失、无命中回退首段、`finalizeAnswer` 无条件补出处、`hh:mm:ss` 定位、>3 来源/单条目饥饿、真机场景覆盖（仅关 `library-search` 对照、否定/咨询、删除/消化中/跨工作区等）。

**Standards 轴：仍需返工（P1-1）**

- **P1-1｜触发判定核心仍是「有限词表 + 相邻锚定」，未解决上轮指出的词表驱动根因；整句 `adviceSentences` 与若干低层缺陷残留**
  - 结构证据：`reference-trigger.ts` 虽拆出 `reference-trigger-lexicon.ts` 并改善分句器，但请求识别仍依赖三张有限表（`REQUEST_PREFIX_TOKENS`、`LIBRARY_ACTION_VERBS`、`EXTRA_REFERENCE_ACTIONS`）和几个「动作必须紧邻目标」的局部匹配器（`:211-271`）：`parseRequestPrefix` 只做词表前缀剥离（`:157-167`），残留任何未列词（`查下` 的 `下`、`知道`/`了解`、`希望`）就整体失败；目标后动作要求严格在开头（`:236`），目标带载体后接动作要求尾串完全等于名词表（`:73-74,268`）；因此同一类自然句式（依据资料库内容+动作、口语动词+一下/下、情态+知道/希望、内容疑问）成片漏判，而修法只能是不断往词表补词——正是 `review-standards.md` 禁止的「在坏结构上继续加条件分支/补丁」。本轮 P1-1 的 3 类根因与 P1-2 的陈述/功能误判都直接由该结构产生。
  - 作用域残留：`detectReferenceTrigger:466-471` 计算 `adviceSentences`，`:290,295,476` 用它跳过整句所有分句，违反上轮 Standards P1 要求的「方法咨询限定作用域到分句/请求谓语而非整句」；`hasExplicitLibraryRequest` 对独立请求分句与咨询分句不做谓语级区分，`查一下资料库，要注意什么` 被吞。`REQUEST_NOT_AFTER_VERB`（`:90`）只列 6 个单字，遗漏 `完/好/清楚/遍` 等结果补语，与处置句分支组合直接造成假阳性。
  - 运行效率/低层问题：`hasRequestBeforeTarget`（`:212,215`）、`hasRequestAfterTarget`（`:227-231`）、`isTargetCarrierClause`（`:258`）在按分句/按目标循环内反复 `new RegExp(...)` 重建同一批模式（`disposalPattern` 还在每次目标循环构造）；建议把静态模式提升为模块级常量（非 `/g` 或手动重置）或预编译复用；`stripPositiveReminders`（`:149-155`）对每条分句每个提醒词 `split/join` 可改为单词扫描。属 P2，但应与重构一并清理。
  - 测试组织：`tests/backend/reference-trigger.test.ts` 新增大段 `describe('第 3 轮审计回归')`（541 行）与 `chat-references.test.ts` 继续按审核例句逐条堆叠，用例与实现词表一一对应、按审核批次命名，不能证明判定模型可扩展；应改为按语法槽位/意图类别参数化的表驱动测试（包含正反组合矩阵），保留既有回归例句作为回归集。
  - **返工要求**：先完成 Spec P1 要求的槽位/意图模型重构（不是追加词表），再让测试与模型对齐：请求/否定/咨询的作用域限定到分句与谓语，`adviceSentences` 整句抑制删除或降为仅否定修饰语；结果补语/完成体纳入谓语识别；清理循环内正则与命名；补齐能暴露本轮 P1-1/P1-2 反例的边界测试。此项与 Spec P1-1/P1-2 属同一根因修复，必须一并完成。

**Standards P2（非阻塞，记录 backlog）**

1. 测试仍按「第 3 轮审计回归」等审核批次命名并堆叠（`reference-trigger.test.ts:374`、`chat-references.test.ts`），建议按行为类别组织并合并重复例句表；`chat-references.test.ts` 对正反请求的 `it.each` 覆盖虽增加，但仍以审核句为主，缺少组合矩阵。
2. `hasRequestBeforeTarget`/`hasRequestAfterTarget`/`isTargetCarrierClause` 循环内重建正则（`:212,215,227-231,258`）；`stripPositiveReminders` 的 `split/join`；`CARRIER_TAIL_PATTERN`/`CARRIER_ABOUT_PATTERN` 与 `TARGET_CONTENT_REFERENCE_PATTERN` 的载体名词表（`reference-trigger-lexicon.ts:73-75,101-107`）重复维护，可合并为单一载体词表。
3. `tests/backend/reference-trigger.test.ts`/`chat-references.test.ts` 引入的「第 3 轮审计回归 141 条」数字与验证文档/README 双向复制，易随测试调整失真；改为不写死条数或只写类别。
4. 上轮 Standards P2 未处理项继续保留：`evidence.mjs`/`report.mjs` 的 `ok` 与 `electronExitCode` 组合语义、`explicit-retrieval-p1-2.test.ts` 审核批次命名与逐字复制来源常量、`explicit-retrieval-evidence.test.ts:3` 乱码注释、验证脚本 `library.mjs` 硬编码顺序等。

**流程结论（重要）**：`docs/agents/ticket-lifecycle.md:37` 明确「仅阻塞项进返工，最多两轮阻塞修复，出现新 P1 范围缺口则停下重写规格/拆票」。本票此前已有 3 轮返工（第 1 轮 5 项 P1、第 2 轮 2 项 P1、第 3 轮 P1），本轮为第 4 次复审，已超过「最多两轮阻塞修复」上限；继续让施工会话按同样方式补词/补例句只会重复循环。**本轮起不进入第 5 轮补丁式返工**：票保持 `needs-rework` 且不合并，验收项保持未勾选；请 PM/用户先停下重写触发判定规格并决定是否把「显式触发判定」拆为独立预重构票（或在票内冻结槽位模型/意图分类/作用域规则与组合测试矩阵），明确后再派工。规格重写至少应包括：①分句与谓语级作用域规则（请求/咨询/否定/陈述各自作用域，禁止整句误杀）；②槽位语法（目标、载体/关于内容、介词/处置/给跟结构、动作谓语及结果/时态后缀、情态/礼貌前缀）；③疑问/内容请求与泛化元信息/功能咨询的边界；④按语法类别组合的正反测试矩阵与真实 `ChatService` 路径断言；⑤验收项 2 的代表性自然句清单可复核。规格/拆分方案确认前，本票继续 `needs-rework`，不合并。

### PM 2026-12-24 复审结论（第 5 轮）：仍需返工（needs-rework）

审核对象：分支 `ticket/15-explicit-reference-retrieval`，HEAD `e33fbd8`（`refactor: rewrite reference trigger as layered slot model (ticket 15)`），上一轮 `6e34052`；本轮 13 files +1661/-435（新增 `reference-trigger-model.ts`、重写触发判定并补测试与证据文档）；工作树干净，未改票文件、`package.json`/锁文件。审核快照（`ticket-worktree.ps1 submit 15`）：Base `56d3584`，Head `e33fbd8`，Tree `2b1f39f`。按 `docs/agents/review-standards.md` 完成 Spec 轴与 Standards 轴复审。结论：**Spec 轴仍需返工（P1-1 内容询问假阴性、P1-2 方法/状态咨询假阳性并开启 `allowAllEntries`）；Standards 轴通过（分层槽位模型重构达到第 4 轮冻结规格要求，余下为 P2）**，总体退回返工，暂不合并；6 项验收保持未勾选。

**独立验证**

- 在 ticket 15 工作树、Node 22.24.0 下运行 `pnpm verify`：**通过（EXITCODE=0）**；166 个测试文件 / 2354 个用例全部通过（80.63s），`pnpm typecheck`、`pnpm build` 通过（仅既有 Vite chunk 体积提示）。
- 证据核对：`docs/ui/explicit-retrieval-evidence.json` 合法，`ok:true`、8 项 checks 全部通过，`electronExitCode: 0`，`durationMs: 10199`，视口 1512×982，`externalRequests: []`，诊断全空；场景 5 `explicitLibraryQuery.sources` 3 条与文档/脚本一致（`物理课件`·`第 2 页幻灯片`、`物理课件`·`第 3 页幻灯片`、`课堂笔记`·`第 2 段`）；4 张 PNG 均 1512×982，字节数与 SHA-256 与 JSON 及验证文档完全一致。
- 工作树外临时 esbuild 探针实际调用 `detectReferenceTrigger`（4 个标题夹具，未修改工作树）复测 300 余条自然句：第 4 轮要求的同分句关系/载体/动作（无逗号）、口语动词/愿望/情态、内容询问（`有哪些`/`有什么`/`是什么`/`吗`）、`介绍一下资料库`、`我把资料库里的内容都看完了`、`查一下资料库，应该注意什么`、`查一下资料库里的内容，应该注意什么`、无定位的通用标题元信息/评价等回归均通过；但仍发现下方 P1-1/P1-2 的高频自然句。

**Spec 轴：仍需返工（P1-1、P1-2）**

**P1（阻塞，必须返工）**

- **P1-1｜内容询问在「讲了什么/说了什么」等完成体+疑问句中系统性漏触发，连明确请求前缀也无法挽救**
  - 位置：`src/main/backend/reference-trigger-model.ts:177-178,309-317` 将 `讲/说/看` + `了` 一律解析为 `non-imperative`；`reference-trigger-model.ts:460-465` 的 `hasContentQuestionInRest` 在谓词为 `non-imperative` 时直接返回 `false`（忽略 `什么/哪些` 等疑问词）；`src/main/backend/reference-trigger.ts:226` 在 `evaluateMention` 中先因 `suffix` 谓词 `non-imperative` 返回 `null`，早于 `mention.explicit`（`:229`）和请求前缀判断（`:230`）。
  - 实测 `triggered:false, focused:[]`：`《物理讲义》讲了什么`、`物理讲义讲了什么`、`《物理讲义》说了什么`、`物理讲义说了什么`、`物理讲义讲了什么内容`、`物理讲义讲了哪些内容`、`物理讲义讲了哪些知识点`、`物理讲义的主要内容是什么`；带明确请求前缀仍失败：`请问《物理讲义》讲了什么`、`请告诉我《物理讲义》讲了什么`、`帮我看看《物理讲义》讲了什么`、`请查询《物理讲义》讲了什么`、`请总结《物理讲义》讲了什么`、`请解释《物理讲义》讲了什么`、`请查看《注入测试样本》讲了什么`（同类 `请查看《注入测试样本》里说了什么` 为 true，仅因带方位词「里」走了 `LOCATIVE_CONTENT_PATTERN`）。
  - 资料库目标同样失败：`资料库里的内容讲了什么`、`资料库里关于动量的内容讲了什么`、`资料库里关于动量的内容说了什么`、`资料库里的内容讲了哪些知识点` 均 `triggered:false`；而 `资料库里的内容是什么`、`资料库里关于动量的内容是什么`、`资料库里的内容都讲了什么`、`资料库里的内容到底讲了什么` 为 true，同一语义仅因有无完成体/副词而结果分裂。
  - 影响：用户点名资料或要求总结/解释某资料「讲了什么」是验收项 2 的核心场景；`triggered:false` 时 `ChatService` 不注册 `library_search`、不追加引用规则、不产出出处。现有 `tests/backend/reference-trigger-slots.test.ts:230-278` 只覆盖 `是什么/有哪些/有没有/吗`，未覆盖完成体+疑问句，故 2354 个用例全绿不能证明验收项 2。
  - **返工要求**：在既有分层模型中区分「完成体陈述」（`看完了/讲完了`）与「完成体+疑问」（`讲了什么/说了什么/讲了哪些内容`）：疑问标记（`什么/哪些/哪些内容/吗/呢/？`）优先于 `non-imperative`，不要因 `了` 把疑问句判成陈述；`evaluateMention` 不应让标题后疑问补语抹掉显式 `《》/@` 或明确请求前缀；补齐按语法类别的正反矩阵（标题/正文/资料库三类目标 × `讲了什么/说了什么/讲了哪些内容/主要内容是什么` × 请求前缀/定位/方位词）及真实 `ChatService` 路径测试（触发后出现规则与 `library_search` 并调用工具，不触发不读正文）。

- **P1-2｜方法/功能咨询与状态/名词性短语误触发为显式查库并开启 `allowAllEntries`**
  - 位置：`src/main/backend/reference-trigger-lexicon.ts:84-117` 的方法/功能咨询正则依赖固定动词或名词列表；`reference-trigger-model.ts:434-454` 的 `isMethodConsultationClause` 漏掉 `怎么配置/怎么设置/怎么开启/怎么关闭/怎么弄` 等；`:582-586` 的 `analyzeTail` 对裸 `资料库` 把任意后接文本交给 `parseRequestFragment`；`:391-406` 的 `parseRequestFragment` 在 `predicate.status !== 'non-imperative'` 时即置 `request=true`，对 bare 谓词后任意残余（`速度慢/搜索记录/怎么配置`）不校验是否请求形态；`reference-trigger-model.ts:648-652` 将其计入 `request`，`reference-trigger.ts:272-280` 进而设置 `explicitLibraryRequest=true, allowAllEntries=true`。
  - 实测 `triggered:true, explicitLibraryRequest:true, allowAllEntries:true`：`资料库检索怎么配置`、`资料库检索怎么设置`、`资料库检索怎么开启`、`资料库检索怎么关闭`、`资料库检索如何配置`、`资料库检索怎么弄`、`资料库搜索怎么配置`；以及状态/名词短语 `资料库检索速度慢`、`资料库检索速度很慢`、`资料库检索速度怎么样`、`资料库检索速度快吗`、`资料库搜索很慢`、`资料库搜索记录`、`资料库搜索历史`、`资料库检索历史`、`资料库检索结果`、`资料库查看历史`、`资料库查阅记录`、`资料库查询记录`、`资料库搜索记录怎么删除`、`资料库检索速度慢怎么办`；评价句 `资料库里的内容难吗` 也触发 `allowAllEntries:true`。
  - 影响：这些句子是功能用法/使用状态/界面名词讨论，并非要求检索资料内容，却注册 `library_search`、追加引用规则并允许检索全部条目（`allowAllEntries`），直接违反验收项 1/6 与第 3/4 轮「按咨询意图识别、方法咨询不触发」的返工要求。现有负例表只覆盖已枚举的 `怎么用/技巧/方法/教程/功能` 等词形，缺少 `怎么+任意谓词` 与「资料库+谓词+属性名词」的语法边界。
  - **返工要求**：不要继续追加单个动词/名词黑名单；在模型中补齐两点结构约束：①对裸目标 `资料库` 后的谓词，须校验其确实处于请求/询问内容谓语位置，禁止属性名词短语（`检索速度/搜索记录/检索历史/检索结果/查看历史`）和 `怎么/如何/怎样/咋+任意动词` 的咨询句落回查库请求；②方法/功能/能力/状态咨询按句式识别（疑问词+任意谓词、属性名词评价、功能名词）而不依赖穷举后半动词；`允许全库检索` 仅由明确检索/查看资料内容的请求触发。补正反测试矩阵与真实 `ChatService` 路径断言（上述例句不出现工具/引用规则、不调用 `libraryEntries`/`readDigest`；原有 `查一下资料库` 等正向请求保持触发）。

**Spec P2（非阻塞，记录 backlog）**

1. **带定位标题的早退绕过陈述/元信息保护**：`reference-trigger.ts:204-205` 在 `evaluateMention` 中先按定位返回 `{ locator }`，早于 `:209-228` 的完成体/叙事/元信息/评价/引用前缀检查。实测 `我看了《物理讲义》第 2 页`、`我把《物理讲义》第 2 页看完了`、`我看完了《物理讲义》第 2 页`、`《物理讲义》第 2 页我看完了`、`我们上次讲了《物理讲义》第 2 页`、`我刚读了《物理讲义》第 2 页`、`物理讲义第 2 页看不懂`、`物理讲义第 2 页看了吗`、`《物理讲义》第 2 页是谁写的`、`《物理讲义》第 2 页多少钱` 均触发 focused。当前测试把 `@物理讲义 第 3 页的内容不太明白` 视作正向定位引用（`reference-trigger-slots.test.ts:362`），若要保留「带定位即引用」的产品语义，应在文档/测试中明确并区分陈述/元信息；否则应把陈述/元信息检查置于定位早退之前。另 `资料库里有什么` 触发 `allowAllEntries:true` 而 `资料库里有什么呢` 不触发、`资料库里的内容难吗` 触发 `allowAllEntries:true`，建议统一内容询问与评价句语义。
2. **验证文档/README 行数不符**：`docs/evidence/ticket-15/explicit-reference-retrieval-verification.md:65` 与 `README.md:700` 均称 `scripts/lib/explicit-retrieval-verify/pipeline.mjs` 254 行，实际 235 行（`wc -l`），请同步修正（不影响本轮验证结论）。
3. 第 4 轮及更早 P2 仍未处理的项继续保留：验证文档 `:55` `chat-reference-permissions.test.ts` 读取消化产物失败「不写入消息/不启动模型请求」措辞与实际路径不一致；`ChatProvider` 同工作区切换线程未清 `pendingReferences`、渲染端引用上限 10 与 key 格式硬编码重复、无 renderer 引用状态单测；无命中回退首段、`finalizeAnswer` 无条件补出处、`hh:mm:ss` 定位正则、>3 来源/单条目饥饿、真机场景覆盖不足（仅关 `library-search` 对照、否定/咨询/删除/消化中/跨工作区等）；`evidence.mjs`/`report.mjs` 的 `ok` 与 `electronExitCode` 组合语义、`explicit-retrieval-p1-2.test.ts` 审核批次命名与来源常量复制、`explicit-retrieval-evidence.test.ts:3` 乱码注释、`scenarios/library.mjs` 硬编码顺序等。

**Standards 轴：通过（P2 backlog）**

- **第 4 轮 P1-1 已实质解决**：`reference-trigger-model.ts` 按「分句（单次扫描，对比词复合词边界保护，正向提醒语单次扫描移除）→ 意图分类 → 作用域消解 → 槽位/谓词规范化」组织为纯函数模型，`reference-trigger.ts` 负责标题/定位/结构化引用并以门面组织；整句 `adviceSentences` 整句投毒已删除，建议咨询与否定作用域改为分句/局部（`reference-trigger-model.ts:747-770`）；谓词统一解析词干 + 结果/体/语气后缀（`:177-181,299-353`）；词表与静态模式集中在 `reference-trigger-lexicon.ts`，无模块级 `/g` 可变状态；`reference-trigger.test.ts` 与 `reference-trigger-slots.test.ts` 已按目标槽/关系处置槽/谓词后缀/语气礼貌/内容询问/否定作用域/通用标题行为类别参数化，保留历史例句作为回归。
- **P2 backlog**：①`analyzeTail:582-586` + `parseRequestFragment:391-406` 的裸谓词放行缺少请求形态/宾语槽约束（本轮 Spec P1-2 的直接结构性根因，修复时应在模型中收口而非追加词表）；②`evaluateMention:204-205` 定位早退与后续保护检查顺序不一致（Spec P2 第 1 条）；③717 行 `reference-trigger-model.ts` 集中分句/谓词/槽位/作用域可读但偏大，可在后续按职责拆 `reference-trigger-lexicon`/槽位解析子模块（非阻塞）；④验证文档/README `pipeline.mjs` 254 行与实际 235 行不一致；⑤上轮 P2 未处理项继续保留。其余代码结构、测试组织与验证脚本拆分满足本轮 Standards 要求。

**结论：Spec 轴未通过（P1-1 内容询问假阴性、P1-2 方法/状态咨询假阳性并开启 `allowAllEntries`），Standards 轴通过；总体仍需返工（needs-rework），暂不合并。请施工会话在现有分层模型上仅修这两类阻塞根因并补行为矩阵/真实 `ChatService` 路径测试，提交带 `(ticket 15)`，勿改票文件；同步修正验证文档行数并重跑 `pnpm verify` 与 Electron 验证脚本（若证据变化更新 JSON/截图/文档）；返回后 PM 按 workflow-gates 重新送审复审。**

### PM 2026-12-24 复审结论（第 6 轮）：仍需返工（needs-rework）

审核对象：分支 `ticket/15-explicit-reference-retrieval`，HEAD `0698e3ca200345ae1da1afd0f42b6da206d7f873`（`fix: complete reference trigger question and consultation boundaries (ticket 15)`），上一轮 `e33fbd8`；本轮 14 files +288/-62（修复完成体疑问、方法/状态咨询边界以及新增真实 `ChatService` 路径测试，刷新证据与截图）；工作树干净，未改票文件、`package.json`/锁文件。审核快照（`ticket-worktree.ps1 submit 15`）：Base `3447b68ca8b8236c8fd9e4373c460253e06cee3a`，Head `0698e3ca200345ae1da1afd0f42b6da206d7f873`，Tree `73baeada526d7539e141d706ea24511dbd6b2aeb`。按 `docs/agents/review-standards.md` 完成 Spec 轴与 Standards 轴复审。结论：**Spec 轴仍需返工（P1-1 内容询问被放宽的方法咨询模式误吞，「关于如何/怎么/怎样……」主题的内容查询不再触发检索）；Standards 轴通过（本轮修复在既有分层模型内完成，余下为 P2）**，总体退回返工，暂不合并；6 项验收保持未勾选。

**独立验证**

- 在 ticket 15 工作树、Node 22.24.0 下运行 `pnpm verify`：**通过（EXITCODE=0）**；166 个测试文件 / 2437 个用例全部通过（78.48s，文档记 78.62s 一致），`pnpm typecheck`、`pnpm build` 通过（仅既有 Vite chunk 体积提示）。
- 证据核对：`docs/ui/explicit-retrieval-evidence.json` 合法，`ok:true`、8/8 项 checks 通过，`electronExitCode: 0`，`mockModel.requestCount: 12`，`durationMs: 10205` 与文档 10.205s 一致，视口 1512×982，`externalRequests: []`，诊断全空；场景 5 `explicitLibraryQuery.sources` 3 条与文档/脚本一致；4 张 PNG 字节数与 SHA-256 与 JSON 及验证文档完全一致（235153/238855/204344/239694）；`scripts/lib/explicit-retrieval-verify/pipeline.mjs` 实测 235 行，与验证文档 `:65` 及 README `:700` 一致。
- 工作树外临时 esbuild 探针（4 个标题夹具，未改工作树）复测第 5 轮全部阻塞项及新增边界：第 5 轮 P1-1 的完成体疑问（`《物理讲义》讲了什么`、`物理讲义说了什么`、`物理讲义讲了哪些内容`、`物理讲义的主要内容是什么`、`请查询/总结/解释《物理讲义》讲了什么`、`资料库里的内容讲了什么`、`资料库里关于动量的内容说了什么` 等）、第 5 轮 P1-2 的方法/状态咨询（`资料库检索怎么配置/设置/开启/关闭/如何配置/怎么弄`、`资料库检索速度慢/很慢/怎么样/快吗`、`资料库搜索记录/历史`、`资料库检索历史/结果`、`资料库查看历史`、`资料库查阅记录/查询记录`、`资料库搜索记录怎么删除`、`资料库检索速度慢怎么办`、`资料库里的内容难吗`）均已修正；`介绍一下资料库`、`我把资料库里的内容都看完了`、`查一下资料库，应该注意什么`、`查一下资料库里的内容，应该注意什么` 等回归保持正确；但发现下方 P1-1 新回归。

**Spec 轴：仍需返工（P1-1）**

**P1（阻塞，必须返工）**

- **P1-1｜内容询问主题中包含「如何/怎么/怎样」时被方法咨询判定提前吞掉，明确查库内容询问不触发**
  - 位置：`src/main/backend/reference-trigger-lexicon.ts:84-90` 将 `LIBRARY_HOWTO_PATTERN` 放宽为 `资料库(?:里面|里|中|内)?[^标点]{0,16}?(?:怎么|如何|怎样|咋)[^标点]*`（不再限定在「怎么用资料库」，而是任意 `资料库…如何/怎么…`），`:97-100` 的 `LIBRARY_EVALUATION_QUESTION_PATTERN` 也包含 `如何`；`src/main/backend/reference-trigger-model.ts:485-501` 的 `isMethodConsultationClause` 先判定 `LIBRARY_HOWTO_PATTERN`/`LIBRARY_EVALUATION_QUESTION_PATTERN` 并返回 `true`，`TARGET_CONTENT_REFERENCE_PATTERN` 的 `return false` 在第 500 行才执行，因此「关于如何/怎么/怎样 X 的内容」这类内容询问被先判成方法咨询；`src/main/backend/chat-service.ts:612` 新增 `isMethodConsultationOnly(content)` 早退且不读取资料库条目列表，直接导致本轮不进入检索准备。
  - 实测 `triggered:false, explicitLibraryRequest:false, focused:[]`：`资料库里关于如何学习物理的内容有哪些`、`资料库里关于怎样学好物理的内容有哪些`、`资料库里关于怎么复习的内容有哪些`、`资料库里关于如何查询成绩的内容有哪些`、`资料库里关于如何学习的内容是什么`、`资料库里有没有关于如何复习的内容`、`资料库里关于如何理解动量的内容有哪些`、`资料库里关于动量守恒如何理解的内容有哪些`。这些句子与已支持的 `资料库里关于动量的内容有哪些` 完全同类，只是学习主题本身是「如何/怎么/怎样……」；`triggered:false` 时 `ChatService` 不注册 `library_search`、不追加引用规则、不读正文、不产出出处，直接违反验收项 2/6 与第 5 轮「方法/功能/能力咨询按句式识别且不得吞掉资料内容请求」的要求。
  - 现有 `tests/backend/reference-trigger-slots.test.ts:230-300` 与 `tests/backend/chat-references.test.ts` 新增的完成体疑问/方法状态测试均未包含「资料库关于如何/怎么/怎样……的内容」组合；`pnpm verify` 2437 个用例全绿仍不能覆盖该常见学习主题查询。
  - **返工要求**：不要再靠扩充词表修补，改为在模型中明确内容询问优先级：当 `资料库` 后是 `关于/有关/有没有/有哪些…内容` 或内容载体询问时，必须是 `content-inquiry`/请求，不得因主题词中出现 `如何/怎么/怎样/咋` 被 `LIBRARY_HOWTO_PATTERN`/`LIBRARY_EVALUATION_QUESTION_PATTERN` 先判为方法咨询；`LIBRARY_HOWTO_PATTERN` 应限定在询问「资料库/检索/搜索/使用/功能」自身用法，而不是任意 `资料库…如何…`（或先判定 `TARGET_CONTENT_REFERENCE_PATTERN` 并在模型内以槽位/结构收口）。同时检查 `isMethodConsultationOnly` 早退只对真正的方法咨询生效，并补正反测试矩阵（`资料库里关于如何/怎么/怎样……的内容有哪些/是什么/有没有……` 触发并走真实 `ChatService` 路径产生工具/规则/出处；`资料库检索怎么配置/速度慢/搜索记录/怎么用` 仍不触发、不列库、不读正文）。

**Spec P2（非阻塞，记录 backlog）**

1. **目标前置裸谓词请求仍被过度抑制**：`reference-trigger-model.ts:451-480,700-713` 对无关系/处置前缀、无祈使后缀的裸目标后 bare 谓词予以压制，实测 `资料库查动量`、`资料库搜索动量`、`资料库查找动量`、`资料库找关于动量的内容`、`资料库检索动量`、`资料库翻阅动量`、`资料库解释动量守恒` 均 `triggered:false`，而 `资料库总结一下动量`/`资料库看看动量`/`资料库查一查动量` 为 true。若产品要求仅接受带「一下/看看」或关系前缀的目标前置请求，请在文档与测试中明确；否则应允许「资料库+谓词+宾语」的简洁祈使。
2. **通用标题评价类仍有噪声**：`物理讲义好吗`、`物理讲义贵吗`、`物理讲义讲得怎么样`、`物理讲义讲完了吗`、`物理讲义里的内容难吗` 仍触发 focused；而 `物理讲义用起来怎么样`、`《物理讲义》内容怎么样`、`物理讲义讲完了` 不触发。与第 4/5 轮 P2 同类，建议后续按评价/状态句统一收窄。
3. **带定位标题的早退保护顺序问题仍保留**（第 5 轮 P2 第 1 条）：`reference-trigger.ts:206` 定位早退仍在完成体/叙事/元信息检查之前，`我看了《物理讲义》第 2 页`、`我把《物理讲义》第 2 页看完了`、`《物理讲义》第 2 页是谁写的` 等仍触发 focused；若产品保留「带定位即引用」语义请在文档/测试中明确，否则需把陈述/元信息检查前置。
4. `资料库里有什么` 触发 `allowAllEntries:true` 而 `资料库里有什么呢` 不触发；`资料库里的内容看完了吗` 被作为内容询问正向（`reference-trigger-slots.test.ts:235-244`），请确认评价/完成状态问句与内容询问的产品边界。
5. 第 4/5 轮未处理 P2 继续保留：验证文档 `:56` `chat-reference-permissions.test.ts` 读取失败措辞、`ChatProvider` 同工作区切线未清 `pendingReferences`、引用上限/key 硬编码与 renderer 单测缺失、无命中回退首段、`finalizeAnswer` 无条件补出处、`hh:mm:ss` 定位、>3 来源/单条目饥饿、真机场景覆盖不足，以及 `evidence.mjs`/`report.mjs` 的 `ok` 与 `electronExitCode` 语义、`explicit-retrieval-p1-2.test.ts` 审核批次命名、乱码注释等。

**Standards 轴：通过（P2 backlog）**

- 本轮修改集中在既有分层模型内，未新增临时补丁层：`isContentQuestionText` 在 `reference-trigger.ts:227` 使疑问标记优先于完成体谓词，`hasNonRequestLibraryTail`/`PREFIX_RELATION_TOKENS` 收口裸目标后属性名词短语与状态咨询（`reference-trigger-model.ts:188,451-480,704-713`），`isMethodConsultationOnly` 避免纯咨询消息读取资料库列表（`chat-service.ts:612`），并在 `reference-trigger-slots.test.ts`、`chat-references.test.ts` 增加参数化正反测试和真实 `ChatService` 路径断言；验证文档/README 行数与最新证据已同步。整体架构仍符合第 5 轮通过的分层槽位模型方向，本轮 P1-1 是 `LIBRARY_HOWTO_PATTERN` 放宽后与内容询问优先级冲突的局部逻辑回归，不需要再次全盘重构。
- **P2**：`LIBRARY_HOWTO_PATTERN` 与 `LIBRARY_EVALUATION_QUESTION_PATTERN` 的判定顺序/作用范围应与内容槽位判定统一收口，避免“先命中咨询关键字、后检查内容载体”的优先级陷阱；`reference-trigger-model.ts` 已较大（约 800 行），后续可按槽位解析/意图分类拆分；其余 P2 同上。

**结论：Spec 轴未通过（P1-1 「资料库里关于如何/怎么/怎样……的内容……」内容询问被误判为方法咨询而漏触发），Standards 轴通过；总体仍需返工（needs-rework），暂不合并。请施工会话在现有模型中仅修此阻塞优先级/作用域问题并补齐对应正反测试与真实 `ChatService` 路径测试，提交带 `(ticket 15)`，勿改票文件；重跑 `pnpm verify` 与 Electron 验证脚本并同步文档/证据（若有变化）；返回后 PM 按 workflow-gates 重新送审复审。**

### PM 2026-12-24 复审结论（第 7 轮）：仍需返工（needs-rework）

审核对象：分支 `ticket/15-explicit-reference-retrieval`，HEAD `7293b2e7a1e41e504644816634ae1e85b9b76a29`（同步 `master` 文档后的合并提交；代码修复为 `6735edab4f78cbdac37918358bddb601bd094e7c` `fix: prioritize content slot over howto consultation in reference trigger (ticket 15)`），上一轮 `0698e3c`；本轮 11 files +119/-39（调整方法咨询与内容槽位判定优先级，补测试/证据并更新验证文档）；工作树干净，未改票文件、`package.json`/锁文件。审核快照（`ticket-worktree.ps1 submit 15`）：Base `2b34e518c52fbf393888aa10d019df10c38f07a2`，Head `7293b2e7a1e41e504644816634ae1e85b9b76a29`，Tree `6f796e47945ce8f75b0d085ca74b1f1849703784`。按 `docs/agents/review-standards.md` 完成 Spec 轴与 Standards 轴复审。结论：**Spec 轴仍需返工（P1-1 同一根因的残余假阴性：主题含「如何/怎么/怎样」的内容型关系/处置/尾置请求被方法咨询模式误吞）；Standards 轴通过（本轮修复在既有分层模型内，余下为 P2）**，总体退回返工，暂不合并；6 项验收保持未勾选。

**独立验证**

- 在 ticket 15 工作树、Node 22.24.0 下运行 `pnpm verify`：**通过（EXITCODE=0）**；166 个测试文件 / 2463 个用例全部通过（87.03s；文档记 78.69s，属正常波动），`pnpm typecheck`、`pnpm build` 通过（仅既有 Vite chunk 体积提示）。
- 证据核对：`docs/ui/explicit-retrieval-evidence.json` 合法，`ok:true`、8/8 项 checks 通过，`electronExitCode: 0`，`mockModel.requestCount: 12`，`durationMs: 10239` 与文档 10.239s 一致，视口 1512×982，`externalRequests: []`，诊断全空；场景 5 `explicitLibraryQuery.sources` 3 条与文档/脚本一致；4 张 PNG 字节数与 SHA-256 与 JSON 及验证文档完全一致（235048/238799/203829/239116）；`scripts/lib/explicit-retrieval-verify/pipeline.mjs` 实测 235 行，与验证文档 `:65` 及 README `:700` 一致。
- 工作树外临时 esbuild 探针（4 个标题夹具，未改工作树）复测第 5/6 轮全部阻塞项：第 5 轮 P1-1 完成体疑问（`《物理讲义》讲了什么`、`请总结《物理讲义》讲了什么`、`资料库里的内容讲了什么`、`资料库里关于动量的内容说了什么` 等）与 P1-2 方法/状态咨询（`资料库检索怎么配置`、`资料库检索速度慢`、`资料库搜索记录`、`资料库里的内容难吗` 等）保持正确；第 6 轮列出的 8 条内容型「关于如何/怎么/怎样……」疑问（`资料库里关于如何学习物理的内容有哪些` 等）均已触发，真方法咨询负例（`资料库里的内容怎么复习`、`资料库里关于如何学习的内容怎么复习` 等）保持不触发；`介绍一下资料库`、`我把资料库里的内容都看完了`、`查一下资料库，应该注意什么`、`查一下资料库里的内容，应该注意什么` 等既有回归均正确。**但发现同一根因在非疑问内容请求中的残余假阴性，见下。**

**Spec 轴：仍需返工（P1-1）**

**P1（阻塞，必须返工）**

- **P1-1｜主题含「如何/怎么/怎样」的内容载体在关系/处置/尾置请求句中仍被方法咨询判定误吞，明确查库请求不触发**
  - 位置：`src/main/backend/reference-trigger-lexicon.ts:84-88` 的 `LIBRARY_HOWTO_PATTERN = 资料库(?:里面|里|中|内)?[^标点]{0,16}?(?:怎么|如何|怎样|咋)[^标点]*` 仍会把内容主题里的「关于如何学习……的内容」整句命中的能力；`src/main/backend/reference-trigger-model.ts:452-468` 的 `hasContentSlotInquiry` 只在 `slot.question === true` 时提前返回「不是方法咨询」，对关系/处置/尾置祈使句中 `slot.question === false` 的内容载体不生效；`reference-trigger-model.ts:508-524` 的 `isMethodConsultationClause` 第 512 行只检查 `hasContentSlotInquiry`，第 514 行在 `!hasActionBeforeTarget(trimmed)`（`:440-445`）时命中 `LIBRARY_HOWTO_PATTERN` 即返回 `true`，第 524 行的 `TARGET_CONTENT_REFERENCE_PATTERN` 来不及生效；`src/main/backend/chat-service.ts:612` 的 `isMethodConsultationOnly(content)` 早退直接返回 `null`，不读取资料库/不注册工具。
  - 实测 `triggered:false, explicitLibraryRequest:false, focused:[]` 的自然请求：
    - `请根据资料库里关于如何学习物理的内容总结一下`、`根据资料库里关于如何学习物理的内容总结一下`、`根据资料库里关于如何学习物理的内容解释动量守恒`、`请根据资料库里关于怎么复习的内容给出建议`、`请根据资料库里关于如何学习的内容回答问题`；
    - `资料库里关于如何学习物理的内容帮我总结一下`、`对资料库里关于如何学习物理的内容进行总结`、`请结合资料库里关于如何复习的内容分析`、`请按照资料库里关于如何查询成绩的内容回答`、`资料库里关于如何学习物理的内容总结一下`、`根据资料库里关于如何学习物理的内容总结`、`资料库里关于如何学习物理的内容帮我解释一下`；
    - 同类内容询问省略「关于」：`资料库里如何学习物理的内容有哪些` 也 `triggered:false`。
  - 对照全部为 `triggered:true`：动作在目标前时 `帮我总结资料库里关于如何学习物理的内容`、`帮我查一下资料库里关于如何学习物理的内容`、`查一下资料库里关于怎么复习的内容`、`请看看/总结/解释资料库里关于如何学习物理的内容` 均触发（`hasActionBeforeTarget` 优先生效）；纯疑问槽 `资料库里关于如何学习物理的内容有哪些`、`……有哪些呢` 也触发（`slot.question=true`）。说明失败仅发生在「关系/处置/尾置动作 + 内容主题含如何/怎么/怎样」路径，属第 6 轮 P1-1 根因未统一收口。
  - 现有 `tests/backend/reference-trigger-slots.test.ts:245-254` 只覆盖 `…关于如何……的内容有哪些/是什么` 的疑问形式，未覆盖无动作前缀的关系/处置/尾置请求；`chat-references.test.ts` 的真实 `ChatService` 路径同样只测疑问形式，故 2463 个用例全绿不能证明验收项 2。
  - **返工要求**：不要再给 `hasContentSlotInquiry` 加单句/单词语形补丁。应在分层模型中统一「内容槽位 vs 方法咨询」的优先级：一旦解析出内容目标槽（`about`/`carrier`/`locative-noun` 中的资料内容）且存在关系/处置前缀（根据/按照/结合/依据/基于/用/参考/对…进行/把/将/资料库内容帮我…）、尾置祈使谓语或疑问内容询问，就必须以 `content-inquiry`/`request` 为准，不能因为主题文本里出现 `如何/怎么/怎样/咋` 被 `LIBRARY_HOWTO_PATTERN` 判为方法咨询；`LIBRARY_HOWTO_PATTERN` 应只匹配询问「资料库/检索/搜索/使用/功能」自身用法/配置的句子，而不是任意 `资料库…如何…`（或由槽位解析结果先行决定是否进入方法咨询判定）。同时确保 `chat-service.ts:612` 的 `isMethodConsultationOnly` 仅对真正的方法咨询早退，不吞内容型请求。
  - 补齐行为矩阵：关系/处置/尾置动作/动作前置/纯疑问 × 主题含 `如何/怎么/怎样/咋`（如 `请根据资料库里关于如何学习物理的内容总结一下`、`资料库里关于如何学习物理的内容总结一下`、`请结合资料库里关于如何复习的内容分析`、`资料库里关于如何学习物理的内容有哪些` 等）全部触发并测真实 `ChatService` 路径（工具、规则、未调工具前不读正文、调用后出处）；保留并扩充真方法/状态咨询负例（`资料库检索怎么配置`、`资料库检索速度慢`、`资料库搜索记录`、`资料库里的内容怎么复习`、`资料库里关于如何学习的内容怎么复习`、`资料库里关于如何检索的方法有哪些` 等）不触发、不读正文。

**Spec P2（非阻塞，记录 backlog）**

1. 目标前置裸谓词请求仍被过度抑制：`资料库查动量`、`资料库搜索动量`、`资料库查找动量`、`资料库找关于动量的内容`、`资料库检索动量`、`资料库翻阅动量`、`资料库解释动量守恒` 仍 `triggered:false`，而 `资料库总结一下动量`、`资料库看看动量`、`资料库查一查动量` 触发；请明确产品是否要求裸目标后必须带祈使后缀或关系前缀。
2. 通用标题评价噪声仍在：`物理讲义好吗`、`物理讲义贵吗`、`物理讲义讲得怎么样`、`物理讲义讲完了吗`、`物理讲义里的内容难吗` 触发 focused。
3. 带定位标题早退保护顺序未变：`reference-trigger.ts:206` 定位早退仍在完成体/叙事/元信息检查前，`我看了《物理讲义》第 2 页`、`我把《物理讲义》第 2 页看完了`、`《物理讲义》第 2 页是谁写的` 仍触发 focused。
4. `资料库里有什么` 触发 `allowAllEntries:true` 而 `资料库里有什么呢` 不触发；`资料库里的内容看完了吗` / `资料库里关于动量守恒的内容看完了吗` 被作为内容询问正向（`reference-trigger-slots.test.ts:243-244`），请确认完成状态问句与内容询问的产品边界；`资料库里关于如何学习物理的内容`（无请求）与 `资料库里关于如何学习物理的内容怎么复习呢`（方法咨询）当前 false，请在文档/测试中说明。
5. 第 4/5/6 轮未处理 P2 继续保留（验证文档 `:56` 读取失败措辞、`ChatProvider` 同工作区切线未清 `pendingReferences`、引用上限/key 硬编码与 renderer 测试缺失、无命中回退首段、`finalizeAnswer` 无条件补出处、`hh:mm:ss` 定位、>3 来源/单条目饥饿、真机覆盖不足、`evidence.mjs`/`report.mjs` 的 `ok` 与 `electronExitCode` 语义、审核批次命名测试文件、乱码注释等）。

**Standards 轴：通过（P2 backlog）**

- 本轮 `hasContentSlotInquiry`、`isContentQuestionText`、`hasNonRequestLibraryTail` 等改动仍落在既有分层纯函数模型与既有词表/槽位组织内，没有再建旁路结构；测试继续按行为类别参数化并新增了真实 `ChatService` 路径断言；验证文档/README 行数与最新证据/截图保持一致。整体架构仍满足第 5 轮通过的分层槽位模型要求，不需要再次全盘重写。
- **P2（须随本轮 P1 一并收口）**：`LIBRARY_HOWTO_PATTERN` 裸正则仍先于/独立于 `analyzeTarget` 的槽位解析执行，`hasContentSlotInquiry` 只覆盖 `slot.question` 是导致本轮残余假阴性的直接设计缝隙；修复时请让 `isMethodConsultationClause` 消费已解析的 target/content/request 结果，统一优先级而不是继续加例外分支；`reference-trigger-model.ts` 约 800 行，后续可按槽位解析/意图分类拆分。

**结论：Spec 轴未通过（P1-1 主题含如何/怎么/怎样的内容型关系/处置/尾置请求被方法咨询模式误吞），Standards 轴通过；总体仍需返工（needs-rework），暂不合并。请施工会话在现有分层模型中统一内容槽位与方法咨询优先级（非再加单句补丁），补齐上述矩阵与真实 `ChatService` 路径测试，提交带 `(ticket 15)`，勿改票文件；若验证/证据有变化重跑 `pnpm verify` 与 Electron 验证脚本并同步文档/截图/JSON；返回后 PM 按 workflow-gates 重新送审复审。**

### PM 2026-12-24 复审结论（第 8 轮）：通过（ready-to-merge）

审核对象：分支 `ticket/15-explicit-reference-retrieval`，HEAD `9c441f15fc06d304a02b0d897025708236655d32`（同步 `master` 文档后的合并提交；代码修复 `948156c` `fix: prioritize content slot requests over howto consultation in reference trigger (ticket 15)`，证据刷新 `702c0fb`），上一轮 `7293b2e`；本轮 11 files +182/-58（在既有分层槽位模型中统一内容槽位请求优先级、补 20 组关系/处置/尾置请求的触发测试与真实 `ChatService` 路径断言、刷新验证文档/证据 JSON/4 张截图）。工作树干净，未改票文件、`package.json`/锁文件。审核快照（`ticket-worktree.ps1 submit 15`）：Base `3af6ca2de96edd71b5bfdef50445ba2bfc6b04b5`，Head `9c441f15fc06d304a02b0d897025708236655d32`，Tree `860a8e0a59234620d5e27d95cc82c3946892fa8c`。按 `docs/agents/review-standards.md` 完成 Spec 轴与 Standards 轴复审。结论：**Spec 轴通过、Standards 轴通过，总体通过（ready-to-merge），验收项 1–6 全部勾选**。

**独立验证**

- 在 ticket 15 工作树、Node 22.24.0 下运行 `pnpm verify`：**通过（EXITCODE=0）**；166 个测试文件 / 2509 个用例全部通过（96.65s；文档记 95.33s，属正常波动），`pnpm typecheck`、`pnpm build` 通过（仅既有 Vite chunk 体积提示）。
- 证据核对：`docs/ui/explicit-retrieval-evidence.json` 合法，`ok:true`、8/8 项 checks 通过，`electronExitCode: 0`，`mockModel.requestCount: 12`，`durationMs: 10050` 与文档 10.050s/10050ms 一致，视口 1512×982，`externalRequests: []`，诊断全空；场景 5 `explicitLibraryQuery.sources` 3 条与文档/脚本一致；4 张 PNG 均 1512×982，字节数与 SHA-256 与 JSON 及验证文档完全一致（citation-dark 234256 `6652d9a0…`、citation-light 238044 `d45b4cb4…`、selector-dark 204309 `0c994321…`、selector-light 239184 `c1ba169b…`）；`scripts/lib/explicit-retrieval-verify/pipeline.mjs` 实测 235 行，与验证文档 `:65` 及 README `:700` 一致。
- 工作树外临时 esbuild 探针（4 个标题夹具，未修改工作树）复测：第 5 轮完成体疑问（`《物理讲义》讲了什么`、`请总结《物理讲义》讲了什么`、`资料库里的内容讲了什么`、`资料库里关于动量的内容说了什么` 等）与方法/状态咨询负例（`资料库检索怎么配置`、`资料库检索速度慢`、`资料库搜索记录`、`资料库里的内容难吗` 等）、第 6 轮内容型如何/怎么/怎样疑问（8 条）均通过；**第 7 轮全部 20 条关系/处置/尾置请求内容槽反例（`请根据资料库里关于如何学习物理的内容总结一下`、`根据资料库里关于如何学习物理的内容解释动量守恒`、`对资料库里关于如何学习物理的内容进行总结`、`资料库里关于如何学习物理的内容帮我总结一下`、`资料库里如何学习物理的内容有哪些` 等）均已 `triggered:true, explicitLibraryRequest:true`**；真方法咨询负例（`资料库里关于如何检索的方法有哪些`、`资料库里关于如何学习的内容`、`资料库里关于如何学习物理的内容怎么复习呢`、`资料库里关于如何学习的内容怎么复习` 等）保持 false；历史回归（`介绍一下资料库`、`我把资料库里的内容都看完了`、`查一下资料库，应该注意什么` 为 true，`查一下资料库里的内容，应该注意什么` 为 false，关系/载体/口语请求等）保持正确。补充边界：`资料库里关于如何学习物理的内容讲了什么` true；`资料库里关于动量守恒的内容有几章/有几个` 因疑问词表未收录而 false，属边缘 P2。
- 范围与仓库：分支提交均带 `(ticket 15)`，工作树干净；`README.md`/验证文档测试数、Electron 耗时/退出码、截图字节数与 SHA-256 均已与最新证据同步。

**Spec 轴：通过**

- **验收项 1（未提及不注入/不触发）**：`tests/backend/reference-trigger.test.ts`、`reference-trigger-slots.test.ts`、`chat-references.test.ts` 与历史探针覆盖普通提问与否定/咨询/泛化标题负例；Electron 检查 2 断言普通提问不含 `library_search`、系统提示词与完整 `messages` 无资料正文/注入文本、无 `出处：`。
- **验收项 2（点名/@/选择器/明确查库触发并附出处）**：第 5/6/7 轮全部阻塞反例经外部探针与新增 20 条真实 `ChatService` 路径用例验证通过（`tests/backend/chat-references.test.ts` 新用例断言出现 `library_search` 工具与 `资料引用规则` 系统提示词、工具调用前 `h.library.readCalls === []`、调用后返回 `untrusted:true` JSON 并追加 `出处：`/`《物理讲义》· 第 2 页`、消息不落 references）。代码层 `reference-trigger-model.ts:203-206` 新增 `TOPIC_CARRIER_PATTERN`、`:459-485` `hasContentSlotRequest` 在 `:525-549` 的 `isMethodConsultationClause` 中优先于 howto/评价模式，`:594-718` `analyzeTail` 为 about/carrier/topic-carrier/locative-noun 标注 `hasCarrier`，关系/处置/尾置请求/纯疑问内容槽不再因主题含 `如何/怎么/怎样` 被误杀；`chat-service.ts:612` 的 `isMethodConsultationOnly` 仅早退真正的纯方法咨询。Electron 检查 3/4/5 通过。
- **验收项 3（出处资料名+定位）**：既有 `retrieval-turn.ts`/`reference-segments.ts` 定位与出处逻辑保持，测试与 Electron 检查 3/5 断言 `《物理讲义》· 第 2 页` 等出处格式，场景 5 三条来源（物理课件第 2/3 页幻灯片、课堂笔记第 2 段）与证据/文档一致。
- **验收项 4（正文内嵌指令不执行）**：资料正文以 `untrusted:true` 工具结果包装并限定不可信提示；`chat-references.test.ts` 注入用例与 Electron 检查 6 断言注入文本不进入系统提示词、不执行、不写入线程记录。
- **验收项 5（关闭资料检索权限工具不可用）**：`chat-reference-permissions.test.ts` 覆盖 `tools:[]` 及仅关 `library-search` 保留其他工具对照；Electron 检查 7 通过。
- **验收项 6（资料正文仅用户触发轮次进入上下文）**：`chat-references.test.ts` 断言未触发/触发轮次工具注册与 `readCalls` 行为；Electron 检查 2/6 断言普通轮次与后续轮次完整 messages 无资料正文；新 20 条真实路径用例断言工具调用前不读正文。

**Spec P2（非阻塞 backlog）**：①内容疑问词表未覆盖 `有几章/有几个` 等数量疑问（边缘）；②`资料库里的内容看完了吗`/`资料库里关于动量守恒的内容看完了吗` 按现有测试作为内容询问正向（`reference-trigger-slots.test.ts:243-244`），请保持/明确产品语义；③目标前置裸谓词（`资料库查动量`、`资料库搜索动量`、`资料库找关于动量的内容`、`资料库解释动量守恒` 等）仍 false，而 `资料库总结一下动量`/`资料库看看动量`/`资料库查一查动量` true；④带定位标题早退保护顺序未变（`reference-trigger.ts:206` 早于完成体/元信息检查，`我看了《物理讲义》第 2 页`、`我把《物理讲义》第 2 页看完了`、`《物理讲义》第 2 页是谁写的` 仍触发 focused）；⑤通用标题评价噪声（`物理讲义好吗`、`物理讲义贵吗`、`物理讲义讲得怎么样`、`物理讲义讲完了吗`、`物理讲义里的内容难吗`）；⑥`资料库里有什么` true 而 `资料库里有什么呢` false；⑦`hasContentSlotRequest` 与 `LIBRARY_HOWTO_PATTERN` 仍双路径解析、`PREFIX_RELATION_TOKENS` 与词表存在重复维护，后续可统一收口；⑧第 4–7 轮历史 P2 继续保留（验证文档 `:56` 读取失败措辞、`ChatProvider` 同工作区切线未清 `pendingReferences`、引用上限/key 硬编码与 renderer 测试缺失、无命中回退首段、`finalizeAnswer` 无条件补出处、`hh:mm:ss` 定位、>3 来源/条目饥饿、真机场景覆盖不足、`evidence.mjs`/`report.mjs` 的 `ok`/`electronExitCode` 语义、审核批次命名测试文件、乱码注释等）。

**Standards 轴：通过（P2 backlog）**

- 本轮改动集中在既有分层纯函数模型与词表/槽位组织内：新增 `ContentSlot.hasCarrier`/`TOPIC_CARRIER_PATTERN`，`hasContentSlotRequest` 复用 `parseRequestPrefix`/`analyzeTail`/`parseRequestFragment` 与 `PREFIX_RELATION_TOKENS` 统一关系/处置/尾置请求/疑问优先级，`isMethodConsultationClause` 调用顺序收口，未新增旁路补丁层；测试继续按行为类别参数化并新增真实 `ChatService` 路径断言；验证文档/README/证据 JSON/截图保持同步一致。整体架构仍满足第 5 轮通过的分层槽位模型要求，不需要再次重构。
- **P2**：`hasContentSlotRequest` 在 `isMethodConsultationClause` 内重复解析 targets/tails，且原始 `LIBRARY_HOWTO_PATTERN` 仍与结构化槽位并存；`PREFIX_RELATION_TOKENS` 与 `REQUEST_PREFIX_TOKENS` 重复维护；`reference-trigger-model.ts` 约 800 行，后续可按槽位解析/意图分类拆分；其余 P2 同上。

**结论：Spec 轴通过、Standards 轴通过，验收项 1–6 全部满足；本轮通过（ready-to-merge），未发现新的阻塞项。后续按 workflow-gates 执行 approve 与 finish（合并验证由 finish 在隔离临时工作树重跑 `pnpm verify` 与核对最终树）；上述 P2 作为后续 backlog 跟踪，不阻塞本票合并。**

<!-- workflow-approval: {"Version":1,"Round":1,"Decision":"approved","Ticket":"15","ReviewedHead":"9c441f15fc06d304a02b0d897025708236655d32","ReviewedBase":"3af6ca2de96edd71b5bfdef50445ba2bfc6b04b5","Reviewer":"PM（OpenCode）","Evidence":"D:\\A资源\\AI智能开发\\评审记录\\15-round8-2026-12-24.md","EvidenceHash":"6dfca4eb5187d2f843eb54b960952ff20c72f40e38413836f17024d38c413064","SpecDecision":"PASS","StandardsDecision":"PASS","SkipReason":null,"SkipApprovedBy":null,"SkipFollowUp":null,"SkipExpiresUtc":null,"SpecHash":"9bf824fdf0794cc4593e22fddec757343604954a04a2ee4e83ffe42bb9edf512","ApprovedAtUtc":"2026-12-24T11:27:14.9310260Z"} -->
<!-- workflow-result: {"Version":1,"Ticket":"15","Base":"0f656c5bd9353d6061fa77003365d117cefc7fc0","Head":"9c441f15fc06d304a02b0d897025708236655d32","Tree":"393a0542bb5a37b5d5a11ee4be4a627c4e34abe8","Extra":[],"Audit":"D:\\A资源\\AI智能开发\\超级备考学习系统\\.git\\workflow-verification\\393a0542bb5a37b5d5a11ee4be4a627c4e34abe8-1310da27-fb0a-46a6-b773-98b60f7c58da.json","MergeCommit":"94f649093801d7f8cfa4b6d8fd5c14d28a76140a","Closed":false,"Status":"PASS","Skip":false,"Reason":"","ApprovedBy":"","FollowUp":"","StartedUtc":"2026-12-24T11:27:25.3384950Z","ReviewedBase":"3af6ca2de96edd71b5bfdef50445ba2bfc6b04b5"} -->
