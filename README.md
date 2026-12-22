# 香香软软小南梁专属可爱学习大集吧

面向个人长期学习的独立桌面学习工作台（Electron 桌面应用，Windows 优先）。当前完成 v1 的第 01 张 ticket「应用骨架与工作区」与第 02 张 ticket「个人设置与模型配置（BYOK）」：可启动的应用外壳、固定左侧边栏、页面路由与占位、亮/暗设计令牌、本地 JSON 持久化后端与 typed IPC、两种模式隔离的工作区 CRUD；个人页提供本机昵称/头像、亮暗外观切换、多套 BYOK 模型配置（含测试连接与默认模型）及关于信息，API Key 保存在 Windows 凭据管理器。

> 后续 ticket（AI 对话、预设、技巧、待办、计时、白噪音、学习统计、每日灵感、资料库、消化与检索、绘图、Markdown 编辑、附件、探索模式、数据管理、端到端验证等）尚未实现，对应页面目前是占位。

## 环境要求（先看这里）

**必须使用 Node 22。** 本机默认 PATH 上的 Node 16.20.2 不可用（pnpm 11 与 Vite 7 均要求更高版本）。施工与验收统一使用 Node 22.24.0：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node -v   # v22.24.0
pnpm -v   # 11.22.0
```

`C:\Program Files\nodejs` 下的 Node 24 也可作为替代，但不要使用默认 PATH 的 Node 16。

真实保存模型 API Key 需要 Windows 与可用的 Windows 凭据管理器（经 `@napi-rs/keyring` 访问）；个人设置其余功能与全部自动化测试不依赖凭据管理器或网络（测试注入内存凭据存储与 mock 提供者）。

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
  profile.json                       # 昵称与头像元数据 { nickname, avatar }
  profile/
    avatar.<ext>                     # 头像图片（png/jpg/webp/gif，≤1 MiB）
  models.json                        # 模型配置与默认模型 { defaultModelConfigId, configs: [...] }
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
- `profile.json` 保存昵称（最多 24 字符）与头像元数据 `{ fileName, mimeType } | null`；头像图片单独存于 `profile/avatar.<ext>`（PNG/JPEG/WebP/GIF，≤1 MiB），切换格式或移除头像时清理旧文件。
- `models.json` 中每条模型配置只含 `id / name / providerTemplateId / baseUrl / model / hasApiKey / createdAt / updatedAt`，**不保存 API Key 明文**；`defaultModelConfigId` 指向默认配置（首条配置自动成为默认）。
- 模型 API Key 仅保存在 Windows 凭据管理器：service 为 `study-workbench`，account 为 `model-api-key:<configId>`（见 `src/main/backend/credentials.ts`）；删除配置时同步删除凭据（凭据已不存在视为成功）。Key 不会出现在数据目录文件、快照、界面回显或错误信息中。
- 写入采用临时文件 + 重命名的原子替换；损坏的 `settings.json` 会回退为默认设置并重写；损坏的 `profile.json`、非法头像元数据或缺失/损坏的头像文件会安全回退为默认资料（无头像）；损坏的 `models.json` 回退为空模型列表，非法条目被丢弃，默认项无效时回退到第一条有效配置。

## 安全边界与架构

- **本地后端运行在 Electron 主进程**：`src/main/main.ts` 启动时打开 `openWorkbenchStore`（`src/main/backend/workbench-store.ts`，纯 Node，无 Electron 依赖，便于单测），并通过 `registerWorkbenchIpc`（`src/main/backend/ipc.ts`）注册固定 IPC 通道。
- **渲染进程没有 Node 权限**：主窗口 `webPreferences` 设置 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`、`webviewTag: false`、`allowRunningInsecureContent: false`，且仅在开发模式开启 `devTools`（见 `src/main/window-options.ts`）。
- **Typed preload API**：`src/preload/preload.ts` 只在 `process.isMainFrame === true` 时通过 `contextBridge.exposeInMainWorld('workbench', api)` 暴露 `window.workbench` 一个对象；`src/preload/api.ts` 基于 `src/shared/contract.ts` 的类型映射 15 个白名单通道：工作区/模式/主题 7 个（读取快照、新建/重命名/删除/选中工作区、切换模式、切换主题），个人资料 3 个（`workbench:get-profile-avatar`、`workbench:update-profile`、`workbench:set-profile-avatar`），模型配置 5 个（`workbench:create-model-config`、`workbench:update-model-config`、`workbench:delete-model-config`、`workbench:set-default-model`、`workbench:test-model-connection`）。不暴露 `require`、`process`、`Buffer`、文件系统或任意 IPC。所有通道都没有路径参数，输入由主进程后端做运行时校验（头像仅接受 ≤1 MiB 的 PNG/JPEG/WebP/GIF data URL）；工作区操作必须携带模式并校验工作区属于该模式。
- **IPC 发送方校验与单实例**：`registerWorkbenchIpc` 的全部 15 个通道都经 `createIpcSenderGuard` 检查调用帧必须是主帧且地址通过导航白名单，隔绝后续隔离 HTML 预览等子帧；主进程使用 `app.requestSingleInstanceLock()` 防止双开覆盖同一数据根。
- **BYOK 凭据存储**：`src/main/backend/credentials.ts` 定义 `CredentialStore` 抽象。生产使用 `KeyringCredentialStore`（基于 `@napi-rs/keyring` 访问 Windows 凭据管理器），原生模块仅在首次真正读写凭据时动态加载，构造存储与应用启动不会触碰凭据管理器；原生异常统一转换为可读中文提示且绝不包含 secret。测试与 harness 使用 `InMemoryCredentialStore`。`scripts/build-main.mjs` 将 `@napi-rs/keyring` 保持为 esbuild external。
- **服务商调用适配层**：`src/main/backend/provider-adapter.ts` 实现「测试连接」：OpenAI 兼容协议 POST 到 `<Base URL>/chat/completions`（`Authorization: Bearer`，无 Key 的本地/自定义端点不带该头），Anthropic Messages 协议 POST 到 `/v1/messages`（`x-api-key` 与 `anthropic-version`）；校验配置（模板、规范化 Base URL、模型名、必填 Key），默认 8 秒超时（可注入），按 HTTP 状态码/网络/超时映射为可读中文失败原因与 `code`。适配器不读取响应体、不输出原始错误信息、结果中绝不回显 API Key，且使用 `redirect: 'manual'` 不跟随重定向（3xx 统一返回可读失败，避免把 `x-api-key`/`Authorization` 转发到重定向目标）；网络请求只在主进程发起（渲染进程 CSP 的 `connect-src 'self'` 无需放开），测试连接的网络等待不占用后端串行写入队列，不会阻塞主题切换等其它操作。`src/main/backend/mock-provider.ts` 提供确定性内存适配器（默认成功，可按 Key 或 URL 规则返回无效 Key/网络/超时/服务端失败，也可注入 handler 与 delayMs）供测试使用。
- **导航与加载限制**：主进程拒绝 `window.open`；`will-navigate` 只允许当前本地页面（生产为 `dist/renderer/index.html`，开发为 Vite 地址同源）；移除应用菜单。
- **CSP**：`index.html` 中生产 CSP 为 `default-src 'self'`、`script-src 'self'`、`connect-src 'self'`；开发模式下 Vite 插件仅在 serve 阶段放行内联脚本与本地开发地址（`http://localhost:5173`、`ws://localhost:5173`）以支持热更新，生产构建保持严格策略。

## 界面与设计令牌

- 简约风基线，默认暗色，可在左侧边栏底部或前往个人页「外观」切换亮/暗；即时生效并写入 `settings.json`，下次启动恢复。
- 颜色、圆角、间距、字号、阴影等全部定义在 `src/renderer/styles/tokens.css` 的 CSS 变量中（`:root` / `[data-theme='dark']` 与 `[data-theme='light']` 两套），`src/renderer/styles/app.css` 的间距与圆角只消费 `--space-*` / `--radius-*` 令牌、不硬编码颜色与间距数值；个人页样式新增 `profile.css` 与 `model-settings.css`，同样消费设计令牌。主窗口首帧底色也跟随 `settings.json` 中的主题（`WINDOW_BACKGROUND_BY_THEME` 与 `tokens.css` 的 `--color-bg` 保持一致）。
- 左侧边栏固定结构：主页；快速工具（待办、计时、更多 → 学习统计、每日灵感、预设与技巧管理）；工作区（模式切换、新建、当前模式工作区列表、可展开的对话线程占位与新建对话入口）；底部资料库、个人与主题切换。
- 个人页（`#/profile`）包含四块：**个人资料**（昵称最多 24 字符；可选头像支持 PNG/JPEG/WebP/GIF、≤1 MiB，可移除，均保存在本机）、**外观**（亮/暗切换）、**模型设置**（BYOK）与**关于**（产品名「香香软软小南梁专属可爱学习大集吧」、版本 `0.1.0`、开源组件与许可信息，数据来自 `src/shared/about.ts`）。
- 模型设置支持多套配置的增删改查（配置名称、服务商模板、Base URL、模型名、API Key），模板定义在 `src/shared/providers.ts`：OpenAI、DeepSeek、通义千问（阿里云百炼）、Kimi（月之暗面）、智谱清言（BigModel）、硅基流动、OpenRouter、Google Gemini、Ollama（本地，通常无需 Key）、自定义 OpenAI 兼容端点，以及 Anthropic Claude（Messages 协议）；切换模板会带出默认 Base URL 与建议模型。支持测试连接（表单草稿可直接测试，编辑已有配置时留空 Key 会复用已保存凭据）、设为默认模型（持久化，首条配置自动成为默认）与删除前确认；API Key 输入为密码框，已保存 Key 仅显示「已保存（不回显）」，不提供回显。未配置模型时给出配置引导，应用其余部分正常使用。
- 路由为 hash 路由（`#/home`、`#/todo`、`#/timer`、`#/stats`、`#/inspiration`、`#/management`、`#/library`、`#/profile`、`#/workspace`），未知地址显示「页面不存在」。

## 目录结构

```text
src/
  main/
    main.ts                  # Electron 主进程入口、窗口生命周期、IPC 注册
    window-options.ts        # 窗口安全选项与导航白名单策略（纯函数，可单测）
    backend/
      workbench-store.ts     # JSON 文件持久化、工作区目录布局、个人资料与模型配置 CRUD
      ipc.ts                 # IPC 通道注册
      credentials.ts         # CredentialStore 抽象、InMemory 与 KeyringCredentialStore（Windows 凭据管理器）
      provider-adapter.ts    # 服务商连接测试适配层（OpenAI 兼容 / Anthropic Messages）
      mock-provider.ts       # 测试用确定性 mock 提供者
  preload/
    preload.ts               # contextBridge 入口
    api.ts                   # typed WorkbenchApi 工厂
  shared/
    domain.ts                # 领域类型、常量与快照辅助函数（含 LocalProfile、ModelConfig、ConnectionTestResult）
    contract.ts              # 15 个 IPC 通道与请求/响应类型契约
    providers.ts             # 服务商模板、字段上限与 Base URL 规范化
    about.ts                 # 产品名、版本与开源许可信息
    global.d.ts              # window.workbench 类型声明
  renderer/
    main.tsx / App.tsx       # React 挂载、快照加载、主题与路由
    router.ts / useHashRoute.ts / actions.ts / error-message.ts
    components/              # Sidebar、InlineNameForm、DeleteWorkspaceDialog、Icon、PageShell、ComingSoonPanel
      profile/               # IdentityCard、AppearanceCard、ModelSettingsSection、AboutCard 及 model/ 表单与列表子组件
    pages/                   # ProfilePage 已实现；其余页面为占位（主页、待办、计时、统计、灵感、管理、资料库、工作区、404）
    styles/                  # tokens.css 设计令牌、app.css、profile.css、model-settings.css
scripts/
  build-main.mjs             # esbuild 打包主进程与 preload（@napi-rs/keyring 保持 external）
  dev.mjs                    # 开发启动（Vite + Electron）
tests/
  backend/                   # 持久化、个人设置与凭据、服务商适配层、IPC 契约测试
  main/                      # 窗口安全与 preload 暴露测试
  renderer/                  # jsdom + 真实后端的渲染层集成测试（含 profile.test.tsx）
  helpers/                   # 临时目录、假 IPC 与工作台测试 harness（默认注入内存凭据存储与 mock 提供者）
docs/                        # 领域文档、ADR、agent 约定
.scratch/v1-foundation/      # v1 规格、路线图与 22 张施工 tickets
```

## 测试与验收基础

- 测试框架：Vitest（Node 环境测主进程/preload/后端；jsdom 环境测渲染层）。
- 渲染层测试不启动 Electron，而是用 `tests/helpers/workbench-harness.ts` 把真实 `openWorkbenchStore` + 真实 IPC 注册 + 真实 `createWorkbenchApi` 串起来，经 `window.workbench` 驱动整个界面，覆盖重启后持久化；harness 默认注入 `InMemoryCredentialStore` 与 `createMockProviderAdapter()` 并在 `restart()` 间复用，不会触碰真实 Windows 凭据管理器或网络。
- 测试文件分布：`tests/backend` 4 个、`tests/main` 2 个、`tests/renderer` 4 个（含个人设置页集成测试 `tests/renderer/profile.test.tsx`），共 10 个文件、128 个用例。这些测试均通过 `pnpm test` 运行（需 Node 22）。
- 当前 `pnpm test` 覆盖：工作区存储（默认工作区、目录布局、模式隔离、重命名/删除/选中、重启恢复、非法输入、路径安全、损坏设置回退）；个人设置与模型配置（`tests/backend/personal-settings.test.ts`，32 个用例：昵称/头像校验与回退、模型配置 CRUD/默认模型/重启保留、API Key 不落明文到数据目录任何文件、测试连接不阻塞队列与已保存 Key 端点绑定、持久化失败回滚、Keyring 惰性加载与错误脱敏、删除配置清理凭据）；服务商适配层（`tests/backend/provider-adapter.test.ts`，40 个用例：基于本地 HTTP 测试服务器验证 OpenAI 兼容与 Anthropic 请求构造、配置校验、HTTP 状态码映射、重定向防护、超时与网络异常、防泄漏，以及 mock 提供者规则）；IPC 契约（15 个通道、发送方校验）、preload 暴露面、窗口安全选项；渲染层覆盖启动直达主页、全部侧边栏入口、工作区新建/重命名/删除确认/模式隔离/主题切换/线程占位等，以及 `tests/renderer/profile.test.tsx` 中的个人页交互。
