# 21: 数据管理与备份

**What to build:** 个人页数据管理区：显示数据与工作区的存储位置、打开文件夹、导出备份（包含工作区、预设、技巧、设置；不含明文 Key）、重置（二次确认）。备份为本地归档文件；重置清空应用数据回到初始状态。仅操作应用数据目录与工作区目录。

**Blocked by:** 04：预设系统与管理页；05：技巧系统与管理页；06：待办；07：计时器与科目；12：资料库基础与源文件操控

**Status:** ready-to-merge

## Testing Decisions

- 先写会失败的后端单测（临时 dataRoot + 临时归档目录，配合 `tests/helpers/temp-dir.ts`、`workbench-harness.ts`）：备份归档包含现有应用数据（`workspaces/` 含 `workspace.json`、`学习档案.md`、`library/`、`artifacts/`、`threads/threads.json`；`presets.json`、`skills.json`、`settings.json`、`todos.json`、`timer.json`、`inspiration.json`、`white-noise.json`、`profile.json`、`profile/`、`models.json` 等），且读回归档可校验结构/清单；准备假的模型 API Key（`InMemoryCredentialStore` 注入哨兵值），断言归档文件字节与归档成员中不出现该明文、不含凭据文件或密钥字段，模型配置本身可保留但不含 Key。覆盖空数据目录导出、导出失败（如目标路径不可写/取消保存）不留下半成品归档。
- 重置测试：确认后清空 dataRoot 下的应用数据与工作区目录并回到初始状态（重新打开 store / `getSnapshot` 得到默认设置、无工作区/无待办/无模型配置等）；验证只删除数据根与工作区根内内容，拒绝符号链接/路径穿越/外部路径；验证重置进行中/已完成后的内存 store 与磁盘一致（重开不读到旧数据、无残留线程/资料库/头像文件）。备份与重置均不得删除系统凭据管理器条目（只操作应用数据目录与工作区目录）。
- 数据管理 IPC/服务测试：沿用 `isTrustedSender` 守卫，校验输入；「打开文件夹」只能打开后端计算出的数据根/工作区路径，不接受渲染进程传入任意路径；保存备份对话框与导出流程可注入 fake（参考 `artifact-ipc` 现有模式）；新增通道同步更新 `tests/backend/ipc-contract.test.ts`、`tests/main/preload-exposure.test.ts` 与 `scripts/smoke.mjs` API 键预期（契约只增不改）。新服务保持小而深，reset 需要处理当前已打开 store/service 的关闭/重开或重载协调，不得留下陈旧内存状态。
- Renderer 测试（`tests/renderer/profile.test.tsx` 或新测试，真实 Providers + fake workbench API）：个人页显示数据/工作区存储位置；点击打开文件夹调用对应 API；导出备份操作的进行中/成功/失败可观察反馈；重置必须经二次确认，取消不调用后端、确认后调用并刷新页面为初始状态；对话框可访问性（role/焦点/键盘 Esc 等按现有 dialog 模式）；不回归其它个人页卡片。
- 交付前运行 `pnpm verify`；在真实 Electron 中验证（至少 temp 数据目录下打开个人页、导出备份并检查归档无明文 Key、重置后回到初始状态），保留亮/暗截图与命令/结果证据；如修改 smoke 预期，附完整 smoke 输出摘要。交付前做 Spec + Standards 两轴 self-review。

## Out of Scope

- 不实现从备份导入/恢复、不实现云端/同步备份；不改变既有数据文件路径、文件名与 schema（保持旧数据兼容）；不修改无关个人页卡片的业务与视觉基线，不重做外观/模型设置/学习统计卡片。
- 不清理或轮换 Windows 凭据管理器中的密钥（`WF-USER-01`/用户自行处理）；不提供任意路径浏览/删除/执行能力，备份与重置仅限计算出的数据根与工作区根；不实现票外的资料库/对话/预设功能改动。
- 不修改票文件；共享契约（`src/shared/contract.ts`、`src/preload/api.ts`、`src/main/main.ts`）只做本票必需的最小增量，不得改/删已有通道与方法签名；若需新增第三方依赖（如归档库）先报告 PM 说明理由，优先使用 Node 内置能力或现有依赖。

- [x] 显示存储位置并可打开文件夹
- [x] 导出备份包含工作区、预设、技巧、设置等数据；备份中不含明文 API Key
- [x] 重置需二次确认；确认后数据清空并回到初始状态
- [x] 备份/重置只操作应用数据目录与工作区
- [x] 单测验证备份内容结构与无明文 Key

## Comments

### PM 2026-12-24 审核结论：退回返工（needs-rework）

审核对象：分支 `ticket/21-data-management-and-backup`，HEAD `b2dfb70`（`feat: add profile data management backup and reset (ticket 21)`），merge-base `e8cf4aa`，工作树干净；22 文件 +3045/-101，未改票文件/`package.json`/锁文件/`docs/agents`。

**独立验证**

- 在 ticket 21 工作树、Node 22.24.0 下运行 `pnpm verify`：**通过（EXITCODE=0）**；148 个测试文件 / 1563 个用例全部通过（82.31s），typecheck、build 通过（仅既有 Vite chunk 警告）。
- 独立运行 `node scripts/verify-data-management.mjs --skip-build --out-dir <temp> --evidence <temp>\evidence.json`：**退出码 0、7/7 检查通过**、`ok:true`；`archive.entryCount=19`、`reset.snapshotDefault=true`、`themeRevertedToDark=true`、`credentialManager.unchanged=true`、`diagnostics` 全空；运行后 `%TEMP%` 无 `study-workbench-ticket21-*` 残留（当前清理实际生效）。两张提交截图字节数与 JSON 一致（dark 217161 / `64DB0B...`，light 223499 / `94B799...`），但 JSON 仅记录 bytes/视口，无 SHA 字段。
- 正常空闲路径的核心功能基本实现：个人页数据管理区展示双路径并可打开固定目录；导出包含应用数据且注入哨兵 Key 的归档成员/原始字节均无明文；重置二次确认、可访问性、空闲重置后快照/界面/磁盘回到默认；重置不触碰系统凭据管理器；IPC 守卫与输入校验到位；契约只增不改。

**Spec 轴 P1-1（未通过）：重置期间旧计时 IPC 仍可回写 `timer.json`，可能使旧状态复活**

- 位置：`src/main/main.ts:286-291`（timer IPC 以旧 `activeTimerStore` 注册到运行期通道）、`:389-394`（顺序为先 dispose → `await resetDataRoot` → 才 `removeRuntimeIpcHandlers` → `ensureBackend`，清盘和重开期间旧运行期通道仍在线）、`src/main/backend/timer-store.ts:758-760`（`dispose()` 仅 `queue.drain()`，无 closed 标志；`preset-store.ts:257-258`、`skill-store.ts:197-198` 同样只 drain）。
- 渲染层 `src/renderer/timer/TimerContext.tsx:401-421,477-493` 运行中每 250ms tick、阶段边界提交记录、每 15s 心跳经 IPC 写盘；`src/renderer/App.tsx:220-235` 在 `resetData` Promise 返回后才重挂载 Provider，重置过程中旧 Provider 一直在计时。
- 影响：若重置期间发生心跳/阶段完成，旧 timer IPC 会在清盘后写回 `timer.json`，或在新 IPC 注册后、旧 Provider 卸载前把旧会话写入新 store，违反“重置清空并回到初始状态、无陈旧内存状态”。`ArtifactService` 也没有 `dispose()` 排空 `saveQueue`，在途产物保存在删除后可能重建目录。
- 返工要求：重置开始即门控/摘除除数据管理外的运行期 IPC；`TimerStore`/`PresetStore`/`SkillStore` 等 `dispose()` 标记 closed 并拒绝后续操作同时排空队列；`ArtifactService` 增加 drain/dispose 并纳入关闭与退出列表；渲染层在发起重置前暂停/挂起会写后端的 Provider（或等待静默）后再重置；补“运行中计时/晚到写请求/产物保存在途时重置”的回归测试。

**Spec 轴 P1-2（未通过）：重置失败后无恢复策略，应用进入半损坏状态**

- 位置：`src/main/main.ts:360-387`（逐项 dispose 并吞掉异常，随后把全部模块级 store/service 置 null）、`:389-395`（`performResetBackend` 无失败回滚；若 `resetDataRoot` 抛错，`removeRuntimeIpcHandlers` 与 `ensureBackend` 均不执行，`ipcRegistered` 仍为 true，旧 handler 仍指向已 dispose 的旧实例）。`resetDataRoot` 可因目录含 junction/symlink、文件被占用或权限失败（`tests/backend/data-management.test.ts:320-340` 已有 junction 拒绝用例）。
- 影响：弹窗显示失败并可取消/重试，但主进程后端已拆散且模块引用为 null，旧运行期 IPC 仍注册且指向失效实例；用户取消后继续使用会随机报“已关闭”或写入旧句柄，退出清理也读不到当前实例。`tests/renderer/profile-data-management.test.tsx:283-322` 仅 mock `resetData` reject，未覆盖真实主进程失败。
- 返工要求：将重置生命周期抽为可测试模块；先门控/移除运行期 IPC，再关闭资源；`resetDataRoot` 失败时在 catch/finally 重新打开并重新注册运行期 IPC（或采用可回滚的隔离-重建流程），不要吞掉 dispose 错误；补注入 `resetDataRoot` 失败（含部分删除后失败）与重开失败的测试，断言重试/回滚后 API 与快照一致、旧 handler 不再服务。

**Standards 轴 P1-1（未通过）：备份脱敏/跳过按任意文件名与任意 JSON 生效，会静默丢用户数据**

- 位置：`src/main/backend/data-management.ts:74-84`（`isSensitiveFileName` 仅看 basename）、`:131-155`（对整个 dataRoot 任意层级跳过）、`:157-170`（对任意 `.json` 重写为 pretty JSON 并递归删字段）、`:86-99`（`sanitizeJsonValue` 全局删 `token`/`secret`/`password` 等）。
- 事实：资料库源文件按 `${title}${extension}` 存在 `library/source/<entryId>/`，标题可由用户填写，合法资料 `credentials.md`/`secret.pdf`/`apikey.md` 会被备份静默跳过；工作区 JSON 产物（如 `function.json`/`geometry.json`）或导入的 JSON 含 `token`/`secret`/`password` 字段会被删字段并改写格式。现有测试只验证敏感字段被删，没有验证用户内容被原样保留。
- 影响：备份不再是工作区/资料库/产物的完整副本，违反验收项 2“导出备份包含工作区、预设、技巧、设置等数据”的完整性；属于数据丢失风险。
- 返工要求：将敏感文件跳过与字段脱敏限定到已知应用级配置路径（如顶层 `models.json` 等精确规则）；`workspaces/`、`library/`、`artifacts/` 等用户内容按原始字节复制；补反向测试：资料库 `credentials.md`/`secret.pdf`、工作区 JSON 产物含 `secret`/`token` 字段断言归档中完整保留。

**Standards 轴 P1-2（未通过）：未整合已合并的 master，存在 8 处冲突与重置后陈旧主页预设服务风险**

- 分支基于 `e8cf4aa`，master 已合并 ticket 11；`git merge-tree --write-tree ticket/21-data-management-and-backup master` 确认 8 个冲突文件：`scripts/smoke.mjs`、`src/main/main.ts`、`src/preload/api.ts`、`src/renderer/App.tsx`、`src/renderer/actions.ts`、`src/shared/contract.ts`、`tests/backend/ipc-contract.test.ts`、`tests/helpers/workbench-harness.ts`。
- master `src/main/main.ts:231-237` 创建 `HomePresetEntryService` 并经真实 `ipcMain` 注册 `registerHomePresetIpc`（`:318`）；分支 21 的 `main.ts:352-403` 只追踪 `runtimeIpcMain` 通道，不清理/重建 `homePresetEntryService`，合并后重置会使其持有已 dispose 的旧 store/preset/chat，且二次 ensureBackend 时通过真实 `ipcMain` 重复注册可能直接抛错。`scripts/smoke.mjs` 中 `onWorkspaceFilesChanged` 的票外键同步与 master 重复。
- 返工要求：先 `git merge master`（或 rebase 到 master）并手工整合冲突，不手工修改任何 `.scratch` 票文件（若票文件冲突立即停下报告 PM）；把 `HomePresetEntryService` 及 `registerHomePresetIpc` 纳入统一受追踪 IPC 与重置关闭/置空/重开生命周期，或改为可重建的受控注册；补“重置后主页预设入口仍指向新 store 且可用”的集成测试；`smoke.mjs` 以 master 版本为基线去掉重复票外改动。

**P2 backlog（不阻塞本轮返工）**

- 验证脚本 `scripts/verify-data-management.mjs` 为 690 行单文件，CLI/启动/CDP/断言/证据混杂，可复用共享 harness；finally 写证据与 `removeDirectory(tempRoot).catch(()=>{})` 静默吞错，无 cleanup 字段/删除后校验/`electronExitCode`，证据 JSON 写入含本机用户名的临时绝对路径；README 声称“逐成员 bytes/SHA-256 与成员列表一致”但脚本与单测只校验 SHA 格式未重算；README 多处声明行数与实际差 5–8 行；根 README 仍称数据管理未实现且未收录验证脚本。
- `cmdkey` 不可用时 `unchanged=null` 仍通过，应明确非通过或说明。
- `resetNotice` 从不清理，离开再回个人页会重复显示旧提示；重置后整树重挂载导致原触发按钮失焦且无新焦点落点；`ResetDataDialog` 与现有确认对话框重复。
- `main.ts` 已出现三份服务生命周期清单（ensure/open、shutdown tasks、reset dispose），新增服务易漏（`artifactService` 已漏）；`DataManagementService.reset()` 无调用方；IPC 校验包装与 artifact-ipc 重复；Windows 覆盖已有备份先 unlink 再 rename 失败会丢旧备份；`fflate.zipSync` 全内存压缩大资料库风险；脱敏字段黑名单可能漏 `sessionToken`/`cookie` 等；`tests/backend/data-management.test.ts:465` 的 `expect(...).resolves` 缺 `await`（浮动断言）；测试命名/取消失败阶段覆盖可加强；harness `resetAll` 与生产重置是两套实现，应复用抽出的生命周期模块。
- 原生保存对话框未在真机点击（由 `STUDY_WORKBENCH_BACKUP_SAVE_PATH` 主进程 seam 与 fake 对话框测试覆盖）；smoke 41/42 的既有失败项与本票无关（已披露）。

**结论：两轴均未通过，退回返工（needs-rework），暂不合并。请按上述 P1 返工并在提交前合并 master 解决冲突，重跑 `pnpm verify`、Electron 真机脚本与 smoke（至少 `--screenshots-only` 或完整输出摘要），同步更新证据 JSON/截图/README（修复后截图与证据重新生成，不手改），提交带 `(ticket 21)`，勿手动改票文件；返回后 PM 两轴复审。**

### PM 2026-12-24 复审结论（第 2 轮）：通过（ready-to-merge）

审核对象：分支 `ticket/21-data-management-and-backup`，HEAD `e0b928f`（`docs: record ticket 21 review follow-up (ticket 21)`），返工提交 `7cd978d`（merge master）、`5dd7c41`（fix）、`367e91c`（test）；工作树干净，`7cd978d..HEAD` 27 文件 +2358/-410。分支未修改票文件、`package.json`/锁文件、`docs/agents`；`scripts/smoke.mjs` 与 master 基线一致，共享契约/预加载只做本票必需的增量（4 个数据管理通道/方法）。

**独立验证**

- 在 ticket 21 工作树、Node 22.24.0 下运行 `pnpm verify`：**通过（EXITCODE=0）**；157 个测试文件 / 1608 个用例全部通过（76.84s），typecheck、build 通过（仅既有 Vite chunk 警告），与 README 宣称一致。
- 独立运行 `node scripts/verify-data-management.mjs --skip-build --out-dir <temp> --evidence <temp>\evidence.json`：**退出码 0、8/8 检查通过**，证据 `ok:true`；`electronExitCode=0`、视口 1512x982；归档 21 成员、清单 SHA 重算一致、哨兵明文在原始字节与所有成员均不存在、无凭据文件、`userContentPreservedByteExact=true`；重置后快照默认、主题回到暗色、界面已刷新、工作区仅剩 9 个初始文件；凭据管理器 `available=true` 且 `unchanged=true`；`diagnostics` 的 errors/ignored/externalResources 均为空；`cleanup.tempRootRemoved=true`、`error=null`，运行后 `%TEMP%` 无 `study-workbench-ticket21-*` 残留。提交的两张截图字节数与 SHA-256 与证据 JSON 一致（dark 216310 / `E7843829...`，light 223108 / `AD4F894C...`）。

**Spec 轴（通过）**

- 验收项 1（存储位置/打开文件夹）：个人页数据管理区展示后端计算的数据根与工作区路径，打开文件夹通道只接受固定目录键，IPC 守卫与输入校验到位；renderer 与 Elektron 真机检查覆盖。
- 验收项 2 与验收项 5（备份完整性、结构、无明文 Key）：备份包含工作区/资料库/产物/预设/技巧/设置/待办/计时/灵感/白噪音/档案/模型配置等；`data-management.ts:52-54,93-108,185-199` 只对顶层已知敏感文件跳过、只脱敏 `models.json` 字段，其余用户内容按原始字节复制；`tests/backend/data-management.test.ts:574` 反向用例验证 `credentials.md`/`secret.pdf`/`credentials.json`/`apikey.md`/`草稿.tmp` 与含 token/secret/password 字段的产物 JSON 均字节保留，顶层凭据跳过、模型配置脱敏；真机检查再次确认 `userContentPreservedByteExact=true`、哨兵不在归档中。
- 验收项 3（二次确认重置回初始状态）：`DataManagementCard.tsx` 二次确认、取消/失败反馈与可访问性保持；主进程 `reset-lifecycle.ts:67-165` 统一执行隔离→关闭→移除运行期 IPC→清盘→重开→重注册→解除隔离，失败时恢复重开与重注册，首次重开失败自动重试一次；`App.tsx:219-249` 重置前挂起 `DataResetGate`、失败恢复、成功后 epoch 重挂载，`TimerContext.tsx` 在入队/落盘/心跳/主体切换等写入点检查挂起；重置后快照默认、磁盘清空、界面刷新经单测与真机检查证实。
- 验收项 4（仅操作数据根与工作区根）：备份/重置路径校验、符号链接与路径穿越拒绝用例保留，Electron 检查 `externalResources=[]`，无任意路径浏览/删除能力。
- 首轮 P1 复核：**Spec P1-1 已关闭**（`runtime-ipc-registry.ts` 隔离期拒绝运行期通道，Timer/Preset/Skill/Workbench/Chat/ChatState/HomePresetEntry/Artifact 均有 closed 标志排空/拒绝；新增 `data-reset-lifecycle.test.ts` 10 例、`store-quiescence.test.ts` 8 例、`timer-reset-gate.test.tsx` 3 例、`app-reset-gate-wiring.test.tsx` 1 例、运行中计时并发重置用例与真机检查）。**Spec P1-2 已关闭**（关闭/清盘失败恢复、部分删除后重试、持久重开失败后通过数据管理通道重试均有行为测试）。**Standards P1-1/P1-2 已关闭**（脱敏范围收紧并有反向测试；master 已合并，`HomePresetEntryService`/`registerHomePresetIpc`/`ArtifactService` 纳入受追踪运行期 IPC 与关闭/重开生命周期，重置后主页预设入口使用新 store 的集成测试与真机检查均通过）。

**Standards 轴（通过）**

- `reset-lifecycle.ts`、`runtime-ipc-registry.ts`、`data-reset-gate.ts` 拆分清晰，生产主进程与测试 harness 复用同一生命周期编排；资源 dispose 失败汇总抛出、不吞错；关闭任务动态读取当前实例；队列关闭+排空语义统一；备份脱敏规则收敛到明确配置路径；验证脚本补上清单 SHA 重算、临时路径脱敏、清理校验与 `electronExitCode`；评审证据与代码/截图一致。

**P2 backlog（不阻塞合并）**

- `docs/evidence/ticket-21/README.md:69` 引用了不存在的常量名 `APP_SANITIZED_CONFIG_FILES`（实现为 `isSanitizedAppConfigPath`），提交列表 `:146-148` 未列全实际哈希（仅写见 git log）；属文档小瑕疵。
- README 已披露的 P2 保留：关闭失败时引用仍全部置空、ArtifactService 非保存操作未统一排空、失败恢复时旧树 `resetGate.resume()` 的窄竞态、`resetNotice` 不清理、重挂载失焦、`ResetDataDialog` 重复、`zipSync` 全内存、Windows 覆盖备份 unlink 回退风险、原生保存对话框未人工点击、验证脚本 811 行单文件、`cmdkey` 不可用时 `unchanged=null` 仍通过、根 README 未同步。
- 新增小项：`TimerContext.performLoad` 在初始加载返回前若门控被挂起会直接返回，重置失败恢复后需等重挂载才重新应用快照（启动时极窄窗口，记录为 P2）。

**结论：Spec 与 Standards 两轴均通过，5 项验收全部勾选，状态置为 `ready-to-merge`，合并入 master。**
