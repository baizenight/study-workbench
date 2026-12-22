# 香香软软小南梁专属可爱学习大集吧

面向个人长期学习的独立桌面学习工作台（Electron 桌面应用，Windows 优先）。当前工作树为 `ticket/07-timer-and-subjects` 分支的返工提交（基于早期骨架提交 `ebc52b8`，尚未合并 master）：主仓库已合并「待办」（ticket 06），「应用骨架与工作区」（ticket 01）正在视觉返工中，ticket 07（计时器与科目）处于复审返工阶段；本分支内目前可运行的是旧壳层 + 本地 JSON 持久化后端与 typed IPC（工作区 CRUD + 计时页、正计时/倒计时/番茄钟、全局科目表、计时记录与统计口径）。合并 06/01 后的最终界面、通道并集与完成状态以合并结果为准。

> 后续 ticket（AI 对话、预设、技巧、待办、白噪音、学习统计图表、每日灵感、资料库、消化与检索、绘图、Markdown 编辑、附件、探索模式、数据管理、端到端验证等）在本分支内尚未全部实现（待办 ticket 06 已在主仓库合并、尚未合入本分支；计时页在本分支已实现），其余对应页面目前是旧占位。

## 环境要求（先看这里）

**必须使用 Node 22。** 本机默认 PATH 上的 Node 16.20.2 不可用（pnpm 11 与 Vite 7 均要求更高版本）。施工与验收统一使用 Node 22.24.0：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node -v   # v22.24.0
pnpm -v   # 11.22.0
```

`C:\Program Files\nodejs` 下的 Node 24 也可作为替代，但不要使用默认 PATH 的 Node 16。

## 安装依赖

```powershell
pnpm install
```

- 依赖版本已精确锁定：`package.json` 中直接依赖均为精确版本（无 `^`/`~`），传递依赖由 `pnpm-lock.yaml` 锁定。请勿手工升级 Electron 或其他核心依赖。
- Electron 锁定为 `44.10.2`，命中本机缓存。Electron 44 没有 postinstall 脚本，首次 `import 'electron'` / `require('electron')` 时会运行其安装脚本，从本机缓存解压 `electron.exe` 到 `node_modules/.pnpm/electron@44.10.2_*/node_modules/electron/dist/`。
- `pnpm-workspace.yaml` 仅放行 `electron` 与 `esbuild` 的安装/构建脚本（`onlyBuiltDependencies` / `allowBuilds`），以免其他包执行任意脚本。
- 本机 npm registry 配置为 `https://registry.npmmirror.com/`（环境说明，不是仓库内 `.npmrc` 的强制项；换环境时请自行配置可用的 npm registry）。

## 常用脚本

以下命令在仓库根目录、已切换到 Node 22 的终端中运行：

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` | 构建主进程与 preload，启动 Vite 开发服务器（`http://localhost:5173`），再启动 Electron 加载该地址；退出 Electron 会一并关闭 Vite |
| `pnpm build` | 构建主进程/preload（esbuild → `dist-electron/`）与渲染进程（Vite → `dist/renderer/`） |
| `pnpm start` | 先执行 `npm run build`，再以生产模式启动 Electron |
| `pnpm typecheck` | TypeScript 严格模式类型检查（`tsc --noEmit`） |
| `pnpm test` | 运行全部 Vitest 测试（主进程后端、IPC 契约、preload、窗口安全、渲染层集成） |
| `pnpm test:watch` | 以监听模式运行 Vitest |

`scripts/dev.mjs` 与 `scripts/build-main.mjs` 是普通 Node ESM 脚本；`pnpm build` 内部通过 `npm run` 串联主进程与渲染进程构建。

## 数据存储

所有数据保存在应用数据根目录内，不读写任意用户路径。

- 默认：`app.getPath('userData')/workbench-data`（Windows 下即 `%APPDATA%\<应用名>\workbench-data`）。
- 覆盖：启动前设置环境变量 `STUDY_WORKBENCH_DATA_DIR`（绝对路径或相对当前目录的路径），主要用于测试与隔离验收。

目录布局：

```text
<数据根>/
  settings.json                      # 主题、当前模式、各模式选中的工作区
  timer.json                         # 全局科目表、计时记录、计时设置与进行中的计时会话
  timer.json.bak-<时间戳>            # 仅在 timer.json 损坏/结构非法/版本不符/丢弃非法条目时自动生成的原始备份
  workspaces/
    exam/<工作区 id>/                 # 备考模式工作区
      workspace.json                 # id / name / mode / createdAt / updatedAt
      学习档案.md
      library/
        INDEX.md                     # 索引文件（资料库后续 ticket 使用）
      artifacts/                     # 产物文件（后续 ticket 使用）
      threads/
        threads.json                 # 对话线程数据占位
    exploration/<工作区 id>/          # 探索模式工作区，布局与备考一致
      ...
```

`timer.json` 结构（`version: 1`）：

```json
{
  "version": 1,
  "subjects": [{ "id": "sub_…", "name": "高等数学", "createdAt": "ISO 时间", "updatedAt": "ISO 时间" }],
  "records": [
    {
      "id": "rec_…",
      "subjectId": "sub_…",
      "subjectName": "高等数学",
      "mode": "stopwatch | countdown | pomodoro",
      "startedAt": "ISO 时间",
      "endedAt": "ISO 时间",
      "effectiveSeconds": 1500,
      "date": "YYYY-MM-DD"
    }
  ],
  "settings": {
    "mode": "stopwatch | countdown | pomodoro",
    "countdownMinutes": 25,
    "pomodoroFocusMinutes": 25,
    "pomodoroRestMinutes": 5,
    "selectedSubjectId": "sub_… | null"
  },
  "activeSession": null
}
```

- `activeSession` 非空时为当前计时会话（模式、科目快照、`startedAt`、`accumulatedMs`、`runAnchorMs`、倒计时/番茄钟时长、阶段 `phase`/`phaseStartedAt`/`round`、最后活跃时间 `lastActiveAtMs` 等）；暂停时 `status: "paused"` 且 `runAnchorMs: null`。
- 计时记录按 `startedAt` 所在**本地日历日**归档到 `date`（`YYYY-MM-DD`），也用于学习统计按天聚合；`records` 始终按 `endedAt` 倒序保存。暂停期间不计入 `effectiveSeconds`；正计时/倒计时手动结束按实际有效秒数（向下取整）写入，倒计时自然到点写入配置时长；番茄钟每个专注阶段一条记录，休息阶段不产生记录。
- 计时页展示当前表盘、模式/状态/阶段与最近记录（最多显示最近 30 条，数据文件不截断历史）；模式切换为带 `aria-controls` 的分段药丸 tablist，支持左右方向键切换（计时进行中/暂停时禁用）；暂停时页面 meta 显示「已暂停」且当前科目不可重命名或更换；跨阶段大跳跃推进时应用内提示与响铃合并为一次（记录仍按引擎上限保留）。
- 全局科目表由计时页维护：新增、重命名、删除；重命名同步更新历史记录与会话中的 `subjectName` 快照。删除科目不会删除历史计时记录，历史统计仍按 `subjectId` 计入并在展示时标注 `（已删除）`（共享口径见 `src/shared/timer.ts` 的 `summarizeBySubject` / `resolveSubjectDisplayName`）；正在计时或暂停中的科目不可删除，有 `activeSession` 时不可修改模式/时长/科目。
- **正常关闭窗口/退出**：主进程通过固定事件通道 `timer:app-close-request` 请求渲染层把进行中的计时在退出时刻暂停并落盘；渲染层落盘成功后调用 `timer:confirm-close` 确认，主进程随即销毁窗口。若渲染层落盘失败则**不得确认关闭**，由主进程 1.5 秒超时兜底 `pauseRunningTimerForClose` 暂停存储后再销毁窗口（兜底失败仍销毁窗口，交由异常恢复兜底）。重开显示已暂停，累计时长只到退出时刻；关闭期间不会计入，到期的倒计时/番茄钟也不自动结算或补写记录。
- **异常退出**（崩溃/强杀）：运行中的会话会周期性落盘心跳 `lastActiveAtMs`；重开载入时残留 `running` 会话安全折算为 `paused`（暂停到 `lastActiveAtMs`，缺失则回退到最后一次落盘的运行锚点 `runAnchorMs`），不按重开时间补算、不自动推进阶段、不补写记录；应用仍打开时的切页/最小化继续计时与番茄钟自动轮转不受影响。
- **载入备份与规范化**：`timer.json` 不存在时使用默认空状态且不创建文件/备份；首次写入才创建。载入时先校验 `version === 1`；文件不可解析、结构非法、版本不符，或有非法科目/记录/设置/会话被丢弃/规范化时，先把原文件完整复制为同目录唯一备份 `timer.json.bak-<时间戳>`（不覆盖已有备份），再以临时文件 + 重命名原子写入规范化后的 `timer.json`；若备份失败则拒绝覆盖原文件并中止载入。
- **后端校验**：写通道不接受渲染进程绕过规则——提交记录时校验科目存在、日期等于 `startedAt` 本地日、有效秒数不超过起止时间（+1 秒容差）且倒计时/番茄钟不超过当前设置对应配置时长；活动会话按模式校验字段一致性（正计时/倒计时/番茄钟各自时长字段、`phase`、`round`、`phaseStartedAt >= startedAt`），模式时长必须处于 1–600 分钟合法区间且与当前设置对应配置一致，并校验时间戳边界（运行锚点 `runAnchorMs >= phaseStartedAt` 且不超过当前时间 +5 秒容差，`lastActiveAtMs` 位于 `[startedAt, 当前时间 + 5 秒]`，倒计时/番茄钟阶段 `accumulatedMs` 不超过阶段时长 +1 秒容差），防止超大时长或损坏时间戳绕过上限；任一非法载荷整体拒绝且不改内存/文件。载入时对历史记录豁免科目存在性与配置时长校验，保留已删除科目的历史记录与统计口径。
- 工作区由 `workspaces/<mode>/<id>/` 组织；`id` 由后端生成并校验为安全片段，工作区名称只作为显示文本保存、不参与路径拼接，因此不存在路径穿越。
- 首次启动且备考模式没有工作区时，后端自动创建并选中「默认工作区」。
- 备考 / 探索两模式的工作区、线程、资料库、产物、学习档案互相隔离；主页、待办、计时、学习统计、每日灵感、个人与主题等全局数据共享，资料库入口打开当前工作区的资料库。
- 所有 JSON 持久化写入采用临时文件 + 重命名的原子替换；损坏的 `settings.json` 会回退为默认设置并重写。

## 安全边界与架构

- **本地后端运行在 Electron 主进程**：`src/main/main.ts` 启动时打开 `openWorkbenchStore`（`src/main/backend/workbench-store.ts`）与 `openTimerStore`（`src/main/backend/timer-store.ts`，均为纯 Node、无 Electron 依赖，便于单测），并分别通过 `registerWorkbenchIpc`（`src/main/backend/ipc.ts`）与 `registerTimerIpc`（`src/main/backend/timer-ipc.ts`）注册固定 IPC 通道。主进程窗口关闭流程由 `src/main/timer-close.ts` 的关窗握手（确认或超时兜底）驱动。
- **渲染进程没有 Node 权限**：主窗口 `webPreferences` 设置 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`、`webviewTag: false`、`allowRunningInsecureContent: false`、`backgroundThrottling: false`（最小化窗口时计时器不被节流），且仅在开发模式开启 `devTools`（见 `src/main/window-options.ts`）。
- **Typed preload API**：`src/preload/preload.ts` 只在 `process.isMainFrame === true` 时通过 `contextBridge.exposeInMainWorld('workbench', api)` 暴露 `window.workbench` 一个对象；`src/preload/api.ts` 基于 `src/shared/contract.ts` 的类型映射本分支当前的 **15 个白名单 invoke 通道**与 **1 个固定事件订阅器**（共 16 个方法）：
  - 工作区/主题（7 个）：`workbench:get-snapshot`、`workbench:create-workspace`、`workbench:rename-workspace`、`workbench:delete-workspace`、`workbench:select-workspace`、`workbench:set-active-mode`、`workbench:set-theme`。
  - 计时/科目（8 个）：`timer:get-snapshot`、`timer:add-subject`、`timer:rename-subject`、`timer:delete-subject`、`timer:update-settings`、`timer:save-session`、`timer:commit-records`、`timer:confirm-close`。
  - 固定主进程 → 渲染进程事件 `timer:app-close-request`，仅用于请求关窗前暂停计时；preload 的 `onAppCloseRequest(listener)` 只监听该固定通道并返回取消订阅函数，不接受任意通道名。
  - **计数口径（重要）**：本分支尚未合并 master，以上 15 + 1 = 16 个方法仅为当前分支实际数量。主仓库已合并 ticket 06（待办，新增 5 个 invoke 通道）；合入 06 后应为 **20 个 invoke 通道 + 1 个固定事件订阅 = 21 个方法**；最终计数以合并后 `src/shared/contract.ts` 中 `IPC_CHANNELS` 的实际并集为准（与 01 合并后的第二轮统一更新测试与文档）。
  - 不暴露 `require`、`process`、`Buffer`、文件系统、任意 `ipcRenderer` 或 `ipcRenderer.on`。所有通道都没有路径参数，输入由主进程后端做运行时校验；重命名与删除必须携带模式并校验工作区属于该模式，计时相关通道同样逐项校验领域规则。
- **IPC 发送方校验与单实例**：`registerWorkbenchIpc` / `registerTimerIpc` 的每个通道（含关窗确认）都经 `createIpcSenderGuard` 检查调用帧必须是主帧且地址通过导航白名单，隔绝后续隔离 HTML 预览等子帧；主进程使用 `app.requestSingleInstanceLock()` 防止双开覆盖同一数据根。主进程向后发送关窗请求仅发往主窗口 `webContents`。
- **导航与加载限制**：主进程拒绝 `window.open`；`will-navigate` 只允许当前本地页面（生产为 `dist/renderer/index.html`，开发为 Vite 地址同源）；移除应用菜单。
- **CSP**：`index.html` 中生产 CSP 为 `default-src 'self'`、`script-src 'self'`、`connect-src 'self'`；开发模式下 Vite 插件仅在 serve 阶段放行内联脚本与本地开发地址（`http://localhost:5173`、`ws://localhost:5173`）以支持热更新，生产构建保持严格策略。

## 界面与设计令牌

- 视觉基线为 `docs/ui/home.jpg`（暗色，默认）与 `docs/ui/home-light.jpg`（亮色）：大圆角卡片、细描边、柔和阴影/玻璃质感；强调色紫 → 粉/暖橙渐变（主按钮、进度环、标题高亮）。暗/亮两套配色均经 `src/renderer/styles/tokens.css` 的 CSS 变量定义，`timer.css` 与计时组件不硬编码颜色（允许在 `tokens.css` 以加法方式增补 `--timer-*` 语义令牌，现有令牌不删不改）。
- 计时页已按该视觉语言实现：分段药丸模式切换、渐变进度环表盘（外圈点状/光晕装饰）、绿点状态胶囊、大号时间、番茄钟阶段副标题、科目药丸、渐变主按钮（开始/暂停/继续）与描边结束按钮；全局应用内提示横幅跨页面可见（`role="status"`，可 `知道了` 关闭）。`TimerProvider` / `useTimerController` 暴露状态接口供后续主页计时器卡复用，`TimerControllerValue` 既有字段保持不变。
- **旧壳层临时截图（待重拍）**：以下为当前分支旧壳层（未合并 ticket 01 视觉返工）下真实 Electron 启动计时后的临时实机截图，仅记录本轮计时页实现，**不是最终视觉验收截图**；待 ticket 01 合入后需按品牌令牌重拍暗/亮最终截图：暗色 `docs/ui/timer-page-dark.png`、亮色 `docs/ui/timer-page-light.png`。
- 左侧边栏固定结构：主页；快速工具（待办、计时、更多 → 学习统计、每日灵感、预设与技巧管理）；工作区（模式切换、新建、当前模式工作区列表、可展开的对话线程占位与新建对话入口）；底部资料库、个人与主题切换。
- 路由为 hash 路由（`#/home`、`#/todo`、`#/timer`、`#/stats`、`#/inspiration`、`#/management`、`#/library`、`#/profile`、`#/workspace`），未知地址显示「页面不存在」。

## 目录结构

```text
src/
  main/
    main.ts                  # Electron 主进程入口、窗口生命周期、关窗握手、IPC 注册
    timer-close.ts           # 正常关闭暂停计时与确认/超时兜底状态机（纯逻辑）
    window-options.ts        # 窗口安全选项与导航白名单策略（纯函数，可单测）
    backend/
      workbench-store.ts     # 工作区 JSON 文件持久化与 CRUD
      timer-store.ts         # timer.json 持久化、版本校验、备份规范化、计时/科目领域校验
      ipc.ts                 # 工作区 IPC 通道注册与发送方守卫
      timer-ipc.ts           # 计时/科目 IPC 通道注册与关窗确认
  preload/
    preload.ts               # contextBridge 入口与固定关窗事件转发
    api.ts                   # typed WorkbenchApi 工厂（本分支当前 15 个 invoke 方法 + onAppCloseRequest；合入 06 后并集见安全边界说明）
  shared/
    domain.ts                # 工作区领域类型、常量与快照辅助函数
    timer.ts                 # 计时/科目类型、格式化与统计口径、异常会话恢复辅助
    timer-engine.ts          # 纯函数计时状态机（三模式、暂停/继续、阶段轮转、上限防护）
    contract.ts              # IPC 通道、固定事件名与请求/响应类型契约
    global.d.ts              # window.workbench 类型声明
  renderer/
    main.tsx / App.tsx       # React 挂载、快照加载、主题、路由与全局 TimerProvider/提示横幅
    timer/                   # TimerContext（TimerProvider/useTimerController）、types、chime
    router.ts / useHashRoute.ts / actions.ts / error-message.ts
    components/              # Sidebar、InlineNameForm、DeleteWorkspaceDialog、Icon、PageShell、timer/*
    pages/                   # 主页、待办（占位）、计时页、统计/灵感/管理/资料库/个人（占位）、工作区、404
    styles/                  # tokens.css 设计令牌、app.css、timer.css
scripts/
  build-main.mjs             # esbuild 打包主进程与 preload
  dev.mjs                    # 开发启动（Vite + Electron）
tests/
  backend/                   # 工作区/计时存储、备份与写失败注入、IPC 契约与信任边界测试
  main/                      # 窗口安全、preload 暴露、关窗握手测试
  renderer/                  # jsdom + 真实后端的计时页/控制器/跨页集成测试
  shared/                    # 计时引擎、格式化与统计口径纯函数测试
  helpers/                   # 临时目录、假 IPC 与工作台测试 harness
docs/                        # 领域文档、ADR、agent 约定、视觉基线截图
.scratch/v1-foundation/      # v1 规格、路线图与 22 张施工 tickets
```

## 测试与验收基础

- 测试框架：Vitest（Node 环境测主进程/preload/后端；jsdom 环境测渲染层）。
- 渲染层测试不启动 Electron，而是用 `tests/helpers/workbench-harness.ts` 把真实 `openWorkbenchStore` + `openTimerStore` + 真实 IPC 注册 + 真实 `createWorkbenchApi` 串起来，经 `window.workbench` 驱动整个界面，覆盖重启后持久化。
- 本分支当前共 16 个测试文件、190 项测试（合并 ticket 06/01 后的并集数量以实际合并结果为准）。`pnpm test` 覆盖：
  - 工作区存储（默认工作区、目录布局、模式隔离、重命名/删除/选中、重启恢复、非法输入、路径安全、损坏设置回退）；
  - `timer.json` 存储（缺失/首次写入、重启恢复、损坏 JSON/未知版本/部分非法条目先备份再规范化、备份失败不覆盖原文件、unique 备份、写盘失败注入不改内存/文件且队列继续、科目增删改与删除科目统计口径、计时中拒绝修改设置、活动会话模式一致性与模式时长/设置一致性校验、未来时间戳 paused 会话拒绝、stopwatch/全模式累计时长墙钟上限（含 1e15 与超墙钟时长拒绝）、记录校验与原子拒绝、历史记录豁免、异常退出 running→paused 恢复）；
  - 计时引擎与控制器（三模式、暂停不计时、边界竞态暂停按自然完成处理、大时间跳跃补完上限与单次提示/响铃合并、周期心跳、重载不补写、关窗握手暂停落盘及落盘失败不确认交由超时兜底、提示与响铃、加速时钟测试）；
  - IPC 契约（本分支当前 15 个通道注册、preload API 16 个方法与 `IPC_CHANNELS` 对应；合入 06 后预期为 20 invoke + 1 事件 = 21 方法，以合并后并集为准）、信任边界拒绝不受信任来源、preload 固定事件订阅不暴露 Node 能力、窗口安全（`backgroundThrottling: false`）、关窗握手状态机（含兜底 `pauseStore()` 永不 resolve 时独立短超时仍销毁窗口）；
  - 计时页 UI（视觉结构/分段模式药丸/表盘/状态胶囊/科目管理/记录/设置/提示横幅）、页面路由与占位壳、跨页面计时连续性集成（切页不中断、倒计时结束在其它页面弹出提示、暂停跨页不丢且不计时）。
