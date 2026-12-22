# 并行施工工作流审查与改进建议

- 审查日期：2026-12-22
- 审查分支：`workflow/reflection`
- 对照基线：`master` @ `e3d2bbb`（ticket 02 合入后）
- 审查范围：`.scratch/v1-foundation/`、`docs/agents/`、`scripts/ticket-worktree.ps1`、`README.md`、`docs/adr/`、`git` 历史与各 ticket 工作树；同时参考全局 OpenCode 配置与 `C:\Users\Lenovo\.config\opencode\skills` 中的 skills（`to-spec`、`to-tickets`、`tdd`、`implement`、`implement-spec`、`code-review`、`retro`、`writing-for-agents`、`triage`、`improve-codebase-architecture`、`codebase-design`、`ask-matt` 等）。
- 不改动现有流程文件或代码；本报告本身就是审查产物，提交在独立工作树与分支上。

## 1. 结论摘要

工作树隔离本身是有效的：主仓库始终保持可运行，多个并行会话没有互相覆盖文件，PM 复审也确实抓到了真实的 P1/P2 缺陷（例如 07 的未来时间戳暂停会话卡死、stopwatch 累计无上界、关窗兜底不销毁窗口；06 的跨午夜不翻日、损坏 `todos.json` 直接覆盖；01 的亮色首帧闪暗与 WCAG 对比度不达标）。因此问题**不是“审查太多”**，而是：

1. **验收前置不足，审查变成了发现问题的第一道门。** 规格、测试 seam、完成定义（DoD）没有在开工前写清楚，导致一轮又一轮地补新阻塞项；阻塞项、非阻塞建议、文档清理和架构债又混在同一批返工里。
2. **执行顺序没有按风险和依赖排。** 视觉基线在 01 实现后才追加，引起 01 大规模返工；03（对话内核，最高技术风险、现已解除阻塞）到 19:39 仍未开工；并行开工的 01/02/07/12 反复同步 `master`（12 已三次、合并 02 后需要第四次）。
3. **票据粒度超出单个上下文窗口，且架构债被推迟到没有期限的“整合阶段”。** 02、12 各约 9000 行增量，单文件/store 超过 1400 行、测试超过 2000 行；原子写、备份、退出协调在 02/07/12 各自实现，同时规定“不得再新增重复补丁”却继续并行新增。
4. **没有自动门禁。** 仓库没有 CI、pre-commit/pre-push hook、lint 或统一 `verify` 脚本；`ticket-worktree.ps1 finish` 只检查工作区干净就直接合并删除，不校验验收状态、依赖票、测试或构建。施工提示的完成标准只有 `typecheck + test`，低于 PM 实际要求的 `build + 真机 smoke + 截图 + 不改票文件`。
5. **跟踪器与文档没有生命周期。** 所有 22 张票（包括已合并的 01/02/06/07）`Status` 仍是 `ready-for-agent`，已合并票的复选框大多未勾；README 在 02 合并后仍写着“当前分支 ticket/02 尚未合回 master”；`parallel-workflow.md` 的“当前并行建议”还停留在“01 已合入，可并行开工 02、06、07、12”。事实源不可信，下一位 agent/人必须靠翻 git 日志重新推断状态。

总体建议：保留工作树隔离与复审，但把审查左移（规格/测试 seam/视觉基线/DoD 开工前冻结），把机械检查自动化（verify + hook/CI + 脚本门禁），把票据改小并按风险先锋推进，建立真正的票据关闭与文档回写机制，并把已识别的架构债变成有编号、有依赖的 prefactor ticket，而不是延期承诺。

## 2. 做得好的地方

- **隔离纪律清楚。** `AGENTS.md` 与 `docs/agents/parallel-workflow.md` 明确了一票一工作树一分支、不在 `master` 上施工。实际历史中主仓库工作区保持干净，合入顺序清楚，回滚和审查都有 git 证据。
- **复审有独立价值。** 多轮复审发现的问题大多是功能正确性或安全/生命周期边界（06 的五项缺陷、07 的 C1–C3、01 的 A1/A2/A5），不是格式挑刺。不能为了减少轮次把这些审查砍掉。
- **风险清单其实预判了主要问题。** `.scratch/v1-foundation/risks.md` 已写到“UI 设计后到会波及多票”“大票超出上下文”“完成口径漂移（单测绿但未真机）”“多会话踩共享文件”，并提出了冻结共享接口、先跑最窄主干（01→02→03）、双轨验收等防线。问题是这些防线停留在文档里，没有变成门禁或执行顺序。
- **TDD 与返工要求具体。** 06 的返工要求明确“只处理 5 个缺陷、先补红测、不要改票”，这类边界清晰的任务修补效率最高（一次提交 `2d2d595` 修完）。
- **工作树脚本已经消除了最容易出错的 Git 操作。** `start`/`finish`/`list` 统一了分支命名、目录位置、无冲突合并与清理，还修过中文路径编码（`0385266`）。

## 3. 关键事实与证据

### 3.1 时间线与合并进度

| 时间（2026-12-22） | 事件 | 提交 |
| --- | --- | --- |
| 15:43 | 发布 22 张票 | `61f3a15` |
| 16:05 / 16:47 / 16:58 / 16:59 | 01 / 06 / 07 / 12 首次实现提交 | `c2b329e` / `8637643` / `4ec43da` / `209ce85` |
| 16:47–17:14 | 01 美术返工、02 首次实现 | `e1c7c8f` / `bf65678` |
| 17:09 | 06 合入 | `f86bcd6` |
| 19:02 | 01 合入（经历美术返工 + 两轮返工） | `a721a5f` |
| 19:21 | 07 合入（三轮复审 + 整合 01 后收尾） | `eec7297` |
| 19:39 | 02 合入（两轮复审 + 整合 01/07 收尾） | `e3d2bbb` |

到 19:39，历时近 4 小时仅合入 4/22 票；技术风险最高的 03 尚未开工，12 仍挂着等待第 4 次同步 `master`。

### 3.2 返工与同步次数

- 01：实现后先按代码审查修复（`3f13956`），再追加美术风格返工（`ebc52b8`），之后 PM 复审列出 A1–A6 阻塞项 + B 非阻塞建议，又经历两轮（`e1c7c8f` → `83ea4ff` → `3d7dc1d`），最终 `a721a5f` 合入。返工要求里包括 A2“施工会话越权修改票文件 Status/勾选”，要求恢复主仓库版本。
- 06：一次实现，一轮复审列出 5 个缺陷，一次返工修完合入。相对健康，但也说明首次实现时“跨午夜/损坏文件/写盘失败”等边界没有在规格或测试 seam 中定义。
- 07：首次实现后第一轮 A1–A5+B；修完后第二轮又发现 C1–C3 三个新阻塞缺陷，并且 E 类整合项被明确推迟到 01 合并后；`2961acd` 修复、`43d5b75` 决定不要求架构返工、`5db6f50` 合入 master 并做 E 收尾、`6a78c0c` 第三轮收尾通过，共三轮复审加一次整合。
- 02：实现 → 第一次合并 master → 复审 A1–A9+B → 一次修复 → 通过（A8 第二段等 01 合并）→ 第二次合并 master（01 新壳 + 07 计时器）→ 收尾，共两轮复审、两次同步。
- 12：分支仍在，已三次合并 master（`ead88f8`、`62b1adc`、`a7cd00d`），经历多次 fix/refactor（`6282373`、`283bd85`、`73df53f`、`09696b6`）；合并 02 又改了 6 个它同样修改的文件，需第四次同步。
- 一次同步 `master` 的共同冲突来源：`README.md`、`src/main/backend/workbench-store.ts`、`src/renderer/App.tsx`、`src/shared/contract.ts`、`tests/backend/ipc-contract.test.ts`、`tests/helpers/workbench-harness.ts`、`tokens.css`、计时器/待办/资料页共享布局与类名。

### 3.3 规模与架构热点（`master` @ `e3d2bbb`）

- ticket 02 合并：39 文件，约 +9212/-86；`workbench-store.ts` 单文件 1425 行；`personal-settings.test.ts` 2068 行、`profile.test.tsx` 1035 行、`provider-adapter.test.ts` 988 行；新增 `credentials.ts`、`provider-adapter.ts`、`smoke-keyring.mjs` 及 profile 页面/样式。
- ticket 12 分支（`master...ticket/12-library-foundation-and-file-ops`）：约 41 文件，+9423/-91；`LibraryPage.tsx` 796 行、`app.css` +461、`library-rework.test.ts` 1058 行、`library-page.test.tsx` 1265 行；包含自己的退出协调测试。
- 07 合入时已记录：`timer-store.ts` 852 行混合 schema/校验/原子 IO/队列/CRUD；`TimerContext.tsx` 732 行混合生命周期/队列/持久化/tick/关窗握手/派生；两个测试文件 2091/1832 行；与 02/12 重复实现原子写与备份工具，退出/关窗监听各票自行挂载。票上写明“留待整合阶段统一处理，届时不得再新增重复补丁”。
- 02 合并后同样记录：`workbench-store.ts` 混合多领域与 IO；keyring + JSON 补偿在三处重复；URL/IP 手写校验；与 07/12 各自重复原子写/备份且临时文件策略不一致；contract 扁平且测试写死通道数导致合并冲突。
- 契约面：`src/shared/contract.ts` 在 02 合入前 144 行，02 +66；测试/注释中出现“28 invoke + 1 onAppCloseRequest = 29 方法”的计数，多个并行票都修改它和 `ipc-contract.test.ts`。

### 3.4 跟踪器与文档漂移

- 22 张票全部 `Status: ready-for-agent`；已合并的 01/02/06/07 也未关闭。01 有 8 个勾选/9 个未勾选，其余票几乎全未勾选。
- 票顶部 `Comments` 数量：01=5、02=4、06=1、07=4、12=0；12 的多轮评审与架构决策只存在于 Git 提交里，没有落到 tracker。
- `README.md` 缓存了分支/测试/通道等易变事实：合并 02 后第 6/16 行仍写当前分支 `ticket/02-personal-settings-and-byok` 尚未合回 `master`；此前 07 合并后也有同型漂移。
- `docs/agents/parallel-workflow.md` L101–106 的“当前并行建议”仍写“01 已合入，现在可并行开工 02、06、07、12”，未反映 06/07/02 已合并、12 待合、03 已解锁。
- `scripts/ticket-worktree.ps1` 没有 `status`/`sync`/`abort`/`remove`/自定义命名能力；`finish` 只查干净后合并删除，没有门禁。本次“工作流反思”工作树只能手工 `git worktree add`。
- 工作树列表里有 OpenCode 残留孤儿工作树 `C:/Users/Lenovo/.local/share/opencode/worktree/3f1abc/quiet-comet`（detached @ `61f3a15`），其内有未跟踪的 `design/` 目录；不应直接删除，应先确认/转移素材，再 `git worktree remove` + `git worktree prune`。

### 3.5 工具链与全局配置

- 仓库没有 `.github/`、`.gitlab-ci.yml`、`.husky/`、`lefthook`、`.pre-commit`、`biome`、`eslint`、`.editorconfig`、项目级 `.opencode/`。
- `package.json` 的脚本只有 `dev`、`build`、`start`、`typecheck`、`test`、`test:watch`（02 新增了 keyring 冒烟脚本文件，但没有统一 `verify`/`smoke`/`lint` 入口）。
- `docs/agents/parallel-workflow.md` 的施工完成标准只要求 `pnpm typecheck` + `pnpm test`；实际验收还包括 `pnpm build`、`node scripts/smoke.mjs`、真机/截图证据、票文件不可改、特定分辨率/对比度检查。
- 全局 OpenCode 配置 `C:\Users\Lenovo\.config\opencode\opencode.json` 的 `instructions` 指向另一个项目（MathGuard）的 `AGENTS.md`，即把无关的数学公式规范注入本仓库所有会话；其中还含明文 API key/token（本报告不回显具体值）。本仓库没有自己的项目级 `.opencode` 配置来覆盖这一污染。
- `docs/agents/triage-labels.md` 提供的是 issue 分拣标签 `needs-triage` / `needs-info` / `ready-for-agent` / `ready-for-human` / `wontfix`，没有定义工单完成/合并后的关闭态，也没有规定何时回写 Status、勾选与 Comments。

### 3.6 全局 skills 对照

- `to-spec`：要求 Testing Decisions（先与用户确认最高层测试 seam）、Out of Scope。当前 `spec.md` 无独立 Testing Decisions；很多边界靠复审补出。
- `to-tickets`：要求垂直 tracer-bullet 票，每张独立可演示/验证、能放进单个 fresh context window，先做 prefactor，声明 blocking edges，并在发布前与用户确认粒度/依赖。当前 02、12 明显超出一个上下文窗口，06/07/02/12 并行开工但 03 前置未完成。
- `implement-spec`：所有实现委托 fresh-context subagent；每票独立工作树/分支并确认基于 integration branch；实现者先跑 `tdd`、报告前合并 integration tip；merger subagent 合并；全部完成后在 integration branch 统一做 `code-review` 并由单个 fresh implementer 一次修完；按 tracker 关闭方式关闭每票并清理全部工作树。当前流程没有“ticket 级自检/两轴自审”，而是把首次全面审查留给 PM。
- `code-review`：以固定基点 `git diff --merge-base` + untracked；并行 fresh subagent 分别做 Standards（仓库文档规范 + Fowler 12 个 smell baseline）与 Spec（缺失/部分、scope creep、实现错误）；两轴分开呈现，不合并重排。当前 review 只由 PM 一人做，且把阻塞缺陷、非阻塞建议、文档清理、未来整合项混在一起。
- `retro`：改环境不改代码；明确把“没有 guardrail（无 pre-commit hook 且无 CI）”视为 finding；机械性错误应写成确定性检查，判断类才写 `CODING_STANDARDS.md`；implementation agent 上下文压力最大。本仓库正属于“无 guardrail”。
- `writing-for-agents`：单一事实源、环境本身是事实源；文档里缓存 package scripts、测试计数、当前分支等易过期事实会 stale；完成标准要清晰且可要求。当前 README / parallel-workflow 正好是反例。
- `improve-codebase-architecture` / `codebase-design`：从热点和最近改动找 deepening 机会，用 deletion test 检验模块深度，接口即测试面，seam/adapter 隔离变化。当前没有把 07/02 记录的“整合阶段”落成架构 ticket 或 ADR。

## 4. 问题分级

### P1-1 票据生命周期缺失，合并即产生文档漂移

- **现象**：所有票永远 `ready-for-agent`；已合并票不关闭、不勾验收项；12 号票没有 Comments；README 与并行建议均落后于 `master`。
- **后果**：新会话无法从 tracker 判断当前 frontier，只能重读 git log；PM 的验收结果只留在某条 commit message/票评论里；“完成”没有单一事实源，后续返工与整合可能重复或漏项。
- **证据**：`master` 中 22 个 issue 文件 Status 全为 `ready-for-agent`；`README.md` L6/L16 在 02 合并后仍称 ticket 02 未合并；`docs/agents/parallel-workflow.md` L101–106；`scratch/.../issues/12-*.md` 无 Comments；票文件在分支上是旧版导致 07 复审 L20 要求“以主仓库这份为准或先 merge master”。
- **判断**：这是流程设计缺口，不是某个人忘改。`triage` 标签是分拣态，不应当作工期状态；`ticket-worktree.ps1 finish` 也没有回写任何东西。

### P1-2 执行顺序：风险与基线后置，导致返工与反复同步

- **现象**：01 先实现，之后甲方追加美术基线（`ebc52b8`），引发跨越亮/暗主题、首帧、分辨率、对比度、无边框窗口的大规模返工；UI 设计未冻结就并行开工 06/07/12/02，导致共享布局/样式/store/contract 冲突，12 要第 4 次 merge master；技术风险最高、决定对话架构的 03 在 4 小时后仍未开工。
- **后果**：并行度看似高，实际吞吐被整合成本吃掉；大票在错误基线上开发，返工与同步呈乘数效应。`risks.md` 已预警 UI 后到与“先跑最窄主干 01→02→03”，实际未执行。
- **建议**：把“设计/原型/关键接口冻结”作为开工门；在 03 前做风险 spike（对话内核最小端到端）；UI 视觉基线（`docs/ui/home.jpg` / `home-light.jpg`）在相关票开工前由甲方确认并配可执行检查（分辨率、首帧、对比度）。

### P1-3 票据过大、架构重复实现，且架构债被无限延期

- **现象**：02、12 各约 9000 行增量、单 store/页面 700–1400 行、测试 1000–2000 行；02/07/12 各自实现原子写、备份、退出/关窗协调；contract 与测试写死通道数；02 更新 `workbench-store.ts` +908 行；07 审查明确承认 `timer-store.ts` 852 行、`TimerContext.tsx` 732 行混合职责，决定“留待整合阶段统一处理，届时不得再新增重复补丁”，但 12 仍在分支中延续自己的实现。
- **后果**：单票超出 fresh context window，implementer 需跨巨大文件推理，容易漏生命周期边界；重复工具与不一致的临时文件/备份策略带来数据一致性风险；每次并行合并都要解同一批共享文件冲突；所谓“整合阶段”没有排期、没有票号、没有 owner，等于没有承诺。
- **对照 skills**：违反 `to-tickets` 的 vertical tracer-bullet / fresh context 原则；`improve-codebase-architecture` 建议先做 prefactor/deepening，而不是在多个副本上打补丁。

### P1-4 无自动门禁，完成定义与验收标准不一致

- **现象**：无 CI、hook、lint、统一 `verify`；施工提示只要求 typecheck+test，实际验收要 build+真机 smoke+截图+分辨率/对比度+不改票；`finish` 自动合并删除，不跑测试、不查 `Blocked by`、不查验收结论或 Status。
- **后果**：机械错误（类型、构建、未跟踪文件、越权改票、票状态冲突）靠 PM 复审发现，浪费一轮轮高成本审查；01 施工会话改票 Status 并勾选未通过项、07 票文件过期都是本可由门禁防止或被早发现的问题；master “永远可运行”只靠约定不靠机制。
- **对照 skills**：`retro` 明确指出没有 pre-commit + CI 本身就是 finding；机械性错误应变成确定性检查。

### P1-5 复审呈“发现式循环”，阻塞项与非阻塞项混批返工

- **现象**：01 三轮、07 三轮、02 两轮；每轮都出现新的阻塞项（01 A1–A6、02 A1–A9、07 C1–C3）；同时把 B 类建议、文档口径、E 类未来整合项与阻塞缺陷捆在同一批返工里；PM 是唯一审查者；implementer 交付前未跑两轴自审（Standards + Spec）。
- **后果**：返工轮次方差大，cycle time 不可预测；PM 成为瓶颈；implementer 在等待复审时可能继续基于旧票/旧 master 工作；架构问题因“先合入”被推迟，后续重复出现。
- **需要区分**：多轮复审抓到真实 bug 是好事，不能简化为“最多一轮”。改进方向是：开工前把验收/测试 seam/DoD 写清楚 → implementer 先以 `tdd` 实现并做 self-review（对照票的验收项与 smell baseline）→ PM 只审阻塞项，非阻塞建议进 backlog，明确边界（如 07 只修 C/D 不动 E）→ 若第二轮仍出现新的 P1 范围缺口，停止补丁循环，重新 spec/拆票。

### P2-1 共享热区与扁平契约放大合并成本

- 共享热区包括 `src/shared/contract.ts`、`src/main/backend/workbench-store.ts`、`src/renderer/App.tsx`、`tokens.css`、工作台布局/输入框/右栏、`README.md`、`package.json/pnpm-lock.yaml`。所有并行票都在改这些文件。
- `contract.ts` 扁平、`ipc-contract.test.ts` 写死通道数，导致每新增一个 IPC 就冲突。建议按领域拆分（todos/timer/providers/files/chat）并导出领域契约，测试从统一注册表或运行时对象派生计数，不再手写总数；或者先做 prefactor ticket 冻结接口。

### P2-2 跟踪器评论/验收信息不完整

- 12 号票无任何 Comments；部分验收要求只在审查通过 commit message 里。若发生切换会话或回滚，很难知道每项为何被接受/暂缓。验收评论统一记录：审查轮次、通过项、非阻塞 backlog、遗留依赖票号、真机验证环境与证据路径。

### P2-3 全局配置污染与凭据风险

- 全局 `opencode.json` 把 MathGuard 项目的 `AGENTS.md`（数学公式渲染规范）作为所有会话的 instructions，并把全局 skills 路径指向 MathGuard 项目目录；本仓库没有自己的 `.opencode` 配置覆盖，导致 agent 在本项目收到无关约束、且可能读不到预期的全局 skills。
- 同一全局配置内含明文 API key/token。建议立即改为环境变量/密钥存储，轮换已暴露凭据；全局 instructions 只保留真正跨项目的通用原则，或为本项目建立项目级 `.opencode` 配置/AGENTS.md 指针。

### P2-4 工作树脚本能力与流程不匹配

- `start` 只能按 hardcode `.scratch\v1-foundation\issues` 的票号生成 `ticket/<NN>-<slug>`，无法支持本次“工作流反思”这类非 ticket 分支；`finish` 无任何流程门禁；无 `sync`/`status`/`abort`/`remove`/`cleanup`。这与 `parallel-workflow.md` L78 所写“冲突中止后由 PM rebase 解决”也不一致（实际做法是工作树内 `git merge master`）。
- 缺少 `ticket-worktree.ps1 finish --dry-run` 或脚本前置检查，容易在错误状态合并。

### P2-5 工作树与文档卫生

- 孤儿 detached 工作树 `quiet-comet` 内有未跟踪 `design/`，需人工确认保留还是转移；长期堆积会让 `git worktree list` 难以作为活跃状态来源。`list` 应提示 detached/dirty/落后来清理，或提供 `cleanup`。
- `README.md` 缓存了测试文件/用例数、IPC 方法数、当前票状态；完成 `writing-for-agents` 的“环境即事实源、不要缓存易过期事实”：README 只写如何运行、验证命令与架构说明，把票状态交给 tracker、把数量交给测试/CLI 输出。

### P3 文档口径与并行建议维护

- `parallel-workflow.md` 的“当前并行建议”是手工维护的快照，天然会过期。应改为脚本生成（从 ticket Status/Blocked by 推导 frontier）或直接删除时间敏感段落，只保留规则与如何查询当前 frontier。

## 5. 改进方案

### 5.1 立即（03 开工前，建议今天完成）

1. **回写当前状态（单一提交）**：
   - 将已合并的 01/02/06/07 票 `Status` 改为完成态（如 `done`），按验收评论勾选实际已通过项；12 号票补上评审/返工与同步历史 Comments。
   - 更新 `README.md` 删除“当前分支 ticket/02 未合并”等过时声明，移除易过期计数；更新 `docs/agents/parallel-workflow.md` 当前并行建议或删除该段（改为指向 tracker/脚本查询）。
2. **完成 12 号票**：合并最新 `master`（含 02）解决共享文件冲突，跑 `pnpm typecheck`、`pnpm test`、`pnpm build`、`node scripts/smoke.mjs` 与截图/真机验证；按 `finish` 门禁合入，随后关闭票并补 Comments。若 12 与 03 无硬依赖，可与 03 spike 并行，但不要再基于旧 master 长时间分叉。
3. **立刻启动 03（最高风险）最小端到端 spike**：先做“对话线程创建 → 发一条消息 → 得到 mock/真实运行时回复 → UI 展示/持久化”的最窄垂直切片，或先写 ADR/接口冻结 + 失败注入测试，避免继续让低风险票占用关键路径。
4. **建立统一验证入口**：在 `package.json` 增加 `verify`（至少 `typecheck` + `test` + `build`）与 `smoke`（`node scripts/smoke.mjs`；keyring 冒烟可作为子步骤或单独脚本）；本地在 `.githooks/pre-push` 或 `.husky`（Windows 可考虑简单 PowerShell/Node hook 或 CI）跑 `verify`。没有 CI 时，至少 `finish` 脚本强制执行。
5. **升级 `ticket-worktree.ps1 finish` 门禁（先于下一次合并落地）**：
   - 要求主仓库与工作树干净；
   - 校验票 `Status` 为“已验收/待合并”（或单独的 `ready-to-merge`）且 `Blocked by` 票均已合入；
   - 校验分支没有改动票文件（`.scratch/.../issues/<NN>-*.md`；只允许在 master 侧由 PM 回写评论/勾选）；
   - 执行 `pnpm verify`（或调用 `pnpm -s verify`）与必要 smoke；失败即中止；
   - 合并后用脚本/紧随的建议提交回写 Status、勾选、README/并行前沿（至少输出提醒）；冲突时中止并保留工作树，文档统一写“工作树内 `git merge master`”。
6. **清理孤儿工作树**：先查看 `quiet-comet/design/`，有需要则复制到项目素材目录或提交，然后 `git worktree remove` + `git worktree prune`。

### 5.2 流程重构：把“发现式复审”改成“前置门禁 + 小步自审”

建议把每张票的生命周期显式化，并与 `triage` 分拣标签分离：

```
ready-for-agent → in-progress → (交付前自检) → in-review
      ↑                                            │
      └──────────── needs-rework（仅阻塞项）←──────┤
                                                   └→ ready-to-merge → done
```

各阶段门禁：

| 阶段 | 入口/动作 | 出口门禁（必须全部满足） |
| --- | --- | --- |
| 分拣 triage | 原始想法/bug 进入 `.scratch/.../issues` 前 | 仅分拣标签；不把 `ready-for-agent` 当完成态 |
| 规格 to-spec | 写 Problem/Solution/User Stories/Implementation Decisions/**Testing Decisions**/Out of Scope；与用户确认最高层测试 seam 与验收环境 | 无未决 P1 设计问题；验收标准可执行/可观察（含真机/截图/分辨率/对比度）；不缓存易变数字 |
| 设计前置 | 视觉/交互基线（`docs/ui/*.jpg`、`prototype`）与共享接口/数据模型冻结；涉及共享热区的先做 prefactor 票 | 甲方确认视觉基线；ADR 记录跨票契约；共享接口有测试/类型约束 |
| 拆票 to-tickets | 垂直切片、独立可演示/验证、单 fresh context 可完成、先 prefactor、声明 Blocked by | 与用户确认粒度/依赖；每票写可勾选验收项 + 预计触及文件/共享热区；大票拆分（建议单票增量控制在 ~1000–2500 行、单文件不新建 >500 行混合职责模块，超出必须拆分或说明理由） |
| 实现 implement | 工作树基于最新 `master`（或统一 integration branch）；先 `tdd` 红-绿；遇共享热区或接口变更先回报 | 本地 `pnpm verify` + 相关 smoke/截图；`git diff --merge-base master` + untracked 自查；**self code-review 两轴**（Standards：仓库规范 + Fowler smell；Spec：逐条对照票验收/是否有 scope creep）；不改票文件，只提交代码与必要文档；提交信息含 `(ticket NN)` |
| 验收 merge | PM/merger 按 `code-review` 两轴检查，或 fresh subagent 并行审 | 只有阻塞缺陷进入本轮返工；非阻塞建议/架构清理进 backlog 票；最多两轮阻塞修复，若出现新 P1 范围缺口则停下重新 spec/拆票；合并命令走门禁脚本 |
| 收尾 close | 合并后立即关闭票、写 Comments（验收证据/非阻塞项/依赖）、更新 tracker frontier；删除工作树与分支 | `finish` 自动或紧随一个 docs 提交；README 等不残留过期状态 |
| 波次复盘/架构 retro | 每完成一波（2–4 票）做一次 retro + `improve-codebase-architecture` 扫描 | 输出的机械问题变成脚本/hook，判断类规则写 `CODING_STANDARDS.md`；架构债转成有编号的 prefactor 票 |

关于 integration branch：当前“每票直接合 `master`、master 常绿”是一种可接受的轻量变体；若采用 `implement-spec` 的完整模式，建议先修复门禁再引入专用 integration branch（所有票基于同一 integration tip，完成后统一 code-review 一次修复，再合 master）。无论哪种，都必须统一“同步 master”的写法为工作树内 `git merge master`（或 rebase 后 force-push 的安全变体），并禁止在分支上改票文件。

### 5.3 施工提示词修订模板

```text
你负责 ticket <NN>-<slug>，只在工作树 <路径> 的分支 ticket/<NN>-<slug> 工作。
开工前：读主仓库最新票文件与 spec/ADR，确认 Status=in-progress、Blocked by 已合入；如本地票文件落后，先 git merge master（只读票，不改票文件）。
范围：只实现本票验收项，不改其它票、不改票文件 Status/勾选、不顺手重构本票外代码；发现需要跨票改动先停下报告 PM。

实现要求：
1. 按 tdd 先写失败测试（从票的 Testing Decisions/公共接口切入），红→绿→小步重构。
2. 每完成一个切片跑 pnpm typecheck 与 pnpm test；交付前跑 pnpm verify（含 build）和本票要求的 smoke/截图/真机验证。
3. 交付前用 code-review 两轴自查：
   - Spec：逐条核对验收项与 Out of Scope，列证据；无 scope creep。
   - Standards：对照仓库规范与 Fowler smell baseline；记录自己发现并已修复的问题。
4. 不越权变更共享契约/共享热区；若必须变更，先给出影响票列表与兼容方案。
5. 提交 commit 带 `(ticket NN)`；报告必须包含：改动文件/行数、执行的命令与结果、真机/截图证据路径、self-review 结论、遗留非阻塞项/依赖。

完成定义（全部满足才算可验收）：
- [ ] 本票所有验收项有可复核证据（非仅“类型通过”）
- [ ] pnpm verify 通过；本票 smoke/截图通过；工作树干净
- [ ] 票文件未改动；无未跟踪临时文件
- [ ] self-review 两轴报告已给出
```

### 5.4 具体的技术债/架构票建议（按优先级）

1. **共享主进程文件存储模块 `fs-store`（prefactor，优先于 12 合并或紧随其后）**：统一原子写（临时文件命名/同目录 rename/`fsync` 策略）、备份轮转、损坏恢复、并发队列；迁移 `workbench-store.ts`、`timer-store.ts`、`library` 存储调用点；用 deletion test 删除各票私有副本及不一致测试。
2. **统一退出协调器 `shutdown-coordinator`**：主进程单点注册各领域 flush/pause/通知逻辑与顺序、超时、fallback；删掉 02/07/12 各自 `before-quit`/`window close` 监听补丁。为关窗/退出路径写统一的故障注入测试矩阵。
3. **契约按领域拆分**：`src/shared/contract/` 拆为 `files`、`providers`、`timer`、`todos`、`chat` 等模块，统一类型与运行时注册；淘汰写死通道数的测试，改为验证每个领域方法都存在或由注册表生成。
4. **拆分 store/facade**：`workbench-store.ts`（1425 行）拆领域 facade + 领域 service；`timer-store.ts` 按 schema/校验/IO/CRUD 分离；`TimerContext` 只保留 React 生命周期与派生，IO/握手下沉；目标单文件职责单一、可单测（`codebase-design`：deep module、small interface）。
5. **ADR 记录**：为“共享 fs-store 与 shutdown 协议”“contract 领域边界与扩展规则”“视觉令牌/主题基线”各写 ADR，防止并行票再走偏。
6. **测试策略**：保留 TDD 但把票验收面的 seam 写进票（UI 用组件/真机 smoke，store 用端口接口而非内部文件实现），避免 1000–2000 行测试绑定实现细节；将真机 smoke 步骤纳入脚本/CI（Electron harness 已有基础）。

### 5.5 全局 skills 与项目流程映射

| 阶段 | 使用 skill | 项目落地 |
| --- | --- | --- |
| 需求澄清/大模糊探索 | `grill-with-docs`、`wayfinder`、`diagnosing-bugs`（bug） | 产出去 `.scratch/<feature>/spec.md` 的问题清单，不直接开工 |
| 规格冻结 | `to-spec`、`domain-modeling`、`prototype`/`diagram-design` | 补 Testing Decisions、Out of Scope、用户确认测试 seam；视觉基线冻结（本轮 01 的教训） |
| 拆票 | `to-tickets` | 强制垂直切片、prefactor、Blocked by、粒度/依赖与用户确认；每个 issue 模板加验收 checklist |
| 实现 | `tdd`、`implement` / `implement-spec`、`codebase-design` | TDD 红绿；implementer 自审两轴后再交付；共享模块按 deep module 设计 |
| 审查 | `code-review` | 固定基点 `--merge-base` + untracked；Standards/Spec 两轴分开；非阻塞不进返工 |
| 合并/收尾 | `ticket-worktree.ps1`（增强）+ `pr`（若将来上 PR） | 脚本门禁 + 自动/紧随回写 tracker 与文档 |
| 波次复盘 | `retro`、`improve-codebase-architecture` | 机械问题变成 hook/CI/脚本；判断规则写 CODING_STANDARDS.md；架构债开票 |
| 跨会话交接 | `handoff`、`writing-for-agents` | 单一事实源；不缓存易过期事实；handoff 只写当前分支/未决问题/下一步 |

同时建议在项目 `AGENTS.md` 或 `docs/agents/` 中增加一节“技能触发映射”（只放指针与触发条件，不复制 skill 全文），让 agent 在规格/拆票/实现/审查/复盘阶段主动调用对应 skill，而不是只凭 PM 的临时提示。

### 5.6 衡量改进是否有效（建议每波记录）

- 每票从开工到合并的 lead time；复审轮次（目标：阻塞返工 ≤ 2 轮，新 P1 发现主要在前置规格/实现自审阶段）。
- 每票同步 `master` 次数/冲突文件数；共享热区改动是否已拆模块。
- `master` 上是否出现 stale 文档（每次合并后检查 README/tracker/parallel 建议）；`finish` 门禁拦截次数。
- 「单测绿但真机/验收失败」的逃逸数量；CI/hook 首次通过率。
- 票据规模分布（改动行数、单文件最大行数、测试行数）与 `fresh context` 可完成性；03 及后续对话内核票是否按垂直切片推进。

## 6. 审查边界与说明

- 本报告只基于当前仓库可见的 git 历史、文档、脚本、票据与全局 skills 内容；未读取或评估任何密钥使用情况（仅指出全局配置中存在明文凭据风险，且未在本文回显）。
- 时间线以 commit 时间为准（本地时区）；工作树 `quiet-comet/design/` 内容未修改、未删除，建议由负责人确认归属后再清理。
- 改进建议中涉及修改脚本、docs、package.json、全局配置与架构票的内容均为建议，未在本次审查分支实施；如需，我可以按上述优先级开票/提交独立改动。
