# 并行施工约定（git worktree）

本文件说明多会话并行施工时如何避免互相踩文件。**原则：一票一工作树一分支；`master` 只接收验收通过的合并。** 票据状态与门禁细则见 `ticket-lifecycle.md`。

## 为什么用 worktree

- 普通情况下一个仓库目录同一时间只能检出**一个分支**。两个会话在同一个文件夹里干活，就会同时改同一批文件。
- `git worktree`（工作树）让同一个仓库拥有**多个独立工作目录**，各自检出一个不同分支：
  - 主仓库目录 `D:\A资源\AI智能开发\超级备考学习系统`：保持 `master`，只放已验收的成果 + PM 的 tracker/spec/docs。
  - 工作树目录 `D:\A资源\AI智能开发\超级备考学习系统-worktrees\<NN>-<slug>`：每张 ticket 一个，分支 `ticket/<NN>-<slug>`（切片票如 `03a-chat-thread-core-slice` 同理）。
- 会话只在自己的工作树里改文件、提交；彼此看不到对方的半成品。干完且验收通过后，按阻塞顺序**一次一个**把分支合并回 `master`，然后删掉工作树和分支。
- Git 自带保护：同一个分支不能在两个工作树同时检出。

> 注意：worktree 隔离的是**文件级冲突**。两票改不同文件但接口约定不一致（IPC 契约、数据结构、设计令牌命名）属于逻辑冲突，要靠“只消费已冻结契约、共享热区串行、按 blocked by 顺序合并”来防。

## 日常操作（用户视角，不用手敲 git）

所有命令在**主仓库目录**执行（Node 22 不是脚本必需，但 `verify`/`pnpm install` 需要）。

### 1. 查看当前 frontier 与票状态

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 status
```

`status` 从票文件的 `Status` 与 `Blocked by` 动态推导：哪些票可开工、哪些在等依赖。**不要手工维护“当前并行建议”快照**（它一定会过期）。

### 2. 开一张票的工作树

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 start 03a
```

脚本会检查 `Blocked by` 的票是否均已 `done`，把票的 `Status` 从 `ready-for-agent` 改为 `in-progress` 并在 `master` 提交，然后从 `master` 创建分支 `ticket/<NN>-<slug>` 和独立目录
`D:\A资源\AI智能开发\超级备考学习系统-worktrees\<NN>-<slug>`。

### 3. 把活派给施工会话

新建一个会话，工作目录选**上一步输出的工作树目录**（不要选主仓库目录），贴这段开场提示（换成对应编号）：

```text
你负责 ticket <NN>-<slug>，只在工作树 <路径> 的分支 ticket/<NN>-<slug> 工作。
开工前：读主仓库最新票文件（只读）、spec 与 ADR；如本地票文件落后，先在工作树内 git merge master（不要改票文件）。
范围：只实现本票验收项，不改其它票、不改票文件 Status/勾选、不顺手重构票外代码；需要跨票改动或改共享契约时先停下报告 PM。

实现要求：
1. 按 tdd 先写失败测试（从票的 Testing Decisions / 公共接口切入），红→绿→小步重构。
2. 每完成一个切片跑 pnpm typecheck 与 pnpm test；交付前跑 pnpm verify（含 build）以及本票要求的 smoke / 截图 / 真机验证。
3. 交付前用 code-review 两轴自查：
   - Spec：逐条核对验收项与 Out of Scope，列出证据；无 scope creep。
   - Standards：对照仓库文档规范与常见代码异味，记录已发现并修复的问题。
4. 多用子代理并行加速：把独立的调研、互不重叠的模块/测试/文档工作与两轴 self-review 委派给多个子代理；不要让子代理并发修改共享文件；主会话负责设计决策、整合与最终验证。
5. 提交 commit 带 (ticket NN)；报告包含：改动文件/行数、执行的命令与结果、真机/截图证据、self-review 结论、遗留非阻塞项/依赖，以及子代理分工与结果。

完成定义（全部满足才算可验收）：
- [ ] 本票所有验收项有可复核证据
- [ ] pnpm verify 通过；本票要求的 smoke/截图通过；工作树干净
- [ ] 票文件未改动；无未跟踪临时文件
- [ ] self-review 两轴报告已给出
```

### 4. 同步 master（分支落后时）

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 sync 03a
```

脚本在对应工作树内执行 `git merge master`（遇冲突自动中止并保留工作树，由 PM 在工作树内解决后重试）。**不要用 rebase 改写已推送/已审查的共享分支历史。**

### 5. 验收通过后，把票合回 master

PM 先在 `master` 上完成验收记录：勾选已通过的验收项、在票的 `## Comments` 追加验收证据与遗留项、把 `Status` 设为 `ready-to-merge` 并提交。然后：

```powershell
# 先预览门禁检查（不合并）
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 finish 03a -DryRun

# 正式合并
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 finish 03a
```

`finish` 门禁（任一不满足即中止，不改 `master`）：

1. 主仓库与工作树都干净；
2. 票 `Status` 为 `ready-to-merge`；
3. `Blocked by` 中所有票均为 `done`；
4. 分支相对 `master` 没有修改任何票文件；
5. 在工作树内执行 `pnpm verify` 通过（需 Node 22 在 PATH；`-SkipVerify` 仅供紧急情况下 PM 显式跳过并在验收记录中注明）。

通过后：`git checkout master` → `git merge --no-ff` → 删除工作树与分支 → 自动把票 `Status` 改为 `done` 并创建 `docs: close ticket <NN>` 提交。合并冲突时自动中止合并、保留工作树与分支，由 PM 解决后重新 `finish`。

### 6. 其它维护命令

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 list
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 cleanup
```

`cleanup` 只做 `git worktree prune` 并列出 detached/dirty 工作树提醒，不擅自删除未知工作树（需要 PM/用户确认归属后再移除）。

## 施工会话规则

1. **只在分配给自己的工作树里工作**，只提交到 `ticket/<NN>-<slug>` 分支；禁止在主仓库或 `master` 上开发、合并、重置。
2. **只做本票的事**。不要顺手改别的票的文件、spec、`.scratch/` 里的任何文档（包括本票文件）；需要改共享契约或做跨票决策时，在报告里提出，由 PM 裁决。
3. **共享热区**（多人同时改必冲突，尽量串行或由单票 owner 处理）：
   - IPC 契约与领域类型：`src/shared/*`、`src/main/backend/*`、`src/preload/*`
   - 设计令牌：`src/renderer/styles/tokens.css`
   - 工作台布局 / 输入框 / 右侧边栏
   - `package.json`、`pnpm-lock.yaml`（多票都要加依赖时，合并冲突由 merger/后合并者解决）
4. **契约只增不改**：后续票如需扩展 IPC/数据结构，做最小增量并保持已有通道/字段兼容；不重命名或删除已有契约。`contract.ts` 的动态派生契约测试必须保持通过，不写死通道数。
5. **依赖安装**：在工作树里用 Node 22 执行一次 `pnpm install`（pnpm 共享 store，很快）。不要改 `package.json` 里已锁定的 Electron/核心依赖版本。
6. **提交前自检**：`pnpm verify` 通过；commit 信息带 `(ticket NN)`；不要自己合并回 master，不要在分支上改票文件。
7. **跟踪文件**：`Status`、验收勾选与 `## Comments` 由 PM 在 `master` 上统一回写；施工会话只在交付报告中提供证据与 self-review。
8. **多用子代理加速施工（施工标准）**：施工会话应积极使用子代理并行处理**相互独立**的工作，而不是全部串行独做。适合委派的包括：代码库定位与方案调研、互不重叠的独立模块实现、独立测试/夹具编写、文档与 README 更新、交付前的 Standards / Spec 两轴 self-review。要求：给每个子代理明确的范围、工作树路径、约束与验收输出；**不要让多个子代理同时修改同一批共享文件**（`contract.ts`、`AGENTS`/README、`tokens.css`、同一 store/组件等），共享文件由主会话统一修改或串行整合；主会话负责设计决策、整合、TDD 把关、运行 `pnpm verify`/真机验证并提交；交付报告中说明使用了哪些子代理及其分工和结果。

## 合并规则

- 只合并验收通过（`ready-to-merge`）且 `Blocked by` 全部为 `done` 的票；按依赖顺序**一次一个**合并。每次验收必须按 `review-standards.md` 同时审 Spec 与 Standards 两轴，代码质量不达标（屎山、频繁打补丁、必要重构未做等）应判返工。
- `master` 上永远保持可运行、`pnpm verify` 为绿。
- 合并冲突不硬来：脚本中止并保留工作树/分支；由 PM 在工作树内 `git merge master` 解决冲突，跑 `pnpm verify` 后重新 `finish`。

## 原始 git 命令对照（供参考，脚本内部就是这些）

```powershell
# 开工（= start，另含状态提交与 Blocked by 检查）
git worktree add "..\超级备考学习系统-worktrees\03a-chat-thread-core-slice" -b ticket/03a-chat-thread-core-slice master

# 在 worktree 内提交
git add -A
git commit -m "feat: ... (ticket 03a)"

# 收工合并（= finish，在主仓库执行；实际由脚本执行门禁）
git switch master
git merge --no-ff ticket/03a-chat-thread-core-slice -m "merge: ticket 03a (chat-thread-core-slice)"
git worktree remove "..\超级备考学习系统-worktrees\03a-chat-thread-core-slice" --force
git branch -d ticket/03a-chat-thread-core-slice

# 查看
git worktree list
git branch -vv
```

## 当前并行建议

本段不再手工维护时间敏感快照。并行前沿以以下命令输出为准：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ticket-worktree.ps1 status
```

同时遵守：一次只合并一张票；同一时间不建议同时开多张都改工作台布局/输入框/右栏或同一批共享热区的票；一张票如果在会话里做不完或明显超出单会话容量，先停下报告，由 PM 决定是否拆票，不要硬撑到上下文耗尽。
