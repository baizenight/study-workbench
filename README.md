# 香香软软小南梁专属可爱学习大集吧

面向个人长期学习的独立桌面学习工作台（Electron 桌面应用，Windows 优先）。当前完成 v1 的第 01 张 ticket「应用骨架与工作区」（含 2026-12-22 美术风格返工）：可启动的桌面应用外壳、固定左侧边栏、全部页面路由与占位、本地 JSON 持久化后端与 typed IPC、两种模式隔离的工作区 CRUD。

美术返工后的外壳与界面范围：

- **不透明无边框圆角窗口 + 全幅极光背景**：主窗口 `frame: false, transparent: false`，页面内 `.app-backdrop` 铺满极光渐变、`.window-frame` 以圆角面板呈现窗口；顶部为自定义标题栏（品牌渐变图标、产品名与 `v1.0 · 本地优先`；右侧圆形最小化/最大化/还原/关闭按钮；标题栏空白区可拖动窗口）。
- **亮/暗两套设计令牌**：默认暗色，可切换亮色并持久化；首帧主题由 preload 读取启动参数在页面脚本前写入 `data-theme`，避免启动闪错底色。
- **侧边栏**：独立圆角面板与品牌头（`学习工作台` / `v1.0 · 本地优先`），分组标签、当前页药丸高亮、待办计数徽标与计时状态圆点、「更多」子项缩进、模式切换药丸、可展开的工作区对话线程占位、底部资料库/个人与主题快捷切换。
- **主页视觉骨架**：顶部英雄卡（眉题、渐变标题、副标题、三枚置顶预设按钮、渐变「快速开始」CTA）与下方三列卡片：待办卡、计时器卡（含渐变计时圆环与分段切换）、右列统计卡（数值 + 趋势折线图）与灵感卡（编号条目）。卡片内容均为**占位示意数据**，真实数据与交互归后续票 06/07/09/10/11，本票不越权实现。
- **其它页面占位**：沿用同一套卡片、标题、按钮与空状态样式，不再是纯文本占位。

> 后续 ticket（AI 对话、预设、技巧、待办、计时、白噪音、学习统计、每日灵感、资料库、消化与检索、绘图、Markdown 编辑、附件、探索模式、数据管理、端到端验证等）尚未实现，对应页面目前是占位。

## 环境要求（先看这里）

**必须使用 Node 22。** 本机默认 PATH 上的 Node 16.20.2 不可用（pnpm 11 与 Vite 7 均要求更高版本）。施工与验收统一使用 Node 22.24.0：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node -v   # v22.24.0
pnpm -v   # 11.22.0
```

`C:\Program Files\nodejs` 下的 Node 24 也可作为替代，但不要使用默认 PATH 的 Node 16。真机冒烟脚本 `scripts/smoke.mjs` 同样需要 Node 22（依赖全局 `fetch` / `WebSocket`，脚本本身零额外依赖）。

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
| `pnpm test` | 运行全部 Vitest 测试（后端持久化、IPC 契约、preload、窗口安全与窗口控制、设计令牌、标题栏、侧边栏视觉、主页骨架与页面集成等） |
| `pnpm test:watch` | 以监听模式运行 Vitest |
| `node scripts/smoke.mjs --help` | 查看真机冒烟/截图脚本用法（`package.json` 暂无 smoke 别名，直接用 `node` 运行；详见「测试与验收基础」） |

`scripts/dev.mjs` 与 `scripts/build-main.mjs` 是普通 Node ESM 脚本；`pnpm build` 内部通过 `npm run` 串联主进程与渲染进程构建。`scripts/smoke.mjs` 同样以 Node 直接运行，不新增 npm 依赖。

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
        INDEX.md                     # 索引文件（资料库后续 ticket 使用）
      artifacts/                     # 产物文件（后续 ticket 使用）
      threads/
        threads.json                 # 对话线程数据占位
    exploration/<工作区 id>/          # 探索模式工作区，布局与备考一致
      ...
```

- 工作区由 `workspaces/<mode>/<id>/` 组织；`id` 由后端生成并校验为安全片段，工作区名称只作为显示文本保存、不参与路径拼接，因此不存在路径穿越。
- 首次启动且备考模式没有工作区时，后端自动创建并选中「默认工作区」。
- 资料库归属具体工作区（`workspaces/<mode>/<id>/library/`，含索引文件 `INDEX.md`），不是脱离工作区的全局数据；`artifacts/` 存放该工作区的产物文件，`学习档案.md` 为该工作区的学习档案。
- 备考 / 探索两模式的工作区、对话线程、资料库、消化产物与产物文件、学习档案互相隔离；主页、待办、计时、学习统计、每日灵感、个人与主题等全局数据共享，资料库入口打开当前工作区的资料库。
- 后端按模式作用域提供工作区 CRUD：创建 `{ mode, name }`，重命名 `{ mode, id, name }`，删除 `{ mode, id }`，选中 `{ mode, id }`，切换模式 `{ mode }`，切换主题 `{ theme }`。重命名、删除、选中请求必须携带模式，后端校验工作区属于该模式，跨模式访问会被拒绝（错误含「工作区不存在」）。
- 写入采用临时文件 + 重命名的原子替换；损坏的 `settings.json` 会回退为默认设置并重写。

## 界面与设计令牌

### 视觉基线与外观

- 视觉基线为仓库内示意图 `docs/ui/home.jpg`（暗色，默认）与 `docs/ui/home-light.jpg`（亮色）；按 1512×982 视口对照。美术返工只升级外壳与页面视觉风格，不改变原有功能、数据布局与安全边界。
- 主窗口为**不透明无边框窗口**：`src/main/window-options.ts` 中 `frame: false`、`transparent: false`、`roundedCorners: true`、`thickFrame: true`、`backgroundColor = WINDOW_BACKGROUND_BY_THEME[theme]`（暗色 `#17151f` / 亮色 `#f3f0e8`），默认 1280×820、最小 960×640。窗口圆角、外部极光光晕与阴影由页面内的 `.app-backdrop`（`--gradient-aurora`）+ `.window-frame`（`--window-radius`、`--gradient-window-bg`、`--shadow-window`）绘制；最大化或全屏时 `html[data-window-maximized='true']` 去掉外边距与圆角。
- **自定义标题栏**（`src/renderer/components/TitleBar.tsx`）：左侧为渐变品牌图标（`BrandMark` / `Icon`）+ 产品名「香香软软小南梁专属可爱学习大集吧」+ `v1.0 · 本地优先`；右侧为圆形最小化、最大化/还原、关闭按钮（`aria-label` 分别为 `最小化窗口` / `最大化窗口` / `还原窗口` / `关闭窗口`）。标题栏空白区域 `-webkit-app-region: drag` 可拖动，按钮区域 `no-drag`。
- **侧边栏**：独立圆角玻璃面板，顶部品牌头「学习工作台 / `v1.0 · 本地优先`」；分组标签「快速工具」「工作区」；主页、待办（带计数徽标）、计时（带状态圆点）、更多（可展开学习统计、每日灵感、预设与技巧管理）；工作区区块含标题行、模式切换药丸（原生 `select` 经样式改造）、新建工作区、工作区行与可展开的对话线程占位及「新建对话」；底部资料库、个人与主题快捷切换按钮。
- **主页视觉骨架**（`src/renderer/pages/HomePage.tsx`）：唯一 `h1` 为页面标题「主页」；英雄卡含眉题、单一文本节点的渐变标题「你好，今天想学什么？」、副标题、三枚置顶预设按钮（微积分 / 线性代数 / 英语）与「快速开始」CTA；下方三列布局为待办卡、计时器卡（含 `TimerRing` 渐变圆环与正计时/倒计时/番茄钟分段）以及右列的统计卡（`TrendChart` 趋势折线图）与灵感卡。占位数据集中在 `src/renderer/pages/home-preview-data.ts`，所有占位按钮为 `disabled` 且不触发后端写操作；卡片右上角的「打开待办 / 计时页 / 学习统计 / 每日灵感」只是普通路由链接。真实待办、计时器、学习统计与每日灵感交互分别属于后续票 06/07/09/10/11。
- 其它页面（待办、计时、学习统计、每日灵感、预设与技巧管理、资料库、个人、工作区、404）沿用升级后的 `PageShell` / `ComingSoonPanel` 卡片、标题、按钮与空状态样式。

### 设计令牌与主题

- 所有颜色、渐变、阴影/光晕、圆角、间距、字体排印、过渡与焦点环集中定义在 `src/renderer/styles/tokens.css`：`:root` 放字体、字号、间距、圆角等尺度令牌，`[data-theme='dark']` 与 `[data-theme='light']` 各定义同一组语义令牌（`--color-bg`、`--color-surface`、`--color-text*`、`--color-accent*`、`--gradient-brand`、`--gradient-aurora`、`--gradient-hero`、`--shadow-window`、`--radius-card`、`--titlebar-height`、`--window-radius` 等）。
- 默认暗色：`index.html` 的 `<html lang="zh-CN" data-theme="dark">` 为初始值；`App.tsx` 在拿到快照后同步 `data-theme`，切换主题通过 `window.workbench.setTheme({ theme })` 写入 `settings.json` 并在下次启动恢复。
- `src/renderer/styles/app.css` 与各组件只消费 `var(--...)` 令牌，不硬编码颜色、渐变或阴影字面量；`app.css` 的间距、圆角、字号、过渡分别来自 `--space-*`、`--radius-*`、`--text-*`/`--font-*`、`--transition-*` 与 `--focus-ring`。`tests/renderer/design-tokens.test.ts` 会检查两套主题令牌、`--color-bg` 一致性与硬编码颜色回归。
- **首帧主题无闪烁**：主进程创建窗口时通过 `webPreferences.additionalArguments` 传入 `--workbench-theme=<theme>`（`src/shared/theme-bootstrap.ts` 的 `formatThemeArgument` / `parseThemeArgument`），preload 在主帧脚本执行前解析并调用 `applyBootThemeToDocument` 把主题写入 `<html data-theme>`。不依赖内联脚本，因此生产 CSP 仍保持 `script-src 'self'`、`connect-src 'self'`。
- `--color-bg` 必须与主进程 `src/main/window-options.ts` 的 `WINDOW_BACKGROUND_BY_THEME` 严格一致：暗色 `#17151f`、亮色 `#f3f0e8`（首帧窗口底色与页面底色一致）。

### 如何按基线调整令牌

1. 对照 `docs/ui/home.jpg`（暗色）与 `docs/ui/home-light.jpg`（亮色），确定需要调整的是暗色块还是亮色块。
2. 只改 `src/renderer/styles/tokens.css` 中 `[data-theme='dark']` / `[data-theme='light']` 内对应语义令牌；新增语义令牌时两套主题都要补齐同名变量，避免组件里写回退颜色。
3. 若调整了 `--color-bg`，同步修改 `src/main/window-options.ts` 的 `WINDOW_BACKGROUND_BY_THEME`，保持首帧窗口底色与页面一致。
4. 尽量在 `app.css` 中复用现有类与令牌；确需新样式时只引用 `var(--...)`，不写十六进制、`rgb()`/`rgba()`、`hsl()` 或渐变字面量。
5. 运行 `pnpm test`（含设计令牌回归测试）、`pnpm typecheck` 与 `pnpm build`，再用 `node scripts/smoke.mjs` 生成暗/亮两张截图与基线对照。

## 安全边界与架构

- **本地后端运行在 Electron 主进程**：`src/main/main.ts` 启动时打开 `openWorkbenchStore`（`src/main/backend/workbench-store.ts`，纯 Node，无 Electron 依赖，便于单测），并通过 `registerWorkbenchIpc`（`src/main/backend/ipc.ts`）注册固定工作台 IPC 通道；窗口控制由 `registerWindowControlIpc`（`src/main/window-controls.ts`）单独注册。
- **渲染进程没有 Node 权限**：主窗口 `webPreferences` 设置 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`nodeIntegrationInSubFrames: false`、`nodeIntegrationInWorker: false`、`webSecurity: true`、`webviewTag: false`、`allowRunningInsecureContent: false`，且仅在开发模式开启 `devTools`（见 `src/main/window-options.ts`）。
- **Typed preload API（仅主帧）**：`src/preload/preload.ts` 只在 `process.isMainFrame === true` 时通过 `contextBridge.exposeInMainWorld` 暴露两个对象：
  - `window.workbench`（`WorkbenchApi`，7 个白名单通道：读取快照、新建/重命名/删除/选中工作区、切换模式、切换主题），输入由主进程后端运行时校验；重命名/删除/选中必须携带模式并校验工作区归属。
  - `window.windowControls`（`WindowControlsApi`）：`minimize()`、`toggleMaximize()`、`close()`、`getState()`、`onStateChanged(listener)`，状态形状为 `{ maximized: boolean, fullscreen: boolean }`；`onStateChanged` 返回取消订阅函数，preload 会把收到的状态事件归一化为布尔值。
  - 不暴露 `require`、`process`、`Buffer`、`module`、`ipcRenderer`、`electron`、文件系统或任意 IPC；子帧不暴露任何 API、也不注册监听。
- **窗口控制 IPC**：通道固定为 `window:minimize`、`window:toggle-maximize`、`window:close`、`window:get-state`（渲染进程 `invoke`）与 `window:state-changed`（主进程向渲染进程推送状态）。所有 `invoke` 通道复用 `createIpcSenderGuard` 做发送方校验（必须是主帧且 URL 通过导航白名单），处理器额外校验目标窗口归属（`event.sender === win.webContents`）、窗口未销毁，且**不接受任何参数**；`toggleMaximize` 在全屏、最大化和普通状态间切换并返回最新状态；`close` 通过 `setImmediate` 调度关闭以避免在 IPC 回调中同步销毁窗口；主进程监听 `maximize`/`unmaximize`/`enter-full-screen`/`leave-full-screen` 推送状态变化，`TitleBar` 据此更新最大化/还原按钮与 `html[data-window-maximized]`。
- **IPC 发送方校验与单实例**：工作台与窗口控制的每个 `invoke` 通道都经 `createIpcSenderGuard` 检查调用帧必须是主帧且地址通过导航白名单，隔绝后续隔离 HTML 预览等子帧；主进程使用 `app.requestSingleInstanceLock()` 防止双开覆盖同一数据根。
- **导航与加载限制**：主进程拒绝 `window.open`（`setWindowOpenHandler` 返回 `deny`）；`will-navigate` 只允许当前本地页面（生产为 `dist/renderer/index.html`，开发为 Vite 地址同源）；移除应用菜单。自定义标题栏与无边框窗口不降低上述任何设置。
- **CSP**：`index.html` 中生产 CSP 为 `default-src 'self'`、`script-src 'self'`、`style-src 'self' 'unsafe-inline'`、`img-src 'self' data: blob:`、`font-src 'self' data:`、`connect-src 'self'`；开发模式下 Vite 插件仅在 serve 阶段放行内联脚本与本地开发地址（`http://localhost:5173`、`ws://localhost:5173`）以支持热更新与 React Refresh，生产构建保持严格策略。首帧主题走 `additionalArguments` + preload，不需要内联脚本。
- **路由**：hash 路由（`#/home`、`#/todo`、`#/timer`、`#/stats`、`#/inspiration`、`#/management`、`#/library`、`#/profile`、`#/workspace`），未知地址显示「页面不存在」。

## 目录结构

```text
src/
  main/
    main.ts                  # Electron 主进程入口、窗口生命周期、IPC 注册与状态推送
    window-options.ts        # 窗口安全/外观选项、主题底色映射与导航白名单策略（纯函数，可单测）
    window-controls.ts       # 窗口控制 IPC 注册、窗口归属校验与状态事件绑定（无 Electron 依赖，可单测）
    backend/
      workbench-store.ts     # JSON 文件持久化、工作区目录布局与 CRUD
      ipc.ts                 # 工作台 IPC 通道注册与发送方守卫
  preload/
    preload.ts               # contextBridge 入口（主帧才暴露 workbench 与 windowControls，并写入首帧主题）
    api.ts                   # typed WorkbenchApi / WindowControlsApi 工厂与状态归一化
  shared/
    domain.ts                # 领域类型、常量与快照辅助函数
    contract.ts              # IPC 通道与请求/响应类型契约（含 WindowState / WindowControlsApi）
    theme-bootstrap.ts       # 启动主题参数格式化/解析与首帧 data-theme 写入
    global.d.ts              # window.workbench / window.windowControls 类型声明
  renderer/
    main.tsx / App.tsx       # React 挂载、快照加载、主题同步、路由与外壳布局
    router.ts / useHashRoute.ts / actions.ts / error-message.ts
    components/
      TitleBar.tsx           # 自定义标题栏（品牌区 + 最小化/最大化还原/关闭）
      BrandMark.tsx          # 渐变圆角品牌图标（尺寸 sm/md/lg）
      Sidebar.tsx            # 侧边栏面板、导航、工作区与线程占位、主题切换
      TimerRing.tsx          # 主页计时器卡装饰圆环（CSS 令牌着色）
      TrendChart.tsx         # 主页统计卡趋势面积/折线图（CSS 令牌着色）
      Icon.tsx               # 统一线性图标集
      InlineNameForm.tsx / DeleteWorkspaceDialog.tsx
      PageShell.tsx / ComingSoonPanel.tsx
    pages/
      HomePage.tsx           # 主页视觉骨架（占位数据，无真实交互）
      home-preview-data.ts   # 主页占位示意数据
      LibraryPage.tsx / WorkspacePage.tsx / SimplePlaceholderPage.tsx / NotFoundPage.tsx
    styles/
      tokens.css             # 尺度令牌 + [data-theme='dark'] / [data-theme='light'] 语义令牌
      app.css                # 极光背景、窗口面板、标题栏、侧边栏、主页卡片与占位样式（只消费令牌）
scripts/
  build-main.mjs             # esbuild 打包主进程与 preload
  dev.mjs                    # 开发启动（Vite + Electron）
  smoke.mjs                  # 零依赖真机冒烟 + 截图脚本（CDP 驱动）
  lib/electron-harness.mjs   # 冒烟辅助库（参数解析、CDP 客户端、截图、CSP 分析等）
  ticket-worktree.ps1        # 并行施工 worktree 脚本（见 docs/agents/parallel-workflow.md）
tests/
  backend/                   # 工作区存储与 IPC 契约测试
  main/                      # 窗口安全、窗口控制、首帧主题、preload 暴露面测试
  renderer/                  # app-shell、workspace-and-theme、title-bar、design-tokens、home-skeleton、sidebar-visual、error-message 等测试
  helpers/                   # 临时目录、假 IPC、假窗口、窗口控制 stub 与工作台 harness
docs/
  agents/                    # agent 协作约定（并行施工、术语、tracker 等）
  adr/                       # 架构决策记录
  ui/                        # 视觉基线图 home.jpg / home-light.jpg；默认截图输出到 ui/screenshots/
.scratch/v1-foundation/      # v1 规格、路线图与 22 张施工 tickets
```

## 测试与验收基础

- 测试框架：Vitest（Node 环境测主进程/preload/后端/设计令牌源文件；jsdom 环境测渲染层）。`pnpm test` 运行全部用例（当前 60+ 项，不写死具体数量）。
- 渲染层测试不启动 Electron，而是用 `tests/helpers/workbench-harness.ts` 把真实 `openWorkbenchStore` + 真实 IPC 注册 + 真实 `createWorkbenchApi` 串起来，经 `window.workbench` 驱动整个界面，覆盖重启后持久化；`tests/helpers/window-controls-stub.ts` 提供可控的 `window.windowControls` 替身。
- 覆盖范围：工作区存储（默认工作区、目录布局、模式隔离、重命名/删除/选中、重启恢复、非法输入、路径安全、损坏设置回退）、工作台 IPC 契约、窗口控制 IPC（发送方、窗口归属、拒绝多余参数、最大化切换与关闭调度）、首帧主题引导（参数解析与 `applyBootThemeToDocument`）、preload 暴露面（仅主帧、API 键与子帧隔离）、窗口安全选项与导航白名单、标题栏交互（标签、状态同步、点击调用）、设计令牌（亮/暗两套变量、`--color-bg` 与 `WINDOW_BACKGROUND_BY_THEME` 一致、无硬编码颜色/渐变）、主页视觉骨架（唯一 `h1`、英雄卡与三列卡片、占位按钮无副作用）与侧边栏视觉（品牌头、分组、徽标/状态点、模式切换与主题切换）、启动直达主页与全部侧边栏入口、工作区新建/重命名/删除确认/模式隔离/主题切换/线程占位等。
- 静态检查：`pnpm typecheck`（严格模式）与 `pnpm build` 均须通过。

### 真机冒烟与截图（`scripts/smoke.mjs`）

`scripts/smoke.mjs` 是零额外依赖的 Node 22 ESM 脚本，通过远程调试端口（CDP）驱动**生产构建**的 Electron 应用，验证真实渲染、主题持久化、CSP、preload 暴露面与工作区 CRUD，并输出暗/亮两张主页截图。`package.json` 暂无 smoke 别名，直接运行：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node scripts/smoke.mjs --help          # 查看全部选项
node scripts/smoke.mjs                 # 先构建，再运行完整冒烟（含写操作 CRUD 与截图）
node scripts/smoke.mjs --skip-build --screenshots-only --out docs/ui/screenshots
```

常用选项（与 `node scripts/smoke.mjs --help` 一致）：

| 选项 | 说明 |
| --- | --- |
| `--out <dir>` | 截图输出目录，默认 `<工作树>/docs/ui/screenshots` |
| `--width <n>` / `--height <n>` | 视口尺寸，默认 `1512` × `982`（与 `docs/ui/home*.jpg` 基线一致） |
| `--skip-build` | 跳过构建，直接使用现有 `dist/` 与 `dist-electron/`（缺失会报错提示） |
| `--screenshots-only` | 仅启动检查、主题切换、验证与两张截图，跳过写操作 CRUD |
| `--keep-data` | 保留本次临时数据目录与 Chromium profile 便于排查 |
| `--timeout <ms>` | 等待与步骤超时，默认 `30000` |
| `--json` | 仅向 stdout 输出最终 JSON 结果（日志与构建输出走 stderr） |
| `-h`, `--help` | 显示帮助 |

- 每次运行都会在系统临时目录创建独立的数据目录（`STUDY_WORKBENCH_DATA_DIR` 指向临时 `data/`）与 Chromium profile，不读写正式用户数据；退出时只按本次启动的 PID 结束 Electron（Windows 用 `taskkill /PID <pid> /T /F` 兜底），不按镜像名误杀其它 Electron 进程。
- 单实例锁：脚本依赖 `app.requestSingleInstanceLock()`，运行前请先关闭其它已打开的 Electron 开发实例或残留冒烟进程，否则 Electron 会在调试连接就绪前提前退出（脚本会给出提示）。
- 输出截图：默认保存到 `docs/ui/screenshots/home-dark-1512x982.png` 与 `home-light-1512x982.png`（文件名随 `--width`/`--height` 变化），脚本日志与最终摘要会列出路径、尺寸与字节数。

### 真机验收要点

- **暗/亮基线与视口**：默认暗色启动直达 `#/home`，`document.title` 含产品名；视口与请求一致（`1512×982 @1x`），对照 `docs/ui/home.jpg`（暗）与 `docs/ui/home-light.jpg`（亮）检查圆角无边框窗口、极光背景、标题栏、侧边栏面板与主页三列卡片。
- **主题切换与持久化**：真实点击带 `aria-label="切换到浅色主题"` 的按钮后 `html[data-theme]` 变为 `light`、按钮标签变为 `切换到深色主题`、`getSnapshot().settings.theme === 'light'` 且磁盘 `settings.json` 写入 `theme: "light"`；重启应用首帧即恢复对应主题，不闪错底色。
- **窗口控制**：脚本自动验证 `window.windowControls` 暴露的键精确匹配（`close`、`getState`、`minimize`、`onStateChanged`、`toggleMaximize`）且 `getState()` 返回 `{ maximized: boolean, fullscreen: boolean }`；真机/人工验收时再点按标题栏的最小化、最大化/还原、关闭按钮，确认窗口状态变化、最大化/还原图标切换（`html[data-window-maximized]`）与标题栏空白区可拖动。
- **CSP 与安全**：页面生产 CSP 满足 `script-src 'self'`（无 `unsafe-inline`/`unsafe-eval`）且 `connect-src 'self'`（不含 localhost）；`window.workbench` 与 `window.windowControls` 键集合精确匹配；`require`、`process`、`Buffer`、`module`、`ipcRenderer`、`electron` 均为 `undefined`；`window.open('https://example.com')` 被拦截返回 `null`。
- **无报错**：运行期间无未处理异常、`console.error`、日志错误、网络加载失败或 HTTP ≥ 400；启动后无意外 `dialog`/`alert`。
- **CRUD 与数据布局（完整模式，非 `--screenshots-only`）**：备考/探索两模式创建工作区、重命名并落盘 `workspace.json`，核对 `settings.json`、`workspaces/<mode>/<id>/workspace.json`、`学习档案.md`、`library/INDEX.md`、`artifacts/`、`threads/threads.json` 布局完整；跨模式重命名与空名称被拒绝；删除后目录清理且列表恢复仅剩「默认工作区」。
- **环境**：Node 22 在 PATH 中（`node -v` 为 v22.24.0）、`pnpm -v` 为 11.22.0、Electron 锁定 `44.10.2`。
