# 工作流操作手册（WF-13 至 WF-18）

所有命令从主工作树的 `master` 执行。施工会话只在自己的工作树写代码。下文以 15 号票展示参数，演练时换成专用低风险票。已开工的票从送审步骤继续，不能重复开工。

## 上线与旧票迁移

1. 在维护窗口暂停开票、合并和提交，先确认没有正在运行的旧版操作。记录主干 SHA、`git config --show-origin --get core.hooksPath` 和 `git worktree list --porcelain`。逐个核实脏工作树、未完成合并和已合并未关票的记录。先用对应旧流程收尾，保留所有未提交文件。
2. 在隔离副本完成一次从开票到关票的演练。特别检查主工作树和关联工作树的钩子。若已配置相对路径 `.githooks`，新文件随各工作树检出即可生效，需要在合并升级前安排好窗口。若有其他钩子，先保留并协调兼容方案。原先未配置且已确认不会覆盖自定义钩子时，运行 `git config --local core.hooksPath .githooks`。
3. 旧 `done` 票保留历史。未完成票保留现有分支和工作树，由各负责人在改动已提交且方便同步时合入升级后的主干。原 `ready-to-merge` 票若没有有效快照，PM 在主仓库退回 `in-review` 并提交原因，重新送审。禁止根据历史评论补造通过记录。旧版已合并但缺恢复日志的票由 PM 核对原合并并人工收尾。
4. 先试跑一张低风险票，检查下游解锁、审计文件与工作树。回退时暂停合并，先核对所有已合并未关闭的票，保存证据与日志。由治理票回退相关代码并恢复原钩子配置。不得重复合并或强制清理工作树。

## 诊断、开工与同步

建议在当前终端选择 Node 22.24.0 或 24，单独确认 pnpm 可离线运行，并确保 Git 支持 `merge-tree --write-tree`。不要为某张票切换全局环境。

~~~powershell
$wf = '.\scripts\ticket-worktree.ps1'
$n = '15'
& $wf doctor
& $wf status
& $wf list
~~~

`doctor -Json` 返回环境报告，退出码 0 表示可用，1 表示阻塞，2 表示检查异常。依赖缺失或脏目录可能只显示警告，变更操作仍要求主工作树干净。`status -Json` 提供票据、工作树和文件重叠列表。重叠先协调修改范围，无需停止全部开发。

- 只有 `Frontier=YES` 的新票才执行 `& $wf start $n`。若状态提交成功但工作树创建失败，先检查分支与目录，双方都不存在且最近一次票据提交是该次开工时才可重试。
- 施工分支普通提交信息包含对应票号，例如 `fix: handle cancellation (ticket 15)`。同步前请先让施工负责人提交并检查改动。PM 运行 `& $wf sync $n`，若冲突则在该票工作树处理，重新验证后送审。
- 治理票要修改受保护文件，由 PM 在主干票据正文、`## Comments` 之前逐行列出准确的仓库相对路径并写明理由，例如 `**Allow-Path:** docs/agents/test.md`。只认 master 上的授权，不用目录或通配符。施工分支永远不能修改 `.scratch/`，授权本身由 PM 维护。
- 若票据需要附加验证，PM 在正文逐行填写 `**Verify-Script:** scripts/smoke.mjs`。使用已跟踪的普通脚本，路径从 `scripts/` 开始、以 `.mjs` 结尾，不加参数。验证不得改写受控文件或产生非忽略的未跟踪文件。

## 送审、批准与合并

1. PM 在主仓库将待审票的 `**Status:**` 改为 `in-review`，提交该票。票内保留单独一行 `## Comments`，其后记录验收评论。用以下命令取得审核快照。`submit` 只读，不替 PM 改状态。

~~~powershell
$snapshot = & $wf submit $n | ConvertFrom-Json
$snapshot | Format-List Ticket,Head,Base,Tree
~~~

2. 审核人基于上述 Head 和 Base 审查需求、代码质量、验证结果和风险。未通过则退回 `needs-rework`。若通过，在独立 UTF-8 证据文件中记录具体依据和完整提交号，并各用一行写明 `Spec PASS` 与 `Standards PASS`。文件在批准至合并期间必须可读且内容不变，建议用仓库外的稳定绝对路径。不要把仍会追加审批记录的票据本身当成证据。
3. PM 使用审核时保存的快照。示例中的审核人和文件名替换为真实值。不要为了让检查通过而临时取最新 SHA。

~~~powershell
$review = @{
  ReviewedHead = $snapshot.Head
  ReviewedBase = $snapshot.Base
  Reviewer = '实际审核人'
  Evidence = 'D:\评审记录\15-本轮.md'
}
& $wf approve $n @review
& $wf finish $n -DryRun
& $wf finish $n
~~~

每步成功后再继续。`approve` 提交审批信息并改为 `ready-to-merge`。仅票据状态、验收勾选与评论的变化通常不必同步。需求正文、审核证据、施工提交或主干工程文件变化时，应停止并按需同步、重新送审。

`-DryRun` 不执行测试、合并或清理。正式操作按固定提交在临时工作树合并，核对 Git 树，冻结安装隔离依赖并执行 `pnpm verify` 与附加脚本。验证后再核对引用与最终树。审批结论不能代替实际测试。工作流写操作互斥，冲突时先等现有命令结束，不手工删除锁文件。

## 例外与补验

只适用于已经批准的环境例外。已知失败、上次验证未完成、审批过期或字段不符时不得跳过。同一份审批参数附加以下字段，替代常规批准及合并步骤。审批人姓名用于追溯，不能认证身份。

~~~powershell
$exception = @{
  SkipVerify = $true
  Reason = '填写已确认的环境故障'
  ApprovedBy = '实际批准人'
  FollowUp = '填写补验负责人、期限与恢复条件'
}
$expiry = [DateTime]::UtcNow.AddHours(4).ToString('o')
& $wf approve $n @review @exception -ExpiresUtc $expiry
& $wf finish $n -DryRun @exception
& $wf finish $n @exception
~~~

有效期以 UTC 指定，最长七天。例外只跳过 `pnpm verify`，其他检查和附加脚本仍执行。合并后标记 `pending`，保留工作树并阻塞下游。环境恢复后执行 `& $wf resume $n`，对原合并提交完整补验。失败时保留现场并安排修复，禁止手工勾选通过。

## 中断与清理

| 现象 | 下一步 |
|---|---|
| 正式合并前验证失败 | 查看错误指向的临时目录与日志。确认主仓库尚未合并，修复后按需复审并运行完整验证 |
| 主仓库仍处于合并中 | 停止其他写操作，人工核对 HEAD、MERGE_HEAD、暂存区和外部修改，禁止盲目中止 |
| 已合并、关票失败 | 检查主仓库干净且合并与日志一致，执行 `& $wf resume $n`，不要重复执行合并 |
| 已关闭、清理延后 | 核实分支与目录，尤其是被忽略的依赖、构建产物和用户数据；保留有疑问的目录。安全后运行 `resume` 重试 |
| 恢复记录与票据或主干不符 | 停止自动操作，PM 对照原合并的两个父提交、树和审批记录处理 |

主仓库 `.git/workflow-recovery/<票号>.json` 保存恢复状态，`.git/workflow-verification/` 保存验证审计。它们属于本地资料，迁移前应备份。`& $wf cleanup` 默认预演。核实所有候选目录确实失效、磁盘在线后，才可执行 `& $wf cleanup -Apply` 清除过期元数据。该操作不能代替关票，也不用于删除仍存在的工作树。
