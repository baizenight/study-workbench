# 香香软软小南梁专属可爱学习大集吧

面向个人长期学习的独立桌面学习工作台（Electron 桌面应用，Windows 优先）。当前完成 v1 的第 01 张 ticket「应用骨架与工作区」、第 02 张 ticket「个人设置与模型配置（BYOK）」与第 06 张 ticket「待办」：可启动的应用外壳、固定左侧边栏、全部页面路由与占位、亮/暗设计令牌、本地 JSON 持久化后端与 typed IPC、两种模式隔离的工作区 CRUD；全局共享的每日待办清单（手动增删改、勾选/取消、按天查看、跨日顺延），主页待办卡片与待办页共用同一份数据；个人页提供本机昵称/头像、亮暗外观切换、多套 BYOK 模型配置（含测试连接与默认模型）及关于信息，API Key 保存在 Windows 凭据管理器。

> 后续 ticket（AI 对话、预设、技巧、计时、白噪音、学习统计、每日灵感、资料库、消化与检索、绘图、Markdown 编辑、附件、探索模式、数据管理、端到端验证等）尚未实现，对应页面与主页其余卡片目前仍是占位。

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
  profile.json                       # 昵称与头像元数据 { nickname, avatar }
  profile/
    avatar.<ext>                     # 头像图片（png/jpg/webp/gif，≤1 MiB）
  models.json                        # 模型配置与默认模型 { defaultModelConfigId, configs: [...] }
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
- `profile.json` 保存昵称（最多 24 字符，按 Unicode 码点计）与头像元数据 `{ fileName, mimeType } | null`；头像图片单独存于 `profile/avatar.<ext>`（PNG/JPEG/WebP/GIF，≤1 MiB），切换格式或移除头像时清理旧文件。渲染层在 `File.type` 缺失或为 `application/octet-stream` 时按文件魔数识别真实格式并拼出规范的 `data:image/...;base64,...`，后端再按魔数复核后落盘；空文件、超过 1 MiB 或伪造 MIME 均被拒绝。
- `models.json` 中每条模型配置只含 `id / name / providerTemplateId / baseUrl / model / hasApiKey / createdAt / updatedAt`，**不保存 API Key 明文**；`defaultModelConfigId` 指向默认配置（首条配置自动成为默认）。配置名称（≤60）、模型名（≤120）、昵称（≤24）统一按 Unicode 码点校验，规则集中在 `src/shared/validation.ts`，主进程存储、适配器与渲染层共用同一口径。
- 模型 API Key 仅保存在 Windows 凭据管理器：service 为 `study-workbench`，account 为 `model-api-key:<configId>`（见 `src/main/backend/credentials.ts`）；删除配置时同步删除凭据（凭据已不存在视为成功）。Key 不会出现在数据目录文件、快照、界面回显或错误信息中。输入校验上限为 4096 字符；注意 Windows 凭据管理器对单条凭据 Blob 有大小限制（常见实现约 2.5 KB），超长 Key 可能保存失败并得到可读的凭据管理器错误提示，此时请改用较短的厂商 Key 或密钥代理。
- 端点绑定与清除 Key：修改服务商模板或 Base URL 且留空 Key 时，需要 API Key 的模板会拒绝保存并提示「修改服务商或 Base URL 后，请重新填写 API Key」；切换到无需 Key 的模板（如 Ollama/custom）会自动删除旧凭据并令 `hasApiKey: false`，旧 Key 不会发往新端点。已保存 Key 可在编辑表单中勾选「清除已保存的 API Key」（`UpdateModelConfigRequest.clearApiKey: true`）显式清除；`updateModelConfig` 不能同时提供 `apiKey` 与 `clearApiKey: true`。加载 `models.json` 时，对确定被丢弃且 id 合法的配置条目会尽力清理对应凭据；`hasApiKey: true` 但凭据存储中已无对应 Key 时，快照会如实显示为未保存 Key，测试连接则提示重新填写或清除。损坏或已不存在的 Key 在测试连接时不会让应用崩溃。
- 读取失败策略：`profile.json`、`models.json` 仅在文件不存在（`ENOENT`）或 JSON 损坏（`SyntaxError`）时回退默认/空数据；遇到 `EACCES`/`EBUSY`/`EIO` 等其它 I/O 错误会令后端初始化失败并保留原文件，不会把空数据写回覆盖。写入采用临时文件 + 重命名的原子替换（`settings.json`、工作区元数据、`profile.json`、`models.json` 与 `todos.json`）；损坏的 `settings.json` 会回退为默认设置并重写；损坏的 `profile.json`、非法头像元数据或缺失/损坏的头像文件会安全回退为默认资料（无头像）；损坏的 `models.json` 回退为空模型列表，非法条目被丢弃，默认项无效时回退到第一条有效配置。`todos.json` 若损坏、版本不符或包含非法条目，会先把原始内容另存为同目录唯一的 `todos.json.bak-<时间>` 备份，再写回规范化数据；备份失败时不会覆盖原文件。
- 待办按创建日 `createdOn` 与完成日 `completedOn` 记录（均为本地日历 `YYYY-MM-DD`），是否完成、是否顺延由展示层按所查看日期计算；渲染层在本地午夜自动刷新“今天”，不发送任何通知或提醒。

## 安全边界与架构

- **本地后端运行在 Electron 主进程**：`src/main/main.ts` 启动时打开 `openWorkbenchStore`（`src/main/backend/workbench-store.ts`，纯 Node，无 Electron 依赖，便于单测），并通过 `registerWorkbenchIpc`（`src/main/backend/ipc.ts`）注册固定 IPC 通道。
- **渲染进程没有 Node 权限**：主窗口 `webPreferences` 设置 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`、`webviewTag: false`、`allowRunningInsecureContent: false`，且仅在开发模式开启 `devTools`（见 `src/main/window-options.ts`）。
- **Typed preload API**：`src/preload/preload.ts` 只在 `process.isMainFrame === true` 时通过 `contextBridge.exposeInMainWorld('workbench', api)` 暴露 `window.workbench` 一个对象；`src/preload/api.ts` 基于 `src/shared/contract.ts` 的类型映射 20 个白名单通道：工作区/模式/主题 7 个（读取快照、新建/重命名/删除/选中工作区、切换模式、切换主题），个人资料 3 个（`workbench:get-profile-avatar`、`workbench:update-profile`、`workbench:set-profile-avatar`），模型配置 5 个（`workbench:create-model-config`、`workbench:update-model-config`、`workbench:delete-model-config`、`workbench:set-default-model`、`workbench:test-model-connection`），待办 5 个（`workbench:get-todos`、`workbench:create-todo`、`workbench:update-todo`、`workbench:set-todo-completed`、`workbench:delete-todo`）。不暴露 `require`、`process`、`Buffer`、文件系统或任意 IPC。所有通道都没有路径参数，输入由主进程后端做运行时校验（头像仅接受 ≤1 MiB 的 PNG/JPEG/WebP/GIF data URL）；工作区操作必须携带模式并校验工作区属于该模式；待办输入同样由主进程校验，待办写入采用临时文件 + 重命名的原子替换。
- **IPC 发送方校验与单实例**：`registerWorkbenchIpc` 的全部 20 个通道都经 `createIpcSenderGuard` 检查调用帧必须是主帧且地址通过导航白名单，隔绝后续隔离 HTML 预览等子帧；主进程使用 `app.requestSingleInstanceLock()` 防止双开覆盖同一数据根。
- **BYOK 凭据存储**：`src/main/backend/credentials.ts` 定义 `CredentialStore` 抽象。生产使用 `KeyringCredentialStore`（基于 `@napi-rs/keyring` 访问 Windows 凭据管理器），原生模块仅在首次真正读写凭据时动态加载，构造存储与应用启动不会触碰凭据管理器；原生异常统一转换为可读中文提示且绝不包含 secret。测试与 harness 使用 `InMemoryCredentialStore`。`scripts/build-main.mjs` 将 `@napi-rs/keyring` 保持为 esbuild external。
- **服务商调用适配层**：`src/main/backend/provider-adapter.ts` 实现「测试连接」：OpenAI 兼容协议 POST 到 `<Base URL>/chat/completions`（`Authorization: Bearer`，无 Key 的本地/自定义端点不带该头），Anthropic Messages 协议 POST 到 `/v1/messages`（`x-api-key` 与 `anthropic-version`）；校验配置（模板、规范化 Base URL、共享校验规则下的模型名、必填 Key）。只把 2xx 且响应体是有效模型 API JSON 的结果判为成功：最多读取 64 KiB 响应体，OpenAI 兼容需含非空 `choices` 数组及 `message`/`delta`/`text`，Anthropic 需 `type: 'message'` 与 `content` 数组；超限、空响应、HTML/纯文本或非预期结构统一返回「端点返回了非预期响应，可能不是模型 API」，且不读取/回显响应体与 API Key。默认 8 秒超时（可注入），按 HTTP 状态码/网络/超时映射为可读中文失败原因与 `code`；使用 `redirect: 'manual'` 不跟随重定向（3xx 统一返回可读失败，避免把 `x-api-key`/`Authorization` 转发到重定向目标）。网络请求只在主进程发起（渲染进程 CSP 的 `connect-src 'self'` 无需放开），测试连接的网络等待不占用后端串行写入队列，不会阻塞主题切换等其它操作。`src/main/backend/mock-provider.ts` 提供确定性内存适配器（默认成功，可按 Key 或 URL 规则返回无效 Key/网络/超时/服务端失败，也可注入 handler 与 delayMs）供测试使用。
- **Base URL 安全约束**：远程主机必须使用 `https://`；`http://` 仅允许回环地址（`localhost`、`*.localhost`、`127.0.0.0/8`、`::1`）与局域网私有地址（`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`，便于本机/局域网 Ollama），用于避免 API Key 明文上公网。链路本地与云元数据地址（`169.254.0.0/16`、`fe80::/10`、`metadata.google.internal`、`metadata`、`fd00:ec2::254` 等）一律拒绝，防止渲染层借测试连接访问内网/元数据服务。表单会在 `http://` 时显示风险提示并说明约束。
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

- 简约风基线，默认暗色，可在左侧边栏底部或前往个人页「外观」切换亮/暗；即时生效并写入 `settings.json`，下次启动恢复。
- 颜色、圆角、间距、字号、阴影等全部定义在 `src/renderer/styles/tokens.css` 的 CSS 变量中（`:root` / `[data-theme='dark']` 与 `[data-theme='light']` 两套），`src/renderer/styles/app.css` 的间距与圆角只消费 `--space-*` / `--radius-*` 令牌、不硬编码颜色与间距数值；个人页样式新增 `profile.css` 与 `model-settings.css`，同样消费设计令牌。主窗口首帧底色也跟随 `settings.json` 中的主题（`WINDOW_BACKGROUND_BY_THEME` 与 `tokens.css` 的 `--color-bg` 保持一致）。
- 左侧边栏固定结构：主页；快速工具（待办、计时、更多 → 学习统计、每日灵感、预设与技巧管理）；工作区（模式切换、新建、当前模式工作区列表、可展开的对话线程占位与新建对话入口）；底部资料库、个人与主题切换。
- 个人页（`#/profile`）包含四块：**个人资料**（昵称最多 24 字符；可选头像支持 PNG/JPEG/WebP/GIF、≤1 MiB，可移除，均保存在本机）、**外观**（亮/暗切换）、**模型设置**（BYOK）与**关于**（产品名「香香软软小南梁专属可爱学习大集吧」、版本 `0.1.0`、开源组件与许可信息，数据来自 `src/shared/about.ts`）。学习统计入口与数据管理（数据位置/打开目录/导出备份/重置）分别由 ticket 09、ticket 21 实现，不在本票范围。
- 模型设置支持多套配置的增删改查（配置名称、服务商模板、Base URL、模型名、API Key），模板定义在 `src/shared/providers.ts`：10 个预设服务商模板（OpenAI、DeepSeek、通义千问/阿里云百炼、Kimi/月之暗面、智谱清言/BigModel、硅基流动、OpenRouter、Google Gemini、Ollama（本地，通常无需 Key）、Anthropic Claude/Messages 协议）加自定义 OpenAI 兼容端点，共 11 个模板；切换模板会带出默认 Base URL 与建议模型。支持测试连接（表单草稿可直接测试；编辑已有配置且端点未变时留空 Key 复用已保存凭据）、设为默认模型（持久化，首条配置自动成为默认）与删除前确认。修改服务商或 Base URL 后，表单会要求重填 Key（无需 Key 的模板会自动移除旧 Key），并提供「清除已保存的 API Key」复选框；API Key 输入为密码框，已保存 Key 仅显示「已保存（不回显）」，不提供回显。未配置模型时给出配置引导，应用其余部分正常使用。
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
    contract.ts              # 20 个 IPC 通道与请求/响应类型契约
    providers.ts             # 服务商模板、字段上限与 Base URL 规范化（含 https/链路本地/元数据地址约束）
    validation.ts            # 昵称、配置名称、模型名的共享码点校验与规范化
    about.ts                 # 产品名、版本与开源许可信息
    todo.ts                  # 待办领域类型与按日顺延纯函数
    global.d.ts              # window.workbench 类型声明
  renderer/
    main.tsx / App.tsx       # React 挂载、快照加载、主题与路由
    router.ts / useHashRoute.ts / actions.ts / error-message.ts
    todo/
      TodoProvider.tsx       # 待办状态 Provider 与 useTodos()
    components/              # Sidebar、InlineNameForm、DeleteWorkspaceDialog、Icon、PageShell、ComingSoonPanel
      profile/               # IdentityCard、AppearanceCard、ModelSettingsSection、AboutCard 及 model/ 表单与列表子组件
      todo/
        TodoList.tsx         # 待办列表（page / card 变体）
        TodoCard.tsx         # 主页待办卡片
    pages/                   # ProfilePage、TodoPage、HomePage（含待办卡片）已实现；其余页面为占位（计时、统计、灵感、管理、资料库、工作区、404）
    styles/                  # tokens.css 设计令牌、app.css、profile.css、model-settings.css 与 todo.css
scripts/
  build-main.mjs             # esbuild 打包主进程与 preload（@napi-rs/keyring 保持 external）
  dev.mjs                    # 开发启动（Vite + Electron）
  smoke-keyring.mjs          # A9 真机冒烟：生产构建 Electron 44 + Windows 凭据管理器 set/get/clear/delete 与明文扫描
tests/
  backend/                   # 持久化、个人设置与凭据、服务商适配层、待办存储与 IPC 契约测试
  shared/                    # 待办领域规则单测（todo.test.ts，跨日顺延）
  main/                      # 窗口安全与 preload 暴露测试
  renderer/                  # jsdom + 真实后端的渲染层集成测试（含 profile.test.tsx、todo*.test.tsx）
  helpers/                   # 临时目录、假 IPC 与工作台测试 harness（默认注入内存凭据存储与 mock 提供者）
docs/                        # 领域文档、ADR、agent 约定
.scratch/v1-foundation/      # v1 规格、路线图与 22 张施工 tickets
```

## 测试与验收基础

- 测试框架：Vitest（Node 环境测主进程/preload/后端与共享领域规则；jsdom 环境测渲染层）。
- 渲染层测试不启动 Electron，而是用 `tests/helpers/workbench-harness.ts` 把真实 `openWorkbenchStore` + 真实 IPC 注册 + 真实 `createWorkbenchApi` 串起来，经 `window.workbench` 驱动整个界面，覆盖重启后持久化；harness 默认注入 `InMemoryCredentialStore` 与 `createMockProviderAdapter()` 并在 `restart()` 间复用，不会触碰真实 Windows 凭据管理器或网络。
- 当前 `pnpm test` 覆盖（17 个测试文件、235 个用例）：工作区存储（默认工作区、目录布局、模式隔离、重命名/删除/选中、重启恢复、非法输入、路径安全、损坏设置回退）、个人设置与模型配置（昵称/头像校验与回退、空 MIME 头像魔数识别、模型配置 CRUD/默认模型/重启保留、A1 改模板/端点留空 Key 拒绝或清除旧 Key、A7 显式清除 Key/孤儿凭据清理/`hasApiKey` 对账、A5 非 ENOENT/SyntaxError 读取错误快速失败不覆盖、共享码点校验与 emoji 模型名、持久化失败回滚、Keyring 惰性加载与错误脱敏、数据目录无明文 Key）、服务商适配层（本地 HTTP 验证请求构造、A2 2xx 响应体上限与 JSON 结构校验/HTML/纯文本拒绝、A3 共享模型名校验、A6 https/本机与局域网/链路本地与元数据地址规则、状态码映射、重定向防护、超时与网络异常、防泄漏，以及 mock 提供者规则）、待办存储持久化与输入校验、待办领域单测（跨日顺延、连续多天未完成、完成当天顺延标识消失、早于完成日的只读历史视角等）、待办写盘失败一致性与损坏文件备份/备份失败保护、跨午夜自动刷新与历史完成态界面、IPC 契约（20 个通道、注册顺序与 `IPC_CHANNELS` 一致、全部通道逐一遍历发送方校验）、preload 暴露面、窗口安全选项、启动直达主页与全部侧边栏入口、工作区新建/重命名/删除确认/模式隔离/主题切换/线程占位、待办页与主页待办卡片集成（增删改、勾选/取消、按天查看、重启恢复、跨工作区/跨模式数据一致、无通知弹窗），以及 `tests/renderer/profile.test.tsx` 中的个人页交互。
- **A9 真机凭据管理器冒烟**：在 Windows + 可用的 Windows 凭据管理器环境中，先 `pnpm build`，再运行 `node scripts/smoke-keyring.mjs`（Node 22；需可启动 Electron 44）。脚本使用隔离的临时数据目录与独立 `--user-data-dir` 启动生产构建，经 CDP 驱动真实界面/`window.workbench`：创建带探测 Key 的模型配置 → 用 `@napi-rs/keyring` 独立读取 Windows 凭据管理器确认已保存 → 通过测试连接在不传 Key 的情况下由主进程读回已保存 Key（命中的是真实网络失败而非缺少 Key）→ 刷新个人页确认界面不回显 Key → 扫描数据目录、临时目录全部文件与主进程日志确认无明文 Key → 验证清除 Key 与删除配置都会移除凭据管理器条目。脚本结束时清理进程、临时目录与探测凭据，并打印不含 Key 的 JSON 证据。
