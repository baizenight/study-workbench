# 19: 附件、@ 引用与学习档案

**What to build:** 输入框附件与引用能力：`+` 附件入口、拖拽文件/截图入输入框、粘贴截图/文本；图片与文件作为消息附件发送并持久化（图片可被多模态模型理解）；附件中的资料若被用户显式引用，回答带出处（沿用 15 的规则）。统一为 @ 选择器：可引用资料、某段消化产物、学习档案。每个工作区一份可编辑的 `学习档案.md`（带初始模板，用户可写「学到哪了」，编辑复用 18 的编辑器）；仅当用户在对话里 @ 或显式引用时才进入上下文，绝不自动注入。工作区之间互不共享。

**Blocked by:** 03a：对话线程与 AgentRuntime 最小闭环；03b：工作界面渲染与布局骨架；03c：真实运行时与模型切换；13：本地消化（TXT/MD、PDF 文字层、PPTX）；15：显式引用检索与出处；18：Markdown 编辑与渲染

**Status:** needs-rework

- [ ] 输入框可经 `+` 入口添加附件、拖拽文件/截图、粘贴截图/文本；附件随消息发送并持久化
- [ ] 图片附件可被支持多模态的模型理解（mock 请求验证包含图片内容）
- [ ] 显式引用附件资料时回答带出处（与 15 规则一致）
- [ ] 每个工作区有 `学习档案.md`，可在应用内编辑（复用编辑器）并持久化；工作区隔离
- [ ] 未 @/引用学习档案时其内容不进入上下文；@/显式引用时进入（mock 请求可证）
- [ ] @ 选择器可选资料、消化产物段落与学习档案并插入引用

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
