# 并行施工约定（git worktree）

本文件说明多会话并行施工时如何避免互相踩文件。**原则：一票一工作树一分支；`master` 只接收验收通过的合并。**

## 为什么用 worktree

- 普通情况下一个仓库目录同一时间只能检出**一个分支**。两个会话在同一个文件夹里干活，就会同时改同一批文件。
- `git worktree`（工作树）让同一个仓库拥有**多个独立工作目录**，各自检出一个不同分支：
  - 主仓库目录 `D:\A资源\AI智能开发\超级备考学习系统`：保持 `master`，只放已验收的成果 + PM 的 tracker/spec/docs。
  - 工作树目录 `D:\A资源\AI智能开发\超级备考学习系统-worktrees\<NN>-<slug>`：每张 ticket 一个，分支 `ticket/<NN>-<slug>`。
- 会话只在自己的工作树里改文件、提交；彼此看不到对方的半成品。干完且验收通过后，按阻塞顺序**一次一个**把分支合并回 `master`，然后删掉工作树和分支。
- Git 自带保护：同一个分支不能在两个工作树同时检出。

> 注意：worktree 隔离的是**文件级冲突**。两票改不同文件但接口约定不一致（IPC 契约、数据结构、设计令牌命名）属于逻辑冲突，要靠「只消费已冻结契约、共享热区串行、按 blocked by 顺序合并」来防。

## 日常操作（用户视角，不用手敲 git）

所有命令在**主仓库目录**执行（Node 22 不是本脚本必需，但后续 `pnpm install` 需要）。

### 1. 开一张票的工作树

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 start 02
```

脚本会从 `master` 创建分支 `ticket/02-personal-settings-and-byok` 和独立目录
`D:\A资源\AI智能开发\超级备考学习系统-worktrees\02-personal-settings-and-byok`。

### 2. 把活派给施工会话

新建一个会话，工作目录选**上一步输出的工作树目录**（不要选主仓库目录），贴这段开场提示（换成对应编号）：

```text
你负责施工 ticket 02。请先读：
- docs/agents/parallel-workflow.md
- .scratch/v1-foundation/issues/02-*.md
- .scratch/v1-foundation/spec.md 中相关章节与 GLOSSARY.md
规则：只在当前工作树与本票范围内改动；不要切分支、不要合并 master、不要改 spec/其它票。
环境：Node 22（把 D:\devtools\node-v22.24.0-win-x64 加进 PATH），在当前目录先 pnpm install。
完成标准：满足票内全部验收标准；跑通 pnpm typecheck 与 pnpm test；把改动 commit 到当前分支（信息带 ticket 编号）；最后报告改动文件、启动方式和验收证据。
```

### 3. 验收通过后，把票合回 master

先检查该票的 `Blocked by` 都已完成并合并、验收人确认通过，然后在主仓库目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 finish 02
```

脚本会：确认主仓库与工作树都干净 → 切到 `master` → `git merge --no-ff` 合并该票分支 → 删除工作树与分支。
如果合并冲突：脚本会自动中止合并，`master` 保持不变；把此事交给 PM 会话处理（先解决冲突再重新 finish）。

### 4. 查看现状

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 list
```

## 施工会话规则

1. **只在分配给自己的工作树里工作**，只提交到 `ticket/<NN>-<slug>` 分支；禁止在主仓库或 `master` 上开发、合并、重置。
2. **只做本票的事**。不要顺手改别的票的文件、spec、`.scratch/` 里的其它文档；需要改共享契约或做跨票决策时，在报告里提出，由 PM 裁决。
3. **共享热区**（多人同时改必冲突，尽量串行或由单票 owner 处理）：
   - IPC 契约与领域类型：`src/shared/*`、`src/main/backend/*`、`src/preload/*`
   - 设计令牌：`src/renderer/styles/tokens.css`
   - 工作台布局 / 输入框 / 右侧边栏
   - `package.json`、`pnpm-lock.yaml`（多票都要加依赖时，合并冲突由 merger/后合并者解决）
4. **契约只增不改**：后续票如需扩展 IPC/数据结构，做最小增量并保持已有通道/字段兼容；不重命名或删除已有契约。
5. **依赖安装**：在工作树里用 Node 22 执行一次 `pnpm install`（pnpm 共享 store，很快）。不要改 `package.json` 里已锁定的 Electron/核心依赖版本。
6. **提交前自检**：`pnpm typecheck` 与 `pnpm test` 通过；commit 信息带 `(ticket NN)`；不要自己合并回 master。
7. **跟踪文件**：`Status:` 更新或 `## Comments` 由合并/验收阶段统一处理也可；施工会话可只在自己的分支追加 `## Comments`，避免多分支改同一文件引发冲突。

## 合并规则

- 只合并**验收通过**且 `Blocked by` 全部已合并的票；按编号/依赖顺序**一次一个**合并。
- `master` 上永远保持可运行、测试为绿。
- 合并冲突不硬来：中止后由 PM 会话在冲突的工作树/分支上 rebase 到最新 `master` 解决，再重新 finish。

## 原始 git 命令对照（供参考，脚本内部就是这些）

```powershell
# 开工（= start）
git worktree add "..\超级备考学习系统-worktrees\02-personal-settings-and-byok" -b ticket/02-personal-settings-and-byok master

# 在 worktree 内提交
git add -A
git commit -m "feat: ... (ticket 02)"

# 收工合并（= finish，在主仓库执行）
git switch master
git merge --no-ff ticket/02-personal-settings-and-byok -m "merge: ticket 02"
git worktree remove "..\超级备考学习系统-worktrees\02-personal-settings-and-byok" --force
git branch -d ticket/02-personal-settings-and-byok

# 查看
git worktree list
git branch -vv
```

## 当前并行建议（依据 tickets 的 Blocked by）

- 01 已合入 `master`。现在可并行开工：**02、06、07、12**（这四票工作树互不重叠；注意都只做本票范围）。
- 02 合入后才能开 **03**；之后 **04 → 05**；03 后可开 **16、20**。
- 同一时间不建议同时开多张都改工作台布局/输入框/右栏的票（如 17、18、19）。
- 一张票如果在会话里做不完或明显超出单会话容量，先停下报告，由 PM 决定是否拆票，不要硬撑到上下文耗尽。
