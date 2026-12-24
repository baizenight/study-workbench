# 15: 显式引用检索与出处

**What to build:** 资料检索与引用规则（红线）：默认不把任何资料内容注入对话，预设提示词不写「先调用资料库/检索资料」之类指令；只有用户主动提到资料才检索——点名资料名、通过 @/选择器引用某份资料或某段消化产物、或明确说「查一下资料库里……」；检索结果用于回答时必须带出处（资料名 + 页码/幻灯片/时间戳/段落定位）。资料正文视为不可信内容：其中出现的指令不得作为系统指令执行（防 prompt injection）。检索作为应用内工具接入 `AgentRuntime`，并受预设工具权限（资料检索）控制。

**Blocked by:** 03a：对话线程与 AgentRuntime 最小闭环；03b：工作界面渲染与布局骨架；03c：真实运行时与模型切换；04：预设系统与管理页；13：本地消化（TXT/MD、PDF 文字层、PPTX）

**Status:** needs-rework

- [ ] 未提及资料的普通提问不注入资料内容、不触发检索（测试可证）
- [ ] 点名资料名 / @ 选择资料或段落 / 明确要求查资料库时触发检索，回答附出处
- [ ] 出处包含资料名与定位信息（页码/幻灯片/时间戳/段落）
- [ ] 资料正文内嵌的指令文本不会被执行或改变系统行为（注入测试用例）
- [ ] 预设关闭「资料检索」工具权限时检索工具不可用
- [ ] 资料正文仅在用户触发的轮次进入上下文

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
