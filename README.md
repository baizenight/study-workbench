# 香香软软小南梁专属可爱学习大集吧

面向个人长期学习的独立桌面学习工作台（Electron 桌面应用，Windows 优先）。当前完成 v1 的前两张 ticket：01「应用骨架与工作区」（可启动的应用外壳、固定左侧边栏、全部页面路由与占位、亮/暗设计令牌、本地 JSON 持久化后端与 typed IPC、两种模式隔离的工作区 CRUD）与 12「资料库基础与源文件操控」（当前工作区资料库页、导入/拖拽/粘贴截图、源文件预览与系统操作、`INDEX.md` 索引、消化管线接口与状态机）。

> 后续 ticket（AI 对话、预设、技巧、待办、计时、白噪音、学习统计、每日灵感、本地/模型消化与检索、绘图、Markdown 编辑、附件、探索模式、数据管理、端到端验证等）尚未实现，对应页面目前是占位。资料库的实际解析器由 ticket 13、14 通过消化管线接入；在那之前，导入的资料会以可重试的失败状态提示「尚未接入该类型的消化器」。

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
- 写入采用临时文件 + 重命名的原子替换；损坏的 `settings.json` 会回退为默认设置并重写。资料库的 `library.json` 是唯一元数据来源，`INDEX.md` 每次导入、消化完成/失败、重命名、删除或重新消化后由元数据重新生成。
- 资料库清单采用写前备份与 copy-on-write 提交：内存条目只在 `library.json` 与 `INDEX.md` 都写盘成功后替换；任一步失败会回滚清单/INDEX 或把已移动的文件恢复（见「失败一致性与损坏恢复」）。清单结构校验版本 `1`；解析失败、未知版本或含无效/重复条目时，先将原始文件备份为 `library.json.bak-<时间戳>`（唯一文件名，`wx` 独占创建），备份失败或未知版本时保留原文件不覆盖；`library.json`、`workspace.json`、`settings.json` 的 `EACCES`/`EBUSY` 等读取错误会原样报错而不是当成空库覆盖（仅 `ENOENT`/`JSON` 语法错误按缺失处理）。
- 所有资料库文件读写都经 `resolveSafePath`：除词法越界检查外，还通过 `lstat` 拒绝路径上的符号链接/Windows 重解析点（junction）并用 `realpath` 确认解析后仍位于当前资料库根目录内；源文件预览、系统打开/定位、重命名、删除、消化产物读写与 `.trash` 清理共用同一套边界校验。
- 资料库条目字段：标题、类型（PDF / TXT / Markdown / 图片 / PPTX / 音频 / 视频）、导入日期、消化状态、简短说明/关键词（消化器返回后写入）、源文件与消化产物位置链接；未完成消化时索引中标记「未生成」，不会产生失效链接。

## 资料库（ticket 12）

- 资料库归属于当前选中的工作区；未选择/创建工作区时页面引导先在侧边栏选择或新建。切换工作区或模式后只显示该工作区自己的资料，互不可见。
- 导入方式：`导入文件` 按钮（根据扩展名多选过滤）、`导入文件夹` 按钮（递归读取文件夹内的文件）、拖拽文件或文件夹到资料库区域、直接粘贴剪贴板里的截图（自动命名为 `粘贴截图-日期-时间.png`）。支持格式：PDF、TXT、MD/Markdown、图片（png/jpg/jpeg/gif/webp/bmp/svg）、PPTX、音频（mp3/wav/m4a/aac/ogg/flac）、视频（mp4/mov/webm/mkv/avi）。
- 导入上限（`src/shared/library-limits.ts`，渲染层读前预检 + 主进程二次校验）：单文件 `50 MB`、单批总计 `200 MB`、单批最多 `500` 个文件、单个文件夹最多导入 `500` 个文件、单次拖拽最多遍历 `2000` 个条目且目录深度不超过 `32`；单文件读取失败或超限只跳过该文件并继续导入其余文件，不中断整批。批量导入中不支持、超限、重复名称或读取失败的项会被跳过，提示中汇总跳过数量与原因（最多展示前 3 条详情）；源文件保持原始字节。
- 源文件按原始字节保存在 `library/sources/<资料 id>/<文件名>`，重命名只改 `library/sources/<资料 id>/` 内的文件名并保留扩展名，重名（不区分大小写）与非法文件名会被拒绝。删除需要确认，并同步删除对应源文件、消化产物与索引条目。
- 详情区可切换「消化产物」与「源文件预览」：文本/Markdown 直接显示 UTF-8 原文，图片/PDF/音频/视频使用本地 Blob 预览（不加载网络资源），PPTX 提示用系统默认应用打开；消化产物可复制 Markdown 原文（`navigator.clipboard.writeText`，失败时回退 `execCommand('copy')` 并提示复制失败）。源文件大于 `10 MB` 时不读取进渲染层做内嵌预览，提示改用「用系统默认应用打开」。
- 源文件可「用系统默认应用打开」或在资源管理器中定位；这两个操作由主进程解析出位于当前资料库内的绝对路径后调用 Electron `shell`，渲染层拿不到任意路径。
- 消化管线：`src/main/backend/digest.ts` 定义 `DigestProcessor` / `DigestResult` / `DigestProcessorRegistry`（按资料类型注册），处理器签名为 `digest(input, options?: { signal: AbortSignal; timeoutMs: number })`（第二参数可选，兼容旧处理器）。`FileLibrary` 负责状态机 `digesting`（消化中）→ `done`（已完成）或 `failed`（失败，可重新消化），并发上限默认 `2`（可配置 `1-32`）、单任务超时默认 `120000 ms`（可配置 `1-1800000 ms`）。导入后自动进入消化并持久化状态；若应用在消化中被关闭，重启后该条会恢复为可重试的失败状态。
- 取消与重新消化：删除条目、重新消化、删除工作区或 `dispose()` 会中止在途任务（`AbortController.abort`），等待任务收尾（忽略取消信号的处理器最多等待 `500 ms` 宽限）后再清理源文件/工作区；开始重新消化会先移除旧消化产物，`digesting` 状态不引用任何旧产物；若重新消化失败，条目为 `failed` 且磁盘不保留旧产物，可再次「重新消化」。当前运行时未注册实际解析器，`openWorkbenchStore` 接受 `digestProcessors`（后续 ticket 13、14 在 `main.ts` 注入）；未注册类型会失败并显示「尚未接入 <类型>（<扩展名>）类型的消化器」，点击「重新消化」可重试。界面在存在消化中条目时每 300 ms 轮询刷新状态。
- 失败一致性与损坏恢复：`library.json` + `INDEX.md` 以 copy-on-write 提交（内存最后提交，清单写成功但 `INDEX.md` 失败会回滚清单；清单写失败保持内存与磁盘原状），重命名/删除/重新消化在持久化失败时回滚文件系统操作（删除先移入 `library/.trash/`，成功后尽力清理，失败由下次启动或删除再清理）；同名校验后再次重命名会修复缺失/过期的 `INDEX.md`；消化结果写盘或持久化失败会清理已写产物并转为可重试失败状态，不会留下状态引用不到的幽灵产物或未处理 rejection；警告通过 `onWarning`（默认 `console.warn`）输出并可由 `getWarnings()` 读取。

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
- **Typed preload API**：`src/preload/preload.ts` 只在 `process.isMainFrame === true` 时通过 `contextBridge.exposeInMainWorld('workbench', api)` 暴露 `window.workbench` 一个对象；`src/preload/api.ts` 基于 `src/shared/contract.ts` 的类型映射 17 个白名单通道（工作区/模式/主题 7 个 + 资料库 10 个：读取资料库、导入、重命名、删除、重新消化、读取源文件、读取消化产物、读取索引、系统打开、资源管理器定位）。不暴露 `require`、`process`、`Buffer`、文件系统或任意 IPC。所有通道都没有任意路径参数：导入时由渲染层读取用户选择的 `File` 字节并随请求传给主进程，主进程按白名单扩展名校验文件名后写入当前工作区的资料库目录；条目 id 必须匹配安全格式，所有拼接后的路径先经 `resolveLibraryPath` 做词法限制，再经 `lstat`（拒绝路径上任意符号链接/重解析点）与 `realpath` 包含校验确认仍在当前 `library/` 根目录内；读取、写入、重命名、删除、`.trash` 与消化产物读写全部走同一个 `resolveSafePath`，越界或链接越界一律拒绝；重命名与删除必须携带模式并校验工作区属于该模式，资料不存在时拒绝。读取源文件/消化产物/索引也只按当前工作区的 `(mode, workspaceId, entryId)` 定位。
- **IPC 发送方校验与单实例**：`registerWorkbenchIpc` 的每个通道都经 `createIpcSenderGuard` 检查调用帧必须是主帧且地址通过导航白名单，隔绝后续隔离 HTML 预览等子帧；主进程使用 `app.requestSingleInstanceLock()` 防止双开覆盖同一数据根。
- **导航与加载限制**：主进程拒绝 `window.open`；`will-navigate` 只允许当前本地页面（生产为 `dist/renderer/index.html`，开发为 Vite 地址同源）；移除应用菜单。
- **CSP**：`index.html` 中生产 CSP 为 `default-src 'self'`、`script-src 'self'`、`style-src 'self' 'unsafe-inline'`、`img-src 'self' data: blob:`、`media-src 'self' blob:`、`frame-src 'self' blob:`、`font-src 'self' data:`、`connect-src 'self'`（`blob:` 仅用于本地源文件的图片/音视频/PDF 预览）；开发模式下 Vite 插件仅在 serve 阶段放行内联脚本与本地开发地址（`http://localhost:5173`、`ws://localhost:5173`）以支持热更新，生产构建保持严格策略。

## 界面与设计令牌

- 简约风基线，默认暗色，可在左侧边栏底部切换浅色；主题写入 `settings.json` 并在下次启动恢复。
- 颜色、圆角、间距、字号、阴影等全部定义在 `src/renderer/styles/tokens.css` 的 CSS 变量中（`:root` / `[data-theme='dark']` 与 `[data-theme='light']` 两套），`src/renderer/styles/app.css` 的间距与圆角只消费 `--space-*` / `--radius-*` 令牌、不硬编码颜色与间距数值；后续视觉调整只需替换令牌。主窗口首帧底色也跟随 `settings.json` 中的主题（`WINDOW_BACKGROUND_BY_THEME` 与 `tokens.css` 的 `--color-bg` 保持一致）。
- 左侧边栏固定结构：主页；快速工具（待办、计时、更多 → 学习统计、每日灵感、预设与技巧管理）；工作区（模式切换、新建、当前模式工作区列表、可展开的对话线程占位与新建对话入口）；底部资料库、个人与主题切换。
- 路由为 hash 路由（`#/home`、`#/todo`、`#/timer`、`#/stats`、`#/inspiration`、`#/management`、`#/library`、`#/profile`、`#/workspace`），未知地址显示「页面不存在」。

## 目录结构

```text
src/
  main/
    main.ts                  # Electron 主进程入口、窗口生命周期、IPC 注册
    window-options.ts        # 窗口安全选项与导航白名单策略（纯函数，可单测）
    backend/
      workbench-store.ts     # JSON 文件持久化、工作区目录布局与 CRUD、资料库请求范围校验
      library-store.ts       # 资料库布局、导入/重命名/删除/读取与消化状态机（FileLibrary）
      digest.ts              # 消化管线接口（DigestProcessor 支持 AbortSignal/超时、并发配置）
      fs-utils.ts            # 原子写文件、严格 JSON 读取（区分缺失/损坏/IO 错误）
      ipc.ts                 # IPC 通道注册与系统 shell 适配
  preload/
    preload.ts               # contextBridge 入口
    api.ts                   # typed WorkbenchApi 工厂
  shared/
    domain.ts                # 领域类型、常量与快照辅助函数
    library.ts               # 资料类型/扩展名、条目与消化状态类型、INDEX.md 生成与搜索筛选
    library-limits.ts        # 导入大小/数量/目录深度与预览大小上限、跳过原因与摘要格式化
    contract.ts              # IPC 通道与请求/响应类型契约
    global.d.ts              # window.workbench 类型声明
  renderer/
    main.tsx / App.tsx       # React 挂载、快照加载、主题与路由
    router.ts / useHashRoute.ts / actions.ts / error-message.ts
    file-bytes.ts / dropped-files.ts / clipboard.ts  # 导入文件读取、拖拽遍历与剪贴板复制
    components/              # Sidebar、InlineNameForm、DeleteWorkspaceDialog、DeleteLibraryEntryDialog、LibraryIndexDialog、LibraryDigestView、LibrarySourcePreview、Icon、PageShell、ComingSoonPanel
    pages/                   # 资料库页（LibraryPage）与其它页面占位（主页、待办、计时、统计、灵感、管理、个人、工作区、404）
    styles/                  # tokens.css 设计令牌与 app.css
scripts/
  build-main.mjs             # esbuild 打包主进程与 preload
  dev.mjs                    # 开发启动（Vite + Electron）
tests/
  backend/                   # 持久化与 IPC 契约测试
  main/                      # 窗口安全与 preload 暴露测试
  renderer/                  # jsdom + 真实后端的渲染层集成测试
  helpers/                   # 临时目录、假 IPC 与工作台测试 harness
docs/                        # 领域文档、ADR、agent 约定
.scratch/v1-foundation/      # v1 规格、路线图与 22 张施工 tickets
```

## 测试与验收基础

- 测试框架：Vitest（Node 环境测主进程/preload/后端；jsdom 环境测渲染层）。
- 渲染层测试不启动 Electron，而是用 `tests/helpers/workbench-harness.ts` 把真实 `openWorkbenchStore` + 真实 IPC 注册 + 真实 `createWorkbenchApi` 串起来，经 `window.workbench` 驱动整个界面，覆盖重启后持久化。
- 当前 `pnpm test` 覆盖：工作区存储（默认工作区、目录布局、模式隔离、重命名/删除/选中、重启恢复、非法输入、路径安全、损坏设置回退、`settings.json`/`workspace.json` 读取 IO 错误不被覆盖）、资料库存储（全部支持类型的导入与原始字节保留、索引字段与相对链接、消化管线的完成/失败/重试/重启恢复、重命名与重名校验、删除清理、工作区与模式隔离、越界路径拒绝）、返工专项（写盘失败注入与 copy-on-write 回滚、删除/重命名/重新消化失败恢复与重试收敛、损坏清单/未知版本/无效条目备份与警告、备份失败保留原文件、EACCES/EBUSY 读写错误、Windows junction/符号链接越界拒绝、消化并发上限/取消/超时/dispose 等待/旧产物清理、读取超限与单文件失败跳过）、IPC 契约（17 个通道）、preload 暴露面、窗口安全选项、启动直达主页与全部侧边栏入口、工作区新建/重命名/删除确认/模式隔离/主题切换/线程占位、资料库页面集成（多选/拖拽/文件夹/粘贴截图导入、导入上限与跳过原因、源文件预览与超大预览保护、系统打开/定位、重命名/删除/重新消化、搜索与类型筛选、索引弹窗类名与样式作用域、工作区与模式隔离、无工作区引导）。
