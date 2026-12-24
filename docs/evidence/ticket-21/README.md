# Ticket 21 数据管理与备份：实现与验收证据

> 记录实际执行过的命令与结果；未执行或受限项目明确标注，不把设计意图写成已通过。

## 范围

- 个人页新增「数据管理」卡片（`src/renderer/components/profile/DataManagementCard.tsx`）：脱离既有卡片结构单独新增，不改个人资料 / 学习统计 / 外观 / 模型设置 / 关于卡片的业务与视觉基线。展示 `resolveDataRoot()` 数据目录与 `<dataRoot>/workspaces` 工作区存储位置；支持打开数据文件夹、打开工作区文件夹、导出备份（本地 zip 归档）与重置（二次确认对话框）。
- 后端数据管理模块：
  - `src/main/backend/data-management.ts`：`DataManagementService`（只暴露固定数据根 / 工作区目录、默认备份名、导出、重置）；`createDataBackup` 将数据根下应用数据打包为 `study-workbench-backup` v1 zip（含 `manifest.json`，逐成员记录 `path/bytes/sha256`）；跳过 `.tmp` 临时文件与凭据/密钥文件名，递归剔除 JSON 中 `apiKey`/`secret`/`token`/`password` 等密钥字段（保留 `hasApiKey` 等布尔标记）；拒绝相对目标、数据目录内目标、数据目录中的符号链接/重解析点；失败/取消清理临时文件，不留半成品。`resetDataRoot` 先递归确认无符号链接/重解析点，再仅清空数据根内条目（保留数据根本身），拒绝根目录与无效路径。
  - `src/main/backend/data-management-ipc.ts`：4 个固定通道，所有通道先做 `isTrustedSender` 校验，再校验输入；`openDataFolder` 只接受 `{target: 'data' | 'workspaces'}` 且拒绝额外字段（无法传入路径）；`exportDataBackup` / `resetData` 拒绝任何 payload；保存路径只来自主进程保存对话框或经可信主进程接口注入的测试 fake。
  - `src/main/main.ts`：重置协调使用运行期 IPC 通道追踪，重置时按顺序关闭 `workspaceFileService`、`chatService`、`inspirationService`、`timerStore`、`store`、`presetStore`、`skillStore`、`whiteNoiseStore`，`resetDataRoot` 后重开全部 store/service 并重新注册运行期 IPC（数据管理通道本身保持在线并移交给重开后的后端）；并发重置合并为同一 Promise。退出清理任务只登记一次并动态读取当前实例，重置后退出仍清理最新实例；窗口关闭握手的计时存储改为读取当前模块级实例。`timer-store.ts` 仅新增 `dispose()`（等待串行队列排空），避免重置前排队写回旧数据；不改变任何既有数据文件路径 / 名称 / schema。
  - 重置不引用、不读取、不删除 Windows 凭据管理器条目；模型凭据仍由 `@napi-rs/keyring` 独立管理（本票未触碰）。
- 渲染层刷新策略：`App.tsx` 在重置成功后递增 `dataEpoch`，以 keyed `Fragment` 重新挂载 `TimerProvider`、`WhiteNoiseProvider`、`WorkbenchShell` 及其领域 Provider（Chat/Preset/Skill/Todo/Inspiration），旧订阅/音频/计时在卸载时释放，新树重新从重开后的后端 `getSnapshot()` 载入默认快照并同步暗色主题；`resetNotice` 在新挂载的「数据管理」卡片以 `role="status"` 提示「数据已重置，已恢复到初始状态」。`ResetDataDialog` 使用 `useModalFocus`（初始焦点取消、Tab 焦点陷阱、焦点恢复）、`role="dialog"`/`aria-modal`/`aria-labelledby`/`aria-describedby`、Esc 与遮罩取消（进行中禁用）、错误 `role="alert"`。
- 无新增第三方依赖：归档复用已有 `fflate@0.8.4`（`zipSync`；测试用 `unzipSync` 读回），路径与哈希用 Node 内置 `node:fs`/`node:path`/`node:crypto`。

## 共享契约增量（只增不改）

- `src/shared/contract.ts`：
  - `IPC_CHANNELS` 末尾新增 4 个通道：
    - `getDataManagementInfo: 'workbench:get-data-management-info'`
    - `openDataFolder: 'workbench:open-data-folder'`
    - `exportDataBackup: 'workbench:export-data-backup'`
    - `resetData: 'workbench:reset-data'`
  - 新增类型：`DataFolderTarget`、`DataManagementInfo`、`OpenDataFolderRequest`、`ExportDataBackupResult`。
  - `WorkbenchApi` 末尾新增 4 个方法：`getDataManagementInfo(): Promise<DataManagementInfo>`、`openDataFolder(input: OpenDataFolderRequest): Promise<void>`、`exportDataBackup(): Promise<ExportDataBackupResult>`、`resetData(): Promise<Snapshot>`。
  - 未修改/删除任何既有通道或方法签名；`BOOT_THEME_CHANNEL`、`WINDOW_CONTROL_CHANNELS`、事件监听契约不变。
- `src/preload/api.ts`：`createWorkbenchApi` 新增上述 4 个方法到通道的最薄映射，未改既有方法。
- `src/main/main.ts`：仅按本票所需注册数据管理 IPC、重置协调与动态退出清理；未改既有通道语义。
- `scripts/smoke.mjs`：同步 `WORKBENCH_EVENT_API_KEYS` 加入已在契约中存在但此前漏列的 `onWorkspaceFilesChanged`（以及相关检查说明文案）；通道键集合仍从 `contract.ts` 动态解析。

## 改动文件与行数

新增（行数）：
- `src/main/backend/data-management.ts`（333）
- `src/main/backend/data-management-ipc.ts`（104）
- `src/renderer/components/profile/DataManagementCard.tsx`（309）
- `tests/backend/data-management.test.ts`（569）
- `tests/renderer/profile-data-management.test.tsx`（319）
- `scripts/verify-data-management.mjs`（690）
- `docs/ui/screenshots/data-management-dark-1512x982.png`、`docs/ui/screenshots/data-management-light-1512x982.png`
- `docs/ui/data-management-evidence.json`、`docs/evidence/ticket-21/README.md`

修改（git diff --numstat 增/删）：
- `src/main/main.ts`（+160 / -69）
- `src/main/backend/timer-store.ts`（+6 / -0）
- `src/shared/contract.ts`（+26 / -1）
- `src/preload/api.ts`（+10 / -0）
- `src/renderer/App.tsx`（+38 / -12）
- `src/renderer/actions.ts`（+7 / -0）
- `src/renderer/pages/ProfilePage.tsx`（+5 / -1）
- `src/renderer/styles/profile.css`（+49 / -0）
- `tests/helpers/workbench-harness.ts`（+56 / -14）
- `tests/backend/ipc-contract.test.ts`（+17 / -0）
- `tests/main/preload-exposure.test.ts`（+8 / -0）
- `scripts/smoke.mjs`（+8 / -4）

测试/实现覆盖要点：
- `tests/backend/data-management.test.ts`（11 个用例）：临时 dataRoot + 临时归档目录 + 真实 `workbench-harness`。验证归档结构/清单 SHA-256 与字节数、包含 `workspaces/`（`workspace.json`、`学习档案.md`、`library/`、`artifacts/`、`threads/threads.json`）、`presets.json`、`skills.json`、`settings.json`、`todos.json`、`timer.json`、`inspiration.json`、`white-noise.json`、`white-noise/audio/`、`profile.json`、`profile/`、`models.json`；`InMemoryCredentialStore` 注入 API Key 哨兵值并额外向 `models.json` 注入 `apiKey`/`secret`/`auth.accessToken`、向数据目录投放 `credentials.json`/`server.key`，断言归档原始字节、每个归档成员、成员路径均不含哨兵值/凭据文件名，模型配置保留但无 Key 字段且 `hasApiKey` 保留；空数据目录导出仅含清单；导出失败（目标为目录、父目录不存在、父路径为文件）不残留临时文件/半成品；拒绝相对路径、数据目录内目标（含 `..` 归一化）、数据目录内 junction、根路径/空路径；`resetDataRoot` 拒绝含 junction 的数据目录且拒绝前不删除任何文件，只清理数据根内容并保留外部文件；通过 harness 重置后重开得到默认快照（暗色、exam、默认工作区、空待办/模型配置/计时/头像）、磁盘无旧工作区/头像/昵称/模型配置残留、`InMemoryCredentialStore` 哨兵条目保留；IPC 测试覆盖不受信任来源拒绝、输入校验、打开文件夹仅后端路径及失败文案、fake 保存对话框导出/取消、拒绝渲染层路径 payload、重置触发重开且 API 仍可用、harness 导出对话框记录。
- `tests/renderer/profile-data-management.test.tsx`（6 个用例，真实 App + 真实 harness）：展示双路径与打开文件夹调用；导出进行中/成功/取消/失败反馈（成功归档不含明文 Key）；导出中禁用重复操作；重置对话框 role/aria-modal/aria-labelledby/aria-describedby、初始焦点取消、Tab 焦点陷阱、取消/Esc/遮罩不调用后端；确认后调用后端、刷新主题/昵称/模型配置/外观/工作区并展示重置提示；重置进行中禁用 Esc/按钮、失败保留对话框并展示错误、再次确认成功；其它个人页区域不回归。
- `tests/helpers/workbench-harness.ts` 扩展数据管理 IPC、`backupExportPath` 注入、`backupExportCalls` 记录、重置关闭/清理/重开/重注册与 `timerStore.dispose()`，并让 `restart()` 复用统一关闭逻辑。

## 命令与结果

以下命令均在 `D:\A资源\AI智能开发\超级备考学习系统-worktrees\21-data-management-and-backup` 下执行，且先执行 `$env:Path = 'D:\devtools\node-v22.24.0-win-x64;' + $env:Path`（Node v22.24.0）。

| 命令 | 结果 |
| --- | --- |
| `pnpm install` | 通过（环境准备阶段） |
| `pnpm typecheck` | 通过（`tsc --noEmit`，exit 0） |
| `pnpm verify` | **通过（exit 0）**：`tsc --noEmit` 通过；`vitest run` **148 个测试文件 / 1563 个测试用例全部通过**（约 86.9s）；`build:main` + `build:renderer` 通过（Vite 仅提示既有 chunk 体积警告） |
| `node scripts/verify-data-management.mjs --skip-build` | **通过（exit 0）：7/7 项检查**；证据写入 `docs/ui/data-management-evidence.json` |
| `node scripts/smoke.mjs --skip-build` | 41/42 项通过，1 项失败（见下，非本票引入） |

### 真机 Electron 验证（`scripts/verify-data-management.mjs`）

使用隔离临时目录（`STUDY_WORKBENCH_DATA_DIR=<temp>/data`、独立 Chromium profile）启动真实生产构建 Electron，通过 CDP 驱动界面真实点击/调用 preload API；`STUDY_WORKBENCH_BACKUP_SAVE_PATH` 为**仅主进程可见的验收环境变量**（渲染进程不可见、无通道参数可传），用于在自动化中固定保存对话框目标路径；正常启动不设置，仍走系统保存对话框由用户选路径。

7/7 检查通过：
1. 打开个人页，展示「数据管理」区域、数据目录与工作区存储位置、4 个按钮可用，无横向溢出；重置前页面已显示预置的 `真机验收用户`、`真机验收模型` 与探索工作区「真机验收工作区」。
2. 暗色 1512x982 截图：`docs/ui/screenshots/data-management-dark-1512x982.png`。
3. 点击「打开数据文件夹」「打开工作区文件夹」均收到成功反馈（走真实 `shell.openPath` 与后端固定路径）。
4. 点击「导出备份」：真实 IPC 生成 zip 归档并显示 `备份已导出：<path>`；读回校验 `manifest.json`（format=`study-workbench-backup`, version=1, 19 个成员含清单；逐成员 bytes/SHA-256 与成员列表一致），包含 `settings.json`、`presets.json`、`skills.json`、`todos.json`、`timer.json`、`profile.json`、`models.json`、`profile/` 头像、`workspaces/*/workspace.json`、`学习档案.md` 等；归档原始字节与所有成员均**不含**注入的哨兵 Key `sk-ticket21-REAL-ELECTRON-SENTINEL-7c1d-DO-NOT-LEAK`；无凭据/密钥文件名；`models.json` 中模型配置保留但 `apiKey`/`secret` 字段被剔除、`hasApiKey=false` 保持。
5. 真实点击「浅色」主题切到 `light` 并保存 1512x982 截图：`docs/ui/screenshots/data-management-light-1512x982.png`（截图中可见数据管理区域、已导出提示与探索工作区）。
6. 重置二次确认：检查对话框 `role=dialog`、`aria-modal=true`、标题/描述关联、描述含「API Key 不会被删除」、初始焦点在「取消」；点击「确认重置」后页面显示「数据已重置，已恢复到初始状态」，对话框关闭、主题回到 `dark`、快照恢复默认（`settings.theme=dark`、`activeMode=exam`、昵称空、无头像、无模型配置、仅「默认工作区」、无旧探索工作区、待办/计时科目为空），页面昵称输入框为空、模型配置卡片为 0、外观选中深色；数据目录仅剩默认工作区与重建的默认文件，无旧探索工作区文件/头像/旧昵称/旧模型配置/哨兵 Key；重置前后 `cmdkey /list` 输出完全一致（Windows 凭据管理器条目未变化）。
7. 运行期间渲染进程无未捕获异常/console.error/日志错误/网络请求失败，`performance` 资源无外部 HTTP(S) 请求。

截图（`docs/ui/screenshots/`，均为 1512x982，PNG 实际尺寸由 `captureScreenshot` 校验）：
- `data-management-dark-1512x982.png`（暗色个人页数据管理区域）
- `data-management-light-1512x982.png`（浅色个人页数据管理区域）

证据 JSON：`docs/ui/data-management-evidence.json`（仅全部通过时 `ok: true`；本次运行 `ok: true`、7 项检查、2 张截图、归档/重置/凭据检查明细）。

### Smoke 输出摘要（`scripts/smoke.mjs`，修改了预期键后执行）

命令：`node scripts/smoke.mjs --skip-build`（exit 1，**41/42 项通过**）。关键结论：
- `window.workbench` API 键检查通过：92 个键与 `contract.ts` 的 `IPC_CHANNELS` + `onAppCloseRequest/onChatStream/onWorkspaceFilesChanged` 完全一致；
- 主题切换/重载/亮色重启无闪回、工作区 CRUD/模式隔离/路径拒绝、对话流式与 `threads.json` 持久化相关其它 40 项、截图与无异常诊断等通过；
- 唯一失败项：`对话线程：新建、发送消息、流式回答与 threads.json 持久化：模拟运行时应答失败：尚未配置默认模型，请先在「个人 → 模型设置」中添加并配置默认模型`。该失败与本票改动无关：`src/main/main.ts` 的 `createChatService` 在基线 master 就通过 `workbenchStore.resolveChatModel`，而 `scripts/smoke.mjs` 从未配置模型；本票未改对话/模型解析逻辑与 smoke 对话步骤。本票仅同步了 smoke 的事件 API 键预期。
- smoke 运行改写的既有 `home-*/chat-*` 截图已恢复，不纳入本票提交。

## 两轴 Self-Review

### Spec 轴（逐条对照票）

| 验收项 / Testing Decision | 状态 | 证据 |
| --- | --- | --- |
| 个人页数据管理区显示数据目录与工作区存储位置 | 已实现 | `ProfilePage.tsx`、`DataManagementCard.tsx`；renderer 测试 1；真机检查 1、截图 |
| 打开文件夹（仅后端计算的数据根/工作区路径） | 已实现 | `data-management-ipc.ts` 严格 `{target}` 解析；后端测试「IPC 校验可信来源与输入，打开文件夹只打开后端计算的固定目录」；renderer 测试 1；真机检查 3 |
| 导出备份包含工作区、预设、技巧、设置、待办、计时、灵感、白噪音、个人资料/模型配置等 | 已实现 | `createDataBackup`；后端测试 1 覆盖所有列出的数据文件；真机检查 4 归档 19 成员校验 |
| 归档不含明文 API Key、凭据文件或密钥字段 | 已实现 | 敏感文件名跳过 + JSON 递归剔除密钥字段；后端测试 1 断言归档原始字节/成员/字段；real Electron 检查 4 注入哨兵 + `credentials.json` 验证 |
| 空数据目录导出、失败/取消无半成品/临时残留 | 已实现 | 后端测试 2、3；renderer 测试 2（取消/失败反馈）；IPC 取消返回 `{exported:false}` 且不落盘 |
| 重置二次确认、确认后清空数据回初始状态、取消不调用后端 | 已实现 | `ResetDataDialog`；renderer 测试 4、5、6；真机检查 6 |
| 重置后后端 store/service 关闭重开 + 渲染层内存刷新一致、无残留 | 已实现 | `main.ts` `disposeBackendForReset`/`performResetBackend`/`resetBackendData` + 运行期 IPC 重注册；`App.tsx` keyed epoch 重挂载所有 Provider；harness reset 重开真实 store；后端测试 6 验证默认快照/磁盘无残留/凭据保留；renderer 测试 5 验证主题/昵称/模型/工作区刷新；真机检查 6 验证页面与磁盘 |
| 只操作 resolveDataRoot() 数据根与工作区目录，拒绝路径/符号链接/穿越/任意路径 payload | 已实现 | `resolveDataRoot` 仅主进程解析；`resetDataRoot` 根路径/空路径/符号链接拒绝；后端测试 4、5、7、9；IPC 拒绝 `{target,path}`、非法 target、所有导出/重置 payload；openDataFolder 不接受路径 |
| 不删除 Windows 凭据管理器条目 | 已实现且验证 | 代码仅清理 dataRoot；`InMemoryCredentialStore` 注入哨兵在重置后仍存在（后端测试 6）；真机 `cmdkey /list` 重置前后一致 |
| IPC 遵循 `isTrustedSender` 与输入校验，新通道同步契约/preload/测试/smoke | 已实现 | `data-management-ipc.ts`；`ipc-contract.test.ts` 通道集合/不受信任/逐方法拒绝；`preload-exposure.test.ts` 暴露键与 4 个 invoke 映射断言；smoke 92 键检查通过 |
| 新增依赖先报告 PM，优先 Node 内置或已有依赖 | 遵守 | 无新依赖；使用已有 `fflate@0.8.4` 与 Node 内置模块 |
| 契约只增不改、不改既有数据路径/格式 | 遵守 | 仅追加 4 通道/4 类型/4 方法；未改既有存储路径/schema；`timer-store.ts` 仅新增 `dispose()` 方法 |
| Out of Scope：无导入/恢复、无云备份、不改无关个人页卡片、不碰票文件、不碰 ticket 15 工作树 | 遵守 | 未实现导入/云；ProfilePage 仅追加卡片；`About/Identity/StudyStats/Appearance/ModelSettings` 组件未改；票文件未改；仅在本工作树操作 |
| 渲染层测试覆盖数据管理区、打开文件夹、导出反馈、重置确认/取消/刷新、对话框可访问性、其它卡片不回归 | 已实现 | `tests/renderer/profile-data-management.test.tsx` 6 个用例全过 |
| `pnpm verify` + 真实 Electron + 亮/暗截图 + 证据 README；Spec + Standards 两轴 self-review | 已实现 | 本 README；`pnpm verify` exit 0；`verify-data-management.mjs` 7/7；两张 1512x982 截图；`data-management-evidence.json` |

**Spec 结论：本票验收项、Testing Decisions 全部覆盖，未发现缺失或越界；无需返工（阻塞项 0）。**

### Standards 轴（仓库规范与代码异味）

- 共享热区：`contract.ts`/`preload/api.ts` 为纯追加最小增量；`main.ts` 重置所需改动集中在运行期 IPC 追踪、顺序关闭、重开与一次性退出清理，无既有通道语义变更；`scripts/smoke.mjs` 仅修改预期键与文案。
- 模块边界：数据导出/重置纯逻辑（`data-management.ts`，333 行）与 IPC 校验/协议适配（`data-management-ipc.ts`，104 行）分离；渲染层卡片与对话框职责内聚；重置协调集中在 `main.ts`/`App.tsx`，无散落补丁。
- 安全与生命周期：复用 `SafeStoreFs` 同类 lstat/符号链接拒绝思路（本模块独立实现递归校验）；导出先写同目录临时文件再 rename 并失败清理；重置前置全量 symlink 扫描避免部分删除；`timerStore.dispose()` 排空队列防止异步回写；退出清理动态读取当前实例；渲染层 epoch 重挂载释放旧 provider/音频/计时订阅。
- 设计令牌与可访问性：新增样式只用 `tokens.css` 变量（无硬编码颜色）；对话框沿用现有 `.modal` + `useModalFocus` 模式并补 Esc/遮罩/进行中禁用/错误 alert。
- 已发现并修正的问题：
  1. 归档清单排序曾用 `localeCompare` 与 zip 成员默认排序不一致 → 改为确定性 UTF-16 比较（`<`/`>`），测试断言清单成员顺序与归档键一致通过。
  2. 导出曾自动 `mkdir -p` 目标父目录，导致「父目录不存在」静默成功而非明确失败/无半成品 → 移除自动建父目录，目标父目录不存在时直接失败且不残留临时文件。
  3. 渲染层卡片导出进行中文案与状态提示重复同一文本，易造成测试/读屏歧义 → 按钮保持「正在导出备份…」，状态区改为「正在生成备份归档，请稍候…」。
  4. 重置关闭后端原为并行 `Promise.allSettled`，watcher/存储关闭顺序不确定 → 改为固定顺序逐个关闭并记录异常后继续，确保 watcher/队列先停再清盘。
  5. 真机脚本初版通过 API 预置数据后未重载页面，截图与重置前断言未反映真实已配置模型 → 预置后重载并切到探索模式，断言重置前 UI 显示昵称/模型/工作区、重置后全部回到初始态。
  6. 草稿测试对 `Preset/Skill` 字段名与 IPC target 错误文案预期不符 → 按真实公共类型 `builtin` 与实现文案修正测试，避免自证式错误断言。
  7. 后端模块初始多余的未使用辅助函数/导出已移除；harness `restart()` 与 `dispose()` 复用统一关闭逻辑，避免重复关闭顺序漂移。

**Standards 结论：结构小而深、无硬编码颜色/新依赖/契约破坏/资源泄漏已知项；已发现项均已修复，无需返工（阻塞项 0）。**

非阻塞遗留：
- `scripts/smoke.mjs` 既有对话检查因未在 smoke 中配置模型而基线失败（41/42），不属本票范围，未顺手修改对话/smoke 业务；建议另票修复 smoke 的模型预置。
- 真机自动化备份保存目标使用了仅主进程可见的 `STUDY_WORKBENCH_BACKUP_SAVE_PATH` 验收环境变量（与既有 `STUDY_WORKBENCH_SMOKE_START_GATE` 同类验证 seam），正常启动不设置仍弹系统保存对话框；渲染层无法传入任意路径。
- 未真机点击原生保存对话框（自动化改用验收 seam 固定目标路径）；对话框取消行为由后端 IPC fake 对话框与 renderer 取消测试覆盖。
- 真机未写入/删除真实 Windows 凭据管理器条目，只以 `cmdkey /list` 核对重置前后条目集合一致；密钥保留语义由 `InMemoryCredentialStore` 单测与主进程代码不触碰 keyring 共同保证。
- 备份为内存中 `fflate.zipSync` 压缩，超大工作区（GB 级素材）会占用较多内存；本票数据规模下无问题，后续如需可流式打包作为 backlog。
- 按票 Out of Scope，未实现备份导入/恢复与云备份。

## 子代理分工与结果

主会话按仓库约定在实现与验证阶段派发了只读审查子代理，但模型长时间未返回可引用结论，主会话在等待窗口后中断了它们，并自行完成两轴逐条复核（见上两节）与全部验证：

- 第一波（Spec 轴 / Standards 轴 general 只读审查）：`ses_d5963d9f1ffek8LGxBpb23T6c5`（Spec，票验收项/Testing Decisions/Out of Scope 核对）、`ses_d5963d9f0ffehMJ5CsT5iOiEV6`（Standards，对照 `review-standards.md`/ADR 审查代码异味、生命周期与安全）——未在时限内返回，已中断（cancelled，无可引用结论）。
- 第二波（缩小范围的 explore 只读复查）：`ses_d595de72affeCfyWVhlZMtzGtb`（契约/主进程重置协调与安全）、`ses_d595de729ffe1uyzAJmo42iRd5`（渲染层刷新/可访问性与测试覆盖）——同样未在时限内返回，已中断（cancelled，无可引用结论）。
- 结果与兜底：子代理未产生可引用的独立发现；主会话未等待其完成即完成两轴 self-review、`pnpm verify`、真实 Electron 验证与证据归档，并在上表逐条列明证据与已自查修复项。后续 PM 复审如需要独立子代理复核，可复用上述任务拆分。
