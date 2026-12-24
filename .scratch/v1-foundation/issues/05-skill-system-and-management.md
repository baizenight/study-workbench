# 05: 技巧系统与管理页

**What to build:** 技巧系统与「预设与技巧管理」的技巧页签：字段含名称、描述（自动触发时对模型可见）、指令内容（提示词）、触发方式（模型自动触发 / 用户手动触发）、启用开关。自动触发技巧经工具调用供模型按名称与描述自行判断调用，用户也可手动调用；手动触发技巧只能由用户在输入框技巧入口主动调用，模型不得自行调用；手动触发技巧不出现在自动触发的工具列表中。支持新建、编辑、删除、启用/停用、导入导出本地文件。内置初始技巧包 10 个纯提示词技巧（覆盖两类触发）：讲解/推导、苏格拉底提问、费曼复述、出题机（出题 + 批改）、错题归因、对比表、思维导图、一页纸速记、双语精读、作文批改。技巧与预设共同约束教学方式；冲突时预设的输出约束（长度/范围/工具权限）优先。仅提示词型技巧，不执行脚本或任意代码。

**Blocked by:** 04：预设系统与管理页

**Status:** ready-to-merge

- [x] 技巧页签展示内置 10 个初始技巧（覆盖自动/手动两类触发），可启用/停用
- [x] 可新建、编辑、删除自定义技巧，切换触发方式，启停，导入导出
- [x] 自动触发技巧以工具形式提供，调用后其指令生效（mock 运行时测试可证）
- [x] 输入框技巧入口只列已启用且可手动调用的技巧；手动触发技巧不会出现在自动触发工具列表中
- [x] 停用的技巧不进入运行时请求
- [x] 预设输出约束与技巧冲突时预设优先（有可验证用例）
- [x] 不提供脚本/任意代码执行入口

---

## Comments

### 2026-12-23 PM 审核（退回返工）
- 审核对象：分支 `ticket/05-skill-system-and-management`，HEAD `71e9faf`，merge-base master `ca9a7e6`；`git merge-tree master HEAD` 无冲突；分支未改 `.scratch/`、`docs/agents/`、`AGENTS.md`、README 与依赖；commit 均带 `(ticket 05)`。
- 独立验证（Node 22，工作树）：`pnpm verify` 退出码 0；typecheck 通过；vitest 135 个测试文件 / 1439 个用例全部通过；build 通过。自动化通过不等同验收通过。
- 结论：Spec 轴需要返工（1 项 P1）；Standards 轴需要返工（2 项 P1）。退回返工，暂不合并，7 项验收保持未勾选。

**Spec 轴（需要返工）**
- 验收对照：①通过；②通过；③通过；④部分实现（阻塞）；⑤通过；⑥通过；⑦通过。
- P1-1 自动触发技巧无法由用户手动调用：`src/renderer/chat/ChatPanel.tsx:199-202` 只列 `trigger === 'manual'`；`src/main/backend/chat-service.ts:543-550` 拒绝已启用 auto 技巧的 `skillId`；与票面 What to build 及 spec §4.9（`.scratch/v1-foundation/spec.md:207-208`）「自动触发技巧…用户也可手动调用」不符。测试/脚本/UI 文案固化了错误行为（`tests/backend/skill-ipc.test.ts:216,237-244`、`tests/renderer/skill-management.test.tsx:199-208`、`scripts/verify-skills-ui.mjs:725-758,822-826`、`docs/ui/skills-evidence.json:329-347`、`SkillManagementPanel.tsx:133`、`SkillForm.tsx:178-180`）。
  - 返工：后端只校验技巧存在且已启用（不限制 trigger），auto 技巧手动调用后经 `invokedSkill` 注入本次提示词；渲染端入口列出全部已启用技巧；更新文案、测试、真机脚本与证据。
- Spec P2 backlog：重试丢失手动技巧；自动技巧工具调用未进 UI/历史；预设缺失时自动技巧工具 fail-open；evidence 字段不实；导入大小限制字节/字符不一致；脚本漏断言导入 manual 技巧；ticket 04 证据耦合抖动。

**Standards 轴（需要返工）**
- P1-1 真机脚本 `scripts/verify-skills-ui.mjs:1-1203` 单文件混合职责且重复既有 helper/mock：CLI/证据构造/helper/8 项 checks/启动清理全部堆在一个文件，违反 `review-standards.md` >500 行混合职责与重复逻辑规则；重复 `scripts/lib/preset-verify/ui.mjs` 的点击/填表/文件输入 helper 及既有本地 OpenAI SSE mock。返工：拆入 `scripts/lib/skill-verify/` 小模块，薄入口，复用或抽取共享 helper/mock，保持命令与证据结构兼容。
- P1-2 技巧工具绕开既有 `AgentRuntimeTool`/`request.tools` 管线：`ai-sdk-agent-runtime.ts:162-178,347-352` 在 adapter 内另建 `buildSkillTools()` 并与 builtinTools 合并覆盖；权限门控分裂（`builtin-tools.ts:395-412` vs `skill-prompt.ts:30-36`），`preset === null` 时内部工具 fail-closed 但自动技巧工具仍暴露（fail-open）。返工：技巧工具下沉后端工具层，以 `AgentRuntimeTool` 在 `chat-run-manager.ts`/`builtin-tools.ts` 统一构建与权限/冲突门控，经 `request.tools` 注入，删除 adapter 内分支；更新测试并补 mock runtime 技巧调用与无预设/空权限不暴露用例。
- Standards P2 backlog：skill-store 与 preset-store 启动恢复/队列/CRUD 脚手架重复；`skill-prompt.ts:46-63` 约束摘要重复且漏 `style`/`mustInclude`；`docs/ui/skills-evidence.json` 绝对路径泄漏本机用户名、`authorizationPresent` 恒 false、`state1Cleaned` 硬编码；缺 README/`docs/evidence/ticket-05` 说明；测试边界（损坏 schema、IPC 导入/停用、表单校验与恢复默认）。
- 融合与证据：`ca9a7e6..HEAD` 43 文件 +5223/-88；合并 master 无冲突，保留 ticket 16/04 代码；`aadbee0` 中间 merge commit 重复 `const tools` 不可构建，`71e9faf` 已修复；ticket 04 的 preset 脚本与截图更新属必要适配，`presets-evidence.json` 23/23、`skills-evidence.json` 8/8 通过，3 张技能截图与 9 张预设截图字节数/SHA-256 一致。真机未覆盖：非法导入错误、无工具预设隐藏技巧工具、重试保留手动技巧、auto 技巧手动调用（本轮未实现）；未用真实模型验证预设优先遵从度。
- 返工要求：仅修 Spec P1-1、Standards P1-1、P1-2；P2 记 backlog 不混入本轮。提交带 `(ticket 05)`，不要修改 `.scratch/` 票文件、`docs/agents/`、`AGENTS.md`；完成后重跑 `pnpm verify` 与 `node scripts/verify-skills-ui.mjs` 更新证据并回报等待复审。

### 2026-12-24 PM 复审（通过，ready-to-merge）
- 审核对象：分支 `ticket/05-skill-system-and-management`，HEAD `61260cf`（返工提交 `2fe230e`、合并 master `515f4fe`、更新证据 `61260cf`），merge-base master `d84d49b`；当前 master `f43d76d` 仅多票文档提交，`git merge-tree` 无冲突；工作树干净，未改票文件、`docs/agents`、`AGENTS.md`、`package.json`/锁文件，commit 均带 `(ticket 05)`。
- 独立验证（Node 22.24.0，工作树）：`pnpm verify` 退出码 0；tsc 通过；vitest **135 个测试文件 / 1441 个用例全部通过**；build 通过。`docs/ui/skills-evidence.json` `ok:true`、8/8 checks、诊断为空、外部请求 0、mock 请求 3 次；3 张技能截图与 9 张预设截图字节数/SHA-256 均一致。真机脚本未由 PM 重放，断言已逐项核对。
- **Spec 轴：通过（无 P1）**。上一轮 P1-1 已彻底修复：后端只校验技巧存在且启用、不限触发方式；输入框入口列出全部已启用技巧；自动技巧手动调用经 `invokedSkill` 注入系统提示词；手动技巧不进入自动工具列表；文案、测试、真机脚本与证据已同步。7 项验收全部通过并已勾选。
- **Standards 轴：通过（无 P1）**。上一轮 P1-1 已解决：`verify-skills-ui.mjs` 拆为 40 行薄入口与 `scripts/lib/skill-verify/` 小模块，复用共享 UI helper 与 SSE helper；P1-2 已解决：技巧工具下沉 `builtin-tools.ts` 并以 `AgentRuntimeTool` 经 `request.tools` 统一注入，删除 adapter 分支，无预设/空权限 fail-closed，权限与重名冲突门控及测试补齐。
- **遗留 P2（非阻塞 backlog）**：
  - Spec：重试会丢失手动技巧；自动技巧工具调用无 UI/历史痕迹；预设约束摘要漏 `style`/`mustInclude`；证据 `authorizationPresent` 未采集恒 false、`cleanup` 字段硬编码、临时绝对路径泄漏用户名；导入大小限制字节/字符不一致；README 技巧占位文案过期且缺 `docs/evidence/ticket-05`；ticket 04 预设证据随重跑抖动；真机未覆盖非法导入错误、无工具预设隐藏工具、重试保留手动技巧与具体约束数值；schema 非法恢复、无预设端到端、停用 auto 技巧手动调用、表单校验/恢复默认等边界测试缺口；选中技巧后停用残留旧值（fail-safe）；两 store 脚手架重复；一处断言失败文案不准确。
  - Standards：脚本模块残留大量未使用 import、`stages/persistence.mjs` 引用不存在的 `ctx.stateRestartSource`、`skill-store.getSkill()` 无调用者、retry 未使用解构；`scripts/lib/skill-verify/context.mjs:54` 调用未导入的 `errorMessage`（超时且存在 `lastError` 时报 `ReferenceError`，建议合并前顺手修复）；两处门控策略重复且 `createSkillTools` 注释与实际检查不一致；mock HTTP 骨架仍重复、SSE helper 硬编码 `chatcmpl-skill-verify`、pipeline 先关 mock server 再清 Electron 运行时；`manualSkills` 命名不准确；测试 helper 重复。
- 结论：Spec 与 Standards 两轴均通过，7 项验收勾选，进入 `ready-to-merge`，随后执行 `ticket-worktree.ps1 finish 05` 合并关闭。
