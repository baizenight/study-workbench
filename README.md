# 香香软软小南梁专属可爱学习大集吧

面向个人长期学习的独立桌面学习工作台（Electron 桌面应用，Windows 优先）。当前完成 v1 的第 01 张 ticket「应用骨架与工作区」与第 06 张 ticket「待办」：可启动的应用外壳、固定左侧边栏、全部页面路由与占位、亮/暗设计令牌、本地 JSON 持久化后端与 typed IPC、两种模式隔离的工作区 CRUD；以及全局共享的每日待办清单（手动增删改、勾选/取消、按天查看、跨日顺延），主页待办卡片与待办页共用同一份数据。

> 后续 ticket（AI 对话、预设、技巧、计时、白噪音、学习统计、每日灵感、资料库、消化与检索、绘图、Markdown 编辑、附件、探索模式、数据管理、端到端验证等）尚未实现，对应页面与主页其余卡片目前仍是占位。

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
        INDEX.md                     # 索引文件（资料库后续 ticket 使用）
      artifacts/                     # 产物文件（后续 ticket 使用）
      threads/
        threads.json                 # 对话线程数据占位
    exploration/<工作区 id>/          # 探索模式工作区，布局与备考一致
      ...
```

- 工作区由 `workspaces/<mode>/<id>/` 组织；`id` 由后端生成并校验为安全片段，工作区名称只作为显示文本保存、不参与路径拼接，因此不存在路径穿越。
- 首次启动且备考模式没有工作区时，后端自动创建并选中「默认工作区」。
- 备考 / 探索两模式的工作区、线程、资料库、产物、学习档案互相隔离；主页、待办、计时、学习统计、每日灵感、个人与主题等全局数据共享，资料库入口打开当前工作区的资料库。
- 写入采用临时文件 + 重命名的原子替换（`settings.json`、工作区元数据与 `todos.json`）；损坏的 `settings.json` 会回退为默认设置并重写。`todos.json` 若损坏、版本不符或包含非法条目，会先把原始内容另存为同目录唯一的 `todos.json.bak-<时间>` 备份，再写回规范化数据；备份失败时不会覆盖原文件。
- 待办按创建日 `createdOn` 与完成日 `completedOn` 记录（均为本地日历 `YYYY-MM-DD`），是否完成、是否顺延由展示层按所查看日期计算；渲染层在本地午夜自动刷新“今天”，不发送任何通知或提醒。

## 安全边界与架构

- **本地后端运行在 Electron 主进程**：`src/main/main.ts` 启动时打开 `openWorkbenchStore`（`src/main/backend/workbench-store.ts`，纯 Node，无 Electron 依赖，便于单测），并通过 `registerWorkbenchIpc`（`src/main/backend/ipc.ts`）注册固定 IPC 通道。
- **渲染进程没有 Node 权限**：主窗口 `webPreferences` 设置 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`、`webviewTag: false`、`allowRunningInsecureContent: false`，且仅在开发模式开启 `devTools`（见 `src/main/window-options.ts`）。
- **Typed preload API**：`src/preload/preload.ts` 只在 `process.isMainFrame === true` 时通过 `contextBridge.exposeInMainWorld('workbench', api)` 暴露 `window.workbench` 一个对象；`src/preload/api.ts` 基于 `src/shared/contract.ts` 的类型映射 12 个白名单通道（读取快照、新建/重命名/删除/选中工作区、切换模式、切换主题，以及待办的 `getTodos` / `createTodo` / `updateTodo` / `setTodoCompleted` / `deleteTodo`）。不暴露 `require`、`process`、`Buffer`、文件系统或任意 IPC。所有通道都没有路径参数，输入由主进程后端做运行时校验；重命名与删除必须携带模式并校验工作区属于该模式；待办输入同样由主进程校验，待办写入采用临时文件 + 重命名的原子替换。
- **IPC 发送方校验与单实例**：`registerWorkbenchIpc` 的每个通道都经 `createIpcSenderGuard` 检查调用帧必须是主帧且地址通过导航白名单，隔绝后续隔离 HTML 预览等子帧；主进程使用 `app.requestSingleInstanceLock()` 防止双开覆盖同一数据根。
- **导航与加载限制**：主进程拒绝 `window.open`；`will-navigate` 只允许当前本地页面（生产为 `dist/renderer/index.html`，开发为 Vite 地址同源）；移除应用菜单。
- **CSP**：`index.html` 中生产 CSP 为 `default-src 'self'`、`script-src 'self'`、`connect-src 'self'`；开发模式下 Vite 插件仅在 serve 阶段放行内联脚本与本地开发地址（`http://localhost:5173`、`ws://localhost:5173`）以支持热更新，生产构建保持严格策略。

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
    main.ts                  # Electron 主进程入口、窗口生命周期、IPC 注册
    window-options.ts        # 窗口安全选项与导航白名单策略（纯函数，可单测）
    backend/
      workbench-store.ts     # JSON 文件持久化、工作区目录布局与 CRUD
      ipc.ts                 # IPC 通道注册
  preload/
    preload.ts               # contextBridge 入口
    api.ts                   # typed WorkbenchApi 工厂
  shared/
    domain.ts                # 领域类型、常量与快照辅助函数
    todo.ts                  # 待办领域类型与按日顺延纯函数
    contract.ts              # IPC 通道与请求/响应类型契约
    global.d.ts              # window.workbench 类型声明
  renderer/
    main.tsx / App.tsx       # React 挂载、快照加载、主题与路由
    router.ts / useHashRoute.ts / actions.ts / error-message.ts
    todo/
      TodoProvider.tsx       # 待办状态 Provider 与 useTodos()
    components/              # Sidebar、InlineNameForm、DeleteWorkspaceDialog、Icon、PageShell、ComingSoonPanel
      todo/
        TodoList.tsx         # 待办列表（page / card 变体）
        TodoCard.tsx         # 主页待办卡片
    pages/                   # 各页面（TodoPage.tsx 待办页、HomePage.tsx 主页含待办卡片，其余为占位）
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
- 当前 `pnpm test` 覆盖：工作区存储（默认工作区、目录布局、模式隔离、重命名/删除/选中、重启恢复、非法输入、路径安全、损坏设置回退）、待办存储持久化与输入校验、待办领域单测（跨日顺延、连续多天未完成、完成当天顺延标识消失、早于完成日的只读历史视角等）、待办写盘失败一致性与损坏文件备份/备份失败保护、跨午夜自动刷新与历史完成态界面、IPC 契约、preload 暴露面、窗口安全选项、启动直达主页与全部侧边栏入口、工作区新建/重命名/删除确认/模式隔离/主题切换/线程占位，以及待办页与主页待办卡片集成（增删改、勾选/取消、按天查看、重启恢复、跨工作区/跨模式数据一致、无通知弹窗）等。
