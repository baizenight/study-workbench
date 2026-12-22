# 香香软软小南梁专属可爱学习大集吧

面向个人长期学习的独立桌面学习工作台（Electron 桌面应用，Windows 优先）。当前完成 v1 的 01「应用骨架与工作区」、06「待办」与 12「资料库基础与源文件操控」：可启动的应用外壳、固定左侧边栏、全部页面路由与占位、亮/暗设计令牌、本地 JSON 持久化后端与 typed IPC、两种模式隔离的工作区 CRUD；全局共享的每日待办清单（手动增删改、勾选/取消、按天查看、跨日顺延，主页待办卡片与待办页共用同一份数据）；以及当前工作区资料库页、导入/拖拽/粘贴截图、源文件预览与系统操作、`INDEX.md` 索引、消化管线接口与状态机。

> 后续 ticket（AI 对话、预设、技巧、计时、白噪音、学习统计、每日灵感、本地/模型消化与检索、绘图、Markdown 编辑、附件、探索模式、数据管理、端到端验证等）尚未实现，对应页面与主页其余卡片目前仍是占位。资料库的实际解析器由 ticket 13、14 通过消化管线接入；在那之前，导入的资料会以可重试的失败状态提示「尚未接入该类型的消化器」。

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
| `pnpm test` | 运行全部 Vitest 测试（主进程后端、待办领域规则、IPC 契约、preload、窗口安全、渲染层集成） |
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
  todos.json                         # 全局待办：{ version: 1, items: TodoItem[] }，跨工作区/跨模式共享
  workspaces/
    exam/<工作区 id>/                 # 备考模式工作区
      workspace.json                 # id / name / mode / createdAt / updatedAt
      学习档案.md
      library/
        library.json                 # 资料条目元数据（标题、类型、大小、导入时间、消化状态/说明/关键词）
        INDEX.md                     # 自动生成并维护的索引文件
        sources/<资料 id>/<文件名>    # 源文件，按原样保留
        digested/<资料 id>.md         # 该资料的消化产物（消化完成后生成）
      artifacts/                     # 产物文件（后续 ticket 使用）
      threads/
        threads.json                 # 对话线程数据占位
    exploration/<工作区 id>/          # 探索模式工作区，布局与备考一致
      ...
```

- 工作区由 `workspaces/<mode>/<id>/` 组织；`id` 由后端生成并校验为安全片段，工作区名称只作为显示文本保存、不参与路径拼接，因此不存在路径穿越。
- 首次启动且备考模式没有工作区时，后端自动创建并选中「默认工作区」。
- 备考 / 探索两模式的工作区、线程、资料库、产物、学习档案互相隔离；主页、待办、计时、学习统计、每日灵感、个人与主题等全局数据共享，资料库入口打开当前工作区的资料库。
- `settings.json`、工作区元数据与 `todos.json` 写入采用临时文件 + 重命名的原子替换；损坏的 `settings.json` 会回退为默认设置并重写。资料库的 `library.json` 是唯一事实来源与提交点，`INDEX.md` 是派生文件：写入失败只记录警告、不回滚清单，启动或读取索引时按清单比对并重建/补齐。
- 资料库以 `library.json` 为提交点做启动对账与 GC：删除先写清单去掉条目（提交点）再尽力清理源文件/消化产物；导入先写源文件再原子写清单加入条目（提交前崩溃留下的孤儿目录由启动 GC 清理）；重命名以清单 `title`/`fileName` 为提交点，源文件物理名在启动时按清单对账收敛（含 Windows 大小写-only 重命名）；重新消化先写清单为 `digesting`，旧产物在开始后清理/由覆盖或启动 GC 收尾，提交 `done` 后才可读。启动顺序为安全目录 → 读/校验清单（保留损坏备份与未知版本拒绝逻辑）→ `digesting` 恢复为 `failed` 并清理残留产物 → 源文件对账 → 清理无引用孤儿、遗留临时文件与历史 `.trash`（仅迁移清理，之后不再写入 `.trash`）→ 必要时重建 `INDEX.md`；单条目清理/对账失败只记录警告并继续处理其他条目。清单结构校验版本 `1`；解析失败、未知版本或含无效/重复条目时，先将原始文件备份为 `library.json.bak-<时间戳>-<序号>`（唯一文件名，`wx` 独占创建，序号从 `-1` 起），备份失败或未知版本时保留原文件不覆盖；`library.json`、`workspace.json`、`settings.json` 的 `EACCES`/`EBUSY` 等读取错误会原样报错而不是当成空库覆盖（仅 `ENOENT`/`JSON` 语法错误按缺失处理）。
- 所有资料库文件读写都经 `safe-fs.ts` 的 `resolveSafePath`：除词法越界检查外，还通过 `lstat` 拒绝路径上的符号链接/Windows 重解析点（junction）并用 `realpath` 确认解析后仍位于当前资料库根目录内；源文件预览、系统打开/定位、重命名、删除、消化产物读写、孤儿清理都走同一套边界校验。校验在每次文件操作前执行，不构成内核级的事务隔离（本机恶意并发替换仍属于操作系统层 TOCTOU 风险）。
- 资料库条目字段：标题、类型（PDF / TXT / Markdown / 图片 / PPTX / 音频 / 视频）、导入日期、消化状态、简短说明/关键词（消化器返回后写入）、源文件与消化产物位置链接；未完成消化时索引中标记「未生成」，不会产生失效链接。

- `todos.json` 若损坏、版本不符或包含非法条目，会先把原始内容另存为同目录唯一的 `todos.json.bak-<时间>` 备份，再写回规范化数据；备份失败时不会覆盖原文件。
- 待办按创建日 `createdOn` 与完成日 `completedOn` 记录（均为本地日历 `YYYY-MM-DD`），是否完成、是否顺延由展示层按所查看日期计算；渲染层在本地午夜自动刷新“今天”，不发送任何通知或提醒。

## 资料库（ticket 12）

- 资料库归属于当前选中的工作区；未选择/创建工作区时页面引导先在侧边栏选择或新建。切换工作区或模式后只显示该工作区自己的资料，互不可见。
- 导入方式：`导入文件` 按钮（根据扩展名多选过滤）、`导入文件夹` 按钮（递归读取文件夹内的文件）、拖拽文件或文件夹到资料库区域、直接粘贴剪贴板里的截图（自动命名为 `粘贴截图-日期-时间.png`）。支持格式：PDF、TXT、MD/Markdown、图片（png/jpg/jpeg/gif/webp/bmp/svg）、PPTX、音频（mp3/wav/m4a/aac/ogg/flac）、视频（mp4/mov/webm/mkv/avi）。
- 导入上限（`src/shared/library-limits.ts`，渲染层读前预检 + 主进程权威校验）：单文件 `50 MB`、单批总计 `200 MB`、单批最多 `500` 个文件、单个文件夹最多导入 `500` 个文件、单次拖拽最多遍历 `2000` 个条目且目录深度不超过 `32`；单文件读取失败或超限只跳过该文件并继续导入其余文件，不中断整批。主进程 `importFiles` 复用同一组限额常量：超出单批数量 / 单文件大小 / 单批累计大小的项逐项进入 `skipped`（`LIBRARY_IMPORT_SKIP_REASONS` 给出原因），只写入通过校验的文件并把实际写入字节计入批量上限。批量导入中不支持、超限或读取失败的项会被跳过（同名导入不跳过，而是自动追加「 (2)」等序号），提示中汇总跳过数量与原因（最多展示前 3 条详情）；源文件保持原始字节。
- 后端读取上限：`readSource` 单份源文件不超过 `50 MB`、`readDigest` 消化产物不超过 `20 MB`、`readIndex` 索引不超过 `5 MB`（超限返回带「读取上限」的明确错误，不再无上限返回完整字节）；预览层另对大于 `10 MB` 的源文件直接提示用系统默认应用打开，不整包载入渲染层。
- 源文件按原始字节保存在 `library/sources/<资料 id>/<文件名>`，重命名只改 `library/sources/<资料 id>/` 内的文件名并保留扩展名，重名（不区分大小写）与非法文件名会被拒绝。删除需要确认，并同步删除对应源文件、消化产物与索引条目。
- 详情区可切换「消化产物」与「源文件预览」：文本/Markdown 直接显示 UTF-8 原文，图片/PDF/音频/视频使用本地 Blob 预览（不加载网络资源），PPTX 提示用系统默认应用打开；消化产物可复制 Markdown 原文（`navigator.clipboard.writeText`，失败时回退 `execCommand('copy')` 并提示复制失败）。源文件大于 `10 MB` 时不读取进渲染层做内嵌预览，提示改用「用系统默认应用打开」。
- 源文件可「用系统默认应用打开」或在资源管理器中定位；这两个操作由主进程解析出位于当前资料库内的绝对路径后调用 Electron `shell`，渲染层拿不到任意路径。
- 消化管线：`src/main/backend/digest.ts` 定义 `DigestProcessor` / `DigestResult` / `DigestProcessorRegistry`（按资料类型注册），处理器签名为 `digest(input, options?: { signal: AbortSignal; timeoutMs: number })`（第二参数可选，兼容旧处理器）；调度由 `src/main/backend/digest-scheduler.ts` 的 `DigestScheduler` 负责：并发上限默认 `2`（可配置 `1-32`）、单任务超时默认 `120000 ms`（可配置 `1-1800000 ms`）。`FileLibrary` 状态机为 `digesting`（消化中）→ `done`（已完成）或 `failed`（失败，可重新消化）；导入后自动进入消化并持久化状态；若应用在消化中被关闭，重启后该条会恢复为可重试的失败状态并清理残留产物。
- 取消与重新消化：删除条目、删除工作区或 `dispose()` 会中止在途任务（`AbortController.abort`），并等待任务收尾（忽略取消/超时信号的处理器最多等待 `500 ms` 宽限）后才释放并发槽位与清理源文件/工作区，避免实际并发超过上限或占用文件句柄；资料消化中会拒绝重命名，避免与在途处理器使用的旧路径冲突。开始重新消化前会取消残留任务并先持久化 `digesting`，随后清理旧消化产物；`digesting`/`failed` 状态不引用任何旧产物，若重新消化失败，条目为 `failed` 且不保留旧产物，可再次「重新消化」。当前运行时未注册实际解析器，`openWorkbenchStore` 接受 `digestProcessors`（后续 ticket 13、14 在 `main.ts` 注入）；未注册类型会失败并显示「尚未接入 <类型>（<扩展名>）类型的消化器」，点击「重新消化」可重试。界面在存在消化中条目时轮询刷新状态（从 300 ms 逐步退避至 2000 ms；刷新失败显示可重试提示并保留上次快照）。
- 退出与崩溃一致性：`src/main/shutdown.ts` 提供可复用的 `ShutdownCoordinator`（单次执行、防重入、每任务独立超时与错误隔离），主进程 `before-quit` 是唯一退出入口（接线由可单测的 `createQuitCoordinator` 负责），先阻止默认退出并等待 `workbenchStore.dispose()`（带 5 秒超时）再调用 `app.quit()`；后续票可注册关闭前任务（如计时器落盘）。`library.json` 是唯一提交点，`INDEX.md` 是派生文件：索引写失败只发出警告不回滚 manifest，启动或读取索引时重建补齐；启动对账/GC 清理孤儿源文件目录、孤儿消化产物、遗留临时文件与历史 `.trash`；单条目清理失败只警告并继续其他条目，下次启动可收敛。消化结果写盘或清单提交失败会清理已写产物并转为可重试失败状态，不会留下状态引用不到的幽灵产物或未处理 rejection；警告通过 `onWarning`（默认 `console.warn`）输出，并可由 `FileLibrary.getWarnings()` 读取。

### 已知限制（Electron 44.10.2 实机冒烟记录）

实机验证方式：`pnpm build` 后用真实 `node_modules/electron/dist/electron.exe` 以隔离的临时 `STUDY_WORKBENCH_DATA_DIR` 与 `--user-data-dir` 启动生产构建（`dist/renderer/index.html`），通过真实 preload IPC 导入/读取文件并检查 DOM 与截图。验证通过项：TXT/MD 原文预览、PNG 图片 Blob 预览（`naturalWidth > 0`）、PDF 内嵌 `<iframe>` 由 Electron 内置 PDF 查看器成功渲染文字（无需额外开启插件）、WAV 音频可加载（`readyState=4`、时长 0.8s、无 error）、WebM（VP8，由 MediaRecorder 生成）视频可加载（`readyState=4`、`videoWidth=160`、无 error）、PPTX 显示外部打开提示、索引弹窗 `.modal-index-markdown` 样式生效（最大高度约 470px、滚动、`pre-wrap` 换行与内边距）、消化产物 Markdown 原文显示与复制按钮（剪贴板内容与原文一致）。

- PPTX 不支持内嵌渲染，只显示提示并引导用系统默认应用打开。
- AVI / MOV 在 Electron 44 Chromium 中 `video.canPlayType(...)` 返回空字符串，内嵌预览不可用；请用系统默认应用打开。
- MKV / FLAC / OGG / MP4 等格式的可播放性取决于 Electron 内置 Chromium 的编解码支持（`canPlayType` 探测为 `maybe`/`probably`）；本次冒烟实际播放验证覆盖 WAV 与 WebM(VP8)，其余格式未逐一用实际文件验证，无法解码时界面会给出带「重试」的预览错误提示，可改用系统默认应用打开。
- 大于 `10 MB` 的源文件不做内嵌预览（避免整份字节回传渲染层与 Blob 占用），提示用系统默认应用打开；PDF 依赖 Electron 内置 PDF 查看器版本行为。
- 消化产物目前只显示 Markdown 原文与复制，不渲染 Markdown（属于后续 ticket 13 范围）。

## 安全边界与架构

- **本地后端运行在 Electron 主进程**：`src/main/main.ts` 启动时打开 `openWorkbenchStore`（`src/main/backend/workbench-store.ts`，纯 Node，无 Electron 依赖，便于单测），并通过 `registerWorkbenchIpc`（`src/main/backend/ipc.ts`）注册固定 IPC 通道。
- **渲染进程没有 Node 权限**：主窗口 `webPreferences` 设置 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`、`webviewTag: false`、`allowRunningInsecureContent: false`，且仅在开发模式开启 `devTools`（见 `src/main/window-options.ts`）。
- **Typed preload API**：`src/preload/preload.ts` 只在 `process.isMainFrame === true` 时通过 `contextBridge.exposeInMainWorld('workbench', api)` 暴露 `window.workbench` 一个对象；`src/preload/api.ts` 基于 `src/shared/contract.ts` 的类型映射 22 个白名单通道（工作区/模式/主题 7 个 + 待办 5 个：`getTodos` / `createTodo` / `updateTodo` / `setTodoCompleted` / `deleteTodo` + 资料库 10 个：读取资料库、导入、重命名、删除、重新消化、读取源文件、读取消化产物、读取索引、系统打开、资源管理器定位）。不暴露 `require`、`process`、`Buffer`、文件系统或任意 IPC。所有通道都没有任意路径参数：导入时由渲染层读取用户选择的 `File` 字节并随请求传给主进程，主进程按白名单扩展名校验文件名后写入当前工作区的资料库目录；条目 id 必须匹配安全格式，所有拼接后的路径先经 `resolveLibraryPath` 做词法限制，再经 `lstat`（拒绝路径上任意符号链接/重解析点）与 `realpath` 包含校验确认仍在当前 `library/` 根目录内；读取、写入、重命名、删除与消化产物读写全部走同一个 `resolveSafePath`，越界或链接越界一律拒绝。校验在每次操作前执行，不是内核级文件锁，不承诺消除本机恶意并发替换的 TOCTOU 风险；重命名与删除必须携带模式并校验工作区属于该模式，资料不存在时拒绝；待办输入同样由主进程校验，待办写入采用临时文件 + 重命名的原子替换。读取源文件/消化产物/索引也只按当前工作区的 `(mode, workspaceId, entryId)` 定位，并受后端大小上限约束。
- **IPC 发送方校验与单实例**：`registerWorkbenchIpc` 的每个通道都经 `createIpcSenderGuard` 检查调用帧必须是主帧且地址通过导航白名单，隔绝后续隔离 HTML 预览等子帧；主进程使用 `app.requestSingleInstanceLock()` 防止双开覆盖同一数据根。
- **导航与加载限制**：主进程拒绝 `window.open`；`will-navigate` 只允许当前本地页面（生产为 `dist/renderer/index.html`，开发为 Vite 地址同源）；移除应用菜单。
- **CSP**：`index.html` 中生产 CSP 为 `default-src 'self'`、`script-src 'self'`、`style-src 'self' 'unsafe-inline'`、`img-src 'self' data: blob:`、`media-src 'self' blob:`、`frame-src 'self' blob:`、`font-src 'self' data:`、`connect-src 'self'`（`blob:` 仅用于本地源文件的图片/音视频/PDF 预览）；开发模式下 Vite 插件仅在 serve 阶段放行内联脚本与本地开发地址（`http://localhost:5173`、`ws://localhost:5173`）以支持热更新，生产构建保持严格策略。

## 待办规则与可复用接口

### 规则

- 手动新增、编辑、删除、勾选完成与取消勾选；数据保存在 `<数据根>/todos.json`，重启后保留。
- 按天查看，默认展示今天，可切换到其他日期；每条待办按创建日 `createdOn` 归属。
- 未完成项自动顺延到次日及更晚的每一天，在后续日期的列表中可见并保留「顺延」标识（注明来源日期）；在某个查看日勾选完成时，完成日记录为该查看日，完成当天仍显示为已完成且「顺延」标识消失，更晚的日期不再出现；取消勾选后恢复为未完成并按规则重新顺延。回看早于完成日的日期时，该待办显示为未勾选但禁用的只读记录并标注「已于 M月D日 完成」。完成日不能早于创建日，也不能把已完成待办回填到更早的完成日。
- 全局共享：不按工作区或模式隔离，切换工作区、模式后数据一致。
- 不发送任何通知、弹窗或提醒；主进程不运行后台轮询或定时任务，顺延完全由展示层按所查看日期计算，跨过本地午夜时自动刷新今天日期（手动选择的查看日期保持不变，回到今天可跳转到新的今天）。
- 写盘失败时待办的新增、修改、完成、删除均不会改动内存状态，磁盘与内存保持一致。

### 数据与组件接口（供后续票复用）

- 纯领域 `src/shared/todo.ts`：`TodoItem`、`TodoSnapshot`、`TodoDayEntry`（含 `completedOnDay`、`completedLater`、`rolledOver`）、`TodoDaySummary` 类型，以及 `todosForDate(todos, date)`、`summarizeTodoDay(todos, date)`、`normalizeTodoTitle`、`isDateKey`、`addDays`、`todayKey`、`formatDateLabel`、`formatShortDate`。不依赖 Node 或 DOM，主进程与渲染层共用同一套顺延口径。
- 渲染层状态 `src/renderer/todo/TodoProvider.tsx`：`TodoProvider` 与 `useTodos()`，提供 `todos`、`today`、`loading`、`error`、`reload`、`createTodo`、`updateTodo`、`setTodoCompleted`、`deleteTodo`；`today` 跨本地午夜自动更新；勾选/取消操作会带上当前查看日期，作为完成日记录。
- 组件 `src/renderer/components/todo/TodoList.tsx`（`page` / `card` 两种变体，支持勾选、编辑、删除、顺延徽标与早于完成日的只读完成标注）与 `TodoCard.tsx`（主页卡片，快速添加、勾选、打开待办页）；`src/renderer/pages/TodoPage.tsx` 与主页共用同一份 `useTodos()` 数据。

## 界面与设计令牌

- 简约风基线，默认暗色，可在左侧边栏底部切换浅色；主题写入 `settings.json` 并在下次启动恢复。
- 颜色、圆角、间距、字号、阴影等全部定义在 `src/renderer/styles/tokens.css` 的 CSS 变量中（`:root` / `[data-theme='dark']` 与 `[data-theme='light']` 两套），`src/renderer/styles/app.css` 的间距与圆角只消费 `--space-*` / `--radius-*` 令牌、不硬编码颜色与间距数值；后续视觉调整只需替换令牌。主窗口首帧底色也跟随 `settings.json` 中的主题（`WINDOW_BACKGROUND_BY_THEME` 与 `tokens.css` 的 `--color-bg` 保持一致）。
- 左侧边栏固定结构：主页；快速工具（待办、计时、更多 → 学习统计、每日灵感、预设与技巧管理）；工作区（模式切换、新建、当前模式工作区列表、可展开的对话线程占位与新建对话入口）；底部资料库、个人与主题切换。
- 路由为 hash 路由（`#/home`、`#/todo`、`#/timer`、`#/stats`、`#/inspiration`、`#/management`、`#/library`、`#/profile`、`#/workspace`），未知地址显示「页面不存在」。

## 目录结构

```text
src/
  main/
    main.ts                  # Electron 主进程入口、窗口生命周期、IPC 注册、唯一退出入口
    shutdown.ts              # 可复用退出协调器（单次执行、防重入、独立超时与错误隔离）
    quit-coordinator.ts      # 可单测的 before-quit 接线（防重入、清理失败仍保底退出）
    window-options.ts        # 窗口安全选项与导航白名单策略（纯函数，可单测）
    backend/
      workbench-store.ts     # JSON 文件持久化、工作区目录布局与 CRUD、资料库请求范围校验
      library-store.ts       # 资料库 facade：清单提交点、导入/重命名/删除/读取、启动对账与 GC
      library-manifest.ts    # 资料库清单解析、校验、版本与损坏备份（纯逻辑）
      library-index.ts       # INDEX.md 渲染（纯函数）
      safe-fs.ts             # 资料库安全路径解析（lstat/realpath）、原子写、备份与串行队列
      digest-scheduler.ts    # 消化并发队列、超时/AbortSignal、取消等待与槽位释放
      digest.ts              # 消化管线接口（DigestProcessor 支持 AbortSignal/超时、并发配置）
      fs-utils.ts            # 原子写文件、严格 JSON 读取（区分缺失/损坏/IO 错误）
      ipc.ts                 # IPC 通道注册与系统 shell 适配
  preload/
    preload.ts               # contextBridge 入口
    api.ts                   # typed WorkbenchApi 工厂
  shared/
    domain.ts                # 领域类型、常量与快照辅助函数
    library.ts               # 资料类型/扩展名、条目与消化状态类型、搜索与类型筛选
    library-limits.ts        # 导入大小/数量/目录深度与预览大小上限、跳过原因与摘要格式化
    todo.ts                  # 待办领域类型与按日顺延纯函数
    contract.ts              # IPC 通道与请求/响应类型契约
    global.d.ts              # window.workbench 类型声明
  renderer/
    main.tsx / App.tsx       # React 挂载、快照加载、主题与路由
    router.ts / useHashRoute.ts / actions.ts / error-message.ts
    todo/
      TodoProvider.tsx       # 待办状态 Provider 与 useTodos()
    file-bytes.ts / dropped-files.ts / clipboard.ts  # 导入文件读取、拖拽遍历与剪贴板复制
    components/              # Sidebar、InlineNameForm、DeleteWorkspaceDialog、Icon、PageShell、ComingSoonPanel
      todo/
        TodoList.tsx         # 待办列表（page / card 变体）
        TodoCard.tsx         # 主页待办卡片
      DeleteLibraryEntryDialog.tsx / LibraryIndexDialog.tsx / LibraryDigestView.tsx / LibrarySourcePreview.tsx
    pages/                   # TodoPage.tsx（待办页）、HomePage.tsx（主页含待办卡片）、LibraryPage.tsx（资料库页）与其余页面占位
    styles/                  # tokens.css 设计令牌、app.css 与 todo.css（待办页与主页卡片样式）
scripts/
  build-main.mjs             # esbuild 打包主进程与 preload
  dev.mjs                    # 开发启动（Vite + Electron）
tests/
  backend/                   # 持久化与 IPC 契约测试（含 todo-store.test.ts）
  shared/                    # 待办领域规则单测（todo.test.ts，跨日顺延）
  main/                      # 窗口安全与 preload 暴露测试
  renderer/                  # jsdom + 真实后端的渲染层集成测试（含 todo.test.tsx）
  helpers/                   # 临时目录、假 IPC 与工作台测试 harness
docs/                        # 领域文档、ADR、agent 约定
.scratch/v1-foundation/      # v1 规格、路线图与 22 张施工 tickets
```

## 测试与验收基础

- 测试框架：Vitest（Node 环境测主进程/preload/后端与共享领域规则；jsdom 环境测渲染层）。
- 渲染层测试不启动 Electron，而是用 `tests/helpers/workbench-harness.ts` 把真实 `openWorkbenchStore` + 真实 IPC 注册 + 真实 `createWorkbenchApi` 串起来，经 `window.workbench` 驱动整个界面，覆盖重启后持久化。
- 当前 `pnpm test`（22 个测试文件、219 条用例）覆盖：工作区存储（默认工作区、目录布局、模式隔离、重命名/删除/选中、重启恢复、非法输入、路径安全、损坏设置回退、`settings.json`/`workspace.json` 读取 IO 错误不被覆盖）、待办存储持久化与输入校验、待办领域单测（跨日顺延、连续多天未完成、完成当天顺延标识消失、早于完成日的只读历史视角等）、待办写盘失败一致性与损坏文件备份/备份失败保护、跨午夜自动刷新与历史完成态界面、待办页与主页待办卡片集成（增删改、勾选/取消、按天查看、重启恢复、跨工作区/跨模式数据一致、无通知弹窗）、资料库存储（全部支持类型的导入与原始字节保留、索引字段与相对链接、消化管线的完成/失败/重试/重启恢复、重命名与重名校验、删除清理、工作区与模式隔离、越界路径拒绝）、结构与一致性专项（manifest 提交点与派生 `INDEX.md`、提交前/后中断的崩溃重启收敛、启动对账与 GC/历史 `.trash` 清理、单条目清理失败隔离与下次启动收敛、损坏清单/未知版本/无效条目备份与 `-1` 起后缀、备份失败保留原文件、EACCES/EBUSY 读写错误、Windows junction/符号链接越界拒绝、主进程导入数量/单文件/整批上限与读取上限、消化并发上限/忽略取消信号的超时槽位等待/取消/dispose 等待/旧产物清理）、退出协调器（单次执行、防重入、单任务超时与错误隔离、保底退出、before-quit 单入口接管）、IPC 契约（22 个通道）、preload 暴露面、窗口安全选项、启动直达主页与全部侧边栏入口、工作区新建/重命名/删除确认/模式隔离/主题切换/线程占位、资料库页面集成（多选/拖拽/文件夹/粘贴截图导入、导入限制与跳过原因、导入中拖入/粘贴提示、轮询退避与刷新失败提示、源文件预览与超大预览保护、系统打开/定位、重命名/删除/重新消化、搜索与类型筛选、索引弹窗类名与样式作用域、工作区与模式隔离、无工作区引导、拖拽回退边界与跳过记录保留、加载失败后导入恢复显示、重新消化防重复点击、弹窗焦点约束/背景隔离/互斥与焦点恢复、剪贴板回退清理与选区恢复、提示与错误互斥清理）。
