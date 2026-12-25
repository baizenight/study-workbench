# 19: 附件、@ 引用与学习档案

**What to build:** 输入框附件与引用能力：`+` 附件入口、拖拽文件/截图入输入框、粘贴截图/文本；图片与文件作为消息附件发送并持久化（图片可被多模态模型理解）；附件中的资料若被用户显式引用，回答带出处（沿用 15 的规则）。统一为 @ 选择器：可引用资料、某段消化产物、学习档案。每个工作区一份可编辑的 `学习档案.md`（带初始模板，用户可写「学到哪了」，编辑复用 18 的编辑器）；仅当用户在对话里 @ 或显式引用时才进入上下文，绝不自动注入。工作区之间互不共享。

**Blocked by:** 03a：对话线程与 AgentRuntime 最小闭环；03b：工作界面渲染与布局骨架；03c：真实运行时与模型切换；13：本地消化（TXT/MD、PDF 文字层、PPTX）；15：显式引用检索与出处；18：Markdown 编辑与渲染

**Status:** done

- [x] 输入框可经 `+` 入口添加附件、拖拽文件/截图、粘贴截图/文本；附件随消息发送并持久化
- [x] 图片附件可被支持多模态的模型理解（mock 请求验证包含图片内容）
- [x] 显式引用附件资料时回答带出处（与 15 规则一致）
- [x] 每个工作区有 `学习档案.md`，可在应用内编辑（复用编辑器）并持久化；工作区隔离
- [x] 未 @/引用学习档案时其内容不进入上下文；@/显式引用时进入（mock 请求可证）
- [x] @ 选择器可选资料、消化产物段落与学习档案并插入引用

## Comments

### 2026-12-24 第 1 轮审核（PM）

- 审核快照：Base `7a1721adad8e9ac417d1c3b818903b31f4071e73` / Head `129542cdb83bb13d8a6f7a793d58c916c3d5c5fe`（Tree `dd3ecbb25491b70a2721dfba2ef50c8920a23d24`）
- 结论：**需要返工（needs-rework）** — Spec 不通过，Standards 不通过。本轮只修 P1；P2 仅记录 backlog，不混入返工。
- 已核实：`pnpm verify` 通过（实际 170 个测试文件 / 2538 个测试，约 102s；README 写 168 个文件需更正）；`node scripts/verify-ticket19-ui.mjs --skip-build` 退出码 0（5/5 项）；3 张截图尺寸、字节数与 SHA-256 与 `docs/ui/ticket19-evidence.json` 一致；工作树干净，未改票文件/锁文件/依赖，契约只增不改，无硬编码颜色，未发现票外功能夹带。

#### P1（阻塞，本轮返工范围）

Spec / UI 与证据
1. **附件布局破损（隐藏 input 类未定义）**：`ComposerAttachments.tsx:66` 给隐藏 file input 使用 `className="visually-hidden"`，但全仓 CSS 没有该类定义，每个对话页都渲染出可见的原生「选择文件 / 未选择任何文件」控件。提交的 `ticket19-attachments-dark` 与 `ticket19-reference-light` 截图中已清晰可见，说明真机截图与自审未核对页面视觉。请补齐统一隐藏样式（可抽共享 `.visually-hidden`，参考 `timer.css` 的 `.timer-noise-file-input`），重跑真机脚本并更新截图/证据。
2. **文本附件绕过 15 的不可信内容与出处规则**：`ai-sdk-agent-runtime.ts:274-304` 把全部文本附件无 untrusted 包装内联进用户消息，且 `chat-service.ts:409-419` 每轮重放线程历史附件；模型可直接从内联原文作答而跳过 `library_search`，显式 `@notes.txt` 时无法保证 `出处：`（`retrieval-turn.ts:147-153,186-192` 仅实际调用工具才记录出处）。需按 15 规则统一文本附件的不可信边界、显式引用触发与出处，并补真实 AI SDK 请求体、未引用正文不进上下文、prompt injection、`finalizeAnswer` 实际补齐出处的测试（mock 最终回答不要预置「出处」）。
3. **附件类型被无票面依据收窄**：`src/shared/attachments.ts:13-14,55-56` 仅支持 PNG/JPEG/WebP/GIF 与 TXT/MD，PDF/PPTX 直接被拒（测试 `chat-attachments.test.ts:109-114` 还固化了该收窄）。票面要求拖拽「文件」、「图片与文件作为消息附件发送并持久化」，且本票依赖 13 的 TXT/MD、PDF 文字层与 PPTX 消化；请支持与 13 对齐的文件附件及显式引用时的出处定位。如确需只支持图片+TXT/MD，必须先由 PM 在票面明确范围，不能只在 README 自行收窄。
4. **删除线程不清理附件文件**：`chat-service.ts:268-287` 的 `deleteThread` 只删线程状态；全仓 `attachmentStore.remove` 仅用于发送失败清理，删除线程后 `<workspace>/attachments/<id>` 永久残留（磁盘与隐私数据泄漏）。删除线程后清理该线程全部附件（失败记 warning），并补删除后文件不存在的测试。
5. **显式提及判定过于朴素，否定句/子串会误注入**：`material-references.ts:26-31,46-88` 仅做 `lower.includes('@'+name)` / `《name》` 匹配，无否定/分句/名称边界；例如「不要参考《学习档案》回答」「别用 @notes.txt」仍会触发 `resolveDossier`/附件检索并挂上引用工具；附件名为「学习档案.md」时 `@学习档案.md` 还会因子串带出学习档案。请按 15 的否定/作用域/名称边界规则统一解析，并补正反测试（否定句、子串名称、与学习档案同名附件）。
6. **真机脚本与证据文档超出实际覆盖**：`scripts/verify-ticket19-ui.mjs` 头注释称「粘贴截图」，实际只是给隐藏 `input[aria-label="选择附件文件"]` 赋 files 并 dispatch change，未验证点击 `+`、拖拽、paste；check 4 只引用学习档案、未引用附件，不能证明「显式引用附件带出处」；证据 JSON 部分字段是断言后硬编码常量；README 的测试文件数（168 vs 实际 170）及「无 store 失败/取消/生命周期测试」等表述与实际不符。请让脚本注释、README、自审表与证据字段与真实断言一致，并补齐或如实降级标注覆盖（仅 jsdom 的粘贴/拖拽必须从真机覆盖表移除）。

Standards
7. **附件保存/清理事务是补丁堆叠**：`chat-service.ts:362-464` 用 `savedCleaned` + 三层 try/catch + `hasUserMessageWithAttachments` 兜底；`prepareTurn` 失败时内层已清理但未置位，外层再清理一次；`hasUserMessageWithAttachments` 读取异常返回 false，在 `store.mutate` 后出错时有误删已持久化消息附件的风险。测试 `chat-attachments.test.ts:285-286` 已迁就放宽为清理次数 `>=1`，README 声称「savedCleaned 确保只清理一次」不实。改为单一事务 + 单个 `committed` 标记（`store.mutate` 成功即置真），删除内层重复 catch、`savedCleaned` 与 `hasUserMessageWithAttachments`；收紧测试为恰好清理 1 次并更正文档。
8. **`ChatService` 上帝类 + 材料/检索管线打 override 补丁**：`chat-service.ts` 约 921 行；`prepareRetrieval`（678-761）混合权限门控、列库、方法咨询短路、双触发器、档案读取、附件读取合成、手工拼 `ReferenceTriggerResult`、白名单推导与 `readDigest` 路由；`retrieval-turn.ts:68-69,106-111` 新增 `allowedEntryIds` 覆写且与局部函数同名遮蔽；chat-service 又重复实现 `allowAllEntries/focused` 规则；附件缺失在 `material-references.ts:22-24` 与 `chat-service.ts:723-724` 错误码不一致；`material-references.ts` 复制了 `reference-trigger.ts` 的提及检测形状。请抽出「本轮材料/检索」独立协作者，让 `createRetrievalTurn` 直接接收本轮可检索目录并内部算清 allowed 集合，移除 override 参数、白名单复制与手工 trigger spread，统一显式提及检测与错误码；`ChatProvider` 抽出待发送附件逻辑后回落职责规模。
9. **待发送附件生命周期与状态同步缺陷**：`ChatProvider.tsx:337-382` 切换工作区时清空 `pendingAttachments` 但未 revoke 已创建的 preview object URL，卸载也无清理（最多 8MB/批 Blob 驻留）；`removeAttachment` 在 `setPendingAttachments` updater 内执行 revoke 并直接改 ref（不纯 updater）；state 与 ref 在 5 处手工双写；`ChatPanel.tsx:504-521` 的 drop 未检查 `textareaDisabled`，流式生成中拖入附件会触发发送成功后清空新附件、UI 与 ref 分裂且新 URL 泄漏。请抽 `usePendingAttachments`（或独立模块）统一拥有 items 与 URL 生命周期，在移除/发送/切工作区/卸载时回收 URL，去掉 updater 副作用与双源分裂，按钮/拖拽/粘贴统一禁用门控，并补 revoke 断言测试。
10. **580 行单体验收脚本违反既有验证脚本组织方式**：`scripts/verify-ticket19-ui.mjs` 单文件混合 CLI、启动、探针、全部断言、证据 JSON 组装与落盘；`scripts/lib/ticket19-verify/mock-openai.mjs` 重复 ticket 15 等既有 mock 的 SSE/tool_call/socket 骨架。仓库已有 ticket 11/15「薄入口 + `scripts/lib/<feature>-verify/` 分模块」先例；请按该模式拆分（目标单文件 <300 行，复用既有 probes/runtime/SSE 工具），保持行为断言、截图与证据格式不变并重跑通过。

#### P2（非阻塞，记录 backlog）

- 死代码/重复校验：`chat-domain.ts:205` `normalizeAttachmentsInput` 无引用且用 `as` 绕过类型；`normalizeAttachmentInputs` 与 `FileChatAttachmentStore.save` 双重校验；`parseStoredAttachments` 先 `raw.size as number` 再查类型。
- `attachment-store.ts:29-35` 用中文错误前缀分类；`remove` 吞掉错误导致 `onWarning` 收不到；未校验 `<workspace>/attachments` 目录本身符号链接/realpath；MIME 非空时优先于扩展名（`.pdf` 声明 `text/plain` 可绕过），建议扩展名/MIME 一致性或魔数校验。
- 每次发送/重试串行重读线程全部历史附件并全量重放（`chat-service.ts:409-419,494-497`、`chat-domain.ts:443-480`），长线程内存/请求体膨胀；历史附件缺失或切换非 vision 模型会使线程后续消息全部失败。
- 视觉门控在 `chat-run-manager.ts:201-211` 与 `ai-sdk-agent-runtime.ts:352-360` 重复条件与文案；文本附件内联未统一不可信框定。
- 引用 key/标签逻辑在 4 处复制（ChatProvider / LibraryReferenceSelector / ComposerAttachments / chat-domain），建议共享 `referenceKey`/`referenceLabel`；`学习档案.md` 三处硬编码未复用 `WORKSPACE_DOSSIER_FILE`。
- `LibraryReferenceSelector` 用魔法串 `dossier:dossier`、多处 `selectedEntry!` 非空断言，且资料库 `listEntries` 失败时学习档案也不可选；仅引用档案/附件时仍会先 `listEntries`；预设关闭 library-search 时结构化 attachment/dossier 引用被静默忽略且仍写入消息；读文本附件失败抛裸 `Error` 而非 `ReferenceRetrievalError`。
- 显式 `@附件名` 仅匹配本轮 `savedAttachments`，后续轮次静默无效；选择器不列附件；`reference-segments.ts:41-49,68-86` 遇到学习档案含 `> 第 N 页`/`## 第 N 页幻灯片` 时可能误判为结构化消化产物并丢弃前文。
- 渲染层测试缺口：8MB 总上限、对象 URL 清理、仅正文为空时的真实 UI 发送、paste `items` 回退、纯文本粘贴、拖拽 `dragOver/preventDefault`、真实 AI SDK 文本附件请求体；渲染小项：`+` 由纯文本替换既有 `<Icon name="plus">`、`attachmentError` 优先级掩盖其他错误且发送/移除后不清理、每次 dragover 都 setState、`addAttachmentFiles` 串行 `arrayBuffer` 并为 Blob 再复制一份字节。
- 测试夹具重复：`tests/helpers/ticket19-chat-harness.ts` 复制 `createChatHarness`，`ticket19-fixtures.ts` 重复 `startServer`/`openAiStream`/`libraryEntry`，建议并入共享 harness/helper 并去掉票号前缀。

### 2026-12-25 第 2 轮审核（PM）

- 审核快照：Base `45a86e32ca8d7de0932bfd087b45930c8c957f53` / Head `f96d86126ace360241c3447e343143f94b0432e1`（Tree `efc0e3411ddea798a837ca944ef88fd38b127991`）
- 结论：**需要返工（needs-rework）** — Spec 不通过，Standards 不通过。本轮为第 2 轮阻塞返工（按流程为最后一轮阻塞返工）；本轮只修 P1，P2 仅记录 backlog，不混入返工。
- 已核实：`pnpm verify` 通过（实际 170 个测试文件 / 2553 个用例，107.82s；AI SDK `AISDK_DEP_IMAGE_CONTENT_PART` 弃用警告仍在）；`node scripts/verify-ticket19-ui.mjs --skip-build --json` 退出码 0（5/5 项，3 张截图，mockModelRequests 7，诊断为空，Electron 退出码 0）；3 张截图字节数与 SHA-256 与 `docs/ui/ticket19-evidence.json` 一致，已人工查看截图确认无原生「选择文件」控件；工作树干净，分支未改票文件/锁文件/依赖，无硬编码颜色，无票外功能夹带。
- 第 1 轮 P1 已关闭：1（`src/renderer/styles/app.css:43` 定义 `.visually-hidden`，截图已重生成）；2（文本附件不内联，显式引用首步强制 `library_search`，经 `untrusted` 工具结果并由 `finalizeAnswer` 补出处；真实 AI SDK 请求体与历史附件不重放均有测试）；3（支持 PDF/PPTX 经票 13 `runDigestWorker` 解析并带定位/出处；1MB 上限转 P2）；4（`deleteThread` 清理附件，失败记 warning，测试覆盖）；7（单一 `committed` 标记 + finally 清理，测试断言恰好清理 1 次）；9（`usePendingAttachments` 管理对象 URL 生命周期、异步 generation、切工作区/卸载回收，统一禁用门控，revoke 断言完备）；10（脚本拆为薄入口 + `scripts/lib/ticket19-verify/` 模块并复用既有 harness；真实点击 `+` 拦截选择框，证据字段来自真实请求/回答）。第 6 项脚本与证据字段证据已修，README/自审表有残留（见 P1-3）。

#### P1（阻塞，本轮返工范围）

1. **显式提及解析仍未按 15 规则统一，边界/作用域/同名冲突仍有错漏（第 1 轮 #5/#8 残留）**
   - `material-references.ts:27-66` 仍是自建简化匹配，只复用了两个否定 helper，未复用 `reference-trigger-model.ts:251-287` 的 `splitClauses`/`analyzeClauses`，与 `reference-trigger.ts:87-118` 的显式匹配各一套。后果：`不要用 @notes.txt\n@notes.txt 是什么？` 第二行正向提及会被上一行否定作用域误判为否定（未按换行/转折分句）；`请参考@notes.txt回答` / `@notes.txt的薄弱点` 因 `:53-56` 要求 `@` token 后紧跟空白/标点而漏判；`a@notes.txt` 又无前边界约束会误注入。
   - `material-references.ts:114-119` 的 `mentionsSameNamedAttachment` 用裸 `content.includes('@学习档案.md')` 全局压掉档案：正文同时出现 `@学习档案.md` 与 `《学习档案》`（或正向 `@学习档案`）时会丢掉学习档案引用；附件名恰为 `学习档案`（无 `.md`）时仍会同时命中附件与档案。
   - 要求：抽出共享的显式 `@名称`/`《名称》` 提及解析（复用 15 的 `splitClauses`、否定/作用域与词边界；`@` 前排除邮箱/单词内 `@` 等前边界，后边界按文件名扩展名/非名称字符处理以支持中文紧跟；分句覆盖换行与转折），供 `detectReferenceTrigger` 与 `detectExtraReferenceFocus` 共用；删除 `mentionsSameNamedAttachment` 全局 includes 补丁，改为基于解析出的具体 token 区分附件名与档案名，并复用 `WORKSPACE_DOSSIER_FILE`。
   - 必补测试（断言真实聚焦/检索/引用结果，不只测 helper）：
     - `请参考@notes.txt回答` 或 `@notes.txt的薄弱点` 正向触发附件；
     - `a@notes.txt`、`请比较 @notes.txt.bak 与其他内容` 不触发；
     - `不要用 @notes.txt\n@notes.txt 是什么？` 第二行触发、第一行不触发；
     - 正文同时含 `@学习档案.md` 与 `《学习档案》` 时两者都正确聚焦（附件 + 档案），仅 `@学习档案.md` 时只触发附件；
     - 附件名 `学习档案` 与档案同时存在时的歧义规则（明确并测试，不能双触发或静默吞掉）。

2. **附件缺失错误码仍未统一（第 1 轮 #8 残留）**
   - `material-retrieval.ts:75` `if (!attachment) throw referenceNotFoundError()` 仍抛通用 `reference-not-found`（`reference-errors.ts:20-22`），与 `material-references.ts:23-25` 的 `attachment-not-found`（引用的附件不存在）及 README 第 9 行口径不一致。
   - 要求：统一使用 `attachmentReferenceNotFoundError`（或删除不可达分支并证明不可达）；把工厂收拢到 `reference-errors.ts` 或保持单一来源；补/确认对应测试。

3. **README 与自审表仍未与真实断言一致（第 1 轮 #6 残留）**
   - `docs/evidence/ticket-19/README.md:31-35` 分文件用例数/行数过期：实际 `chat-attachments.test.ts` 为 12 用例/588 行；`chat-attachment-references.test.ts` 为 9 个 `it` + `it.each` 5 = 14 个执行用例/438 行；`chat-dossier-references.test.ts` 为 9 用例/465 行；renderer 为 7 个 it/it.each 声明、8 个执行结果/433 行。第 35 行仍写“请求携带字节”（实际只有图片字节，文本附件已不内联）；第 7 行仍指向 `ChatProvider.tsx` 的 `addAttachmentFiles`（现已移至 `usePendingAttachments.ts`）；第 58 行“系统剪贴板 paste 由 renderer 测试覆盖”应如实写为 jsdom 合成事件级覆盖。
   - `README.md:67,69,71` 自审状态写成“以专项测试结果为准”，`:76` P1 写“以本轮代码与专项测试结果为准，真机覆盖限制见上文”是空话；需逐项写明“已实现/已修复 + 具体测试名或证据”，并更新已过期行号。`:83` 脚本清单需补全 `scripts/lib/ticket19-verify/` 下的 browser/cli/evidence/pipeline/screenshots/mock-openai 模块。更新后重跑必要检查，保证所有数字与描述与真实一致。

#### P2（非阻塞，记录 backlog，不混入本轮返工）

- PDF/PPTX 仍按 `MAX_TEXT_ATTACHMENT_BYTES = 1MB` 限制（`src/shared/attachments.ts:10,88-90`），票 13 资料库上限为 50MB（`src/shared/library-limits.ts:9`），UI chip 也显示为“文本”；需产品决定是否放宽并在 README 写明上限。
- 后续轮次不再携带历史图片（`chat-service.ts:387,458`），多轮追问旧图不可用；历史附件仍不可在后续轮次 `@` 引用；强制 `toolChoice=library_search`（`ai-sdk-agent-runtime.ts:375-382`）对不支持强制工具选择的兼容端点有风险。
- `chat-state-store.ts:122-123` 在 `repository.write` 成功后若 `assertAlive` 抛错会清理已落盘附件；PDF/PPTX 判断在 `material-retrieval.ts:83-100` 与 `material-references.ts:156-158` 重复且依据不一致；`ai-sdk-agent-runtime.ts:375,379` 硬编码 `library_search` 未用共享常量；`ChatService`（约 770 行）/`ChatProvider`/`ChatPanel` 仍偏大；renderer 测试存在 React `act` 警告；`attachmentError` 优先级与清理小项；`tests/helpers/ticket19-*` 夹具重复未并入共享 helper。

<!-- workflow-approval: {"Version":1,"Round":1,"Decision":"approved","Ticket":"19","ReviewedHead":"0aff3636aa631da426dfccc79d92632d6107f65f","ReviewedBase":"cc877e6740be0abdc65ab062656500a15122bc8a","Reviewer":"Codex (self-review, user-requested)","Evidence":"C:\\Users\\Lenovo\\AppData\\Local\\Temp\\ticket19-round3-review.md","EvidenceHash":"f3aadfa46b1b4f447a4291b04093201767a02192623d5dd73756286d9d79a050","SpecDecision":"PASS","StandardsDecision":"PASS","SkipReason":null,"SkipApprovedBy":null,"SkipFollowUp":null,"SkipExpiresUtc":null,"SpecHash":"aa3cfb8e7e0d9a22e467ce37b4def9e0e8cfedf3666c20dfeffe26d32f7fda66","ApprovedAtUtc":"2026-12-25T03:23:07.0578150Z"} -->
<!-- workflow-result: {"Version":1,"Ticket":"19","Base":"5028be6ab78db8ab4078921956f89c95d9aebfed","Head":"0aff3636aa631da426dfccc79d92632d6107f65f","Tree":"facddb739a85b5fe20ff8a782973ed51084c3f36","Extra":[],"Audit":"D:\\A资源\\AI智能开发\\超级备考学习系统\\.git\\workflow-verification\\facddb739a85b5fe20ff8a782973ed51084c3f36-7cff4f71-5f35-4230-a7b1-1bd1edf067d5.json","MergeCommit":"580bd56a012dfb2f09b03dc4a55635cda76bb26c","Closed":false,"Status":"PASS","Skip":false,"Reason":"","ApprovedBy":"","FollowUp":"","StartedUtc":"2026-12-25T03:23:43.2480794Z","ReviewedBase":"cc877e6740be0abdc65ab062656500a15122bc8a"} -->
