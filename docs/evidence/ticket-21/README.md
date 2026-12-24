# Ticket 21 数据管理与备份：实现与验收证据（返工版）

> 记录实际执行过的命令与结果；未执行或受限项目明确标注，不把设计意图写成已通过。

## 范围与本轮返工

- 个人页「数据管理」卡片：展示 `resolveDataRoot()` 数据目录与 `<dataRoot>/workspaces` 工作区存储位置；打开数据文件夹/工作区文件夹；导出备份（本地 zip，清单逐成员路径/字节数/SHA-256）；重置（二次确认对话框，可访问性/焦点陷阱/Esc/遮罩/进行中禁用/失败重试）。
- 本轮返工处理 PM 审核全部 P1：
  1. **重置期间旧运行期 IPC 与旧计时/产物/对话写入隔离**：新增 `RuntimeIpcRegistry`（重置开始即门控除数据管理外的运行期 IPC）+ `performDataReset` 生命周期编排；`TimerStore` / `PresetStore` / `SkillStore` / `WorkbenchStore` 增加明确 closed 守卫（dispose 立即拒绝新读写并排空既有队列）；`ArtifactService` 增加 `dispose()` 排空 `saveQueue` 并在 await 后再次校验关闭；`HomePresetEntryService` 增加 `dispose()` 与 closed 守卫；`ChatService` 增加关闭标志、拒绝新作用域写操作并在 `dispose()` 排空 `scopeOps` 与 `ChatStateStore` 队列（`ChatStateStore` 增加 `drain()` 与 closed 守卫，保留既有 dispose 后只读快照契约）；`TimerStore`/`ArtifactService`/`HomePresetEntryService`/`ChatService` 均纳入重置关闭与退出清理。渲染层新增 `DataResetGate`：`App` 在发起 `resetData` 前同步挂起当前 epoch 的 `TimerProvider`（拒绝新任务、已排队未开始任务、tick/心跳/阶段边界写盘，并在异步加载恢复与多步 `addSubject` 续写前复检 gate）；成功后旧 gate 永久保持挂起直至旧 Provider 卸载、新 epoch 获得新 gate；失败时恢复旧 gate。主进程在隔离期间旧 handler 拒绝、摘除后新 handler 注册仍保持隔离直到 `endIsolation`，因此从主进程侧也不存在旧状态写入新 store 的窗口。
  2. **重置失败可恢复**：`reset-lifecycle.ts` 为可单测生命周期模块；`disposeBackendResources` 按固定顺序逐个关闭、不吞 dispose 错误并汇总抛出；关闭失败或 `resetDataRoot` 部分删除后失败会摘除旧 handler、关闭残留资源、按当前磁盘重新打开全部后端（含 `HomePresetEntryService`、`ArtifactService`）并重新注册运行期 IPC，再把错误返回 UI（后端与快照一致、可重试）；清盘后重开首次失败会自动清理并重试一次，重试成功视为重置完成；持续失败则不保留旧 handler、结束隔离，数据管理通道仍在线可再次触发重置成功。
  3. **备份脱敏只限应用配置**：顶层明确凭据文件名（`credentials*/secrets*/apikey*`、`.env*`、`.key/.pem/.p12/.pfx`）才跳过；仅顶层 `models.json`（大小写不敏感匹配）递归删除密钥字段（含 `apiKey`/`secret`/`token`/`password`/`sessionToken`/`cookie` 等，保留 `hasApiKey` 等布尔标记），损坏无法解析时 fail-closed 中止备份；只跳过应用原子写临时文件名模式（`<file>.<pid>.<ts>.<8hex>.tmp`），不再误跳用户 `*.tmp` 资料；`workspaces/**`、`library/**`、`artifacts/**` 及其它应用数据按原始字节完整备份，不改写 JSON 格式或删用户字段；`isInsideRoot` 修复 `..evil` 前缀目录名绕过数据目录内目标限制。
  4. **整合 master（ticket 11 主页控制台）**：合并 commit `7cd978d`，保留 `enterHomePreset` 与 4 个数据管理通道/API（只增不改）；`HomePresetEntryService` 关闭/置空/重开并纳入 `RuntimeIpcRegistry` 与退出清理；`scripts/smoke.mjs` 以 master 基线为准不再保留票外改动。
  5. **证据真实性**：真机脚本实际重算每个归档成员的 SHA-256 与清单比对、记录截图 SHA-256/归档 SHA-256、证据中临时路径（含失败路径写盘序列化替换）脱敏为 `<temp>/...`、记录 `cleanup.tempRootRemoved` 与 `electronExitCode`，清理失败、Electron 退出码异常（含 null）或证据写入失败均置失败。

## 改动文件与行数（返工相对 merge commit `7cd978d`）

新增（7 文件，共 1404 行）：
- `src/main/backend/reset-lifecycle.ts`（165）
- `src/main/backend/runtime-ipc-registry.ts`（58）
- `src/renderer/data-reset-gate.ts`（23）
- `tests/backend/data-reset-lifecycle.test.ts`（364，10 用例）
- `tests/backend/store-quiescence.test.ts`（474，8 用例）
- `tests/renderer/timer-reset-gate.test.tsx`（199，3 用例）
- `tests/renderer/app-reset-gate-wiring.test.tsx`（121，1 用例）

修改（`git diff --numstat 7cd978d..HEAD`，+增/-删，含证据/截图/README）：
- `src/main/main.ts`（+159/-127）
- `src/main/backend/artifact-service.ts`（+28/-0）
- `src/main/backend/chat-service.ts`（+16/-2）
- `src/main/backend/chat-state-store.ts`（+20/-0）
- `src/main/backend/data-management.ts`（+45/-17）
- `src/main/backend/home-preset-entry.ts`（+11/-0）
- `src/main/backend/preset-store.ts`（+22/-11）
- `src/main/backend/skill-store.ts`（+20/-9）
- `src/main/backend/timer-store.ts`（+8/-1）
- `src/main/backend/workbench-store.ts`（+12/-5）
- `src/renderer/App.tsx`（+19/-11）
- `src/renderer/timer/TimerContext.tsx`（+29/-6）
- `tests/backend/data-management.test.ts`（+173/-1）
- `tests/helpers/fake-ipc.ts`（+7/-2）
- `tests/helpers/workbench-harness.ts`（+66/-50）
- `scripts/verify-data-management.mjs`（+126/-13）
- `docs/ui/data-management-evidence.json`（+55/-18）
- `docs/ui/screenshots/data-management-{dark,light}-1512x982.png`（二进制变更）
- `docs/evidence/ticket-21/README.md`（本文件，重写）

（最终改动文件与行数统计以 `git diff --numstat 7cd978d..HEAD` 为准；本轮返工另经 6 个只读复查子代理发现并补强测试与边界，见末节。）

## 重置生命周期方案

- **隔离与摘除时序**（`performDataReset` + `RuntimeIpcRegistry`）：
  1. `beginIsolation()`：运行期 IPC 包装器立即拒绝所有调用（`正在重置数据，请稍候`）；数据管理 IPC 使用真实 `ipcMain` 且不纳入注册表，保持在线。
  2. `closeBackend()`：`disposeBackendResources` 顺序关闭 `workspaceFileService → homePresetEntryService → chatService → inspirationService → timerStore → artifactService → store → presetStore → skillStore → whiteNoiseStore`，全部尝试后汇总抛错；`finally` 置空模块引用。
  3. `removeRuntimeIpc()`：`RuntimeIpcRegistry.removeAll()` 逐一 `ipcMain.removeHandler` 并清空通道集合。
  4. `resetData()`：`DataManagementService.reset()` → `resetDataRoot`（递归确认无符号链接/重解析点后仅清空数据根内容）。
  5. `openBackend()`：按当前磁盘重建全部 store/service（含 `HomePresetEntryService` 与 `ArtifactService`）。
  6. `registerRuntimeIpc()`：基于新实例重新注册全部运行期通道（含 `registerHomePresetIpc`、窗口控制），期间仍处于隔离态拒绝调用。
  7. `endIsolation()`：恢复新 handler 服务；随后数据重置 IPC 返回新快照。
- **写入型 Provider 门控**：`App` 每个 epoch 独立 `DataResetGate`；发起重置前同步 `suspend()`，`TimerProvider.enqueue` 直接拒绝新任务且已排队未开始任务在执行前再次检查 gate，`runTick` 在 tick/阶段提交/心跳写盘前检查 gate；成功后旧 gate 不恢复，旧树卸载前的任何定时回调都不可写入新 store；失败 `resume()` 旧树继续可用。
- **失败恢复**：
  - `closeBackend` 失败：不进入清盘；摘除旧 handler、重新打开当前磁盘后端并注册，返回聚合错误（含原始 dispose 错误）。
  - `resetData` 部分删除后失败：摘除旧 handler、清理残留、按当前（部分清空）磁盘重新打开并注册，返回错误；再次调用重置可成功。
  - 清盘后首次 `openBackend` 失败：关闭残留后自动重试一次；重试成功则重置成功并返回 `recoveredFromOpenFailure: true`；重试仍失败则摘除 handler、清理、结束隔离且不注册任何运行期 handler，错误返回 UI；数据管理通道可再次调用重置恢复。
- **HomePresetEntryService 集成**：合并后在 `openBackendResources` 中基于新 store/preset/chat 创建，关闭列表/退出清理包含 `dispose()`，IPC 通过 `RuntimeIpcRegistry` 注册；重置后主页预设入口调用新实例。集成测试 `重置后主页预设入口指向重开的新 store 并可正常进入预设对话` 通过；真机 8/8 中新增同名检查通过。
- **Harness 复用**：`tests/helpers/workbench-harness.ts` 的 `resetAll` 复用同一 `performDataReset` + `RuntimeIpcRegistry` + `disposeBackendResources`，不再维护另一套重置编排；`FakeIpcMain` 增加 `removeHandler`。

## 备份脱敏规则与反向测试

- `data-management.ts`：`isSkippedTopLevelFile(archivePath)` 仅对顶层（路径无 `/`）已知凭据/密钥文件生效；`APP_SANITIZED_CONFIG_FILES = {'models.json'}` 仅对顶层 `models.json` 做递归字段清理；其余成员 `readBackupFileBytes` 直接返回原始字节。
- `tests/backend/data-management.test.ts` 新增反向用例：资料库中 `library/sources/credentials.md`、`secret.pdf`（二进制）、`apikey.md`、`credentials.json` 必须进入归档且字节逐一相等；工作区产物 `artifacts/function.json`、`artifacts/geometry.json`（含 `token`/`secret`/`password`/`nested.accessToken`/`cookie`、CRLF 格式）必须按原始字节保留，清单 `bytes`/`sha256` 与实际一致；顶层 `credentials.json`、`server.key` 仍跳过，顶层 `models.json` 仍脱敏且归档原始字节不含哨兵 Key。
- 真机脚本也注入用户资料 `credentials.md` 与工作区 `function.json` 并校验 `userContentPreservedByteExact: true`。

## 命令与结果

以下命令均在 `D:\A资源\AI智能开发\超级备考学习系统-worktrees\21-data-management-and-backup` 执行，先执行 `$env:Path = 'D:\devtools\node-v22.24.0-win-x64;' + $env:Path`（Node v22.24.0）。

| 命令 | 结果 |
| --- | --- |
| `git merge master` | 解决 8 个冲突文件，保留 ticket 11 `enterHomePreset` 与 ticket 21 4 个数据管理通道/API；未手工修改 `.scratch/**`；合并 commit `7cd978d` |
| `pnpm typecheck` | 通过（exit 0） |
| `pnpm verify` | **通过（exit 0）**：`tsc --noEmit` 通过；`vitest run` **157 个测试文件 / 1608 个测试用例全部通过**（约 74.9s）；`build:main` + `build:renderer` 通过（仅既有 chunk 体积警告） |
| `node scripts/verify-data-management.mjs --skip-build` | **通过（exit 0）：8/8 项检查**；证据写入 `docs/ui/data-management-evidence.json` |
| `node scripts/smoke.mjs --skip-build --screenshots-only` | **通过（exit 0）：25/25 项检查**（完整输出摘要见下） |

### Smoke 输出摘要（master 基线脚本，未保留票外修改）

`node scripts/smoke.mjs --skip-build --screenshots-only` → 结论通过、25 通过 / 0 失败、耗时约 9.4s、视口 1512x982：
- 页面就绪、视口、标题、初始路由 `#/home`、初始主题 `dark`、主页 h1、CSP、未泄漏 Node/Electron 能力、`windowControls.getState()`、初始快照/默认工作区、初始数据目录 `settings.json`/`todos.json`、初始待办均通过；
- `window.workbench` 暴露 API 键与 `contract.ts` 的 `IPC_CHANNELS` + `onAppCloseRequest/onChatStream/onWorkspaceFilesChanged` 一致（**93 个键**，含 ticket 11 `enterHomePreset` 与 ticket 21 4 个通道）；
- 暗/亮主页截图、主题切换、持久化、重载后无闪回时间线（仅 `["light"]`）、导航拦截、运行期无异常/console.error/日志错误/网络失败均通过；`--screenshots-only` 按脚本设计跳过写操作 CRUD 与亮色重启启动检查。运行改写的既有 `home-*` 截图已恢复，不纳入本票提交。

### 真机 Electron 验证（`scripts/verify-data-management.mjs`）

隔离临时目录（`STUDY_WORKBENCH_DATA_DIR=<temp>/data`、独立 Chromium profile）启动真实生产构建 Electron，通过 CDP 驱动；备份保存路径使用仅主进程可见的验收环境变量 `STUDY_WORKBENCH_BACKUP_SAVE_PATH`（渲染进程不可见/不可传，正常启动不设置仍走原生保存对话框）。

8/8 检查通过：
1. 打开个人页展示数据管理区域、数据目录与工作区位置、4 个按钮，无横向溢出。
2. 暗色 1512x982 截图 `docs/ui/screenshots/data-management-dark-1512x982.png`：bytes **216310**，SHA-256 `e78438296b73d4aa0e43c9de0e4563f09218d81ce881c282de9cbb1300d8438f`。
3. 打开数据文件夹/工作区文件夹成功反馈（真实 `shell.openPath` 固定路径）。
4. 导出真实 IPC 归档：21 个成员（含 `manifest.json`），清单 **逐成员实际重算 SHA-256 与 bytes 均一致**；归档 SHA-256 `a5ed0ff07ee7f303456d9fab84ecc7ea2a992803d2d805b28e78f94acbc048a4`（11581 字节）；包含 `settings/presets/skills/todos/timer/profile/models`、头像、工作区文件、用户资料 `credentials.md` 与产物 `function.json`；顶层 `credentials.json` 排除；原始字节与全部成员均无注入哨兵 Key；`models.json` 模型配置保留且 `apiKey/secret` 剔除、`hasApiKey=false`；`userContentPreservedByteExact=true`。
5. 真实切浅色并保存 1512x982 截图 `docs/ui/screenshots/data-management-light-1512x982.png`：bytes **223108**，SHA-256 `ad4f894ce401d979245dbd404b42a3dc93e23401bd640300621a7284f52d34c5`。
6. 重置二次确认：验证对话框可访问属性/标题描述/初始焦点取消，确认后页面提示「数据已重置，已恢复到初始状态」、对话框关闭、暗色恢复；快照默认（默认工作区、空模型/待办/计时科目/昵称/头像）、页面昵称空/模型卡片 0/深色选中；磁盘仅剩默认工作区与重建默认文件，无旧探索工作区/头像/旧 Key/旧配置残留；重置前后 `cmdkey /list` 一致（`unchanged: true`）。
7. **重置后主页预设入口**：`enterHomePreset({presetId:'builtin-math'})` 成功创建新对话，工作区/线程均存在于新快照且处于 exam 模式（证明指向新 store 而非已 dispose 旧服务）。
8. 渲染层无未捕获异常/错误日志/外部资源请求；`electronExitCode: 0`；`cleanup.tempRootRemoved: true`、`error: null`；运行后已确认 `%TEMP%` 无 `study-workbench-ticket21-*` 残留。

证据 JSON：`docs/ui/data-management-evidence.json`（`ok: true`，临时路径已脱敏为 `<temp>/...`，无本机用户名绝对路径；包含截图/归档 SHA-256、`manifestSha256Recomputed: true`、`userContentPreservedByteExact: true`、`cleanup`、`electronExitCode`）。

## 两轴 Self-Review（对照 PM 审核 P1）

### Spec 轴

| 票验收 / PM P1 | 状态 | 证据 |
| --- | --- | --- |
| 显示存储位置并打开文件夹 | 已实现 | 渲染层卡片测试 1；真机检查 1、3 |
| 备份包含工作区/预设/技巧/设置等；无明文 API Key | 已实现（返工修正完整性） | 后端备份用例 1 + 反向用例；真机检查 4；`userContentPreservedByteExact` |
| 重置二次确认；确认后清空并回初始状态 | 已实现 | 渲染层测试 4/5/6；真机检查 6；重置后 UI/快照/磁盘断言 |
| 备份/重置只操作数据目录与工作区目录 | 实现且验证 | 顶层/子目录脱敏边界；路径/符号链接拒绝；IPC target 白名单；真机 reset 仅清空 temp dataRoot |
| 单测验证备份结构/无明文 Key | 已实现 | `tests/backend/data-management.test.ts` 14 个用例 + 反向完整性/边界用例 |
| P1-1 重置期间旧计时/产物/对话写入隔离 | 已修复 | `RuntimeIpcRegistry` 门控/摘除时序；`TimerStore/PresetStore/SkillStore/WorkbenchStore/ArtifactService/HomePresetEntryService/ChatService/ChatStateStore` closed + drain；`DataResetGate` + `TimerProvider`（含异步续写复检）；`data-reset-lifecycle.test.ts`、`store-quiescence.test.ts`（含 Workbench/Chat/HomePreset 在途排空）、`timer-reset-gate.test.tsx`、`app-reset-gate-wiring.test.tsx`、`data-management.test.ts` 并发计时/产物在途用例；真机检查 7 |
| P1-2 重置失败恢复 | 已修复 | `reset-lifecycle.ts` + `main.ts`/harness 复用；`data-reset-lifecycle.test.ts` 覆盖关闭失败、清盘部分删除失败、首次重开失败自动恢复、持续重开失败后运行期通道不服务且数据管理通道重试成功；真实 IPC 注册表集成测试；`resetDataRoot` 底层 symlink/根路径拒绝测试保留 |
| P1-3 备份脱敏限应用配置、保留用户内容 | 已修复 | `isSkippedTopLevelFile` 仅顶层 + `models.json` 精确脱敏；反向用户资料/JSON 产物字节一致用例；真机注入验证 |
| P1-4 合并 master 与 HomePreset 生命周期 | 已修复 | merge commit `7cd978d`；`main.ts` 创建/关闭/重开/退出清理/追踪注册 `HomePresetEntryService`；后端集成测试 + 真机检查 7 |
| Out of Scope（无导入/云、不改无关卡片、不改票文件/锁文件/agents） | 遵守 | 未实现导入/云；ProfilePage 仅追卡片；`.scratch/**` 仅随 master 合并更新；未改 `package.json`/`pnpm-lock.yaml`/`docs/agents/**` |

**Spec 结论：5 项验收与全部 P1 均有实现与可复核测试/真机证据；无阻塞项，无需返工。**

### Standards 轴

- 新模块职责清晰：`runtime-ipc-registry.ts`（门控/追踪/摘除）、`reset-lifecycle.ts`（通用关闭/生命周期编排）、`data-reset-gate.ts`（渲染层挂起门控）；`main.ts`、`harness`、`data-management` 分工明确、无重复重置编排。
- 资源生命周期：所有旧 store/service 关闭顺序固定、dispose 错误汇总不吞；队列 closed 后拒绝新操作、drain 既有队列；ArtifactService 在 await 后复检 closed 防重置后重建；退出清理任务覆盖新增服务并动态读取当前实例。
- 共享热区：contract/preload 纯追加（ticket 11 + ticket 21 并存）；main.ts 变更均为本票重置生命周期必需；smoke 与 master 完全一致。
- 已发现/处理的质量点：修正旧 README 行数与“重算 SHA”表述（现脚本真实重算）；真机证据绝对临时路径脱敏；`cleanup`/`electronExitCode` 不再静默吞错；修复测试中未 await 的浮动断言；`DataManagementService.reset()` 被主进程与 harness 实际调用；备份 JSON 改写从全量缩小到顶层 `models.json`。
- 子代理复查后新增修复：`ChatService`/`ChatStateStore` 在途线程读写排空与关闭守卫；`TimerProvider` `performLoad`/`addSubject` 异步续写门控复检；`RuntimeIpcRegistry` 仅在 `handle` 成功后才记录通道；`ArtifactService.list` 在 `prepareArtifactsDir` 后复检 closed；备份 `..evil` 目标绕过、`Models.json` 大小写、损坏 `models.json` fail-closed、用户 `*.tmp` 误跳；验证脚本失败路径脱敏/`ok:false`/Electron 退出码 null 判失败/早期 cleanup 字段。并补 `WorkbenchStore`、`Chat`、`HomePreset` 在途排空、`App` gate 接线、已排队任务二次门控测试。
- 非阻塞 P2 未做项：`main.ts` 关闭失败时仍会置空全部引用（失败实例未保留供二次清理，但生命周期不会留下旧 handler）；`ArtifactService` 非 `save` 操作（如 `list`）未纳入统一 in-flight 排空等待；重置部分失败恢复后旧树 `resetGate.resume()` 可能把旧计时写回部分清空磁盘（可由再次重置清理）；`ResetDataDialog` 与既有确认对话框未抽取共用组件；`resetNotice` 离开再回个人页仍显示；重置后原触发按钮无新焦点落点；`fflate.zipSync` 全内存压缩大资料库风险；Windows 覆盖已有备份的 unlink 回退可能丢旧备份（仅极少数 rename 失败场景）；原生保存对话框未人工点击（seam/fake 覆盖）；根 README 未更新数据管理状态；verify 脚本仍为单文件较长。

**Standards 结论：无代码屎山/生命周期/安全/数据丢失类阻塞问题；P2 已如实记录为非阻塞 backlog，本轮不要求实现。**

## 遗留非阻塞项

- 上节 P2 列表保留为后续 backlog。
- 真机自动化通过主进程验收环境变量 `STUDY_WORKBENCH_BACKUP_SAVE_PATH` 固定保存路径跳过原生保存对话框；原生对话框取消/失败行为由 IPC fake 对话框与 renderer 取消/失败测试覆盖。
- 真机未写入/删除真实 Windows 凭据管理器条目，仅以 `cmdkey /list` 重置前后输出一致证明重置不触碰；密钥保留语义由 `InMemoryCredentialStore` 单测与主进程不触碰 keyring 共同证明。

## 提交列表

- `7cd978d` `merge: master into ticket 21 data management (ticket 21)`（整合 ticket 11、解决 8 个冲突文件）
- `fix: harden data reset lifecycle and backup integrity (ticket 21)`（本轮 P1 返工实现、测试、证据与脚本更新）
- `test: strengthen reset guards and backup edge cases (ticket 21)`（子代理复查后的测试补强、边界修复与证据更新；实际 commit hash 见 `git log` / 最终交付报告）

## 子代理（本轮返工 6 个只读复查全部返回）

- 合并与测试覆盖审查（`ses_d58dc83daffe8JYC9Nvx89dIqN`）：共享热区/失败注入/HomePreset 集成通过；指出 3 处测试缺口（WorkbenchStore closed、HomePreset 在途排空、App gate 接线与已排队任务二次门控），已全部补测并通过。
- README 数字/编码校对（`ses_d58db992dffeHPGw7xym3wvGw6`）：确认 UTF-8 可读、行数/截图/归档数字一致；已随最终重跑更新截图与归档 SHA/bytes。
- 证据真实性核对（`ses_d58dc83dbffenZuMOdep0V38BT`）：确认成功证据、逐成员 SHA 重算、脱敏路径、cleanup/exit 一致；指出失败路径脱敏/`ok:false`/退出码 null/早期 cleanup 小缺口，已修复脚本并重跑。
- 备份完整性与脱敏（`ses_d58dc83deffekQo6pGlg3U66x7`）：无 P1；指出 `..evil` 路径绕过、`Models.json` 大小写、损坏 `models.json` fail-open、用户 `*.tmp` 误跳与覆盖 unlink P2，前四项已修复并加测试，unlink 留 backlog。
- P1 残留风险（`ses_d58db992cffeqQnoh8w7yOX2UZ`）：发现 `ChatService.dispose` 未排空 `scopeOps`/线程写入、`main.ts` 失败清理引用、`ArtifactService.list` 等在途风险；Chat 写入窗口、Timer 异步复检与注册表幽灵通道已修复补测，其余记入 P2。
- 重置生命周期复查（`ses_d58dc83dfffej0RoIXarapebfm`）：确认 HomePreset 生命周期/无重复注册；指出 Chat 写入、Timer 异步续写、`main.ts` 失败引用清理、`ArtifactService.list`、失败恢复后旧状态写盘等；已修 Chat/Timer/注册表，其余如实列为 P2。
