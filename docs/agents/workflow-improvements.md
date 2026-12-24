# 工作流改善采纳与用户参与实现表

日期：2026-12-22  
依据：`docs/agents/workflow-review-2026-12-22.md`（审查基线 `master@e3d2bbb`，现已合并入 `master`）

本文件记录两项内容：**已采纳并落地的改善**，以及**需要用户本人参与/决策的工作流改善实现表**。状态更新时同步勾选或改状态，不要另建第二份表。

## A. 已采纳并落地（PM 已在 `master` 实施）

| 编号 | 来源 | 改善项 | 落地内容 | 状态 |
| --- | --- | --- | --- | --- |
| WF-01 | P1-1 | 票据生命周期与关闭机制 | 新增 `docs/agents/ticket-lifecycle.md`（`ready-for-agent → in-progress → in-review → needs-rework / ready-to-merge → done`，`split` 表示已拆票）；`triage-labels.md` 与 `issue-tracker.md` 区分分拣标签与生命周期状态 | 已完成 |
| WF-02 | P1-1 / P2-2 | 回写历史票状态与验收记录 | 01/02/06/07/12 置为 `done` 并勾选验收项；12 保留复审通过 Comments；README 删除/校正过期状态与缓存计数 | 已完成 |
| WF-03 | P1-4 | 统一验证入口 | `package.json` 新增 `verify`（typecheck + test + build）、`smoke`、`smoke:keyring`；新增 `.githooks/pre-push`（可选启用） | 已完成 |
| WF-04 | P1-4 | 升级工作树脚本门禁 | `scripts/ticket-worktree.ps1` 支持 `status`（frontier）、`sync`（工作树内 merge master）、`cleanup`；`start` 更新 `in-progress`；`finish` 强制检查干净、`Blocked by` 均 `done`、票为 `ready-to-merge`、分支未改票文件、`pnpm verify`，合并后自动置 `done` 并提交 | 已完成 |
| WF-05 | P1-2 / P1-3 | 03 切片与优先级前移 | 03 拆为 03a（线程持久化 + AgentRuntime + Mock 最小闭环）、03b（工作界面渲染与布局骨架）、03c（真实模型适配/切换/错误/扩展点）；用户已确认该粒度；03a 工作树已建 | 已完成 |
| WF-06 | P1-2 | 并行前沿恢复 | 为已解锁的 08、09、13 建立独立工作树；frontier 改由 `ticket-worktree.ps1 status` 动态查询 | 已完成 |
| WF-07 | P1-5 | 验收左移与两轴自审 | 施工模板与票模板加入 Testing Decisions / Out of Scope / 两轴 self-review；PM 只把阻塞项放入返工；每张票验收证据写入 Comments | 已完成（写入流程文档与新票） |
| WF-08 | P2-4 / P3 | 同步与并行建议口径 | 文档统一写“工作树内 `git merge master`”；删除 `parallel-workflow.md` 手工维护的时间敏感“当前并行建议”，改为查询命令 | 已完成 |
| WF-09 | P1-3 | 架构债编号化与排期 | 用户确认在 03a 后插入 1 张 prefactor 票；已创建 `23-prefactor-fs-store-and-shutdown.md`（共享 fs-store + 统一退出协调 + ADR，Blocked by 03a），并调整 03b 依赖为 03a + 23；其余拆分方向留待后续独立票 | 已建票，待 03a 完成后开工 |
| WF-10 | P1-4 | 本地 pre-push hook 启用 | 用户确认启用；已在主仓库执行 `git config core.hooksPath .githooks`（`.githooks/pre-push` 跑 `pnpm verify`） | 已完成 |
| WF-11 | P1-2 | 交付口径确认 | 用户确认：时间灵活（不要求两天硬截止）+ 最终以开发模式运行验收（`pnpm dev` / `pnpm start`，不要求安装包）；已更新工作流记录供 22 号验收使用 | 已完成 |
| WF-12 | P1-5 / 施工效率 | 施工会话多用子代理加速 | 用户要求写入施工标准：施工会话并行委派独立调研、互不重叠模块/测试/文档与两轴 self-review；禁止并发修改同一共享文件；主会话整合与验证；已写入 `parallel-workflow.md`、`ticket-lifecycle.md`、`AGENTS.md` 及施工提示模板 | 已完成 |
| WF-13 | 运行环境 | 主仓库与工具检查 | doctor 和变更前检查 | 已实现 |
| WF-14 | 集成 | 合并预演 | 在临时工作树验证最终合并内容 | 已实现 |
| WF-15 | 审批 | 快照绑定 | submit、approve、finish 和 resume | 已实现 |
| WF-16 | 例外 | 审计与补验 | 需批准、原因、期限和补验计划 | 已实现 |
| WF-17 | 保护 | 本地钩子与二次检查 | 受保护路径和提交票号 | 已实现 |
| WF-18 | 诊断 | 工作树检查 | status、cleanup 和重叠提示 | 已实现 |

操作和迁移见 [工作流操作手册](workflow-gates.md)。

## B. 需要用户参与的工作流改善实现表

> 说明：以下事项 PM 无法代替用户完成或必须由用户确认后才能排期；请逐项回复编号与选择。完成后由 PM 更新状态。

| 编号 | 事项 | 为什么需要你参与 | 需要你做什么（具体步骤） | 影响 / 紧急度 | 建议时限 | 当前状态 |
| --- | --- | --- | --- | --- | --- | --- |
| WF-USER-01 | 清理全局 OpenCode 配置污染并轮换已暴露凭据 | 全局 `C:\Users\Lenovo\.config\opencode\opencode.json` 含明文 API key/token，并把 MathGuard 的 `AGENTS.md` 注入本项目；密钥轮换只能由你在各服务商控制台完成 | 1) 打开全局配置，把明文 key/token 改为环境变量或删除，并轮换已暴露的凭据；2) 把全局 `instructions` 中的 MathGuard 条目移除（或确认是否只保留通用规则）；3) 如愿意，可为本项目单独加项目级 `.opencode/` 配置，PM 可协助起草但不读取/回显你的明文密钥 | 安全高风险；立即 | 今天 | 用户已确认自行立即处理（PM 不读取/不改动全局密钥） |
| WF-USER-02 | 确认孤儿工作树 `quiet-comet/design/` 的归属 | 该工作树为 detached HEAD @ `61f3a15`，含未跟踪 `design/`，可能是设计素材；PM 不应擅自删除或提交未知素材 | 查看 `C:\Users\Lenovo\.local\share\opencode\worktree\3f1abc\quiet-comet\design\`，告知 PM：a) 素材保留并转移到项目目录（说明目标路径）；b) 无需保留，可删除工作树；c) 先不动 | 工作树卫生；影响 `git worktree list` 作为活跃状态来源 | 本周 | 用户已确认：视觉基线维持当前 `master`，不采纳 `quiet-comet/design/` 新稿；两个孤儿工作树（`calm-panda`、`quiet-comet`）已由 PM 删除（2026-12-23） |
| WF-USER-03 | 确认 03 切片粒度与验收方式 | 03 是最高风险票，切片与首个工作树会决定后续并行度和验收口径；需要你确认是否符合可演示预期 | 审阅 `.scratch/v1-foundation/issues/03a-*.md`、`03b-*.md`、`03c-*.md` 的范围与验收项，确认是否按 03a → 03b/03c 推进；如希望更小/合并切片直接告知 | 阻塞 03a 施工口径 | 03a 开工前 | 已确认：认可 03a/03b/03c 粒度，按此推进 |
| WF-USER-04 | 03 运行时技术栈选择 | spec/ADR-0001 写的是 AI SDK 7 `ToolLoopAgent` + assistant-ui，但仓库目前未安装 `ai`/assistant-ui 依赖，真实适配器有版本与 API 风险 | 选择：a) 按 ADR-0001 坚持 AI SDK 7 + assistant-ui（03a 先冻结 `AgentRuntime` 接口，03c 接真实适配器）；b) AI SDK 7 仅用 `ai` 包自建循环、Markdown/公式渲染自绘回退；c) 其他指定方案。请回复选项 | 影响 03c 依赖安装与风险；03a 可先用 mock 不受阻 | 03b/03c 开工前 | 已确认：按 ADR-0001 使用 AI SDK 7 + assistant-ui（遇到阻塞先报告 PM） |
| WF-USER-05 | 架构债 prefactor 票是否插队 | 报告 P1-3 建议先做共享 `fs-store`、统一 `shutdown-coordinator`、按领域拆 `contract`、拆 store/facade 与 ADR，否则 03 及后续票继续在重复 IO/退出补丁上叠加 | 选择：a) 03a 之后、03b/03c 之前插入 1 张 prefactor 票（推荐先做 `fs-store` + `shutdown-coordinator`）；b) 与 03/08/09/13 并行开 prefactor 票（注意共享热区冲突）；c) 暂不插队，记入 backlog | 影响返工与合并冲突成本；不阻塞 03a 开工 | 本周内 | 已确认：03a 后、03b/03c 前插入 prefactor 票 23（已建票，Blocked by 03a） |
| WF-USER-06 | 本地门禁启用与 CI 条件 | 仓库无 git remote/CI，只能先靠 `.githooks/pre-push` 与 `finish` 门禁；是否启用 hook 需你确认（也可由 PM 运行 `git config core.hooksPath .githooks`） | 选择：a) 启用本地 pre-push hook（PM 已改 `finish` 强制 `pnpm verify`）；b) 仅保留 `finish` 门禁；c) 后续建远程仓库再接 CI。若选 a 请告知，或自行运行 `git config core.hooksPath .githooks` | 防止机械错误进入 `master` | 本周内 | 已确认：启用本地 hook，已执行 `git config core.hooksPath .githooks` |
| WF-USER-07 | 交付时间与交付形态确认 | spec 中“两天完成”是计划口径，交付形态（`pnpm dev` 运行 vs 免安装 exe/安装包）会显著影响剩余排期与 22 验收；`risks.md` 标注待讨论 | 告知：a) 两天是否硬截止；b) 最终交付是开发模式运行、便携可执行包还是安装包；c) 是否必须在本机 Windows 真机逐项走查 | 影响排期与 22 号端到端验收范围 | 本周内 | 已确认：时间灵活，最终以开发模式运行验收（不要求安装包） |
| WF-USER-08 | 视觉基线是否保持冻结 | 01 已按 `docs/ui/home.jpg` / `home-light.jpg` 返工并合并，spec 备注 2026-12-22 已确认；后续 03/08/09/13 都会复用现有令牌与外壳 | 确认是否继续以当前 `master` 的令牌与外壳为视觉基线，不再追加新美术稿；若后续有新稿请尽早提供，避免再次大范围返工 | 影响所有 UI 票 | 开工前 | 已确认：继续以当前 `master` 的令牌与外壳为视觉基线，不采纳新美术稿；后续新稿需另行确认 |

## C. 后续波次待办（报告建议中尚未落地、无需用户立即参与）

- 波次复盘时把重复机械问题转成脚本/hook；架构债按 WF-USER-05 决策推进：03a 完成后先做 ticket 23，再开 03b/03c；后续波次再评估 contract 领域拆分与 store/facade 拆分票。
- 每张票验收时记录真实复审轮次、同步次数与规模（行数/单文件最大行数），用于验证改进是否有效（报告 §5.6 指标）。
- 用户 2026-12-23 已确认下一波排期：03c 交付并两轴复审合并后，优先并行推进 04（预设系统，关键路径）、17（右侧栏实时文件查看，工作台/右栏热区 owner）、20（探索模式骨架，注意共享热区）；随后 04 → 05/10/15/21，17 → 18 →（15+18 后）19，10 → 11，最后 22 端到端验收与打磨。共享热区串行、一次只合并一张票，当前 frontier 以 `scripts/ticket-worktree.ps1 status` 为准。
- 2026-12-23 已创建小票 `24-digest-worker-test-freshness.md`，修复陈旧 `dist-electron` digest worker 导致测试误用旧 worker 的假红线；等待新会话在 `ticket/24-digest-worker-test-freshness` 工作树处理。
