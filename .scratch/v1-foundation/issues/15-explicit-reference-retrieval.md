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
