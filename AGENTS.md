# 超级备考学习系统

## Agent skills

### Issue tracker

本地 Markdown tracker：issues 与 specs 存放在工作区的 `.scratch/<feature-slug>/` 下。详见 `docs/agents/issue-tracker.md`。

### Triage labels

使用默认的 triage 标签词汇：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。详见 `docs/agents/triage-labels.md`。

### Domain docs

单上下文（single-context）：工作区根目录 `GLOSSARY.md`，ADR 放 `docs/adr/`。详见 `docs/agents/domain.md`。

## 并行施工约定（重要）

- 开工、送审、例外和恢复按 [工作流操作手册](docs/agents/workflow-gates.md) 执行。由主仓库 PM 保存 submit 的快照，审核通过后运行 approve。手写 ready-to-merge 不能替代审批。先关票再清理，验证待补时禁止解锁下游。

- 主仓库目录（`master`）只用于集成、验收与 PM 文档；施工会话必须在自己的工作树（`git worktree`）与分支 `ticket/<NN>-<slug>` 内工作，禁止直接在主仓库或 `master` 上开发、合并。
- 工作树由主仓库的 `scripts/ticket-worktree.ps1 start <NN>` 创建；流程、规则、合并与派活提示模板见 `docs/agents/parallel-workflow.md`。
- 票据生命周期（`Status` 状态机）、验收门禁与施工提示模板见 `docs/agents/ticket-lifecycle.md`；每次审核必须遵守 `docs/agents/review-standards.md`（Spec + Standards 两轴，代码质量优先、拒绝屎山与频繁打补丁、必要时全盘重构）；工作流改善采纳与需用户参与事项见 `docs/agents/workflow-improvements.md`；当前 frontier 用 `scripts/ticket-worktree.ps1 status` 查询，不要依赖手工维护的并行建议。
- **施工会话多用子代理加速**：把独立调研、互不重叠模块/测试/文档及两轴 self-review 并行委派给多个子代理；禁止多个子代理同时修改同一共享文件；主会话负责设计决策、整合与最终验证（详见 `docs/agents/parallel-workflow.md` 施工规则第 8 条）。
