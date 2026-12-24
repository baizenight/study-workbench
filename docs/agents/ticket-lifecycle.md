# Ticket 生命周期与验收门禁

本文件把 `docs/agents/workflow-review-2026-12-22.md` 的建议落成日常规则。分拣标签（`triage-labels.md`）回答“这张票能不能做/由谁做”，本文件的 `Status` 回答“这张票现在走到哪一步”。两者不要混用，也不要把 `ready-for-agent` 当作完成态。

详见 [工作流操作手册](workflow-gates.md)。验收通过须用 approve 绑定审核提交，不能只手动更改状态。操作与历史文档不一致时以手册为准。

## 状态机

```text
ready-for-agent → in-progress → in-review → ready-to-merge → done
                       ↑            │
                       └─ needs-rework（仅阻塞项）
```

| Status | 设置者 / 时机 | 含义 |
| --- | --- | --- |
| `ready-for-agent` | PM 拆票/规格冻结后 | 已完整定义、依赖已满足或已声明 `Blocked by`，等待施工会话领取 |
| `in-progress` | `ticket-worktree.ps1 start <NN>` 自动写入并提交到 `master` | 施工会话正在工作树内实现 |
| `in-review` | 施工会话交付后由 PM 在 `master` 上更新 | 已提交到分支，等待 PM 两轴审查（Standards + Spec） |
| `needs-rework` | PM 审查发现阻塞项后 | 只修阻塞项；非阻塞建议进 backlog 票/列表，不混入返工 |
| `ready-to-merge` | PM 复审通过并在 `master` 上写验收 Comments 后 | 验收通过，等待 `finish` 门禁合并；`finish` 只接受此状态 |
| `done` | `ticket-worktree.ps1 finish <NN>` 合并成功后自动回写并提交 | 已合并入 `master`，验收项均已勾选 |
| `split` | PM 拆票时 | 原票已拆为子票（如 03 → 03a/03b/03c），子票文件记录依赖关系 |

约束：

- 票文件（`.scratch/<feature>/issues/*.md`）只在 `master` 上由 PM 更新；施工分支**不得修改票文件**，`finish` 会检查分支相对 `master` 是否改过票文件，发现即中止。
- `Status` 行统一格式为 `**Status:** <value>`（在票文件顶部附近）。
- `Blocked by` 行写票号（如 `01：...；02：...` 或 `03a：...`）。`ticket-worktree.ps1 start` 要求被阻塞票全部为 `done` 才允许开工作树；`finish` 再检查一次。
- 验证完整通过才关闭，批准跳过时保留 ready-to-merge 和 Verification pending，恢复补验成功后关票。

## 阶段门禁

| 阶段 | 出口门禁 |
| --- | --- |
| 规格/设计前置 | 验收标准可观察、可复核；跨票接口/数据模型/视觉基线先冻结；架构债转成有编号的 prefactor 票 |
| 拆票 | 垂直切片、独立可演示、单 fresh context 可完成；声明 `Blocked by`；写清 Testing Decisions 与 Out of Scope；大票先拆 |
| 实现 | TDD 红→绿→重构；**多用子代理并行加速**（独立调研/互不重叠模块/测试/文档/两轴自查可委派，禁止并发改同一共享文件，主会话整合与验证）；本地 `pnpm verify` 通过；交付前做两轴 self-review（Standards + Spec）；不改票文件；commit 带 `(ticket NN)` |
| 验收/合并 | PM 按 `review-standards.md` 做两轴审查（Spec + Standards，代码质量优先、拒绝屎山与频繁打补丁、必要时要求全盘重构）；仅阻塞项进返工，最多两轮阻塞修复，出现新 P1 范围缺口则停下重写规格/拆票；`ready-to-merge` 后走 `finish` 门禁 |
| 收尾 | `finish` 自动关闭票；README / 流程文档不残留时间敏感状态；frontier 用 `ticket-worktree.ps1 status` 查询 |

## 施工提示词模板

```text
你负责 ticket <NN>-<slug>，只在工作树 <路径> 的分支 ticket/<NN>-<slug> 工作。
开工前：读主仓库最新票文件、spec 与 ADR；确认 Status=in-progress 且 Blocked by 已合入；
如本地票文件落后，先在工作树内 git merge master（只读票，不改票文件）。
范围：只实现本票验收项，不改其它票、不改票文件 Status/勾选、不顺手重构票外代码；
需要跨票改动或改共享契约时先停下报告 PM。

实现要求：
1. 按 tdd 先写失败测试（从票的 Testing Decisions / 公共接口切入），红→绿→小步重构。
2. 每完成一个切片跑 pnpm typecheck 与 pnpm test；交付前跑 pnpm verify（含 build）以及本票要求的 smoke / 截图 / 真机验证。
3. 交付前做 code-review 两轴自查：
   - Spec：逐条核对验收项与 Out of Scope，列出证据；无 scope creep。
   - Standards：对照仓库文档规范与常见代码异味，记录已发现并修复的问题。
4. 多用子代理并行加速施工：独立调研、互不重叠的模块/测试/文档工作可并行委派给多个子代理；不要让多个子代理同时改同一共享文件；主会话负责整合、运行验证并提交。
5. 提交 commit 带 (ticket NN)；报告包含：改动文件/行数、执行的命令与结果、真机/截图证据、self-review 结论、遗留非阻塞项/依赖，以及子代理分工与结果。
```

## 常用命令

```powershell
# 查看所有票的状态、阻塞关系与当前 frontier
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 status

# 创建/同步/合并（在主仓库执行；需 Node 22 在 PATH）
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 start 03a
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 sync 03a
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 finish 03a -DryRun
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 finish 03a

# 统一验证入口；可选启用本地 pre-push hook（无远程仓库时也可用 finish 门禁）
pnpm verify
pnpm smoke
pnpm smoke:keyring
git config core.hooksPath .githooks
```
