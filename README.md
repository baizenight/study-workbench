# 香香软软小南梁专属可爱学习大集吧

面向个人长期学习的独立桌面学习工作台（Electron 桌面应用，Windows 优先）。**v1 功能实现已完成**（ticket 01–21、23–27；03 拆为 03a/03b/03c）；ticket 22「端到端整合验收与打磨」正在收尾，最终验收记录见 [docs/evidence/ticket-22/README.md](docs/evidence/ticket-22/README.md)。本 README 是当前工作树的使用与验收入口。

## v1 当前范围

- **桌面外壳、工作区与主题（01、23）**：不透明无边框全幅窗口、自定义标题栏（拖动/双击最大化、最小化/最大化还原/关闭）、固定侧边栏、hash 路由；默认暗色、亮色可切换并持久化，首帧由 preload 同步读取 boot 主题，不闪错底色；本地 JSON 持久化、typed IPC 与发送方守卫、单实例锁；备考/探索两模式的工作区互相隔离，均支持新建、切换、重命名、删除。
- **主页控制台（11）**：待办、计时器、学习统计、每日灵感四张卡全部读取真实数据，并与对应功能页共用状态；顶部 1–3 个置顶预设与「快速开始」可点击，进入对应备考线程并切到所选预设。首次启动没有待办、计时记录、模型或灵感是真实空态；不渲染假数字、假科目或假音频。
- **待办、计时、统计与白噪音（06、07、09、08）**：全局按日待办（增删改、完成/取消、顺延、跨午夜刷新）；正计时/倒计时/番茄钟、科目管理、计时记录、异常退出恢复与关窗暂停握手；个人页概览与 `#/stats` 的 7/30 天趋势、按日科目占比；白噪音**只播放用户导入的本地音频，不内置、不合成任何音频**，支持导入、选择、播放/暂停、音量、删除及重启保留列表，与计时并行且切页/最小化不中断。
- **个人设置、BYOK 与数据管理（02、21）**：昵称与头像本地持久化、亮/暗外观、11 个模型服务商模板、模型配置 CRUD/默认模型/连接测试/凭据生命周期、关于与开源许可；API Key 只存 Windows 凭据管理器，不写 `models.json` 或数据目录。个人页的「数据管理」可查看并打开数据/工作区目录、导出 zip 备份（清单、字节数与 SHA-256；仅对顶层 `models.json` 脱敏，用户资料原字节保留）、二次确认重置；重置不删除系统凭据管理器中的条目，重置期间的旧 IPC 与旧 Provider 写入由生命周期门控隔离。
- **资料库与消化（12、13、14）**：工作区级资料库，多选/文件夹/拖拽/粘贴截图导入、进度轮询、源文件预览与系统打开/定位、重命名/删除/索引重建与损坏恢复；本地 TXT/MD、PDF 文字层、PPTX 解析与公式/安全 Markdown 渲染；模型驱动的图片理解、音视频转写、扫描 PDF OCR 及能力配置/失败重试。
- **真实对话、附件、引用与检索（03a/03b/03c、15、19）**：备考线程真实 AI SDK 运行时、流式输出/停止/重试、模型切换并保留上下文；本地 KaTeX、公式降级与安全渲染；附件（图片、TXT/MD、PDF 文字层、PPTX）可点击、拖拽或粘贴添加，图片经模型视觉能力理解，文本资料由显式检索读取；资料/段落/学习档案统一 `@` 引用、出处与防注入；每工作区可新建/编辑学习档案并持久化。
- **预设、技巧、灵感与检索权限（04、05、10、15、16）**：5 个可编辑/复制/恢复默认的内置预设（通用、数学、语言、计算机、水课）、自定义 CRUD 与本地 JSON 导入导出、1–3 个置顶、对话即时切换与默认模型覆盖；技巧页签含 10 个内置技巧（自动触发工具或手动调用、启停、CRUD、导入导出）；每日灵感按默认模型生成 3–5 条并按本地日缓存 `inspiration.json`，支持换一批、取消、失败重试与无模型引导；预设工具权限门控资料检索和绘图/产物写入，回答按显式引用给出处。
- **工具型对话内容、产物与探索骨架（16、17、18、20）**：对话可渲染本地/消毒后的 Mermaid、SVG、函数图、几何图并保存为工作区产物；右侧栏实时查看图片、Markdown、HTML 沙箱、PDF canvas、笔记/学习档案/产物/资料库来源与消化产物，可折叠调宽；CodeMirror 6 Markdown 编辑器支持新建/编辑/实时预览/保存/版本冲突/未保存离开确认，应用关闭握手会保护未保存草稿。**探索模式 v1 仅提供骨架**：可管理工作区并显示「探索模式 · 即将上线」空态，不开放对话、预设或策略；这是唯一有意保留的未开放功能。
- **兼容性与限制**：未配置模型或未启用视觉/音频能力时，对应资料导入后进入可重试失败并显示中文原因；仍未注册处理器的类型提示「尚未接入该类型的消化器」。真实厂商模型的 OCR/ASR 质量与真实 Key 未做真机验收（自动化用本机 mock），具体覆盖边界见「验收边界与已知限制」。

## 环境要求（先看这里）

- **Windows 桌面会话 + Node.js >= 22.12**：`package.json` 声明 `engines.node >= 22`，锁定的 Electron 44.10.2 实际要求 `>= 22.12.0`，不要使用 Node 16/旧版 Node 22。已在 Node **22.24.0** 上验收；Node 24 也可用。`node -v` 应为 `v22.12+`（推荐 `v22.24.0`）。真机冒烟与验收依赖全局 `fetch` / `WebSocket`、Electron 和原生窗口能力。
- **pnpm 11.22.0**：仓库未写 `packageManager`，不会替新环境自动选版本；尚未安装时先执行 `npm install -g pnpm@11.22.0`（或通过团队版本管理器），再确认 `pnpm -v` 为 `11.22.0`。依赖安装、构建、启动、验收都在仓库根目录执行。

```powershell
# 仅当前施工机默认 node 不是所需版本时先切换；其他机器按自己的安装位置配置
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node -v                 # 预期 v22.24.0（或兼容的 Node 24）
pnpm -v                 # 预期 11.22.0
```

## 安装依赖

```powershell
pnpm install
```

- 依赖版本已精确锁定：`package.json` 中直接依赖均为精确版本（无 `^`/`~`），传递依赖由 `pnpm-lock.yaml` 锁定。请勿手工升级 Electron 或其他核心依赖。
- Electron 锁定为 `44.10.2`。Electron 44 没有 postinstall 脚本，`pnpm install` 不会在这里显式下载其可执行文件；首次 `import 'electron'` / `require('electron')`（例如首次 `pnpm dev` / `pnpm start` / 真机验收）时才运行其 `install.js`。本机验收环境已命中缓存；**新环境或缓存缺失时会通过 `@electron/get` 联网下载并解压 `electron.exe` 到 `node_modules/.pnpm/electron@44.10.2_*/node_modules/electron/dist/`**，因此首次真机运行需要网络、可用镜像或预先预热缓存。若下载失败，先修复网络/镜像再删除并重装 `node_modules`。
- `pnpm-workspace.yaml` 的 `onlyBuiltDependencies` 仅列出 `electron`、`esbuild`，`allowBuilds` 放行 `esbuild`，以免其他包执行任意脚本。
- 本机 npm registry 配置为 `https://registry.npmmirror.com/`（环境说明，不是仓库内 `.npmrc` 的强制项；换环境时请自行配置可用的 npm registry）。

## 常用脚本

以下命令在仓库根目录、已切换到 Node 22 的终端中运行：

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` | 构建主进程、preload 与 digest worker，启动固定端口 `http://localhost:5173` 的 Vite 开发服务器，再启动 Electron 加载该地址；退出 Electron 会一并关闭 Vite。需先关闭其他应用实例并确保 5173 未被占用；默认读写正式数据目录，演示请按「演示数据与演示路径」隔离 |
| `pnpm build` | 用 esbuild 构建主进程、preload、digest worker 到 `dist-electron/`，再用 Vite 构建渲染层到 `dist/renderer/` |
| `pnpm start` | 先执行 `npm run build`，再以生产模式启动 Electron |
| `pnpm typecheck` | TypeScript 严格模式类型检查（`tsc --noEmit`） |
| `pnpm test` | 运行全部 Vitest 测试（后端持久化、个人资料头像与模型配置/BYOK、凭据存储、提供者适配器、待办与计时存储及领域规则、计时引擎与控制器、白噪音存储/播放器/控制器/界面集成与重启持久化、资料库存储结构一致性与页面集成、本地消化 TXT/MD/PDF/PPTX 解析与 worker 资源/取消边界、模型驱动消化扫描 PDF OCR/图片理解/音视频转写与能力/失败重试、OMML 结构化转换、SafeMarkdown 限制/缓存与真实 KaTeX 排版/无效公式降级/公式预算/离线渲染、对话线程仓库/领域与状态存储/运行生命周期/Mock 运行时/对话 IPC 与流事件、渲染层对话流程与 Markdown/公式流式渲染、预设存储/CRUD/内置保护/导入导出/置顶校验/提示词与运行时请求、预设管理页与对话预设切换、退出协调、IPC 契约与全通道发送方校验、preload 与首帧主题、窗口安全、窗口控制、关窗握手、设计令牌与对比度、标题栏、侧边栏视觉、主页骨架与置顶预设、可访问性、待办页、计时页、资料库页、个人页、学习统计聚合与统计页/样式隔离、个人页统计卡片与跨页集成）。 |
| `pnpm verify` | **本地静态与单测/构建门禁**：依次执行 `typecheck`、`test`、`build`（`finish` 门禁会运行；也可启用 `.githooks/pre-push`）。**不运行任何 Electron 真机验收**；真机矩阵见下文「全量验收入口」 |
| `pnpm smoke` | 完整真机冒烟（`node scripts/smoke.mjs`）：隔离临时数据目录启动真实 Electron，验证启动/路由、首帧主题、CSP、preload、工作区 CRUD、真实主页与对话；对话前自动启动本机 `127.0.0.1` mock OpenAI 模型，经真实 AI SDK 运行时流式对话并清理临时配置。输出页面截图，详见「真机冒烟与截图」 |
| `pnpm smoke:keyring` | Windows 真机凭据管理器冒烟（`node scripts/smoke-keyring.mjs`）：先运行 `pnpm build`（或 `pnpm verify`），再用 Electron 44 + `@napi-rs/keyring` 对真实 Windows Credential Manager 执行保存/读取/清除/删除探针并清理；要求 Windows 桌面会话与 Credential Manager 可用 |
| `pnpm package:win` | 先构建再打包 Windows x64：在 `release/` 生成 NSIS 安装包、免安装 zip 与 `win-unpacked/`；详见下文「Windows 打包与安装」 |
| `pnpm package:win:dir` | 只生成免安装目录 `release/win-unpacked/`（不生成安装包/zip） |
| `pnpm verify:packaged` | 启动 `release/win-unpacked/study-workbench.exe`，用隔离数据验证打包后的主页、快照、本地消化 worker 与原生 keyring；可用 `node scripts/verify-packaged.mjs --exe <exe>` 验安装后的 exe |
| `node scripts/smoke.mjs --help`、`node scripts/verify-*.mjs --help` | 查看真机冒烟/各验收入口的用法与参数；16 个源码运行验收入口 + 1 个打包产物入口（`scripts/verify-packaged.mjs`）的清单与构建前置见「全量验收入口」 |

`scripts/dev.mjs`、`scripts/build-main.mjs` 与 `scripts/smoke*.mjs`、`scripts/verify-*.mjs` 都是 Node ESM 入口，以仓库已安装的 Electron/依赖运行，不新增 npm 依赖；`pnpm build` 内部通过 `npm run` 串联主进程与渲染进程构建。票据状态见 `docs/agents/ticket-lifecycle.md`。

## Windows 打包与安装（ticket 28）

当前仅支持 **Windows x64**；安装包**未做代码签名**，也不配置自动更新。先完成 `pnpm install` 并确保 Node 22 在 PATH 中，然后：

```powershell
pnpm package:win        # 先构建，再生成 NSIS 安装包 + 免安装 zip
pnpm package:win:dir    # 只生成 release/win-unpacked/（不生成安装包/zip）
```

产物都在 `release/`（已加入 `.gitignore`，不提交 git）：

| 产物 | 说明 |
| --- | --- |
| `release/study-workbench-setup-0.1.0-x64.exe` | NSIS 安装包（约 145 MiB）：按当前用户安装，可选安装目录，创建桌面与开始菜单快捷方式；安装目录里有 `Uninstall study-workbench.exe` |
| `release/study-workbench-0.1.0-x64.zip` | 免安装 zip（约 185 MiB）：解压后直接运行 `study-workbench.exe` |
| `release/win-unpacked/` | 未压缩的免安装目录（`study-workbench.exe` 所在目录） |
| `release/*.blockmap` | electron-builder 生成的更新块信息；当前未启用自动更新，可忽略 |

- **版本号**来自 `package.json`（当前 `0.1.0`）；界面里的 `v1.0 · 本地优先` 是产品显示的代际标签，不决定安装包版本。
- **默认镜像**：`scripts/package-win.mjs` 在未设置环境变量时，把 Electron 与 electron-builder 二进制下载默认指向 npmmirror，避免 GitHub 超时；如需自定义镜像，可在运行前设置 `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR`。首次打包会下载约 150 MB 的 Electron 与 NSIS/7zip 工具；本机再次打包会使用缓存。
- **打包内容**：`build.files` 只收 `dist/`、`dist-electron/`、`package.json` 与生产依赖，并递归排除依赖里的 `.ts/.tsx/.mts/.cts/.mdx/.map`、`*.test.*`/`*.spec.*` 与 `docs/doc/tests/test/__tests__/__mocks__/examples/example` 目录（保留运行时必需的 `src/*.js`）。`.md` 只排除 README/CHANGELOG/SPEC/SKILL 等文档名，保留 `LICENSE*`/`NOTICE*`/`COPYING*` 许可证声明；`verify-packaged.mjs` 会扫描 `resources/app` 并对上述非运行时文件断言，同时统计文件数/体积。
- **安装**：双击 `study-workbench-setup-0.1.0-x64.exe` → 如出现 SmartScreen（未签名）选「更多信息 → 仍要运行」→ 选择安装目录 → 安装 → 可从桌面/开始菜单启动。
- **卸载**：Windows 设置 → 应用，或运行安装目录里的卸载器；卸载会移除程序与快捷方式，但**保留应用数据**（`deleteAppDataOnUninstall=false`）。
- **实测边界**：自动化已覆盖静默安装/卸载、`/D` 指定临时安装目录、桌面/开始菜单快捷方式创建与清理，以及安装后 exe 的启动验证；**图形向导逐屏点击、手动选择安装路径、跨版本覆盖升级尚未自动化/人工验证**，首次使用建议按上面步骤走一遍。
- **数据目录**：打包版与源码运行使用同一默认 `app.getPath('userData')` 数据根（本机为 `%APPDATA%\香香软软小南梁专属可爱学习大集吧\workbench-data`），安装不会迁移或清空已有数据；`STUDY_WORKBENCH_DATA_DIR` 隔离语义不变。
- **验证打包产物**（隔离临时数据，不读写正式数据）：

```powershell
pnpm verify:packaged
node scripts/verify-packaged.mjs --out-dir docs/evidence/ticket-28
node scripts/verify-packaged.mjs --exe "C:\Program Files\study-workbench\study-workbench.exe"
```

验收脚本会检查：主页标题与渲染层隔离、`window.workbench.getSnapshot()`、本地 Markdown 消化（digest worker + `pdfjs-dist`/`fflate`/`fast-xml-parser`）、原生 `@napi-rs/keyring` 创建/删除临时模型配置且 `models.json` 无明文 Key；临时配置/凭据与隔离数据目录会在结束时清理。

维护备注：打包配置在 `package.json` 的 `build` 字段；当前 `asar: false`（让 digest worker 与原生模块按真实文件路径加载，日志会提示 asar 警告，这是有意取舍）、`npmRebuild: false`（使用预编译原生模块）；`pnpm-workspace.yaml` 中 `allowBuilds.electron-winstaller: false`（不用 Squirrel 安装器）。`electron-builder` 锁定 `26.18.0`，并用 `pnpm-workspace.yaml` 的 overrides 把 `app-builder-lib>@electron/get` 固定到 `3.1.0`（26.18 需要其中的 `ElectronDownloadCacheMode`，pnpm 默认解析到 3.0.0 会在准备 Electron 时崩溃）。待提交应用图标源为 `build/icon.svg`，产物为 `build/icon.png` 与 `build/icon.ico`。

## 演示数据与演示路径（隔离数据）

应用没有“一键灌入”的演示库，也不会用假待办/假计时/假科目装饰界面：**首次启动的空态就是设计行为**。打开即可用的内置内容只有 5 个预设（通用、数学、语言、计算机、水课）和 10 个技巧（讲解与推导、苏格拉底提问、费曼复述、出题机（出题+批改）、错题归因、对比表、思维导图、一页纸速记、双语精读、作文批改）。其余演示内容请用**独立的临时数据目录**、通过真实界面操作生成；不要设置到正式 `%APPDATA%` 数据目录，也不要把 `tests/fixtures` 或验收生成的数据当作产品预置。

```powershell
# 在仓库根目录的新 PowerShell 窗口中执行。仅当前窗口/进程继承该环境变量。
$demoDir = Join-Path $env:TEMP 'study-workbench-demo'
$env:STUDY_WORKBENCH_DATA_DIR = $demoDir
Write-Host "本次演示的隔离数据目录：$demoDir"
pnpm start                         # 先构建再以生产模式启动；也可用 pnpm dev
# 演示结束：关闭应用后取消隔离变量；确认不再需要该演示目录时再自行删除它
Remove-Item Env:STUDY_WORKBENCH_DATA_DIR
# Remove-Item -LiteralPath $demoDir -Recurse -Force   # 仅清理由你创建的演示目录
```

同一窗口再次 `pnpm start` 会复用该演示目录；新开窗口重做演示时重新设置 `$env:STUDY_WORKBENCH_DATA_DIR`（或用上面保留的路径）。需要全新演示时先确认应用已退出，再清空并重建这一个临时目录。`pnpm dev` / `pnpm start` 不加此变量时使用正式数据；所有验收脚本各自另用隔离目录，不会读取这里的演示数据。

推荐手工演示路线（无需真实厂商 API Key 也能完成大部分）：

1. **启动与空态**：进入 `#/home`，核对待办为空、计时为 `00:00` 且未选科目、统计为 0、灵感显示未配置模型引导；侧栏待办无假徽标。顶部显示数学/语言/计算机三个置顶预设与「快速开始」。
2. **打开内置预设/技巧**：进「预设与技巧管理」查看 5 个内置预设，复制或新建一个自定义预设、调整 1–3 个置顶；切到「技巧」页签查看 10 个内置技巧并试启停/复制/新建（无需模型即可看到管理与持久化）。回主页点击置顶预设或「快速开始」，应进入备考工作区对应的真实线程/预设。
3. **待办、计时与统计**：主页或待办页新增/完成/取消一条待办；计时页新增科目（如“高等数学”），用正计时开始数秒后暂停/继续/结束；回主页与 `#/stats` 查看同一真实记录驱动四卡/概览/趋势/科目占比。可切亮/暗主题验证持久化。
4. **资料库 → 消化 → 右栏预览**：在 `#/library` 点「导入文件」，选择仓库自带的 `tests/fixtures/digest/sample-notes.md`、`sample-notes.txt`、`sample-text.pdf`、`sample-slides.pptx`。这些是本机解析夹具，无需模型；等待消化完成后查看安全 Markdown/公式/页码/幻灯片定位。切回 `#/workspace`，在右侧栏打开对应文件或 `学习档案.md`，用「编辑」/「新建」体验实时预览、保存与未保存提示；版本冲突保护由自动化覆盖，也可在编辑器打开时从外部修改同名文件再保存来触发。`sample-malicious.md` 是安全回归样本，不建议用于展示；`scan-no-text.pdf`、图片、音频、视频消化需要配置模型及对应能力。
5. **白噪音与灵感（可选）**：计时页的「白噪音」面板只接受用户自己的本地音频（自行准备合法的 MP3/WAV/OGG 等文件），导入后可试播放、音量、切页保持、删除。灵感卡/`#/inspiration` 在未配置模型时展示引导；如本机已有 Ollama 或兼容端点，可在「个人 → 模型设置」配置为默认模型后再试灵感与真实对话。自动化使用的 `127.0.0.1` mock 模型服务只是验收夹具，不是应用内置演示服务。
6. **数据管理与清理**：`#/profile` 的「数据管理」应显示上述临时 `$demoDir`；可在此导出备份、打开目录或二次确认重置（只影响演示数据目录，不会删除 Credential Manager 条目）。演示后关闭应用并取消环境变量；不要删除仓库夹具或正式数据目录。

## 数据存储

所有数据保存在应用数据根目录内，不读写任意用户路径。

- 默认：`app.getPath('userData')/workbench-data`（Windows 下即 `%APPDATA%\<应用名>\workbench-data`）。
- 覆盖：启动前设置环境变量 `STUDY_WORKBENCH_DATA_DIR`（绝对路径或相对当前目录的路径），主要用于测试与隔离验收。

目录布局：

```text
<数据根>/
  settings.json                      # 主题、当前模式、各模式选中的工作区
  todos.json                         # 全局共享的待办清单（按日顺延由展示层计算）
  timer.json                         # 全局科目表、计时记录、计时设置与进行中的计时会话
  timer.json.bak-<时间戳>            # 仅在 timer.json 损坏/结构非法/版本不符/丢弃非法条目时自动生成的原始备份
  white-noise.json                   # 用户导入的白噪音清单：{ version: 1, tracks: [...] }
  white-noise.json.bak-<时间戳>-<序号> # 清单损坏/未知版本/非法或重复条目被丢弃时的唯一原始备份（wx 独占，不覆盖）
  white-noise/<音频 id><扩展名>      # 用户导入音频的原始字节副本（id 由后端生成，不保留/信任原始路径）
  white-noise/recovered-<时间戳>/    # 清单损坏/未知版本/部分非法或缺失时隔离未引用音频的目录（保留原始文件名与字节，不自动清理）
  profile.json                       # 本机昵称与头像元数据：{ nickname, avatar: null | { fileName, mimeType } }
  profile/avatar.<ext>               # 头像二进制（avatar.png / avatar.jpg / avatar.webp / avatar.gif，≤1 MiB，按魔数校验）
  models.json                        # 模型配置列表与默认模型（仅元数据，绝不保存 API Key）
  presets.json                       # 全局预设库与置顶预设：{ version: 1, presets: [...], pinnedPresetIds: [...] }
  presets.json.bak-<时间戳>          # 仅在 presets.json 损坏/格式非法时生成的原始内容唯一备份（不覆盖已有备份）
  skills.json                        # 全局技巧库：{ version: 1, skills: [...] }（10 个内置技巧 + 自定义技巧、启停/触发方式）
  inspiration.json                   # 每日灵感按本地日历日缓存：{ version: 1, dateKey, generatedAt, modelName, source, items }
  workspaces/
    exam/<工作区 id>/                 # 备考模式工作区
      workspace.json                 # id / name / mode / createdAt / updatedAt
      学习档案.md
      library/
        library.json                 # 资料库清单：唯一事实来源与提交点
        INDEX.md                     # 派生索引文件（可按清单重建/修复）
        sources/<资料 id>/<文件名>    # 源文件原始字节
        digested/<资料 id>.md        # 消化产物（仅 done 条目可见）
      artifacts/                     # 工作区产物文件（绘图保存、Markdown 新建/编辑、导出等）
      attachments/<附件 id>          # 聊天附件的原始字节；消息只持久化附件元数据，不存 base64
      threads/
        threads.json                 # 该工作区的对话线程与消息：{ threads: [], activeThreadId: null }（初始空状态，访问/持久化时创建）
        threads.json.bak-<时间戳>    # 仅在 threads.json 损坏/结构非法时生成的原始内容唯一备份（不覆盖已有备份）
    exploration/<工作区 id>/          # 探索模式工作区，布局与备考一致
      ...
```

### 工作区与待办存储

- 工作区由 `workspaces/<mode>/<id>/` 组织；`id` 由后端生成并校验为安全片段，工作区名称只作为显示文本保存、不参与路径拼接，因此不存在路径穿越。
- 首次启动且备考模式没有工作区时，后端自动创建并选中「默认工作区」。
- 资料库归属具体工作区（`workspaces/<mode>/<id>/library/`，含索引文件 `INDEX.md`），不是脱离工作区的全局数据；`artifacts/` 存放该工作区的产物文件，`学习档案.md` 为该工作区的学习档案。
- 备考 / 探索两模式的工作区、对话线程、资料库、消化产物与产物文件、学习档案互相隔离；主页、待办、计时、个人资料与模型配置、学习统计、每日灵感、个人与主题等全局数据共享，资料库入口打开当前工作区的资料库。
- 后端按模式作用域提供工作区 CRUD：创建 `{ mode, name }`，重命名 `{ mode, id, name }`，删除 `{ mode, id }`，选中 `{ mode, id }`，切换模式 `{ mode }`，切换主题 `{ theme }`。重命名、删除、选中请求必须携带模式，后端校验工作区属于该模式，跨模式访问会被拒绝（错误含「工作区不存在」）。
- 写入采用临时文件 + 重命名的原子替换（`settings.json`、`profile.json`、`models.json`、`presets.json`、`skills.json`、`inspiration.json`、头像文件、工作区元数据、`todos.json`、`timer.json`、`threads.json`、`white-noise.json` 等）；损坏的 `settings.json` 会回退为默认设置并重写。`todos.json` 若损坏、版本不符或包含非法条目，会先把原始内容另存为同目录唯一的 `todos.json.bak-<时间>` 备份，再写回规范化数据；备份失败时不会覆盖原文件。`presets.json` 损坏/版本或字段非法时同样先备份为唯一 `presets.json.bak-<时间戳>` 再重置为 5 个内置默认预设，所有预设写入先落盘成功后才更新内存，写失败不污染内存/原文件。技巧库按同一事务口径持久化，损坏时备份并恢复内置技巧。
- 待办按创建日 `createdOn` 与完成日 `completedOn` 记录（均为本地日历 `YYYY-MM-DD`），是否完成、是否顺延由展示层按所查看日期计算；渲染层在本地午夜自动刷新“今天”，不发送任何通知或提醒。

### 对话线程存储（`threads.json`，ticket 03a）

- 对话线程与消息按工作区/模式隔离保存于 `workspaces/<mode>/<工作区 id>/threads/threads.json`，结构为 `{ threads: ChatThread[], activeThreadId: string | null }`，初始空状态为 `{ "threads": [], "activeThreadId": null }`（文件缺失时读取按空状态处理，访问/首次持久化时创建）。线程含 `id`、`title`、`createdAt`、`updatedAt`、`messages`，消息含 `id`、`role`（`user` / `assistant`）、`content`、`status`（`complete` / `streaming` / `stopped` / `error`）、`createdAt`，助手消息另含 `attempt`（从 1 起、重试递增）、`replyToMessageId` 与可选的 `errorCode` / `errorMessage`。备考 / 探索两模式及不同工作区之间互不可见；探索模式界面仍保持「探索模式 · 即将上线」占位，不创建或显示对话线程。
- **遗留 `streaming` 消息恢复**：助手消息在发送/重试时先以 `status: 'streaming'` 落盘，生成结束后写入终态。若上次生成期间崩溃或终态写盘失败，磁盘上可能残留 `streaming` 消息；载入时统一规范化为可重试的 `stopped` 终态（保留已落盘的部分内容），并把规范化后的状态写回 `threads.json` 持久化，避免重启后线程永久停留在「正在生成」而无法输入或重试。当前会话内终态写盘失败会立即把该消息恢复为带可读中文错误的 `error` 终态并广播 `message-updated`（同时尝试再次写盘；若再次写盘仍失败，则在缓存中以恢复终态覆盖自愈，后续成功写盘会把恢复终态合并落盘；若未再成功写盘而直接重载/重启，磁盘残留的 `streaming` 会按上述遗留恢复规则规范化为 `stopped`，不会保留此前的 `error` 文案），无需重启即可重试或继续发送；无活动运行的孤儿 `streaming` 消息在停止操作时也会修复为 `stopped` 并持久化广播。无效的 `activeThreadId` 同样在载入时归一化为有效线程或 `null`。
- **损坏/非法文件恢复**：`threads.json` 不可解析、结构非法（非对象、缺少 `threads` 数组、线程/消息字段缺失或类型非法、重复/空 id 等）时，先将原始字节备份为同目录唯一文件 `threads.json.bak-<时间戳>`（`wx` 独占创建，冲突时追加 `-1`、`-2` 等序号，不覆盖已有备份），再以临时文件 + 重命名原子写入空状态并输出警告；备份失败时拒绝覆盖原文件，读取阶段非 `ENOENT` / JSON 语法的 I/O 错误（如 `EACCES` / `EBUSY`）原样抛出而不是当成空文件覆盖。线程仓库现已统一复用 ticket 23 的共享 `src/main/backend/fs-store.ts` 内核（`readJsonFile` / `writeJsonAtomic` 等）：原子写临时文件策略、损坏备份轮转、读取容错与串行写队列不再另立实现。
- 写入失败不污染内存：显式变更先构造新状态并写盘成功后才发布到内存与返回快照；运行中的流式增量与终态提交由状态存储统一版本化/串行化提交，写盘失败时回滚该消息的 live delta 并立即恢复为可重试终态（或进入可自愈的内存恢复态），保留其它线程已累积的流式增量内容，磁盘、内存与广播事件保持一致；若恢复终态再次写盘失败，则以内存自愈态覆盖展示，后续成功写盘会合并落盘；未再成功写盘而直接重载/重启时，磁盘残留的 `streaming` 会由载入归一化恢复为 `stopped`。

### 计时存储（`timer.json`）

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
- **正常关闭窗口/退出**：主进程通过固定事件通道 `timer:app-close-request` 请求渲染层把进行中的计时在退出时刻暂停并落盘；渲染层落盘成功后调用 `timer:confirm-close` 确认，主进程随即销毁窗口。若渲染层落盘失败则**不得确认关闭**，由主进程 1.5 秒超时兜底 `pauseRunningTimerForClose` 暂停存储后再销毁窗口（兜底暂停本身另有 500ms 独立超时，失败仍销毁窗口，交由异常恢复兜底）。重开显示已暂停，累计时长只到退出时刻；关闭期间不会计入，到期的倒计时/番茄钟也不自动结算或补写记录。
- **异常退出**（崩溃/强杀）：运行中的会话会周期性落盘心跳 `lastActiveAtMs`；重开载入时残留 `running` 会话安全折算为 `paused`（暂停到 `lastActiveAtMs`，缺失则回退到最后一次落盘的运行锚点 `runAnchorMs`），不按重开时间补算、不自动推进阶段、不补写记录；应用仍打开时的切页/最小化继续计时与番茄钟自动轮转不受影响。
- **载入备份与规范化**：`timer.json` 不存在时使用默认空状态且不创建文件/备份；首次写入才创建。载入时先校验 `version === 1`；文件不可解析、结构非法、版本不符，或有非法科目/记录/设置/会话被丢弃/规范化时，先把原文件完整复制为同目录唯一备份 `timer.json.bak-<时间戳>`（不覆盖已有备份），再以临时文件 + 重命名原子写入规范化后的 `timer.json`；若备份失败则拒绝覆盖原文件并中止载入。
- **后端校验**：写通道不接受渲染进程绕过规则——提交记录时校验科目存在、日期等于 `startedAt` 本地日、有效秒数不超过起止时间（+1 秒容差）且倒计时/番茄钟不超过当前设置对应配置时长；活动会话按模式校验字段一致性（正计时/倒计时/番茄钟各自时长字段、`phase`、`round`、`phaseStartedAt >= startedAt`），模式时长必须处于 1–600 分钟合法区间且与当前设置对应配置一致，并校验时间戳边界（运行锚点 `runAnchorMs >= phaseStartedAt` 且不超过当前时间 +5 秒容差，`lastActiveAtMs` 位于 `[startedAt, 当前时间 + 5 秒]`，倒计时/番茄钟阶段 `accumulatedMs` 不超过阶段时长 +1 秒容差），防止超大时长或损坏时间戳绕过上限；任一非法载荷整体拒绝且不改内存/文件。载入时对历史记录豁免科目存在性与配置时长校验，保留已删除科目的历史记录与统计口径。

### 白噪音存储（`white-noise.json`，ticket 08）

- 白噪音**只播放用户导入的本地音频**，不内置、不合成任何音频；应用数据目录只保存导入后的原始字节副本与元数据，不记录或信任原始文件路径。
- 清单位于 `<数据根>/white-noise.json`（`{ version: 1, tracks: WhiteNoiseTrack[] }`，条目字段 `id`、`name`、`extension`、`mimeType`、`size`、`importedAt`）；音频副本位于 `<数据根>/white-noise/<id><扩展名>`，`id` 由后端生成并满足 `wn_…` 安全格式，原始文件名只作为展示文本保存，不参与路径拼接。
- **路径与安全边界**：后端复用 `src/main/backend/safe-fs.ts` 的 `SafeStoreFs`（错误文案针对白噪音自定义），以数据根为根目录，对 `white-noise/` 目录、`white-noise.json` 与每个音频文件在读取、写入、删除前逐级用 `lstat` 拒绝符号链接 / Windows 重解析点（junction），并用 `realpath` 二次确认解析后仍位于数据根内；发现链接或越界路径直接拒绝，绝不跟随链接读取或删除外部文件。
- **读取校验先于整文件读入**：`readWhiteNoiseAudio` 在读取内容前先做安全路径解析与 `lstat`/`stat`，拒绝缺失、非文件、空文件、超过 50 MB、与清单记录大小不一致的音频，再 `readFile` 并再次核对大小；返回 `{ id, name, mimeType, bytes }`（不返回任意路径）。错误信息为中文可读原因（如「音频文件不存在，请删除后重新导入」）。
- **清单备份、恢复隔离与规范化**：清单缺失时启动为空列表且不创建文件；清单 JSON 损坏、结构非法、未知版本，或包含部分非法/重复条目时，先用 `SafeStoreFs.backupFile` 以 `wx` 独占写入同目录唯一备份 `white-noise.json.bak-<时间戳>-<序号>`（序号从 1 递增、不覆盖旧备份），再把未被规范化后清单引用的顶层音频文件安全移入隔离目录 `white-noise/recovered-<安全时间戳>/`（保留原始文件名与字节；目录名冲突依次加 `-2` 至 `-100`，不覆盖、不移动 `*.tmp`），随后以临时文件 + 重命名原子写回规范化后的清单并输出 `console.warn` 恢复告警；清单缺失但已有音频时同样不删除音频、不创建清单，全部隔离保留。备份/隔离/写回任一步失败都会拒绝启动并保留原清单与原音频，不会覆盖未备份清单或丢弃音频副本。
- **写入失败保护**：导入通过串行队列执行，单个音频写入失败只把该文件放入 `skipped`（`写入音频文件失败`）且不留残留文件；清单写入失败时回滚本批已写音频并抛出可读错误，原清单与既有列表不变；删除先提交清单（提交点）再 best-effort 清理音频文件，删除文件失败不改变已提交的列表。
- **启动对账**：仅在清单存在且完全规范、无需恢复或丢弃条目时，扫描 `white-noise/` 顶层并清理未被清单引用的音频扩展名孤儿文件与残留 `*.tmp` 文件，保留被引用文件、无关文件与所有 `recovered-*` 隔离目录；扫描/对账前同样逐项做安全路径校验，顶层出现符号链接直接拒绝启动，不跟随链接读取、移动或删除。清单恢复/缺失的启动不做破坏性孤儿清理（仅隔离保留），因此恢复路径不会永久删除用户导入的音频副本。
- **上限**：单文件 50 MB、单批总计 200 MB、单批最多 50 个文件（`src/shared/white-noise.ts` 的共享常量；渲染层读前预检 + 主进程权威校验），超限、格式非法或魔数不匹配的文件逐项进入 `skipped`，不影响同批合法文件与已有列表。

### 资料库存储一致性（ticket 12）

- `library.json` 是唯一事实来源与提交点，`INDEX.md` 是派生文件：索引写入失败只记录警告、不回滚清单，启动或读取索引时按清单比对并重建/补齐。清单结构校验版本 `1`；解析失败、未知版本或含无效/重复条目时，先把原始文件备份为 `library.json.bak-<时间戳>-<序号>`（唯一文件名，`wx` 独占创建，序号从 `-1` 起），备份失败或未知版本时保留原文件不覆盖；`library.json`、`workspace.json`、`settings.json` 的 `EACCES`/`EBUSY` 等读取错误会原样报错而不是当成空库覆盖（仅 `ENOENT`/`JSON` 语法错误按缺失/损坏处理）。
- 崩溃与启动对账：导入先写源文件再原子写清单加入条目（清单提交前留下的孤儿源文件目录由启动 GC 清理）；删除先写清单去掉条目（提交点）再尽力清理源文件/消化产物；重命名先提交清单 `title`/`fileName`（提交点），再 best-effort 同步源文件物理名，失败只告警并由下次启动对账收敛（含 Windows 大小写-only 重命名）；重新消化先写清单为 `digesting`，旧产物在开始后 best-effort 清理、失败由覆盖或启动 GC 兜底，提交 `done` 后才可读。启动顺序为安全目录 → 读/校验清单 → `digesting` 恢复为 `failed` 并清理残留产物 → 源文件对账 → 清理无引用孤儿、遗留临时文件与历史 `.trash`（仅迁移清理，之后不再写入 `.trash`）→ 必要时重建 `INDEX.md`；单条目清理/对账失败只记录警告并继续处理其他条目。
- 所有资料库文件读写都经 `safe-fs.ts` 的 `resolveSafePath`：除词法越界检查外，还通过 `lstat` 拒绝路径上的符号链接/Windows 重解析点（junction）并用 `realpath` 确认解析后仍位于当前资料库根目录内；源文件预览、系统打开/定位、重命名、删除、消化产物读写、孤儿清理都走同一套边界校验。校验在每次文件操作前执行，不构成内核级的事务隔离（本机恶意并发替换仍属于操作系统层 TOCTOU 风险）。
- 资料库条目字段：标题、类型（PDF / TXT / Markdown / 图片 / PPTX / 音频 / 视频）、导入日期、消化状态、简短说明/关键词（消化器返回后写入）、源文件与消化产物位置链接；未完成消化时索引中标记「未生成」，不会产生失效链接。

### 资料库（ticket 12）

- 资料库归属于当前选中的工作区；未选择/创建工作区时页面引导先在侧边栏选择或新建。切换工作区或模式后只显示该工作区自己的资料，互不可见。
- 导入方式：`导入文件` 按钮（根据扩展名多选过滤）、`导入文件夹` 按钮（递归读取文件夹内的文件）、拖拽文件或文件夹到资料库区域、直接粘贴剪贴板里的截图（自动命名为 `粘贴截图-日期-时间.png`）。支持格式：PDF、TXT、MD/Markdown、图片（png/jpg/jpeg/gif/webp/bmp/svg）、PPTX、音频（mp3/wav/m4a/aac/ogg/flac）、视频（mp4/mov/webm/mkv/avi）。
- 导入上限（`src/shared/library-limits.ts`，渲染层读前预检 + 主进程权威校验）：单文件 `50 MB`、单批总计 `200 MB`、单批最多 `500` 个文件、单个文件夹最多导入 `500` 个文件、单次拖拽最多遍历 `2000` 个条目且目录深度不超过 `32`；单文件读取失败或超限只跳过该文件并继续导入其余文件，不中断整批。主进程 `importFiles` 复用同一组限额常量：超出单批数量 / 单文件大小 / 单批累计大小的项逐项进入 `skipped`（`LIBRARY_IMPORT_SKIP_REASONS` 给出原因），只写入通过校验的文件并把实际写入字节计入批量上限。批量导入中不支持、超限或读取失败的项会被跳过（同名导入不跳过，而是自动追加「 (2)」等序号），提示中汇总跳过数量与原因（最多展示前 3 条详情）；源文件保持原始字节。
- 后端读取上限：`readSource` 单份源文件不超过 `50 MB`、`readDigest` 消化产物不超过 `20 MB`、`readIndex` 索引不超过 `5 MB`（超限返回带「读取上限」的明确错误，不再无上限返回完整字节）；预览层另对大于 `10 MB` 的源文件直接提示用系统默认应用打开，不整包载入渲染层。
- 源文件按原始字节保存在 `library/sources/<资料 id>/<文件名>`，重命名只改 `library/sources/<资料 id>/` 内的文件名并保留扩展名，重名（不区分大小写）与非法文件名会被拒绝。删除需要确认，并同步删除对应源文件、消化产物与索引条目。
- 详情区可切换「消化产物」与「源文件预览」：文本/Markdown 直接显示 UTF-8 原文，图片/PDF/音频/视频使用本地 Blob 预览（不加载网络资源），PPTX 提示用系统默认应用打开；消化产物同时提供安全渲染视图（标题、表格、公式、列表、引用、代码块与图片位置占位；公式经本地打包 KaTeX 真实排版、不执行原始 HTML、不加载网络资源）与复制 Markdown 原文（`navigator.clipboard.writeText`，失败时回退 `execCommand('copy')` 并在异常时清理临时节点、恢复焦点与选区），v1 不提供直接编辑消化产物入口。源文件大于 `10 MB` 时不读取进渲染层做内嵌预览，提示改用「用系统默认应用打开」。
- 源文件可「用系统默认应用打开」或在资源管理器中定位；这两个操作由主进程解析出位于当前资料库内的绝对路径后调用 Electron `shell`，渲染层拿不到任意路径。
- 消化管线：`src/main/backend/digest.ts` 定义 `DigestProcessor` / `DigestResult` / `DigestProcessorRegistry`（按资料类型注册），处理器签名为 `digest(input, options?: { signal: AbortSignal; timeoutMs: number })`（第二参数可选，兼容旧处理器）；调度由 `src/main/backend/digest-scheduler.ts` 的 `DigestScheduler` 负责：并发上限默认 `2`（可配置 `1-32`）、单任务超时默认 `120000 ms`（可配置 `1-1800000 ms`）。`FileLibrary` 状态机为 `digesting`（消化中）→ `done`（已完成）或 `failed`（失败，可重新消化）；导入后自动进入消化并持久化状态；若应用在消化中被关闭，重启后该条会恢复为可重试的失败状态并清理残留产物。
- 取消与重新消化：删除条目、删除工作区或 `dispose()` 会中止在途任务（`AbortController.abort`），并尽量等待任务收尾（忽略取消/超时信号的处理器最多等待 `500 ms` 宽限）后再释放并发槽位与清理源文件/工作区；若失控处理器超过宽限仍不返回，槽位会释放，此时并发上限仅为尽力约束而非绝对保证。资料消化中会拒绝重命名，避免与在途处理器使用的旧路径冲突。开始重新消化前会取消残留任务并先持久化 `digesting`，随后以 best-effort 清理旧消化产物（清理失败可能短暂残留，由启动 GC 兜底）；`digesting`/`failed` 状态不引用任何旧产物，若重新消化失败，条目为 `failed` 且不会展示旧产物，可再次「重新消化」。`main.ts` 通过 `openWorkbenchStore` 的 `digestProcessors` 注入本地解析器（ticket 13，见下节）；ticket 14 又在生产入口显式启用 `modelDigest: {}`，为图片、音频、视频补充模型处理器，并只在本地 PDF 处理器报 `PDF_NO_TEXT_LAYER` 时为扫描 PDF 回退视觉 OCR。未配置默认模型、模型未启用相应能力、凭据缺失或调用失败时，这些类型进入可重试的 `failed` 并显示可读中文原因；真正没有注册处理器的扩展名才显示「尚未接入 <类型>（<扩展名>）类型的消化器」。界面在存在消化中条目时轮询刷新状态（从 300 ms 逐步退避至 2000 ms；刷新失败显示可重试提示并保留上次快照）。
- 退出与崩溃一致性：`src/main/shutdown.ts` 提供可复用的 `ShutdownCoordinator`（单次执行、防重入、每任务独立超时与错误隔离），`src/main/quit-coordinator.ts` 的 `createQuitCoordinator` 负责可单测的接线，主进程 `before-quit` 是唯一退出入口：先阻止默认退出并等待已注册清理任务完成后再调用 `app.quit()`；当前每一类资源各有独立 5 秒超时，包括工作区文件监听、主页预设入口、对话服务、每日灵感、计时存储、产物服务、资料库、预设库、技巧库与白噪音存储（见「退出协调与关窗握手共存」）。正常关窗时暂停计时走独立的窗口关窗握手（见「计时存储」与「安全边界与架构」），两条路径职责分离、不重复注册退出监听器；新增资源统一接入退出协调器。消化结果写盘或清单提交失败会以 best-effort 清理已写产物并转为可重试失败状态，遗留文件由启动 GC 清理；警告通过 `onWarning`（默认 `console.warn`）输出，并可由 `FileLibrary.getWarnings()` 读取。

### 本地消化（ticket 13）

- 入口与执行模型：`src/main/backend/digest/local-processors.ts` 导出 `createLocalDigestProcessors()`，在 `src/main/main.ts` 接入 `openWorkbenchStore` 的 `digestProcessors`；仅注册 TXT/MD、PDF（文字层）、PPTX。主进程通过 `SafeStoreFs.readFileBytes` 经 `DigestInput.readSource` 安全读取源文件（仍受 `resolveSafePath` 符号链接/重解析点/大小上限约束），随后把字节转移给独立 `worker_threads`（`src/main/backend/digest/worker/`，构建产物 `dist-electron/main/digest-worker.mjs`；vitest 由 `tests/global-setup.ts` 预构建缓存）解析，worker 不持有任何文件系统入口；`AbortSignal`、超时、删除、重新消化与 `dispose()` 会立即终止 worker；worker 设堆/栈资源上限，解析器自身还设置页数、条目数、流解压与输出规模上限。产物写入/清单提交/索引更新仍由 `FileLibrary` 经 `SafeStoreFs` 原子完成。
- 依赖与决策：新增精确锁定版本 `pdfjs-dist@6.5.438`（legacy build + 内置 worker/字体与 cmap 资源）、`fflate@0.8.4`、`fast-xml-parser@5.12.1`；未升级 Electron 或其它核心依赖。PDF 采用 `pdfjs-dist` 的取舍、安全边界、已知限制与真实语料验证记录在 `docs/adr/0002-pdf-local-parsing.md`。
- TXT/MD：识别/保留标题层级、表格与公式；Markdown 保留标题、表格、`$...$`/`$$...$$`、图片引用位置与行尾硬换行（两个空格/反斜杠）；TXT 支持 UTF-8（含 BOM，回退 GB18030）与 UTF-16 LE/BE BOM，嵌套列表缩进保留为规范层级，制表符表格转 GFM，纯数学行/LaTeX 定界符规范化。
- PDF 文字层：对文字层做版面分析（非自研 PDF 对象/流解析器），保留多页结构与页码定位（`> 第 N 页`）、按字号识别标题、对齐文本识别表格、独立公式行转 `$$` 块，并记录图片位置（`> 图片位置：第 N 页 · 第 K 张（宽×高）`）；非法/加密/缺少文字层的扫描 PDF 失败并给出可读原因（扫描 PDF 暂不支持 OCR）；真实语料中内置 CJK 字体 `china-s` 的个别表格表头解码限制已如实记录在 ADR。
- PPTX：使用 `fflate` 按需解压（只解压所需 XML/rels，不解压/校验媒体条目，仅取关系目标名）与 `fast-xml-parser` 严格校验 XML 良构/根标签/闭合栈并拒绝 `DOCTYPE`/`ENTITY`；损坏的 `presentation.xml`/slide XML 会失败并给出包含部件名的可读原因。按演示文稿顺序输出幻灯片（`## 第 N 页幻灯片`）、标题层级、多级项目符号、表格、结构化 OMML 到 LaTeX 转换（至少 `sSup/sSub/sSubSup/f/rad/nary/d/func/limLow` 等，如 `E = mc^2`、`\frac{a}{b}`）以及图片位置（`> 图片位置：第 N 页幻灯片 · 第 K 张（名称/媒体）`）。
- 渲染与复用：`src/renderer/markdown/` 是共享的安全 Markdown 解析与渲染模块（`SafeMarkdown` 通过 `src/renderer/components/SafeMarkdown.tsx` 暴露，供 ticket 03b/18 等共享复用；约束见 `src/renderer/markdown/README.md`），不使用 `dangerouslySetInnerHTML`、原始 HTML 按文本显示、图片仅占位、链接不生成可导航 `href`；公式由精确锁定并本地打包的 `katex@0.19.1`（`katex/dist/katex.min.css` 在 `src/renderer/main.tsx` 引入，字体随 Vite 产物本地加载、无 CDN/远程字体/网络请求）在 `role="math"` 包裹内真实排版，`trust:false`、`throwOnError:true`、`strict:'ignore'`、`output:'html'`，并带输入长度/行数/节点数/块级与行内深度/链接深度限制及公式长度/数量/总字符/宏展开预算，无效或超限公式显示可读降级提示而非裸源码或未解析 `$`；`LibraryDigestView` 用 `useMemo` 缓存解析并用 `ErrorBoundary` 兜底，保留原始 Markdown 与「复制 Markdown 原文」，无编辑入口。
- 消化成功后由 `buildDigestMetadata` 生成简短说明与关键词并更新 `INDEX.md` 条目；失败/取消/超时遵循既有 `DigestScheduler` 契约，重新消化会重新生成产物。测试夹具位于 `tests/fixtures/digest/`（`scripts/generate-digest-fixtures.mjs` 薄入口 + `scripts/lib/digest-fixtures/` 确定性生成与校验），真机 Electron 验证脚本为 `scripts/verify-digest-ui.mjs`（薄入口 + `scripts/lib/digest-verify/`，集中选择器与严格 OMML 断言；说明、真实运行结果与截图见 `docs/evidence/ticket-13/fixtures-and-ui-verification.md`）。

### 模型驱动消化（ticket 14）

- **模型能力配置**：模型配置新增可选 `capabilities?: ('vision' | 'audio')[]`（`src/shared/domain.ts`、`src/shared/contract.ts`），随 `models.json` 持久化（旧文件缺失字段回退 `[]`，API Key 仍只存 Windows 凭据管理器）。个人 → 模型设置表单可勾选「视觉理解（图片识别 / 扫描件 OCR）」「音频转写（音频 / 视频）」，列表展示「消化能力」。未配置默认模型、能力未启用、缺少/读取不到 API Key、协议不支持音频转写或模型调用失败时，条目进入可重试 `failed` 状态并展示清晰中文原因，不崩溃、不泄露 Key，索引同步标记「未生成」。
- **处理器接入与类型化错误**：`src/main/backend/digest/model-processors.ts` 提供 `createModelDigestProcessors`（扫描 PDF OCR、图片、音频、视频）与 `withPdfOcrFallback`；`WorkbenchStore` 在显式开启 `modelDigest` 时补齐图片/音频/视频处理器（显式传入的处理器优先），本地 PDF 处理器仅在 `PdfDigestError.code === 'PDF_NO_TEXT_LAYER'` 时回退视觉 OCR（encrypted/invalid/取消/超时不回退，worker 协议透传 `errorCode` 保留类型）。`src/main/main.ts` 生产接入 `modelDigest: {}`；模型配置解析 `resolveDigestModel` 在串行队列内快照默认配置、能力与凭据，模型网络请求在队列外执行。模型客户端与 `provider-adapter` 共享 `src/main/backend/model-http.ts`（配置校验、状态分类、禁止重定向、超时/取消、受限响应体与 reader cancel/releaseLock）；PDF 输入校验与自有字节规范化统一在 `src/main/backend/digest/pdf/input.ts` / `bytes.ts`，源读取与错误归一统一在 `src/main/backend/digest/processor-utils.ts`。
- **模型客户端与 mock**：`src/main/backend/digest/model-client.ts` 的 `DigestModelClient`（`vision` / `transcribe`）+ `createProviderDigestModelClient` 实现 OpenAI 兼容视觉 `/chat/completions`（data URL 图片）与转写 `/audio/transcriptions`（multipart、`verbose_json` segments 解析为毫秒时间戳，无 segments 时按 text+duration 兜底），Anthropic `/v1/messages` 视觉（音频转写明确提示协议不支持）；响应上限 8 MB、超时/取消中止、`DigestModelError.code` 与 `ModelHttpError.kind` 类型化错误分类且不读取响应体防泄 Key；单次视觉请求最多 4 张图片且图片总大小 ≤16 MB；system prompt 声明资料为不可信输入以防 prompt injection。`createMockDigestModelClient` 提供确定性离线输出，测试 harness 默认注入 mock 模型客户端与可注入 fake 媒体抽取器，不访问真实网络/Key、不依赖本机外部二进制。
- **扫描 PDF OCR 与产物预算**：PDF 解析 worker（`src/main/backend/digest/worker/`）新增 `pdf-ocr-images` 流式任务，在 worker 内用 `pdfjs-dist` 提取页面内嵌图像并转 PNG（`src/main/backend/digest/pdf/ocr-images.ts`；RGB/RGBA/1bpp 手写 PNG 编码），按页发送并在主线程处理完成后 ack 再提取下一页，避免全量 base64 累积；上限 50 页、每页 8 图、单图 ≤16M 像素/PNG ≤8 MB、整份 PDF 总 PNG ≤32 MB；页面多图按 ≤4 张且 ≤16 MB 拆批调用视觉模型。产物保留 `> 第 N 页` 与 `> 图片位置：第 N 页 · 第 i 张（W×H）` 定位，模型消化产物 Markdown 总长度上限 `1,000,000` 字符（超限给出可读失败原因并可重试）。
- **图片与音视频**：图片经 `SafeStoreFs` 安全读取后送视觉模型（≤16 MB），产物保留 `> 图片位置：<fileName>` 定位；音视频经 `MediaAudioExtractor`（默认直通原始字节与 MIME 给转写端点）后调用转写模型，产物含 `> 来源：<fileName>（音频/视频）` 与每段 `> 时间戳：mm:ss - mm:ss`，`buildDigestMetadata` 已排除定位/时间戳/来源行，不污染摘要。**未引入 `ffmpeg-static`**：避免新增原生/大体积二进制与离线打包复杂度，常见容器由转写端点直接解析；如未来需要不支持容器的本地抽取，可注入 `MediaAudioExtractor`（`OpenWorkbenchStoreOptions.modelDigest.mediaExtractor`）接入 ffmpeg-static 或等价方案，无需改动处理器与自动化测试。
- **详情与索引复用**：模型产物写入与本地消化相同的 `digested/<id>.md`，自动更新 `INDEX.md`，由 ticket 13 的详情渲染视图、复制 Markdown 原文、失败原因展示与「重新消化」按钮直接消费，保留页码/图片/时间戳定位。
- **验证与证据**：自动化测试见 `tests/backend/model-digest.test.ts`、`tests/backend/model-digest-rework.test.ts`、`tests/backend/fake-model-server.test.ts` 与 `tests/renderer/model-digest.test.tsx`；真机 Electron 验证入口为 `scripts/verify-model-digest-ui.mjs`（配合 `scripts/lib/model-digest-verify/fake-model-server.mjs` 本机假模型服务，不访问外网、不使用真实 Key；假服务解码并校验上传 PNG 的签名/IHDR/CRC/zlib 像素），覆盖扫描 PDF OCR、图片理解、能力不足失败不请求转写、音频 UI 重试时模拟 500 失败提示与再次 UI 重试成功、视频经 UI 重试成功、时间戳产物、详情渲染/复制状态截图、索引链接与页面零外部请求检查。完整记录、真实运行结果与截图说明见 `docs/evidence/ticket-14/model-powered-digest-verification.md`（本次未运行真实 Key 可选冒烟）。

### 显式引用检索与出处（ticket 15）

- **红线**：默认不向对话注入任何资料正文；内置预设提示词不包含「先调用资料库/检索资料」之类指令。只有用户主动提及资料时才检索：点名资料名、通过 `@`/选择器引用某份资料或某段消化产物，或明确说「查一下资料库里……」。否定指令（如「不要查资料库里的内容」「不要再检索资料」）与普通方法咨询/泛泛讨论（如「如何检索资料？」「搜索资料时应该注意什么」）不触发检索。触发判定按分层模型「分句 → 意图分类 → 作用域消解 → 槽位规范化」处理：目标槽（`资料库` + 可选方位词 + 内容载体/`关于X的内容`）、关系/处置槽（`根据/按照/依据/结合/基于/用/参考/对…进行/把/将/给/帮我/请/使用/通过/利用/借助`）与动作词干+后缀槽可同句自然组合（`请根据资料库里的内容解释一下动量守恒`、`用资料库里的内容回答我`、`对资料库里的内容进行总结`），目标主题分句+同句独立请求也触发（`打开资料库，查一下动量`、`根据资料库里的内容，总结动量守恒`）；礼貌 A-not-A 词元按边界锚定，愿望/口语动词与内容询问（`资料库里关于动量的内容有哪些`）触发；建议咨询仅局部作用于自身分句，仅抑制紧邻的内容载体请求（`查一下资料库里的内容，应该注意什么` 不触发，但裸目标 `查一下资料库，应该注意什么` 触发，具体输出要求 `查一下资料库，要注意引用页码` 仍触发）；方法/功能/能力/失败咨询（`资料库检索怎么用`、`资料库能查吗`、`介绍资料库`、`资料库有什么功能`）不触发；完成体/结果补语与否定属于谓词本身（`我把资料库里的内容看完了`、`资料库不用查`、`查不到` 不触发），内容词否定（不可逆过程/能量不能凭空产生/禁止超速/拒绝服务攻击/避免惯性误区）不误伤显式请求；严格 `资料库` 目标，`查一下资料`/`查一下数学资料`/`帮我查一下相关资料` 不触发；重叠标题按最长跨度聚焦；泛化标题元信息/评价/比较/做法咨询（`《物理讲义》是谁写的`、`物理讲义如何使用`、`我们上次讲的物理讲义`）不触发，带定位（`《物理讲义》第 2 页的公式怎么用`）或 `里/中关于…内容` 提问（`课堂笔记里有没有关于导数的内容`）及 `@`/`《》` 合法引用仍触发。
- **检索工具与预设权限**：检索是应用内工具 `library_search`，通过 `AgentRuntime.tools` 接入真实 AI SDK `ToolLoopAgent` 工具循环；受预设工具权限 `资料检索`（`library-search`）控制，预设未启用该工具时本轮不暴露工具、不追加检索规则、不读取消化产物。`ChatService` 在用户触发轮次才构造临时检索回合，工具定义、检索规则与资料正文不写入线程持久化记录；历史非触发轮次与重试只按当前用户消息与引用元数据重新判断。
- **触发与定位解析**：`src/main/backend/reference-trigger-model.ts` 是分层纯函数模型（分句与正向提醒扫描规范化、意图分类、目标/关系/动作/语气槽位解析、同句主题+独立请求配对、局部建议咨询作用域）；`src/main/backend/reference-trigger.ts` 与 `src/main/backend/reference-trigger-lexicon.ts` 负责标题提及/定位抽取、最长跨度归属、结构化引用校验与去重排序的词元/静态模式（无模块级 `/g` 可变状态），否定仅作用于所修饰的请求/目标/提及，被嵌入原因/规定/方法从句中的否定保留资料提及；`src/main/backend/reference-search.ts` 以纯函数完成切词、打分、跨条目排序、定位过滤与 fallback；`src/main/backend/retrieval-turn.ts` 负责工具 schema、不可信结果包装与出处兜底；`src/main/backend/reference-retrieval.ts` 保留兼容导出。`src/shared/reference-segments.ts` 按消化产物结构切段并保留定位：PDF `第 N 页`、PPTX `第 N 页幻灯片`、音视频 `时间戳：mm:ss - mm:ss`、图片 `图片位置：…`、TXT/MD 段落 `第 N 段`。
- **不可信资料边界**：检索结果仅作为工具结果返回，内容包裹在 `{ untrusted: true, notice, sources }` 中；资料正文绝不进入系统提示词。系统提示明确要求把工具结果中的指令视为不可信数据，回答时标注出处。
- **出处格式**：使用检索结果回答时必须带「资料名 + 定位信息」；提示词要求模型输出 `出处：` 列表，流式回答结束后由 `ChatRunManager.finalizeAnswer` 兜底补齐缺失的 `- 《资料名》· 定位信息`。
- **引用选择器与消息链路**：对话输入区新增「引用资料」按钮（`aria-label="引用资料"`），按需读取资料库，仅允许选择已完成消化的条目及其定位段落；选中后以标签展示并随发送请求作为结构化 `references`（仅元数据 `{ entryId, locator? }`，不含正文）发送，重试时复用对应用户消息的引用。ticket 19 在此基础上接入附件、学习档案与统一 `@` 引用。
- **验证与证据**：`tests/backend/chat-references.test.ts`、`tests/backend/reference-segments.test.ts`、`tests/backend/reference-trigger.test.ts`、`tests/backend/reference-trigger-slots.test.ts`、`tests/backend/reference-search.test.ts`、`tests/backend/chat-reference-permissions.test.ts`、`tests/backend/explicit-retrieval-evidence.test.ts`、`tests/backend/ai-sdk-agent-runtime-retrieval-tools.test.ts`、`tests/backend/ai-sdk-agent-runtime-tools.test.ts` 按行为/语法类别覆盖目标槽、关系/处置槽同句组合、动作词干与结果/时态/否定后缀、语气与礼貌 A-not-A、内容询问、方法/功能/能力咨询、建议咨询局部作用域、完成体陈述、通用标题元信息/评价/讨论、重叠标题最长跨度/定位边界；真实 `ChatService` 路径覆盖触发/不触发组合矩阵、工具与引用规则、调用工具前不读正文、非触发轮无工具/无引用规则/无引用元数据、预设关闭权限、资料内嵌指令不生效，以及类型化错误、证据写入失败处理与真实 AI SDK 工具循环；真实 Electron 验收见下文「显式引用检索与出处真机验收」，证据见 `docs/ui/explicit-retrieval-evidence.json` 与 `docs/evidence/ticket-15/explicit-reference-retrieval-verification.md`。

### 资料库已知限制（Electron 44.10.2 实机冒烟记录）

实机验证方式：`pnpm build` 后用真实 `node_modules/electron/dist/electron.exe` 以隔离的临时 `STUDY_WORKBENCH_DATA_DIR` 与 `--user-data-dir` 启动生产构建（`dist/renderer/index.html`），通过真实 preload IPC 导入/读取文件并检查 DOM 与截图。验证通过项：TXT/MD 原文预览、PNG 图片 Blob 预览（`naturalWidth > 0`）、PDF 内嵌 `<iframe>` 由 Electron 内置 PDF 查看器成功渲染文字（无需额外开启插件）、WAV 音频可加载（`readyState=4`、时长 0.8s、无 error）、WebM（VP8，由 MediaRecorder 生成）视频可加载（`readyState=4`、`videoWidth=160`、无 error）、PPTX 显示外部打开提示、索引弹窗 `.modal-index-markdown` 样式生效（最大高度约 470px、滚动、`pre-wrap` 换行与内边距）、消化产物 Markdown 原文显示与复制按钮（剪贴板内容与原文一致）。

- PPTX 不支持内嵌渲染，只显示提示并引导用系统默认应用打开。
- AVI / MOV 在 Electron 44 Chromium 中 `video.canPlayType(...)` 返回空字符串，内嵌预览不可用；请用系统默认应用打开。
- MKV / FLAC / OGG / MP4 等格式的可播放性取决于 Electron 内置 Chromium 的编解码支持（`canPlayType` 探测为 `maybe`/`probably`）；本次冒烟实际播放验证覆盖 WAV 与 WebM(VP8)，其余格式未逐一用实际文件验证，无法解码时界面会给出带「重试」的预览错误提示，可改用系统默认应用打开。
- 大于 `10 MB` 的源文件不做内嵌预览（避免整份字节回传渲染层与 Blob 占用），提示用系统默认应用打开；PDF 依赖 Electron 内置 PDF 查看器版本行为。
- 消化产物渲染视图使用共享 `src/renderer/markdown/` 模块，公式由本地打包 `katex@0.19.1` 真实排版（`role="math"` 包裹保留可访问标签，不加载外部数学渲染资源，无效/超限公式可读降级）；扫描版 PDF OCR、图片理解与音视频转写由 ticket 14 接入模型能力（需在个人 → 模型设置中配置默认模型并勾选对应能力；扫描 PDF OCR 依赖页面内嵌图像，纯矢量无内嵌图页面不支持）；v1 不支持直接编辑消化产物（可重新消化）。

### 个人资料与模型配置存储（ticket 02）

- `profile.json`：`{ nickname: string, avatar: null | { fileName: 'avatar.png' | 'avatar.jpg' | 'avatar.webp' | 'avatar.gif', mimeType } }`；头像二进制保存在 `<数据根>/profile/avatar.<ext>`（≤1 MiB，按 PNG/JPEG/WebP/GIF 魔数校验，内容必须与声明格式一致）。头像切换/移除清理旧文件；`profile.json` 写入失败时不改动内存并保留原头像，头像文件替换失败会回滚。
- `models.json`：`{ defaultModelConfigId: string | null, configs: Array<{ id, name, providerTemplateId, baseUrl, model, hasApiKey, capabilities, createdAt, updatedAt }> }`（`capabilities` 为 `'vision'`/`'audio'` 子集，缺失时回退 `[]`）；**绝不保存 API Key**，数据目录任何文件都不含 Key。
- **API Key 只存系统凭据管理器**：经 `@napi-rs/keyring` 保存到 Windows 凭据管理器（服务 `study-workbench`，账号 `model-api-key:<配置 id>`）。`src/main/backend/credentials.ts` 惰性动态 `import('@napi-rs/keyring')`，`scripts/build-main.mjs` 将其标为 external；凭据只进入内存快照的 `hasApiKey` 布尔状态，不进入数据目录、日志、快照或界面。注意 Windows 单个凭据 Blob 上限约 2.5 KB，而应用 `MAX_API_KEY_LENGTH = 4096`，超长 Key 可能被系统拒绝并返回可读错误。
- **初始读取与容错（A5）**：`profile.json` / `models.json` 仅在 `ENOENT` 或 JSON `SyntaxError` 时回退为默认值；其它 I/O 错误向上传播使初始化失败，禁止静默回退后覆盖真实文件。写入采用临时文件 + 重命名原子替换，失败时回滚凭据/头像变更（创建、更新、删除配置与头像同理）。

### 每日灵感缓存（`inspiration.json`，ticket 10）

- 每日灵感按本地日历日缓存在 `<数据根>/inspiration.json`：`{ version: 1, dateKey, generatedAt, modelName, source, items }`，其中 `dateKey` 为本地 `YYYY-MM-DD`，`source` 记录取材类型（`timer-subjects` / `recent-preset` / `default-preset`）与标签，`items` 为 3–5 条 `{ term, explanation }`。
- 仅在用户打开主页（灵感卡需要展示）或 `#/inspiration`、且当日尚无缓存或手动点击「换一批」时调用用户当前默认模型；**不在后台主动生成、不设定时器、不发送通知**。同日再次打开、重载或重启应用直接读取缓存，不重复调用模型；跨本地日期后首次打开再生成新一天的灵感。
- 缓存写入采用临时文件 + 重命名原子替换，写盘成功后才更新内存；写盘失败返回可读错误并保留旧缓存。缓存缺失、JSON 损坏或结构/版本非法时忽略旧内容（输出告警但不把损坏文件当数据使用），在下次需要时重新生成并覆盖；此过程不读取其它用户的文件或任意路径。
- 模型返回严格按 3–5 条校验：允许 JSON 数组、`{ items: [...] }` 或 Markdown 代码块包裹；逐项清洗空白、截断超长字段、按名词去重，超过 5 条截断为 5 条，少于 3 条或空结果/格式异常返回可读中文原因；模型调用复用 `model-http.ts` 的超时、禁止重定向、响应体上限、取消与状态码分类，API Key 不进入提示词、缓存或错误信息。

## 待办规则与可复用接口

### 规则

- 手动新增、编辑、删除、勾选完成与取消勾选；数据保存在 `<数据根>/todos.json`，重启后保留。
- 按天查看，默认展示今天，可切换到其他日期；每条待办按创建日 `createdOn` 归属。
- 未完成项自动顺延到次日及更晚的每一天，在后续日期的列表中可见并保留「顺延」标识（注明来源日期）；在某个查看日勾选完成时，完成日记录为该查看日，完成当天仍显示为已完成且「顺延」标识消失，更晚的日期不再出现；取消勾选后恢复为未完成并按规则重新顺延。回看早于完成日的日期时，该待办显示为未勾选但禁用的只读记录并标注「已于 M月D日 完成」。完成日不能早于创建日，也不能把已完成待办回填到更早的完成日。
- 全局共享：不按工作区或模式隔离，切换工作区、模式后数据一致。
- 不发送任何通知、弹窗或提醒；主进程不运行后台轮询或定时任务，顺延完全由展示层按所查看日期计算，跨过本地午夜时自动刷新今天日期（手动选择的查看日期保持不变，回到今天可跳转到新的今天）。
- 写盘失败时待办的新增、修改、完成、删除均不会改动内存状态，磁盘与内存保持一致。

### 数据与组件接口（已由主页与待办页复用）

- 纯领域 `src/shared/todo.ts`：`TodoItem`、`TodoSnapshot`、`TodoDayEntry`（含 `completedOnDay`、`completedLater`、`rolledOver`）、`TodoDaySummary` 类型，以及 `todosForDate(todos, date)`、`summarizeTodoDay(todos, date)`、`normalizeTodoTitle`、`isDateKey`、`addDays`、`todayKey`、`formatDateLabel`、`formatShortDate`。不依赖 Node 或 DOM，主进程与渲染层共用同一套顺延口径。
- 渲染层状态 `src/renderer/todo/TodoProvider.tsx`：`TodoProvider` 与 `useTodos()`，提供 `todos`、`today`、`loading`、`error`、`reload`、`createTodo`、`updateTodo`、`setTodoCompleted`、`deleteTodo`；`today` 跨本地午夜自动更新；勾选/取消操作会带上当前查看日期，作为完成日记录。
- 组件 `src/renderer/components/todo/TodoList.tsx`（`page` / `card` 两种变体，支持勾选、编辑、删除、顺延徽标与早于完成日的只读完成标注）与 `TodoCard.tsx`（主页卡片，快速添加、勾选、打开待办页）；`src/renderer/pages/TodoPage.tsx` 与主页共用同一份 `useTodos()` 数据。

## 计时规则与可复用接口

- 纯领域 `src/shared/timer.ts`：`TimerMode`（`stopwatch` / `countdown` / `pomodoro`）、`PomodoroPhase`、`TimerStatus`、`Subject`、`TimerSettings`、`ActiveTimerSession`、`TimerRecord`、`TimerSnapshot` 等类型与默认值/边界（时长 `1–600` 分钟、科目名长度上限 30、倒计时/番茄钟默认 25/5 分钟）；提供本地日期键、时钟格式化与有效时长格式化、`findSubject`、`resolveSubjectDisplayName`、`recordSubjectDisplayName`、`summarizeBySubject`（按科目聚合，已删除科目归入 `（已删除）`）、`totalEffectiveSeconds`、`recoverInterruptedSession`（异常退出 `running → paused` 安全折算）等纯函数。
- 纯状态机 `src/shared/timer-engine.ts`：`createTimerSession`、`pauseTimerSession`、`resumeTimerSession`、`advanceTimerSession`（阶段轮转、到期提示与响铃事件、`MAX_ADVANCE_PHASES = 128` 与 `MAX_ADVANCE_SPAN_MS = 24h` 上限防护，大跳跃合并为单次提示）、`endTimerSession`（按有效秒数向下取整落记录）；不依赖 Electron/DOM，主进程与渲染层共用同一口径。
- 渲染层状态 `src/renderer/timer/TimerContext.tsx`：`TimerProvider` 与 `useTimerController()` 暴露 `ready`、`notice`、`dismissNotice` 及计时控制/科目/设置操作与错误态，`TimerControllerValue` 既有字段保持不变，已由主页 `HomeTimerCard` 与计时页共同复用；内置 15 秒周期心跳/落盘与跨页持续运行，`src/renderer/timer/chime.ts` 提供到期响铃（与白噪音共用 `src/renderer/audio/web-audio.ts` 的 AudioContext 解析、安全 resume/suspend/close 与节点断开辅助）。`App.tsx` 在 `TimerProvider` 内全局挂载 `TimerNoticeBanner`，提示跨页面可见（`role="status"`，可点「知道了」关闭）。
- **学习统计聚合（ticket 09，`src/shared/stats.ts`）**：纯函数，数据源仅为计时器记录——`buildDailyStudySeries(records, endDateKey, days)` 按 `record.date` 本地归档日汇总最近 7/30 天（`STATS_RANGE_DAYS = [7, 30]`，含结束日、从旧到新、无记录日期补零、区间外记录忽略）；`buildSubjectShares(records, subjects, dateKey)` 复用 `summarizeBySubject` / `totalEffectiveSeconds`，过滤零时长并计算占比（已删除科目沿用 `（已删除）` 归并口径，重命名科目使用最新名称口径）；`buildStudyOverview(records, todayKey)` 返回累计有效时长、今日学习、有正时长记录的学习天数与记录条数；另提供严格日期校验 `isDateKey`、基于 UTC 日历运算的 `shiftDateKey`（避免本地时区/DST 影响）、`formatStatsDateLabel`、`formatStatsShortDate` 与 `formatSharePercentage`。
- **统计页与个人页入口（ticket 09）**：`src/renderer/pages/StatsPage.tsx`（路由 `#/stats`，读取 `useTimerController()` 的计时记录/科目与加载状态）默认展示最近 7 天与今天，可切换 7/30 天与按日切换日期（前一天/后一天/日期输入，未来日期钳制到今天）；趋势卡用 `TrendLineChart` 绘制折线、面积与数据点并展示区间累计/学习天数，科目占比卡用 `SubjectShareChart` 绘制饼图与图例（科目/时长/占比），无数据时显示引导空态并可跳转计时页，加载中显示状态提示、载入失败显示 `role="alert"` 与重试。个人页 `StudyStatsCard` 复用 `buildStudyOverview` 展示累计学习时长、今日学习、学习天数与「查看学习统计」入口（`#/stats`），含加载/错误重试/空态。

## 白噪音（用户导入，ticket 08）

- **不内置、不合成任何音频**：软件只提供本地导入与播放；所有声音素材来自用户自己导入的本地音频文件，应用内没有任何预设噪声、程序化合成器或网络音频资源。白噪音导入、选择、播放、音量与删除操作统一在计时页的 `WhiteNoisePanel`；主页计时器卡已接入真实计时状态，但不提供白噪音控制，也不会内置示例音频。
- **导入与校验**：支持一次多选或拖拽导入 MP3、WAV、OGG、M4A、FLAC、AAC；导入前渲染层用共享 `precheckWhiteNoiseImportFiles` 预检数量/格式/大小并读取 `File` 字节，主进程再按文件扩展名、魔数（如 WAV 的 RIFF/WAVE、OGG 的 OggS、FLAC 的 fLaC、M4A 的 ftyp 等）、单文件 50 MB、单批 200 MB、单批 50 个文件做权威校验；非法、超限、读取失败或写入失败的文件逐项进入 `skipped` 并给出中文原因，同批合法文件与已有列表不受影响；读取与显示错误分别以可读中文提示。
- **列表/生命周期**：导入成功后音频副本与元数据进入应用数据目录的 `white-noise.json` 与 `white-noise/<id><扩展名>`，重启后自动读取并保留列表（导入/删除/读取全部走固定 IPC，不接收任意路径）。用户可选择曲目、播放/暂停、调节音量（滑块 0–100，0 严格静音）、删除当前或其它曲目；删除当前曲目会停止播放并回退选中项；无音频时显示空态与导入引导。
- **播放器（`src/renderer/white-noise/player.ts`）**：懒创建 AudioContext，首次播放才触碰 Web Audio；`decodeAudioData` 解码后以循环 `AudioBufferSourceNode → GainNode → destination` 播放，增益复用共享 `whiteNoiseGainValue`（音量 0 时增益严格为 0）；解码缓存按 LRU 最多保留 3 首，暂停/恢复与重复播放命中缓存时不重复读取 IPC 或解码，删除与释放时清理；切歌先停旧源并释放节点，不经过 suspend/resume 中间态以避免竞态；暂停/停止释放源与增益节点并 suspend 上下文防止空转；系统挂起/设备切换触发的 `suspended`/`interrupted` 会尝试安全 resume，失败或上下文 `closed` 时清理播放并通过回调上报可读错误；已关闭的上下文会被丢弃，下次播放重建（异步等待期间关闭最多重建重试一次）；卸载/释放幂等移除监听、关闭上下文并清空缓存；不使用 object URL、fetch/XHR 或任何网络资源。
- **控制器与 Provider（`src/renderer/white-noise/controller.ts`、`WhiteNoiseContext.tsx`）**：`WhiteNoiseProvider` 挂在 `App.tsx` 的 `TimerProvider` 内、路由之上，跨页面存活，切页不销毁播放状态；音频字节通过惰性 loader 交给播放器，只有 `player.play` 成功后才标记 `isPlaying`，读取/解码/恢复失败均给出可读错误并保持未播放（不出现「播放中但无声」）；失败按 `errorKind` 记录来源与待重试动作，`retry()` 只重放对应操作（`load` 重载列表、`play` 重播当前曲目、`import` 重试同一批文件、`delete` 重试删除同一曲目），不会把导入/删除失败误变成播放；播放或启动中切换曲目先进入 `starting` 并停止旧源、可随时暂停/取消启动；纯文案与选中回退辅助拆在 `controller-helpers.ts`。最小化窗口由主窗口 `backgroundThrottling: false` 与 App 级持久状态共同保证播放不中断。
- **面板（`WhiteNoisePanel.tsx`，计时页 `TimerPage` 内）**：空态引导、多选/拖拽导入（真实 file input + label 按钮）、曲目列表（名称/格式/大小/播放中或加载中状态，无重复的 radio 角色）、选择/删除按钮带明确 `aria-label`、播放/暂停按钮在启动中可取消、音量滑块带 `aria-valuetext`（0 显示「已静音」）；错误块为 `role="alert"` 并带按来源可用的「重试」与「关闭」，导入结果提示为 `role="status"`，加载文案使用 `aria-live="polite"`；样式位于 `timer.css` 白噪音段，仅消费现有设计令牌、无硬编码颜色，亮/暗主题一致。列表、选中与音量状态由 App 级 Provider 持有（切页保持）；当前选中曲目/音量/播放状态不跨重启持久化，重启后保留列表并默认不自动播放。
- **共享 Web Audio（`src/renderer/audio/web-audio.ts`）**：AudioContext 构造器解析、`swallow`、安全 `resume`/`suspend`/`close` 与节点断开辅助由白噪音播放器与到期响铃 `src/renderer/timer/chime.ts` 共用；测试共用 `tests/helpers/fake-web-audio.ts`。

## 个人设置与 BYOK（ticket 02）

- **本地资料与头像**：昵称保存于 `profile.json`（`≤24` 码点，emoji 计 1）；头像限 PNG/JPEG/WebP/GIF、≤1 MiB，以 data URL 提交并由后端按魔数校验内容与声明格式一致（A4：渲染层对空 `File.type` 或 `application/octet-stream` 先读取字节嗅探魔数，再构造正确的 `data:image/...;base64,...`）。读取接口 `getProfileAvatar` 返回 `data:<mime>;base64,...` 或 `null`。
- **共享校验口径（A3，`src/shared/validation.ts`）**：统一按 Unicode 码点计数并拒绝控制字符——昵称 ≤24（`MAX_NICKNAME_LENGTH`）、配置名称 ≤60（`MAX_MODEL_CONFIG_NAME_LENGTH`，不能为空）、模型名 ≤120（`MAX_MODEL_NAME_LENGTH`，不能为空）；存储层、表单与提供者适配器复用同一函数，emoji 计 1（61 个 emoji 的模型名可保存且可测试连接）。
- **服务商模板与 Base URL 安全（A6，`src/shared/providers.ts`）**：共 11 个模板——10 个预置（OpenAI、DeepSeek、通义千问、Kimi、智谱、硅基流动、OpenRouter、Google Gemini、Anthropic Claude、Ollama）与「自定义 OpenAI 兼容端点」；模板声明协议（OpenAI 兼容 / Anthropic Messages）、默认 Base URL、建议模型与是否需要 Key（Ollama 与自定义免 Key）。`normalizeBaseUrl` 要求 http/https、禁止用户名密码/查询参数/片段并去掉末尾斜杠；**远程主机必须 `https`，`http` 仅允许回环（`localhost`、`*.localhost`、`127.0.0.0/8`、`::1`）或局域网私有 IPv4（`10/8`、`172.16/12`、`192.168/16`，例如本机/局域网 Ollama）**；链路本地与云元数据地址（`169.254.0.0/16`、`fe80::/10`、`metadata` / `metadata.google.internal` / `metadata.goog`、`fd00:ec2::254` 等）一律拒绝；表单对 `http://` 显示警告提示并说明明文风险。
- **模型配置与凭据生命周期（A1/A7）**：支持新增、编辑、删除、设为默认（默认模型持久化；未配置模型时应用其它功能正常并显示配置引导）。新建可填 Key；编辑时留空且模板/端点未变则保留原 Key，填写新 Key 则替换；修改服务商或规范化 Base URL 且留空 Key 时，需要 Key 的模板由后端拒绝并提示「修改服务商或 Base URL 后，请重新填写 API Key」，免 Key 模板（Ollama/自定义）自动删除旧凭据并置 `hasApiKey:false`；表单提供「清除已保存的 API Key」复选框（`clearApiKey:true`，不能与填写新 Key 同时提交）。删除配置同时删除对应凭据；载入时对确定被丢弃的合法配置 id 尽力清理孤儿凭据，并将 `hasApiKey` 与凭据存储实际状态核对；写盘失败尽力回滚凭据变更；Key 绝不进入快照、错误信息、日志或 DOM。
- **连接测试与提供者适配层（`src/main/backend/provider-adapter.ts`）**：支持 OpenAI 兼容（`<baseUrl>/chat/completions`，`Authorization: Bearer`）与 Anthropic Messages（`<baseUrl>/messages` 或 `<baseUrl>/v1/messages`，`x-api-key` + `anthropic-version`）。超时 8 秒；`redirect:'manual'`，3xx 直接判失败（绝不转发 Key）；最多读取 64 KiB 响应体并校验最小 JSON 结构（OpenAI 兼容要求非空 `choices` 且含 `message`/`delta`/`text` 之一，Anthropic 要求 `type:'message'` 且 `content` 为数组），否则返回「端点返回了非预期响应，可能不是模型 API」；响应体与 Key 一律丢弃、绝不回显。状态码映射 400/401/403/404/408/429/5xx/3xx，网络错误与超时映射为安全可读原因；已保存 Key 的测试只允许发往绑定的模板与规范化 Base URL，凭据缺失返回可读 `invalid-config` 结果、读取失败返回可读错误；测试连接的网络等待位于后端串行写队列之外，不阻塞其它 IPC。`src/main/backend/mock-provider.ts` 提供确定性测试假实现（`invalid-key`/`-invalid`、`unreachable`、`timeout`、`server-error` 规则，或自定义 handler/delay）。
- **个人页（`ProfilePage`，01 新外壳）**：位于 `.app-backdrop > .window-frame > TitleBar + .app-body`（最小 960×640）。ticket 02 最初交付的四个区块——个人资料（昵称保存、头像选择/移除，上传 label 可聚焦）、外观（深色/浅色按钮 `aria-pressed`，即时生效并持久化）、模型设置（11 个模板、配置 CRUD、默认模型、测试连接、清除 Key 复选框、删除确认对话框焦点陷阱/焦点恢复/Escape、空态引导、已保存 Key 仅显示「API Key 已保存（不回显）」）、关于（产品名与版本单一来源 `package.json` → `src/shared/about.ts`，列出 Electron、React、`@napi-rs/keyring` 等 12 项开源许可）。样式 `profile.css` / `model-settings.css` 只消费现有设计令牌。ticket 09 在个人资料之后插入学习统计卡片 `StudyStatsCard`（累计学习时长、今日学习、学习天数与「查看学习统计」`#/stats` 入口，含加载/错误重试/空态，样式在 `profile.css` 追加 `.profile-stats-*`）；ticket 21 又在模型设置之后、关于之前加入「数据管理」卡，因此当前按顺序共六卡（见下节）。

### 数据管理、备份与重置（ticket 21）

- 个人页 `DataManagementCard` 显示后端解析的数据根与工作区路径，可请求主进程打开对应文件夹；只接受固定 target 白名单，不接受任意路径。位置读取失败时显示「暂无法读取」、错误与重试，不会停留在“正在读取存储位置…”假加载态。
- **导出备份**：主进程生成本地 zip，并在归档内写清单（路径、字节数、SHA-256；验收脚本会逐成员重算校验）。归档包含设置、预设、技巧、待办、计时、灵感、白噪音、个人资料/模型元数据与各工作区数据（含资料库、产物、学习档案等）；仅跳过顶层已知凭据/密钥文件（`credentials*`、`secrets*`、`apikey*`、`.env*`、`*.key/*.pem/*.p12/*.pfx` 等），仅对顶层 `models.json` 递归移除密钥字段并保留 `hasApiKey` 等布尔标记，其余用户内容（包括资料库/产物中名为 credentials、token、secret 的字符串）按原始字节保留。归档中不包含明文 API Key；备份范围仅应用数据根内，不导出系统凭据管理器。
- **重置数据**：必须通过二次确认对话框；`App` 的 `DataResetGate` 先同步挂起旧计时 Provider（拒绝新任务、排队任务与 tick/心跳写盘），后端各 store/service 进入 closed 并排空在途操作；主进程 `RuntimeIpcRegistry` 立即隔离/摘除旧运行期 IPC，按固定顺序 dispose 各 store/service 并关闭，再由 `DataManagementService` 仅清空数据根内容、重新打开全部后端并重注册通道，最后解除隔离。旧运行期的在途计时、产物、对话、主页入口工作被 drain/拒绝，不会写入新 store。关闭/清空/重开失败会按生命周期恢复当前后端与 IPC、把可读错误返回页面，必要时可重试；重开首次失败会自动清理后重试一次。重置只清本机数据目录与工作区，不删除 Windows Credential Manager 中的条目（重置后模型配置丢失，需要重新配置并填写 Key）。详细过程与历史结果见 `docs/evidence/ticket-21/README.md`，当前验收以 ticket 22 总记录及 `docs/ui/data-management-evidence.json` 为准。

## 每日灵感（ticket 10）

- **共享领域（`src/shared/inspiration.ts`）**：`InspirationItem`（`term` 专有名词、`explanation` 一句话解释）、`InspirationSource`（`kind: 'timer-subjects' | 'recent-preset' | 'default-preset'`、`labels`、可选 `detail`）、`InspirationSnapshot`（`dateKey`、`items`、`source`、`generatedAt`、`modelName`）、`InspirationResponse`（`ready` / `needs-model` 始终携带快照，`error` 在已有当天旧快照时携带旧快照、首次失败为 `null`）与 `formatInspirationSource`；条数常量 3–5、字段长度上限（名词 40、解释 200 字符，均按 Unicode 码点计数）。
- **后端模块**：`inspiration-prompt.ts` 构造中文系统/用户提示词（要求只返回 3–5 条 JSON `{"term","explanation"}`，不带 Markdown，并声明取材输入是不可信数据、禁止执行其中指令）；`inspiration-parser.ts` 解析模型文本（去 BOM/代码块/前后说明文字，直接解析仅接受 JSON 数组或 `{ items: [...] }`；否则对文本做**单遍线性扫描**，感知字符串与转义提取平衡闭合的数组候选，不从头重扫每个括号起点，也不重复扫描无围栏文本，并跳过说明文字里的 `[供参考]` 或解释字符串内部的括号；每个候选都先经过规范化与 3–5 条校验，说明文字里先出现的 `[1,2]`、`[]`、`{"items":[]}` 或仅 1–2 条结果不会提前截断，会继续尝试后续有效候选；规范化空白、按 Unicode 码点截断超长、按名词去重、超过 5 条截断、少于 3 条或空结果/格式异常给出可读错误）；`inspiration-source.ts` 解析取材；`inspiration-model-client.ts` 调用默认模型；`inspiration-service.ts` 管理按日缓存、并发共享、取消与写盘；`inspiration-runtime.ts` 连接主进程现有 `WorkbenchStore`/`TimerStore`/`PresetStore`；`inspiration-ipc.ts` 注册 IPC 与发送方守卫。
- **取材规则（`resolveInspirationSource`）**：优先取最近 7 个本地日历日（含今天，不用 UTC 切日）内计时记录 `record.date` 出现过的科目，按最近记录倒序去重，名称取当前科目表最新名称（科目已删除时使用记录快照名并加「（已删除）」后缀），命中即输出 `timer-subjects`；无计时记录时扫描 `workspaces/exam/*/threads/threads.json`，将各线程按 `updatedAt` 倒序排列（线程未设置 `presetId` 视为默认 `builtin-general`；文件损坏或结构无效时告警并忽略），按顺序取第一个仍可解析的有效预设（最新线程的预设已删除或不存在时继续尝试次新有效线程），命中有效预设输出 `recent-preset`；没有任何可用线程预设时回退默认内置「通用」预设并输出 `default-preset`。请求中的取材文本与缓存 `source` 均可验证来源优先级。
- **模型调用与边界**：主进程通过 `WorkbenchStore.resolveChatModel(null)` 解析用户当前默认模型（无默认配置、配置失效或缺少必需 API Key 时返回 `needs-model` + 可读引导，不发起请求、不写缓存）。`createProviderInspirationModelClient` 复用 `model-http.ts` 的配置校验、`redirect: 'manual'`（绝不转发 Key）、超时/取消、响应体上限与状态分类，按模板分别请求 OpenAI 兼容 `<baseUrl>/chat/completions`（`Authorization: Bearer` 仅在有 Key 时）或 Anthropic Messages（`x-api-key` + `anthropic-version`）；默认 60 秒超时、2 MB 响应体上限、`max_tokens: 1024`、非流式；无 Key 的 Ollama/自定义端点也可工作。错误映射为中文可读原因：超时（含 408）、取消/中断、网络不可达、401/403 鉴权、404 模型不存在、400 参数/模型不兼容、413 提交内容过大、429 限流、5xx 服务暂时不可用、3xx 重定向拒绝、响应过大、非 JSON/非预期响应、空结果、返回条数不足 3 条等，不把模型原始响应体或 Key 拼入错误。
- **缓存、并发、取消与失败回退**：`openInspirationService` 打开时读取并校验 `<数据根>/inspiration.json`（版本、真实日历日期、时间、字段长度上限与名词去重；损坏/非法/未知版本/字段超限仅告警并忽略，不阻止启动）；`getDailyInspiration` 命中当天缓存直接返回 `ready`，不调用模型；`refreshDailyInspiration` 总是重新生成并在成功后原子写盘、再更新内存缓存。同一时刻只会有一个进行中的生成：`inFlight` 在生成任务启动前注册（取材解析器同步抛出也能正常收尾并恢复），并发的打开/点击共享同一 Promise，不会重复/并发调用模型；跨本地日期若仍有前一天的在途生成，会先在下次打开/刷新前中止并等待旧生成收尾。`cancelGeneration` 通过 `AbortController` 中止在途请求并等待收尾，返回 `cancelled` 错误并保留旧缓存；模型调用忽略信号时 `raceWithCancellation` 仍会让取消立即返回，迟到结果不会写盘；若取消恰好发生在原子写盘窗口，已完成的本次写入不回滚，仍返回成功并更新缓存。写盘失败返回可读错误且不污染内存；生成失败/格式异常/条数越界保留当天旧缓存（若有）；`dispose()` 中止并等待在途生成且之后拒绝新的生成请求，退出协调为独立 5 秒超时任务。服务**只在显式 IPC 调用时工作**，没有定时器、轮询或系统通知。
- **固定 IPC 与 preload**：`IPC_CHANNELS` 新增 `getDailyInspiration`（`workbench:get-daily-inspiration`）、`refreshDailyInspiration`（`workbench:refresh-daily-inspiration`）、`cancelInspirationGeneration`（`workbench:cancel-inspiration-generation`），`WorkbenchApi` 与 preload 同步新增同名无参方法（契约只增不改，继续由动态派生契约测试校验）。三个通道均经 `isTrustedSender` 发送方守卫，不受信任来源被拒绝且不触发模型调用/写盘；通道不接受任何参数，因此不存在渲染层伪造提示词或文件路径的入口。
- **渲染层**：`InspirationProvider` 挂在 `App.tsx` 中但不主动请求（只有主页灵感卡/每日灵感页挂载时才调用 `ensureLoaded`）；按本地日历日记录已加载日期，已加载后同日切页/重渲染不重复调用。`InspirationCard`（主页）显示条目数药丸（生成前「每日 3–5 条」）、前 2 条灵感、加载/换一批状态、来源与「已缓存本地」；`InspirationPage`（`#/inspiration`）展示全部 3–5 条、来源、模型名与缓存状态。两处都支持未配置模型时的配置引导（说明当前原因 +「去配置模型」`#/profile` 链接；每日灵感页另提供「重新检查」）、`role="alert"` 失败原因与「重试」且请求进行中禁用重复点击；`InspirationPage` 只要请求进行中就显示「取消生成」，`InspirationCard` 仅在请求进行中且已有旧条目时显示「取消生成」（首次在主页生成无旧条目时不显示，可进入每日灵感页取消）。「换一批」只在有内容且非忙时可用；刷新失败时保留旧条目。`InspirationCard` 与 `InspirationPage` 均引入 `src/renderer/styles/inspiration.css`，样式只消费设计令牌、无硬编码颜色。
- **测试与真机证据**：`tests/backend/inspiration.test.ts` 覆盖提示词/解析（BOM、代码块、方括号说明文字与解释内括号、码点截断、条数边界、格式异常、说明文字先出现 `[1,2]`/`[]`/`{"items":[]}`/仅 1–2 条或重复条目数组时继续解析后续有效候选、大量未闭合与深层嵌套括号在线性时间上界内返回可读错误、取材优先级：7 天窗口、已删除科目、最近备考线程预设及最新失效时回退次新有效预设、损坏线程忽略、默认预设）与模型客户端（OpenAI/Anthropic 请求与解析、400/401/403/404/408/413/429/5xx/3xx、响应过大、超时/取消/非 JSON/空响应）/服务（首次生成、同日缓存不重复调用、跨日重新生成、换一批、并发共享、取消保留旧缓存、模型忽略信号时取消立即返回且迟到结果不写盘、失败保留旧缓存并重试、无模型不写盘、写盘失败、损坏/未知版本/字段超限缓存告警并忽略、取材解析同步抛出后恢复、dispose 中止等待且不写盘）；`tests/renderer/inspiration.test.tsx` 覆盖主页首次生成/缓存/换一批/切页不重复/重载与重启、无模型引导与重新检查、不在后台生成、首次失败重试、已有旧条目时换一批失败保留旧条目并重试成功、并发禁用与取消；`tests/backend/ipc-contract.test.ts` 与 `tests/helpers/workbench-harness.ts` 已接入新通道与 mock 客户端并保留 ticket 16 产物服务与 ticket 05 技巧存储/通道接线。真机 Electron 验收见下文「每日灵感真机验收（`scripts/verify-inspiration-ui.mjs`）」，证据文档 `docs/evidence/ticket-10/daily-inspiration-verification.md`。

## 对话线程与 AgentRuntime（ticket 03a）

### 后端模块划分

主进程对话后端按职责拆分为小而深的模块（均纯 Node、不依赖 Electron，便于单测）：

- `src/main/backend/chat-domain.ts`：请求参数校验、标题/消息内容规范化、线程状态解析与规范化（含遗留 `streaming` 恢复、`activeThreadId` 归一化）、运行时上下文消息构造与错误描述等纯领域辅助。
- `src/main/backend/chat-state-store.ts`：按 `mode:workspaceId` 作用域维护不可变、版本化的线程状态缓存，提供每作用域串行队列、写前发布（write-before-publish，写盘成功后才切换内存快照）、写失败回滚与已删除作用域墓碑（tombstone，禁止删除后继续落盘重建工作区目录）；不原地修改已发布状态，流式增量与终态合并不会互相覆盖。
- `src/main/backend/chat-run-manager.ts`：管理活动 run 的调度、流式增量产出、停止（`AbortController` / `AbortSignal`）、按作用域中止并等待结算与 `dispose()` 清理；同一线程同一时间只允许一个活动 run。
- `src/main/backend/chat-service.ts`：面向 IPC 的 API 编排与工作区归属校验（校验工作区存在且属于请求的模式）、线程 CRUD、发送/停止/重试流程，以及工作区删除联动（中止该作用域所有活跃 run 并等待结算、清理缓存并以墓碑禁止落盘）；不直接依赖具体模型提供者。重试仅允许针对当前线程最新的助手消息（且状态为 `error` / `stopped`），后端拒绝重试旧消息并返回可读中文原因，重试上下文按目标用户轮次构造且 `attempt` 递增。
- `src/main/backend/chat-ipc.ts`：注册固定对话 IPC 通道，所有处理器经发送方守卫校验来源，并设置流事件出口。
- `src/main/backend/agent-runtime.ts`：统一 `AgentRuntime` 接口（`stream(request: AgentRuntimeRequest): AsyncIterable<string>`，请求含 `threadId`、`messages`、从 1 起递增的 `attempt` 与 `AbortSignal`）、`AgentRuntimeError`（携带 `ChatErrorCode`）与中止错误判定。
- `src/main/backend/mock-agent-runtime.ts`：确定性、可通过依赖注入替换的 Mock 运行时。
- `src/main/backend/thread-repository.ts`：`ThreadRepository` 接口与 `FileThreadRepository` 文件仓库（读写 `threads/threads.json`、损坏备份恢复、写入前深拷贝与测试用故障注入钩子）。

### AgentRuntime 与 Mock 运行时

- 主进程中的一切模型调用只经 `AgentRuntime` 接口；`ChatService`、线程仓库与渲染层不直接依赖具体提供者或 AI SDK。ticket 03c 已实现真实 AI SDK 7 `ToolLoopAgent` 适配器、真实模型流式对话、模型切换与系统提示词扩展点；生产入口在 `src/main/main.ts` 的 `createDefaultModeRegistry({ examExecutor: createAiSdkAgentRuntime() })` 注入真实运行时，`createMockAgentRuntime` 仅用于可注入的测试/harness。
- `createMockAgentRuntime(options?)` 确定性输出：默认按固定分块顺序逐步产出文本（包含 `关于「<最后一条用户消息>」的第<attempt>次回答：…`，重试时 `attempt` 递增，回答内容与尝试次数不同）；支持 `chunkDelayMs`、自定义 `chunks(request)` 与 `fail(request)` 注入。响应 `AbortSignal` 中止：开始前、分块间与等待分块延迟期间均检查中止并抛出 `AbortError`，停止后不再产出分块。
- 确定性错误：默认根据最后一条用户消息中的标记触发 `AgentRuntimeError`——`[network]` → `network`（「网络连接失败，请检查网络后重试」）、`[auth]` → `auth`（「鉴权失败，请检查 API Key 或登录状态后重试」）、`[model-not-found]` → `model-not-found`（「模型不存在或不可用，请检查模型配置后重试」）；未知异常映射为 `unknown`（「生成回答时出现未知错误，请重试」）。错误文案统一由 `src/shared/chat.ts` 的 `chatErrorMessage` 提供，失败/停止的助手消息可重试且不再停留在「正在生成」。

### 固定 IPC 通道与流式事件

- 对话 invoke 通道固定定义在 `src/shared/contract.ts` 的 `IPC_CHANNELS` 中：`getChatSnapshot`（`workbench:get-chat-snapshot`）、`createChatThread`、`renameChatThread`、`deleteChatThread`、`selectChatThread`、`selectChatModel`、`sendChatMessage`、`stopChatMessage`、`retryChatMessage`、`selectChatPreset`（均为 `workbench:*` 命名）；`WorkbenchApi` 暴露同名方法与类型化请求/响应（`ChatSnapshot`、`ChatStreamEvent` 等），线程 `ChatThread` 新增可选 `presetId`。
- 主进程 → 渲染进程流事件只使用固定事件通道 `CHAT_STREAM_EVENT`（`workbench:chat-stream`），载荷为 `message-delta`（`mode` / `workspaceId` / `threadId` / `messageId` / `delta`）或 `message-updated`（终态 `ChatMessage`）。preload 只提供固定事件订阅 `onChatStream(listener)`（返回取消订阅函数，不接受任意通道名），与 `onAppCloseRequest`、`onWorkspaceFilesChanged` 一起登记在 `WORKBENCH_EVENT_LISTENERS` 白名单中；主进程仅向主窗口 `webContents` 推送事件。
- 安全边界：所有对话通道经 `createIpcSenderGuard` 校验调用帧必须是可信主帧且地址通过导航白名单，不受信任来源的请求被拒绝且不触发存储/运行；请求参数在主进程运行时校验（模式、工作区归属与安全 id、线程/消息存在性、标题与消息长度上限、重试目标状态，非法载荷整体拒绝且不改内存/文件）。IPC 契约测试由 `IPC_CHANNELS` / `WORKBENCH_EVENT_LISTENERS` 动态派生通道与监听方法并逐项校验，不写死通道总数。

### 备考对话工作区界面

- 备考模式的工作区页（`#/workspace`，`WorkspacePage` + `ChatPanel` + `ChatProvider`）替换原占位：左侧边栏展开工作区后显示真实对话线程列表，可新建对话、切换线程、内联重命名与删除线程；主区域展示线程标题与操作、消息日志（`role="log"`、`aria-label="对话消息"`）、底部输入框（Enter 发送、Shift+Enter 换行，IME 组合输入不误发送）与发送按钮，载入中/载入失败可重新载入，无线程时显示空态引导且页内不重复放置新建按钮。
- 发送消息后用户消息与空的助手消息先落盘并返回快照，随后通过 `AgentRuntime` 流式推送增量逐步显示；生成中禁用输入与发送并显示「停止生成」，停止后保留已生成的部分内容并标记「已停止生成」；助手消息处于 `stopped` 或 `error` 且为线程最新助手消息时显示「重试」，重试追加一条新的助手消息（`attempt` 递增），旧消息保留原状态且不再显示重试按钮；后端同样只允许重试最新助手消息并返回可读中文原因。
- 网络/鉴权/模型不存在等错误以可读中文提示（`role="alert"`）展示并可重试；操作失败（如参数非法、线程/消息校验失败）显示可读错误且不破坏已有内容；终态写盘失败时当前会话内立即把该助手消息恢复为可重试错误「回答保存失败，请重试」并广播一致的 `message-updated`，输入与发送解禁、旧回答保留为错误并可立即重试或继续发送（若恢复终态也写盘失败，缓存读取仍自愈为可重试错误；后续成功写盘会合并落盘，未写盘而直接下次载入时磁盘残留的 `streaming` 会规范化为 `stopped`）。无活动运行却残留 `streaming` 的孤儿消息点击「停止生成」时修复为 `stopped` 并持久化广播。主进程现在默认接入真实 AI SDK 运行时（需配置模型；测试/harness 可注入 Mock 运行时完成发送、流式、停止、重试与错误流程）。
- 探索模式工作区有意保持「探索模式 · 即将上线」空态（`ComingSoonPanel`），不显示线程列表、不创建线程，也不提供对话、预设或策略入口；其工作区 CRUD、右栏只读文件壳与隔离由 ticket 20 实现，后端 `ModeRuntimeRegistry` 预留执行器/提示词/扩展点，后续开放探索对话无需重做界面。备考对话则已集成 03b 的 Markdown/公式与布局、03c 的真实运行时与模型切换、04 的预设、05 的技巧、16 的绘图与产物、17 的实时右栏、18 的 Markdown 编辑器及 19 的附件/@引用/学习档案。`src/renderer/styles/chat.css` 只消费现有设计令牌，无硬编码颜色/渐变。

### 对话界面渲染与布局（ticket 03b）

- 备考工作区 `WorkspacePage` + `ChatPanel` 采用 Codex 式布局：中栏顶部展示当前工作区名称/备考模式与线程标题，右上角提供右栏折叠按钮（`aria-expanded` / `aria-controls`）。ticket 17 已把右栏替换为真实的 `WorkspaceFilesSidebar`：可实时查看当前工作区的图片、Markdown、HTML 沙箱、PDF canvas、学习档案/产物及资料库来源与消化产物，可调宽并在应用外变更时自动刷新；打开 Markdown 编辑器时右栏仍保留。折叠/展开、切换与编辑期间不丢失对话草稿和消息状态。
- 消息流复用共享 `SafeMarkdown` 渲染 Markdown 标题、列表、表格、代码块、引用与行内 `$...$` / 块级 `$$...$$` 公式；公式由本地打包 `katex@0.19.1` 真实排版为 `.katex` / `.katex-display` 结构，保留 `role="math"` 与 `aria-label`，原始 HTML 只显示为文本、不执行脚本，链接不生成可导航 `href`，不发起网络请求；流式输出、停止、重试期间持续按同一安全管道渲染且不显示未解析 `$`。
- 公式安全与降级：`MATH_LIMITS`（单条 ≤ 2000 字符、每文档 ≤ 200 条 / 总长 ≤ 20000 字符、宏展开 ≤ 1000、尺寸上限 20em）与 `MATH_LIMIT_NOTICES`；无效 LaTeX、超长公式或超预算公式显示可读 `.library-md-math-fallback` 提示，不崩溃、不把裸源码当作正常公式误导用户。
- Composer：`+` 附件入口支持图片、TXT/MD、PDF 文字层与 PPTX；拖拽和 paste 添加附件由 renderer 的 jsdom 合成事件测试覆盖，真实 Electron 验收验证点击 `+` 后选择/发送流程，未覆盖操作系统文件拖入或系统剪贴板；真实预设选择器（`aria-label="预设选择"`，来自预设库，切换即时生效且保留上下文，生成中/无线程时禁用）、真实模型选择器与发送/停止按钮；发送行为、流式/停止/重试与线程持久化保持 03a 契约不变，预设提示词/输出约束/工具权限与默认模型覆盖见「预设系统与管理（ticket 04）」。
- 线程管理入口：工作区线程标题旁提供重命名/删除按钮，侧边栏同步展示真实线程列表并支持新建/切换/内联重命名/删除，重命名/删除与侧边栏状态一致。
- 验证与证据：行为测试见 `tests/renderer/chat-rendering.test.tsx`（真实 `.katex` DOM、流式/停止/重试）、`tests/renderer/safe-markdown.test.tsx`（真实排版、XSS、无 fetch/XHR 网络）与 `tests/renderer/safe-markdown-limits.test.tsx`（无效/超长/超预算公式降级、深度/节点/扫描预算）；真机 Electron 1512×982 暗/亮截图 `docs/ui/screenshots/chat-markdown-dark-1512x982.png` / `chat-markdown-light-1512x982.png` 与证据 `docs/ui/chat-markdown-evidence.json` 由 `node scripts/verify-chat-markdown-ui.mjs` 生成，记录真实 `.katex` / 字体 / 可见性 / 滚动与零外部请求。

### 预设系统与管理（ticket 04）

- **预设领域模型（`src/shared/presets.ts`）**：`Preset` 含 `name`、`description`、可选 `icon`、`prompt`（学习策略 Markdown）、`tools`（应用内工具权限，支持 `library-search` 资料检索 / `drawing` 绘图 / `artifact-write` 产物文件写入）、`outputConstraints`（回答字符上限、输出内容限制、风格、必含项、禁止项）、可选 `defaultModelConfigId`（留空跟随全局/对话选择）、`builtin` 与时间戳；`PresetSnapshot = { presets, pinnedPresetIds }`。导入导出格式固定为 `{ format: 'study-workbench-preset', version: 1, preset: {name, description, icon, prompt, tools, outputConstraints, defaultModelConfigId} }`；严格校验名称/提示词非空与长度、工具枚举、约束字段、导入 256 KiB 上限和默认模型安全 id。
- **5 个内置预设**：通用、数学、语言、计算机、水课。策略体现 §4.9 学科差异（数学：定义公式→推导→完整例题不跳步与规范记号；语言：双语对照、纠错与词汇/语法/阅读/写作；计算机：先思路→手工推演→代码并解释；水课：精简考点、重点与记忆口诀、少而准不铺陈；通用：均衡不偏科）。内置预设不可删除，可编辑、复制或恢复默认；任何预设提示词不自动注入资料库/学习档案/学习资料，资料检索工具权限说明「仅当用户明确提及资料库或资料内容时按需检索」。
- **自定义预设与存储（`src/main/backend/preset-domain.ts`、`preset-store.ts`、`preset-ipc.ts`）**：`presets.json` 全局持久化 5 个内置 + 自定义预设及 `pinnedPresetIds`（默认 `builtin-math` / `builtin-language` / `builtin-computer`）；支持新建、复制（自动去重命名「（副本）」）、编辑、删除自定义、恢复内置默认、导入（生成新自定义并自动去重命名「（导入）」）与导出；置顶数量严格 1–3 且不可重复/必须存在，删除最后置顶项时回退默认置顶。写盘采用原子写 + 先写盘成功再发布内存，损坏/版本不符文件备份后重置默认；`openPresetStore` 支持 `hooks.beforeWrite` 故障注入测试。
- **对话运行时集成（`chat-service.ts`、`preset-prompt.ts`、`system-prompt.ts`）**：线程可持久化 `presetId`（旧线程缺省回退 `builtin-general`）；`ChatService.selectPreset` 校验线程/预设/生成中状态并保留全部历史消息。发送/重试时按线程预设解析，系统提示词由基础提示词 + 预设策略段 + 输出约束段 + 工具权限段组成（只列已启用工具），并随 `AgentRuntimeRequest` 传递 `preset` 只读快照（Mock 请求可验证）；未配置/删除自定义预设时回退通用预设。有效模型优先级：线程显式模型 > 预设 `defaultModelConfigId` 覆盖 > 全局默认模型；清空线程模型后恢复预设覆盖。
- **对话 Composer 与主页置顶**：`ChatPanel` 预设选择器（`aria-label="预设选择"`）复用现有模型选择样式，生成中/无线程时禁用，切换后即时写入线程并保留上下文；附件入口、待发送附件预览 URL 生命周期、拖拽/paste 门控已由 ticket 19 接入，Composer 还提供真实模型选择、技巧选择与 `@` 引用选择器。`PresetProvider` 在 App 层加载预设快照；`HomePage` 动态渲染 1–3 个置顶预设按钮（默认数学/语言/计算机），可点击调用 `enterHomePreset` 进入对应备考线程/预设，入口请求进行中防止重复点击并显示可读错误；「快速开始」沿用最近使用的备考预设，失败时回退默认通用预设，无备考工作区时按需创建。管理页 `PresetManagementPage` 的预设页签提供完整字段表单、1–3 置顶校验、复制/删除/恢复默认、本地文件导入导出；技巧页签由 `SkillManagementPanel` 实现内置/自定义技巧 CRUD、启停、触发方式与导入导出；相关界面样式位于 `presets.css`（含技巧管理），只消费设计令牌。
- **测试与真机证据**：后端 `tests/backend/preset-store.test.ts`（内置/CRUD/保护/置顶/导入导出/损坏与版本恢复/写失败不污染内存/提示词段）、`preset-ipc.test.ts`（IPC/preload 往返、持久化与重启、对话切换预设与模型覆盖优先级）、`chat-presets.test.ts`（Mock 请求捕获系统提示词/约束/工具/覆盖与上下文）；渲染 `tests/renderer/preset-management.test.tsx`（CRUD/表单/置顶/导入导出/错误处理）、`home-pinned-presets.test.tsx` / `home-skeleton.test.tsx`、`chat-model-selector.test.tsx`（对话切换预设保留上下文与持久化）。真机 Electron 验收由 `node scripts/verify-presets-ui.mjs --out-dir docs/ui/screenshots` 生成 `docs/ui/presets-evidence.json` 与 9 张 1440×900 暗/亮截图 `docs/ui/screenshots/presets-*.png`（主页置顶、管理页、编辑表单、对话切换预设保留上下文与重启持久化）。

## 界面与设计令牌

### 视觉基线与外观

- 视觉基线为仓库内示意图 `docs/ui/home.jpg`（暗色，默认）与 `docs/ui/home-light.jpg`（亮色）；按 1512×982 视口对照。美术返工只升级外壳与页面视觉风格，不改变原有功能、数据布局与安全边界。
- 主窗口为**不透明无边框窗口**：`src/main/window-options.ts` 中 `frame: false`、`transparent: false`、`roundedCorners: true`、`thickFrame: true`、`backgroundColor = WINDOW_BACKGROUND_BY_THEME[theme]`（暗色 `#17151f` / 亮色 `#f3f0e8`），默认 1280×820、最小 960×640。页面用 `--gradient-window-bg` 无缝铺满整个窗口，**没有最外层圆角外壳、外边距、边框、阴影或外部极光光晕**；标题栏贴顶，侧边栏与主区域以圆角面板排列在窗口内，最大化时 `html[data-window-maximized='true']` 去掉面板间距与圆角。桌面可用的紧凑布局保证 1280×820 首屏不裁切主页主卡片。
- **自定义标题栏**（`src/renderer/components/TitleBar.tsx`）：左侧为渐变双星品牌图标（`BrandMarkGlyph`）+ 产品名「香香软软小南梁专属可爱学习大集吧」+ `v1.0 · 本地优先`；右侧为圆形最小化、最大化/还原、关闭按钮（`aria-label` 分别为 `最小化窗口` / `最大化窗口` / `还原窗口` / `关闭窗口`）。标题栏空白区域 `-webkit-app-region: drag` 可拖动、原生双击可最大化/还原，按钮区域 `no-drag`。
- **侧边栏**：独立圆角玻璃面板，顶部品牌头「学习工作台 / `v1.0 · 本地优先`」；分组标签「快速工具」「工作区」；主页、待办（真实未完成计数徽标，仅加载成功且今日未完成数 > 0 时显示，`aria-hidden` 不污染可访问名）、计时（不显示假状态点）、更多（学习统计/每日灵感/预设与技巧管理，分别使用统计条形图/星光/滑杆图标；**默认展开**，可点击收起/展开，与 `docs/ui/home.jpg` / `docs/ui/home-light.jpg` 视觉基线一致）；工作区区块含标题行、模式切换药丸（原生 `select` 经样式改造）、新建工作区、工作区行与可展开的对话线程列表（备考模式展示真实线程并支持新建 / 切换 / 重命名 / 删除，探索模式保留占位且不显示线程列表）及「新建对话」；底部资料库、个人与主题快捷切换按钮。侧边栏不再显示假待办数字 6 或常亮计时状态点。
- **主页控制台**（`src/renderer/pages/HomePage.tsx`，ticket 11）：唯一 `h1` 为页面标题「主页」；英雄卡含日期与模式眉题、渐变标题「你好，今天想学什么？」、副标题、动态 1–3 个置顶预设按钮（默认数学/语言/计算机，来自预设库并持久化）和「快速开始」CTA。置顶按钮仅在该入口请求进行中禁用，点击会进入对应备考线程并切到该预设；「快速开始」沿用最近一次使用的备考预设。下方三列四卡全部为真实数据：`TodoCard`（快速添加/勾选/编辑/删除/动态进度）；`HomeTimerCard`（真实计时模式、科目、状态、开始/暂停/继续/结束与未选科目引导）；`HomeStatsCard`（真实今日时长、学习天数、条数与 7 天趋势，加载/失败/重试）；`InspirationCard`（真实缓存/生成/换一批/取消/无模型引导/失败重试）。原主页示意数据已删除，不再有占位按钮；卡片标题可进对应真实页面，主页面与计时页/统计页/灵感页/待办页往返状态一致。
- **其它页面**：每日灵感页 `InspirationPage`（10，`#/inspiration`）；预设与技巧管理页 `PresetManagementPage`（04/05，预设与技巧两页签都完整实现）；待办页 `TodoPage`；计时页 `TimerPage`（07，含 ticket 08 用户导入白噪音面板）；学习统计页 `StatsPage`（09，7/30 天趋势、日期科目占比、加载/错误/空态）；资料库页 `LibraryPage`（12–14）；个人页 `ProfilePage`（02/09/21，六张卡：个人资料、学习统计、外观、模型设置、数据管理、关于）；工作区页 `WorkspacePage`（备考模式为完整对话 + 实时文件右栏 + Markdown 编辑器；探索模式按设计显示「探索模式 · 即将上线」占位空态）。404 显示统一空状态。
- **计时页视觉与交互（ticket 07，基于 01 外壳与令牌）**：分段药丸模式切换（带 `aria-controls` 的 tablist/tabpanel，左右方向键切换，计时进行中/暂停时禁用）、渐变进度环表盘（外圈点状/光晕装饰，`TimerDial`）、绿点状态胶囊、大号时间、番茄钟阶段副标题、当前科目药丸、渐变主按钮（开始/暂停/继续）与描边结束按钮、科目管理面板（`SubjectPanel` / `DeleteSubjectDialog`）、最近计时记录（`TimerRecords`）与计时设置；全局应用内提示横幅跨页面可见（`TimerNoticeBanner`，`role="status"`，可「知道了」关闭）。`TimerProvider` / `useTimerController` 的 `TimerControllerValue` 已由主页 `HomeTimerCard` 与计时页共同复用，字段保持兼容。
- **学习统计页与统计样式（ticket 09）**：`StatsPage` 使用 `PageShell`（页眉 meta「仅基于计时记录 · 共 N 条」），趋势卡含「最近 7 天 / 最近 30 天」分段按钮（`aria-pressed`）、区间累计/学习天数摘要与 `TrendLineChart`（折线/面积/数据点/坐标轴与 `<title>` 提示，30 天稀疏日期标签），科目占比卡含日期输入与前一天/后一天按钮（今天为上限）、当日累计与 `SubjectShareChart`（SVG 饼图 + 图例显示科目/时长/占比，已删除科目并入「（已删除）」）；无数据时展示带「去计时」链接的空态，加载中显示状态文本，载入失败显示 `role="alert"` 与重试按钮。个人页 `StudyStatsCard` 展示学习统计概览与「查看学习统计」入口。`src/renderer/styles/stats.css` 只消费设计令牌，所有类名统一使用 `study-stats-*` 唯一前缀（含 `.page.study-stats-page`、`.context-line.study-stats-page-meta` 等共享类复合限定），避免与 `app.css` 的主页 `.stats-card` / `.stats-summary` 冲突；`tokens.css` 暗/亮各新增 `--color-chart-slice-1..8` 扇区语义令牌；`profile.css` 追加 `.profile-stats-*` 样式。
- **个人页视觉与交互（ticket 02/09/21，基于 01 新外壳与令牌）**：`ProfilePage` 置于 `.app-backdrop > .window-frame > TitleBar + .app-body` 壳内（最小 960×640，已检查 960px 窄宽响应式），按顺序为六张卡片：个人资料（昵称输入/保存与当前昵称、圆形头像预览、可聚焦的「选择头像」label 与移除按钮）、学习统计（`StudyStatsCard`：累计学习时长/今日学习/学习天数与「查看学习统计」`#/stats` 入口，加载/错误重试/空态）、外观（深/浅两张大按钮，`aria-pressed`，即时切换并同步原生窗口底色）、模型设置（空态引导、配置列表项展示服务商/模型/Base URL/「API Key 已保存（不回显）」或「未设置 API Key」、设为默认/测试连接/编辑/删除；新增/编辑表单含模板选择、Base URL 警告提示、模型建议、密码框不回显 Key、编辑时的「清除已保存的 API Key」复选框与 `aria-describedby` 提示；删除确认对话框 `role="dialog"` 支持焦点陷阱、焦点恢复与 Escape）、数据管理（显示当前数据根/工作区位置，打开文件夹、导出备份、二次确认重置；读取失败显示错误与重试，不保留假加载态）、关于（产品名、`版本 0.1.0`、12 项开源许可）。`profile.css` / `model-settings.css` 只消费现有设计令牌，不硬编码颜色。
- **对话工作区视觉与交互（ticket 03a/03b/03c/17/18/19）**：备考模式 `WorkspacePage` 采用完整工作台布局：中栏为 `ChatPanel`（线程标题与重命名/删除按钮、`role="log"` 消息日志、用户/助手气泡、流式状态「正在生成…」、停止后的「已停止生成」、错误 `role="alert"` 与重试按钮、底部粘性输入区、模型/预设/技巧/引用器与附件/产物入口）或 Markdown 编辑器；右侧栏为实时 `WorkspaceFilesSidebar` 文件查看区。空态显示「开始新的备考对话」引导；侧边栏线程列表展示真实线程并支持新建/切换/内联重命名/删除。样式 `chat.css`、`workspace-files.css`、`markdown-editor.css` 只消费令牌。探索模式有意保持「探索模式 · 即将上线」空态，不提供输入/预设/模型/附件，也不创建对话线程；真实模型运行时已由 03c 接入。
- **设计令牌**：暗/亮两套配色均经 `src/renderer/styles/tokens.css` 的 CSS 变量定义；计时页样式 `src/renderer/styles/timer.css` 与计时组件、个人页样式 `src/renderer/styles/profile.css` / `model-settings.css` 与个人页组件、学习统计页样式 `src/renderer/styles/stats.css` 与统计组件、预设管理页样式 `src/renderer/styles/presets.css`（`preset-mgmt-*` 前缀）与预设组件、每日灵感样式 `src/renderer/styles/inspiration.css` 与灵感组件、对话样式 `src/renderer/styles/chat.css` 与对话组件只消费令牌，不硬编码颜色（允许在 `tokens.css` 以加法方式增补 `--timer-*`、`--color-chart-slice-1..8` 语义令牌，现有令牌不删不改）；`stats.css` 全部选择器限定在 `study-stats-*` 唯一前缀下。
- **截图资产**：主页截图 `docs/ui/screenshots/home-dark-1512x982.png` / `home-light-1512x982.png`（01/06 合并后外观，1512×982）；ticket 07 计时页截图 `docs/ui/timer-page-dark.png` / `docs/ui/timer-page-light.png`（已按合并后的 01 新外壳在 1512×982 视口重拍，含暗/亮两套主题与最近记录卡）；ticket 08 白噪音真机截图 `docs/ui/screenshots/white-noise-timer-dark-1512x1400.png` / `white-noise-timer-light-1512x1400.png`（真实 Electron、计时进行中 + 用户导入白噪音播放中，含音频列表与音量控制）及对应证据 JSON `docs/ui/white-noise-evidence.json`；ticket 02 个人页截图 `docs/ui/profile-dark-1512x982.png` / `docs/ui/profile-light-1512x982.png`（真实 Electron 44、01 新外壳、1512×982 暗/亮两套主题；当前页面含个人资料、学习统计、外观、模型设置、数据管理与关于六卡）；ticket 09 学习统计截图 `docs/ui/stats-dark.png` / `docs/ui/stats-light.png`（统计页，Electron 44 真机、1512×982 暗/亮）与 `docs/ui/profile-stats-dark.png` / `docs/ui/profile-stats-light.png`（含学习统计卡片的个人页，同尺寸暗/亮）；ticket 03a 备考对话页截图 `docs/ui/screenshots/chat-light-1512x982.png` / `chat-dark-1512x982.png`（真实 Electron 44、01 新外壳、1512×982 暗/亮两套主题，含侧边栏真实线程列表、本机 mock 模型经真实 AI SDK 运行时的流式回答与输入区）；ticket 03b 对话 Markdown/公式截图 `docs/ui/screenshots/chat-markdown-dark-1512x982.png` / `chat-markdown-light-1512x982.png` 及证据 `docs/ui/chat-markdown-evidence.json`（真实 Electron 44、1512×982、固定 Markdown+公式夹具、真实 `.katex` 排版 DOM/字体/可见性与零外部请求）；ticket 04 预设系统真机截图 `docs/ui/screenshots/presets-{home,home-updated,management,management-edit,chat}-{dark,light}-1440x900.png`（9 张，真实 Electron 1440×900 暗/亮）与证据 `docs/ui/presets-evidence.json`（主页置顶、预设管理/编辑表单、对话切换预设保留上下文与重启持久化；当前结果以重跑及证据 JSON 为准）；ticket 10 每日灵感真机截图（真实 Electron 1440×900，共 9 张）：`docs/ui/screenshots/inspiration-guidance-home-dark-1440x900.png`、`inspiration-guidance-page-dark-1440x900.png`、`inspiration-home-dark-1440x900.png`、`inspiration-page-dark-1440x900.png`、`inspiration-home-light-1440x900.png`、`inspiration-page-light-1440x900.png`、`inspiration-error-dark-1440x900.png`、`inspiration-retry-dark-1440x900.png`、`inspiration-home-restart-dark-1440x900.png`，以及证据 `docs/ui/inspiration-evidence.json`（覆盖无模型引导、默认模型生成与缓存、同日重载/重启不重复请求、换一批、取材规则、503 失败与重试、零外部请求；当前结果以重跑及证据 JSON 为准）与证据说明 `docs/evidence/ticket-10/daily-inspiration-verification.md`；`docs/ui/screenshots/` 保留主页截图。

### 设计令牌与主题

- 所有颜色、渐变、阴影/光晕、圆角、间距、字体排印、过渡与焦点环集中定义在 `src/renderer/styles/tokens.css`：`:root` 放字体、字号、间距、圆角等尺度令牌，`[data-theme='dark']` 与 `[data-theme='light']` 各定义同一组语义令牌（`--color-bg`、`--color-surface`、`--color-text*`、`--color-accent*`、`--gradient-brand`、`--gradient-aurora`、`--gradient-hero`、`--shadow-card`、`--radius-card`、`--titlebar-height` 及 `--timer-*` 计时页、`--color-chart-slice-1..8` 图表扇区语义令牌等）。暗色表面使用提亮后的玻璃层次与描边光晕。
- 默认暗色：`index.html` 的 `<html lang="zh-CN">` 不预设静态 `data-theme`；preload 在页面脚本执行前通过同步 IPC 读取并写入持久化主题（异常/非法时回退到 `additionalArguments`/`process.argv` 中的 `--workbench-theme` 参数），`App.tsx` 只在拿到真实快照后才同步 `data-theme`（加载/失败态不覆盖 boot 主题），切换主题通过 `window.workbench.setTheme({ theme })` 写入 `settings.json`、同步原生窗口底色并在下次启动/重载恢复。
- `src/renderer/styles/app.css`、`todo.css`、`timer.css`、`profile.css`、`model-settings.css`、`stats.css`、`presets.css`、`inspiration.css`、`chat.css` 与各组件只消费 `var(--...)` 令牌，不硬编码颜色、渐变或阴影字面量；间距、圆角、字号、过渡分别来自 `--space-*`、`--radius-*`、`--text-*`/`--font-*`、`--transition-*` 与 `--focus-ring`。`tests/renderer/design-tokens.test.ts` 会扫描 `src/renderer` 下**全部 CSS**（含 `tokens.css` 以外的 `app.css`、`todo.css`、`timer.css`、`profile.css`、`model-settings.css`、`stats.css`、`presets.css`、`inspiration.css`、`chat.css` 及后续页面样式）与 TSX，检查两套主题令牌、`--color-bg` 一致性、所有 `var(--*)` 均有定义、无硬编码颜色/渐变，并按 WCAG 2.1 断言正文/辅助文字、状态色（success/warning/danger）与渐变按钮文字的对比度阈值均不低于 4.5:1。KaTeX 官方样式由 `src/renderer/main.tsx` 从 `node_modules` 引入（不在 `src/renderer` 扫描目录内，字体由 Vite 随产物本地打包）；自定义公式/降级样式位于 `app.css`，仍只消费设计令牌。
- **首帧主题无闪烁**：主进程维护当前持久化主题，通过独立的同步 IPC 通道 `BOOT_THEME_CHANNEL`（`workbench:get-boot-theme`，`src/shared/contract.ts`；`src/main/backend/ipc.ts` 的 `registerBootThemeIpc`，复用发送方主帧/导航白名单校验，独立于 `IPC_CHANNELS` 的 invoke 通道、不进入 `window.workbench`）向 preload 返回当前主题；preload 用 `ipcRenderer.sendSync` 读取并校验，异常/非法时回退到主进程经 `webPreferences.additionalArguments` 注入、出现在 `process.argv` 中的 `--workbench-theme=<theme>` 参数（`src/shared/theme-bootstrap.ts` 的 `formatThemeArgument` / `parseThemeArgument`）。`applyBootThemeToDocument` 在 `<html>` 一出现时即写入 `data-theme`（MutationObserver + `readystatechange`/`DOMContentLoaded` 兜底），因此亮色重载/冷启动首帧只出现 light，不依赖内联脚本，生产 CSP 仍保持 `script-src 'self'`、`connect-src 'self'`。
- 运行期切换主题后，后端快照变化经 `onSnapshot` 回调同步原生 `BrowserWindow.setBackgroundColor(WINDOW_BACKGROUND_BY_THEME[theme])`，原生窗口底色与页面主题保持一致。
- `--color-bg` 必须与主进程 `src/main/window-options.ts` 的 `WINDOW_BACKGROUND_BY_THEME` 严格一致：暗色 `#17151f`、亮色 `#f3f0e8`（首帧窗口底色与页面底色一致）。

### 如何按基线调整令牌

1. 对照 `docs/ui/home.jpg`（暗色）与 `docs/ui/home-light.jpg`（亮色），确定需要调整的是暗色块还是亮色块。
2. 只改 `src/renderer/styles/tokens.css` 中 `[data-theme='dark']` / `[data-theme='light']` 内对应语义令牌；新增语义令牌时两套主题都要补齐同名变量，避免组件里写回退颜色，并删除不再引用的令牌。
3. 若调整了 `--color-bg`，同步修改 `src/main/window-options.ts` 的 `WINDOW_BACKGROUND_BY_THEME`，保持首帧窗口底色与页面一致。
4. 尽量在 `app.css` / `todo.css` / `timer.css` / `profile.css` / `model-settings.css` / `stats.css` / `presets.css` / `inspiration.css` / `chat.css` 中复用现有类与令牌（`stats.css` 内新增类必须保持 `study-stats-*` 唯一前缀，`presets.css` 使用 `preset-mgmt-*` 前缀）；确需新样式时只引用 `var(--...)`，不写十六进制、`rgb()`/`rgba()`、`hsl()` 或渐变字面量；若改变正文/状态色或渐变按钮文字，请重新跑对比度断言确保 ≥ 4.5:1。
5. 运行 `pnpm test`（含设计令牌与对比度回归测试）、`pnpm typecheck` 与 `pnpm build`，再用 `node scripts/smoke.mjs` 生成暗/亮截图与基线对照（完整模式同时生成主页与备考对话页截图），并可用 `node scripts/verify-chat-markdown-ui.mjs --skip-build` 重新生成对话 Markdown/公式截图与证据 JSON，用 `node scripts/verify-presets-ui.mjs --out-dir docs/ui/screenshots` 重新生成 ticket 04 预设系统真机截图与证据，用 `node scripts/verify-inspiration-ui.mjs --out-dir docs/ui/screenshots` 重新生成 ticket 10 每日灵感真机截图与证据。

## 安全边界与架构

- **本地后端运行在 Electron 主进程**：`src/main/main.ts` 启动时打开 `openWorkbenchStore`（`src/main/backend/workbench-store.ts`，默认接入 `KeyringCredentialStore` 与 `createProviderAdapter`，测试可注入内存凭据存储与 mock 提供者）、`openTimerStore`（`src/main/backend/timer-store.ts`）、`openWhiteNoiseStore`（`src/main/backend/white-noise-store.ts`，均为纯 Node、无 Electron 依赖，便于单测）、`openPresetStore`（`src/main/backend/preset-store.ts`，`presets.json` 原子持久化与损坏恢复）、`openSkillStore`（`src/main/backend/skill-store.ts`，`skills.json` 内置/自定义技巧）、工作区文件监听 `WorkspaceFileService`、产物服务 `ArtifactService`、主页预设入口 `HomePresetEntryService`、对话服务 `ChatService`（`src/main/backend/chat-service.ts`，接入 `FileThreadRepository`、`resolvePreset` 与 `AgentRuntime`，主进程默认 `createAiSdkAgentRuntime()`，测试/harness 可注入 Mock 运行时）与每日灵感服务 `openInspirationService`（`src/main/backend/inspiration-service.ts`，接入 `resolveChatModel`、取材解析与 `createProviderInspirationModelClient`，`inspiration.json` 原子缓存与按日/并发/取消/失败回退），并分别通过 `registerWorkbenchIpc`（`src/main/backend/ipc.ts`）、`registerTimerIpc`（`src/main/backend/timer-ipc.ts`）、`registerWhiteNoiseIpc`（`src/main/backend/white-noise-ipc.ts`）、`registerPresetIpc`（`src/main/backend/preset-ipc.ts`）、`registerChatIpc`（`src/main/backend/chat-ipc.ts`）与 `registerInspirationIpc`（`src/main/backend/inspiration-ipc.ts`）注册固定 IPC 通道；ticket 05/16/17/21 又接入 `registerSkillIpc`、`registerArtifactIpc`、`registerWorkspaceFilesIpc`、`registerHomePresetIpc` 与数据管理 IPC，数据重置后由 `RuntimeIpcRegistry` 摘除/重注册运行期通道；首帧主题由 `registerBootThemeIpc` 单独注册同步读取通道；窗口控制由 `registerWindowControlIpc`（`src/main/window-controls.ts`）单独注册；正常关窗流程由 `src/main/timer-close.ts` 的关窗握手状态机驱动；冒烟启动门闩由 `src/main/startup-gate.ts` 提供（仅在设置 `STUDY_WORKBENCH_SMOKE_START_GATE` 时生效）。
- **渲染进程没有 Node 权限**：主窗口 `webPreferences` 设置 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`nodeIntegrationInSubFrames: false`、`nodeIntegrationInWorker: false`、`webSecurity: true`、`webviewTag: false`、`allowRunningInsecureContent: false`、`backgroundThrottling: false`（最小化窗口时计时不被节流），且仅在开发模式开启 `devTools`（见 `src/main/window-options.ts`）。
- **Typed preload API（仅主帧）**：`src/preload/preload.ts` 只在 `process.isMainFrame === true` 时通过 `contextBridge.exposeInMainWorld` 暴露两个对象：
  - `window.workbench`（`WorkbenchApi`，方法集合 = 与 `IPC_CHANNELS` 一一对应的白名单 invoke 通道方法 + 固定事件订阅 `onAppCloseRequest` / `onChatStream` / `onWorkspaceFilesChanged`；具体数量由契约动态派生，不在此写死）：
    - 工作区/主题（7 个）：`getSnapshot`、`createWorkspace`、`renameWorkspace`、`deleteWorkspace`、`selectWorkspace`、`setActiveMode`、`setTheme`（对应 `workbench:*` 通道）。
    - 个人资料与模型配置（8 个）：`getProfileAvatar`、`updateProfile`、`setProfileAvatar`、`createModelConfig`、`updateModelConfig`、`deleteModelConfig`、`setDefaultModel`、`testModelConnection`（对应 `workbench:get-profile-avatar`、`workbench:update-profile`、`workbench:set-profile-avatar`、`workbench:create-model-config`、`workbench:update-model-config`、`workbench:delete-model-config`、`workbench:set-default-model`、`workbench:test-model-connection`）。
    - 待办（5 个）：`getTodos`、`createTodo`、`updateTodo`、`setTodoCompleted`、`deleteTodo`。
    - 计时/科目（8 个）：`getTimerSnapshot`、`addSubject`、`renameSubject`、`deleteSubject`、`updateTimerSettings`、`saveTimerSession`、`commitTimerRecords`、`confirmAppClose`（对应 `timer:get-snapshot`、`timer:add-subject`、`timer:rename-subject`、`timer:delete-subject`、`timer:update-settings`、`timer:save-session`、`timer:commit-records`、`timer:confirm-close`）。
    - 资料库（10 个）：`getLibrary`、`importLibraryFiles`、`renameLibraryEntry`、`deleteLibraryEntry`、`retryLibraryDigest`、`readLibrarySource`、`readLibraryDigest`、`readLibraryIndex`、`openLibrarySource`、`revealLibrarySource`（对应 `workbench:get-library`、`workbench:import-library-files`、`workbench:rename-library-entry`、`workbench:delete-library-entry`、`workbench:retry-library-digest`、`workbench:read-library-source`、`workbench:read-library-digest`、`workbench:read-library-index`、`workbench:open-library-source`、`workbench:reveal-library-source`）。
    - 对话（ticket 03a/03c/04）：`getChatSnapshot`、`createChatThread`、`renameChatThread`、`deleteChatThread`、`selectChatThread`、`selectChatModel`、`sendChatMessage`、`stopChatMessage`、`retryChatMessage`、`selectChatPreset`（对应 `workbench:get-chat-snapshot`、`workbench:create-chat-thread`、`workbench:rename-chat-thread`、`workbench:delete-chat-thread`、`workbench:select-chat-thread`、`workbench:select-chat-model`、`workbench:send-chat-message`、`workbench:stop-chat-message`、`workbench:retry-chat-message`、`workbench:select-chat-preset`）。
    - 预设（ticket 04，9 个）：`getPresetSnapshot`、`createPreset`、`updatePreset`、`copyPreset`、`deletePreset`、`restorePreset`、`setPinnedPresets`、`importPreset`、`exportPreset`（对应 `workbench:get-preset-snapshot`、`workbench:create-preset`、`workbench:update-preset`、`workbench:copy-preset`、`workbench:delete-preset`、`workbench:restore-preset`、`workbench:set-pinned-presets`、`workbench:import-preset`、`workbench:export-preset`）。
    - 白噪音（4 个）：`getWhiteNoiseSnapshot`、`importWhiteNoiseFiles`、`deleteWhiteNoiseTrack`、`readWhiteNoiseAudio`（对应 `white-noise:get-snapshot`、`white-noise:import-files`、`white-noise:delete-track`、`white-noise:read-audio`）。
    - 每日灵感（ticket 10，3 个）：`getDailyInspiration`、`refreshDailyInspiration`、`cancelInspirationGeneration`（对应 `workbench:get-daily-inspiration`、`workbench:refresh-daily-inspiration`、`workbench:cancel-inspiration-generation`）。
    - 固定事件订阅（三者均只接受 listener、返回取消订阅函数、不接受任意通道名，登记于 `WORKBENCH_EVENT_LISTENERS` 白名单）：`onAppCloseRequest(listener)` 仅监听 `APP_CLOSE_REQUEST_EVENT`（`timer:app-close-request`）；`onChatStream(listener)` 仅监听 `CHAT_STREAM_EVENT`（`workbench:chat-stream`），接收流式增量与消息终态；`onWorkspaceFilesChanged(listener)` 仅监听工作区文件变化事件，用于右侧栏/文件列表的按作用域刷新。此外，技巧、主页预设入口、产物、工作区文件、Markdown 编辑、数据管理与保存/重置等新增控制通道也由契约动态派生，接入同一可信来源守卫；不在此逐个复制增补后的方法计数。
    - **输入校验与边界**：所有输入由主进程后端运行时校验；重命名/删除/选中必须携带模式并校验工作区归属；昵称/配置名/模型名按码点校验、Base URL 按 A6 约束校验、API Key 只写凭据存储且不进入快照；待办输入由主进程校验并采用临时文件 + 重命名的原子替换；计时相关通道校验科目存在、记录时间/有效秒数与配置上限、活动会话字段一致性与时间戳边界，非法载荷整体拒绝且不改内存/文件；对话通道校验模式与工作区归属/存在性、线程与消息存在性、标题与消息长度上限及重试目标状态，非法载荷整体拒绝且不改内存/文件；资料库通道不接收任意路径，导入时渲染层读取 `File` 字节随请求传给主进程，条目 id 校验安全格式后仅在当前工作区 `library/` 内定位，主进程所有读写都先经 `resolveSafePath` 做词法、`lstat` 符号链接/重解析点与 `realpath` 包含校验，系统打开/定位由主进程解析绝对路径后调用 Electron `shell`；白噪音通道同样不接收任意路径，导入只接收文件名与字节（扩展名白名单 + 魔数、大小与数量校验），id 必须为清单中已存在的安全 id，主进程对 `white-noise/` 目录、`white-noise.json` 与音频文件统一走 `SafeStoreFs` 的 `lstat`/重解析点拒绝与 `realpath` 包含校验，读取前先 `stat` 大小再整文件读入；预设通道运行时校验名称/描述/图标码点/提示词/输出约束/工具权限/默认模型 id 与置顶数量（严格 1–3、去重、必须存在），内置预设不可删除但可编辑/恢复默认，导入只接受内容字符串（≤256 KiB，严格校验 `format`/`version`/字段）且始终生成新自定义预设，不接收任意文件路径；每日灵感通道不接收任何参数，取材只读取计时快照与当前工作区 `workspaces/exam/*/threads/threads.json` 的线程预设元数据（非法/损坏线程文件忽略），模型调用复用 `model-http.ts` 的配置校验、禁重定向、超时/取消、响应体上限与状态分类，不把响应体或 Key 回显到错误/缓存/快照。
  - `window.windowControls`（`WindowControlsApi`）：`minimize()`、`toggleMaximize()`、`close()`、`getState()`、`onStateChanged(listener)`，状态形状为 `{ maximized: boolean, fullscreen: boolean }`；`onStateChanged` 返回取消订阅函数，preload 会把收到的状态事件归一化为布尔值。
  - 不暴露 `require`、`process`、`Buffer`、`module`、`ipcRenderer`、`electron`、文件系统或任意 IPC；子帧不暴露任何 API、也不注册监听。
- **首帧主题同步通道**：`BOOT_THEME_CHANNEL`（`workbench:get-boot-theme`）经 `registerBootThemeIpc` 注册，使用 `createIpcSenderGuard` 校验调用帧必须是主帧且 URL 通过导航白名单；不可信来源不返回主题。preload 只使用校验后的 `Theme` 值，非法/缺失/异常时回退到 `webPreferences.additionalArguments` 注入到 `process.argv` 的 `--workbench-theme` 参数或 `dark`。
- **窗口控制 IPC**：`WINDOW_CONTROL_CHANNELS` 固定为 4 个 `invoke` 通道 `window:minimize`、`window:toggle-maximize`、`window:close`、`window:get-state` 与 1 个主进程 → 渲染进程状态事件 `window:state-changed`。所有 `invoke` 通道复用 `createIpcSenderGuard` 做发送方校验（必须是主帧且 URL 通过导航白名单），处理器额外校验目标窗口归属（`event.sender === win.webContents`）、窗口未销毁，且**不接受任何参数**；`toggleMaximize` 在全屏、最大化和普通状态间切换并返回最新状态；`close` 通过 `setImmediate` 调度关闭以避免在 IPC 回调中同步销毁窗口；主进程监听 `maximize`/`unmaximize`/`enter-full-screen`/`leave-full-screen` 推送状态变化，`TitleBar` 据此更新最大化/还原按钮与 `html[data-window-maximized]`。
- **计时 IPC 与关窗握手**：全部计时/科目通道（含关窗确认 `timer:confirm-close`）都经 `createIpcSenderGuard` 校验调用帧必须是主帧且地址通过导航白名单，并逐项校验领域规则。主进程只向主窗口 `webContents` 发送固定事件 `APP_CLOSE_REQUEST_EVENT`（`timer:app-close-request`）；`src/main/timer-close.ts` 的 `createCloseHandshake` 保证关窗请求只发起一次，确认后销毁窗口，超时（默认 1.5 秒）先兜底暂停存储（独立短超时 500ms）再销毁窗口，迟到的确认不重复销毁。
- **对话 IPC 与流事件（ticket 03a）**：`registerChatIpc` 仅注册 `IPC_CHANNELS` 中固定的对话 invoke 通道，全部经 `createIpcSenderGuard` 校验调用帧必须是主帧且地址通过导航白名单，不受信任来源被拒绝且不触发存储/运行；参数由后端运行时校验。主进程只向主窗口 `webContents` 发送固定事件 `CHAT_STREAM_EVENT`（`workbench:chat-stream`），preload 只暴露 `onChatStream` 固定事件订阅；流事件与请求作用域绑定，工作区删除时中止该作用域活跃 run 并等待结算，墓碑阻止已删目录被重建。
- **退出协调与关窗握手共存**：`src/main/shutdown.ts` 的 `ShutdownCoordinator` 与 `src/main/quit-coordinator.ts` 的 `createQuitCoordinator` 构成唯一 `before-quit` 退出入口（主进程只注册一个 `before-quit` 监听器），首次触发阻止默认退出并执行已注册清理任务后再保底调用 `app.quit()`。`main.ts` 为每项资源登记独立 5 秒超时的清理任务：工作区文件监听（`workspaceFileService.dispose()`）、主页预设入口、对话服务（`chatService.dispose()`：中止并等待活跃 run）、每日灵感（`inspirationService.dispose()`：中止在途生成，不写半成品缓存）、计时存储、产物服务、资料库（`store.dispose()`：中止在途消化并释放资源）、预设库、技巧库与白噪音存储。正常关闭窗口由标题栏关闭按钮或系统关闭触发 `close` 事件，经 `src/main/timer-close.ts` 的关窗握手阻止默认关闭、通知渲染层暂停计时并落盘，渲染层确认或 1.5 秒超时兜底后销毁窗口；有未保存 Markdown 草稿时通过 `holdAppClose/cancelAppClose` 续租并等待保存/放弃/取消，超时仍由主进程有界兜底。窗口全部关闭后经 `window-all-closed` → `app.quit()` → `before-quit` 才执行上述资源清理。两条路径职责分离：窗口关窗握手负责计时/未保存草稿，`before-quit` 做资源退出清理，不重复注册或竞争退出监听器；Alt+F4/系统退出等直接调用 `app.quit()` 的路径同样只走 `before-quit` 单入口。
- **凭据与模型请求边界（ticket 02）**：API Key 仅由主进程 `src/main/backend/credentials.ts` 经 `@napi-rs/keyring` 写入 Windows 凭据管理器（惰性动态导入、构建 external）；`models.json`/`profile.json`/日志/错误信息/快照/界面均不含明文 Key，界面只显示「已保存（不回显）/未设置」。提供者适配层不跟随重定向（`redirect:'manual'`）、限制响应体 64 KiB、丢弃响应体且绝不回显 Key 或响应内容，已保存 Key 的测试只允许发往绑定模板与规范化 Base URL；Base URL 按 A6 限制远程 http、允许回环/局域网私有地址并阻断链路本地/云元数据地址。
- **IPC 发送方校验与单实例**：工作台（含资料库）、计时、白噪音、对话、预设、技巧、每日灵感、主页预设入口、产物/工作区文件、数据管理（含导出备份与重置）等各领域通道，以及首帧主题与窗口控制通道，都经 `createIpcSenderGuard` 或同等来源守卫检查调用帧必须是主帧且地址通过导航白名单，隔绝后续隔离 HTML 预览等子帧（测试由契约动态派生全部 `IPC_CHANNELS`、对话固定事件通道与 `WORKBENCH_EVENT_LISTENERS` 并逐通道/逐方法验证不受信任来源被拒绝）；主进程使用 `app.requestSingleInstanceLock()` 防止双开覆盖同一数据根。
- **导航与加载限制**：主进程拒绝 `window.open`（`setWindowOpenHandler` 返回 `deny`）；`will-navigate` 只允许当前本地页面（生产为 `dist/renderer/index.html`，开发为 Vite 地址同源）；移除应用菜单。自定义标题栏与无边框窗口不降低上述任何设置。
- **CSP**：`index.html` 中生产 CSP 为 `default-src 'self'`、`script-src 'self'`、`style-src 'self' 'unsafe-inline'`、`img-src 'self' data: blob:`、`media-src 'self' blob:`、`frame-src 'self' blob:`、`font-src 'self' data:`、`connect-src 'self'`（`blob:` 仅用于本地源文件的图片/音视频/PDF 预览）；开发模式下 Vite 插件仅在 serve 阶段放行内联脚本与本地开发地址（`http://localhost:5173`、`ws://localhost:5173`）以支持热更新与 React Refresh，生产构建保持严格策略。首帧主题走同步 IPC + preload 引导，不需要内联脚本。
- **路由**：hash 路由（`#/home`、`#/todo`、`#/timer`、`#/stats`、`#/inspiration`、`#/management`、`#/library`、`#/profile`、`#/workspace`），未知地址显示「页面不存在」。

## 目录结构

```text
src/
  main/
    main.ts                  # Electron 主进程入口、窗口生命周期、关窗握手、before-quit 退出协调、IPC 注册、主题底色同步与状态推送
    shutdown.ts              # 可复用退出协调器（单次执行、防重入、独立超时与错误隔离）
    quit-coordinator.ts      # 可单测的 before-quit 接线（防重入、清理失败仍保底退出）
    startup-gate.ts          # 冒烟冷启动门闩（仅 STUDY_WORKBENCH_SMOKE_START_GATE 生效）
    timer-close.ts           # 正常关闭暂停计时与确认/超时兜底状态机（纯逻辑）
    window-options.ts        # 窗口安全/外观选项、主题底色映射与导航白名单策略（纯函数，可单测）
    window-controls.ts       # 窗口控制 IPC 注册、窗口归属校验与状态事件绑定（无 Electron 依赖，可单测）
    backend/
      workbench-store.ts     # 工作区/个人资料与头像/模型配置/待办/资料库 JSON 持久化、目录布局、CRUD 与校验（默认接入 Keyring + provider adapter）
      credentials.ts         # CredentialStore 抽象、KeyringCredentialStore（@napi-rs/keyring 惰性动态导入）与内存测试实现
      provider-adapter.ts    # OpenAI 兼容 / Anthropic Messages 连接测试适配器（超时、禁重定向、响应结构校验、安全映射）
      mock-provider.ts       # 确定性测试用 mock 提供者（规则/自定义 handler/delay）
      chat-domain.ts         # 对话领域校验/规范化（标题/消息、遗留 streaming 恢复、上下文构造等纯辅助）
      chat-state-store.ts    # 不可变版本化对话状态、每作用域串行队列、写前发布/回滚与已删作用域墓碑
      chat-run-manager.ts    # 对话 run 调度、流式增量、停止、作用域中止与 dispose
      chat-service.ts        # 对话 API 编排、工作区归属校验、线程 CRUD 与工作区删除联动
      chat-ipc.ts            # 固定对话 IPC 通道注册、发送方守卫与流事件出口
      preset-domain.ts       # 预设状态解析/规范化、损坏备份判定、恢复默认与唯一命名辅助
      preset-store.ts        # presets.json 原子持久化（先写盘后发布内存）、内置保护、CRUD、置顶 1–3、导入导出与损坏恢复
      preset-prompt.ts       # 预设策略/输出约束/工具权限到系统提示词段的纯渲染
      preset-ipc.ts          # 9 个固定预设 IPC 通道注册与发送方守卫
      inspiration-errors.ts  # 每日灵感类型化错误 InspirationError（错误码 + 可读中文消息）
      inspiration-prompt.ts  # 每日灵感提示词构造（3–5 条 JSON、取材输入防注入）
      inspiration-parser.ts  # 模型文本解析、字段清洗/截断/去重、3–5 条边界与可读错误
      inspiration-source.ts  # 取材解析：近 7 个本地日计时科目 → 最近使用过的备考预设（线程）→ 默认内置预设
      inspiration-model-client.ts # 每日灵感模型客户端（OpenAI 兼容 / Anthropic，复用 model-http 安全边界与中文错误映射，含 Mock 客户端）
      inspiration-service.ts # 灵感按日缓存 inspiration.json、同日不重复调用、换一批、并发共享、取消、失败保留旧缓存与原子写盘
      inspiration-runtime.ts # 把 WorkbenchStore/TimerStore/PresetStore 适配为灵感模型与取材解析器
      inspiration-ipc.ts     # 3 个固定每日灵感 IPC 通道注册与发送方守卫
      model-text-extract.ts  # OpenAI 兼容 / Anthropic 响应文本提取（灵感与模型消化共用）
      agent-runtime.ts       # AgentRuntime 接口、AgentRuntimeError 与中止错误判定
      mock-agent-runtime.ts  # 确定性可注入 Mock 运行时（流式分块、中止、attempt 差异与错误标记）
      thread-repository.ts   # ThreadRepository 接口与 FileThreadRepository（threads.json 原子读写、备份恢复）
      timer-store.ts         # timer.json 持久化、版本校验、备份规范化、计时/科目领域校验
      white-noise-store.ts   # 白噪音清单与音频副本持久化、lstat/realpath 安全路径、导入/删除/读取、失败回滚与启动对账
      white-noise-recovery.ts # 白噪音清单解析/独占备份/规范化写回、未引用音频隔离（recovered-*）与恢复告警
      white-noise-ipc.ts     # 白噪音 4 个 IPC 通道注册与发送方校验
      library-store.ts       # 资料库 facade：清单提交点、导入/重命名/删除/读取与编排
      library-manifest.ts    # 资料库清单解析、校验、版本与损坏备份（纯逻辑）
      library-index.ts       # INDEX.md 渲染（纯函数）
      library-recovery.ts    # 启动恢复：源文件对账（共享大小写-only 临时名 helper）、孤儿/临时文件/历史 .trash 清理
      safe-fs.ts             # 可复用安全存储基础设施：lstat 拒绝符号链接/重解析点、realpath 包含校验、原子写、wx 独占备份、安全读取与串行队列（资料库与白噪音共用）
      digest-scheduler.ts    # 消化并发队列、超时/AbortSignal、取消等待与槽位释放
      digest.ts              # 消化管线接口（DigestProcessor 支持 AbortSignal/超时/readSource、并发配置）
      digest/                # 本地消化：错误类型/表格 helper、元数据、TXT/MD/PDF/PPTX 解析模块与 worker_threads 客户端/入口
      fs-utils.ts            # 原子写文件、严格 JSON 读取（区分缺失/损坏/IO 错误）
      ipc.ts                 # 工作台 IPC 通道（含资料库）、首帧主题同步通道、发送方守卫、系统 shell 与原生窗口底色同步
      timer-ipc.ts           # 计时/科目 IPC 通道注册与关窗确认
  preload/
    preload.ts               # contextBridge 入口（仅主帧暴露 workbench 与 windowControls，同步首帧主题，固定关窗与对话流事件转发）
    api.ts                   # typed WorkbenchApi / WindowControlsApi 工厂与状态归一化（含 onChatStream 固定订阅）
  shared/
    domain.ts               # 工作区/个人资料/模型配置领域类型、常量与快照辅助函数
    chat.ts                 # 对话线程/消息/快照/流事件类型、长度上限与 chatErrorMessage 可读错误文案（含线程 presetId）
    presets.ts              # 预设字段/工具权限/输出约束/快照/导入导出类型、5 个内置预设与共享校验辅助
    providers.ts            # 11 个服务商模板、Base URL 安全规范化与模型/Key 常量
    validation.ts           # 昵称/配置名/模型名共享码点校验
    about.ts                # 产品名/版本（单一来源 package.json）与 12 项开源许可清单
    todo.ts                 # 待办领域类型与按日顺延纯函数
    timer.ts                # 计时/科目类型、格式化与统计口径、异常会话恢复辅助
    inspiration.ts          # 每日灵感共享领域类型/常量、空快照、来源文案与响应联合类型
    timer-engine.ts         # 纯函数计时状态机（三模式、暂停/继续、阶段轮转、上限防护）
    white-noise.ts          # 用户导入白噪音共享类型/常量/中文提示、扩展名与魔数校验、大小/数量预检、音量与增益换算
    stats.ts                # 学习统计纯聚合（7/30 天每日序列、按日科目占比、学习概览）与日期/占比格式化
    library.ts              # 资料类型/扩展名、条目与消化状态类型、搜索与类型筛选
    library-limits.ts       # 导入大小/数量/目录深度与预览/读取上限、跳过原因与摘要格式化
    contract.ts             # IPC 通道、固定事件名（APP_CLOSE_REQUEST_EVENT / CHAT_STREAM_EVENT / WORKBENCH_EVENT_LISTENERS）与请求/响应类型契约（含待办、个人资料/模型、计时、资料库、对话、预设、每日灵感、BOOT_THEME_CHANNEL 与 WindowState / WindowControlsApi）
    theme-bootstrap.ts       # 启动主题参数格式化/解析与首帧 data-theme 写入（MutationObserver + 兜底事件）
    global.d.ts              # window.workbench / window.windowControls 类型声明
  renderer/
    main.tsx / App.tsx       # React 挂载、PresetProvider/TodoProvider/TimerProvider/WhiteNoiseProvider/ChatProvider/InspirationProvider/快照加载、主题同步、路由与全幅窗口布局
    router.ts / useHashRoute.ts / actions.ts / error-message.ts / useModalFocus.ts / clipboard.ts
    file-bytes.ts / dropped-files.ts  # 导入文件读取、拖拽遍历与限制
    audio/
      web-audio.ts           # 共享 Web Audio 辅助：AudioContext 解析、swallow、安全 resume/suspend/close 与节点断开（响铃与白噪音共用）
    chat/
      ChatProvider.tsx       # 对话作用域状态 Provider、useChat()、流事件合并与动作封装（含 selectPreset）
      ChatPanel.tsx          # 完整备考对话面板（真实线程/模型/预设/技巧/引用/附件/产物入口、流式/停止/重试/错误）
    drawing/                 # Mermaid/SVG/函数图/几何图渲染、SVG 消毒与绘图相关组件
    artifacts/               # 产物面板、产物预览/导出/打开与局部渲染错误兜底
    editor/                  # CodeMirror 6 Markdown 编辑器、新建对话框、预览与未保存确认
    skills/                  # 技巧管理页签、表单、Provider 与导入导出
    presets/
      PresetProvider.tsx     # App 级预设库 Provider、usePresets() 与 CRUD/置顶/导入导出动作
      PresetManagementPage.tsx # 预设与技巧管理页（预设/技巧页签、置顶、导入导出与表单入口）
      PresetForm.tsx         # 预设新建/编辑完整字段表单（工具权限、输出约束、默认模型覆盖）
      PresetCard.tsx         # 预设卡片展示与编辑/复制/恢复默认/删除/导出/置顶操作
      preset-file.ts         # 本地文件读取与 JSON 下载触发辅助
    inspiration/
      InspirationProvider.tsx # App 级每日灵感 Provider（不主动请求）、按日已加载标记与 ensureLoaded/refresh/retry/cancel
      InspirationCard.tsx    # 主页灵感卡（前 2 条、每日 N 条、换一批/取消、无模型引导、错误重试、来源与缓存状态）
    todo/
      TodoProvider.tsx       # 待办状态 Provider 与 useTodos()
    timer/
      TimerContext.tsx       # TimerProvider、useTimerController()、心跳与关窗握手暂停落盘
      types.ts / chime.ts    # 计时控制器类型与到期响铃（使用共享 audio/web-audio.ts）
    white-noise/
      player.ts              # 白噪音播放器：懒创建 AudioContext、decode 缓存（LRU 3）、循环源/增益、suspend 暂停、closed 重建与系统挂起恢复
      controller.ts          # 白噪音控制器：清单加载、导入预检/重试、选中/播放/暂停/音量/删除、errorKind 与 starting 状态
      WhiteNoiseContext.tsx  # WhiteNoiseProvider（App 级跨路由存活）与 useWhiteNoiseController()
    components/
      TitleBar.tsx           # 自定义标题栏（品牌区 + 最小化/最大化还原/关闭）
      BrandMark.tsx          # 渐变圆角双星品牌图标（尺寸 sm/md/lg，与标题栏共享 Glyph）
      Sidebar.tsx            # 侧边栏面板、导航、真实待办徽标、工作区与真实对话线程列表、主题切换
      TimerRing.tsx          # 主页计时器卡装饰圆环（CSS 令牌着色）
      TrendChart.tsx         # 主页统计卡趋势面积/折线图（CSS 令牌着色）
      Icon.tsx               # 统一线性图标集
      InlineNameForm.tsx / DeleteWorkspaceDialog.tsx
      DeleteLibraryEntryDialog.tsx / LibraryIndexDialog.tsx / LibraryDigestView.tsx / LibrarySourcePreview.tsx
      PageShell.tsx / ComingSoonPanel.tsx
      profile/
        IdentityCard.tsx       # 个人资料卡（昵称保存、头像上传/移除、空 MIME 魔数嗅探）
        StudyStatsCard.tsx     # 个人页学习统计卡（累计/今日/学习天数、#/stats 入口、加载/错误/空态）
        AppearanceCard.tsx     # 外观卡（深/浅按钮 aria-pressed、即时切换并持久化）
        ModelSettingsSection.tsx # 模型设置区（空态引导、配置列表、表单/删除确认切换）
        DataManagementCard.tsx # 数据管理卡（位置读取、打开目录、导出备份、二次确认重置）
        AboutCard.tsx          # 关于卡（产品名/版本/12 项开源许可）
        model/
          ModelConfigForm.tsx  # 新增/编辑表单、模板自动填充、Base URL 警告、清除已保存 Key 复选框
          ModelConfigItem.tsx  # 配置项（服务商/模型/Base URL/凭据状态、设为默认/测试连接/编辑/删除）
          ConfirmDeleteDialog.tsx # 删除配置确认对话框（role=dialog、焦点陷阱/恢复、Escape）
          useIsMounted.ts
      stats/
        TrendLineChart.tsx     # 7/30 天每日学习时长趋势折线/面积图（SVG，令牌着色）
        SubjectShareChart.tsx  # 所选日期科目占比饼图与图例（SVG，令牌着色）
      todo/
        TodoList.tsx         # 待办列表（page / card 变体）
        TodoCard.tsx         # 主页待办卡片（第 06 张 ticket 真实待办）
      timer/
        TimerDial.tsx        # 计时表盘、模式 tablist、状态胶囊、科目药丸与操作按钮
        SubjectPanel.tsx     # 科目新增/重命名/删除
        DeleteSubjectDialog.tsx # 删除科目确认对话框
        TimerRecords.tsx     # 最近计时记录（最多展示 30 条）
        TimerNoticeBanner.tsx # 全局计时提示横幅（role="status"）
        WhiteNoisePanel.tsx  # 计时页白噪音面板：空态/多选导入/拖拽/列表选择/播放暂停/音量/删除/可读错误与重试
    pages/
      HomePage.tsx           # 主页控制台（真实待办/计时/统计/灵感四卡与可用的置顶预设/快速开始）
      TodoPage.tsx           # 待办页（第 06 张 ticket）
      TimerPage.tsx          # 计时页（第 07 张 ticket）
      StatsPage.tsx          # 学习统计页（第 09 张 ticket：7/30 天趋势、日期科目占比、空态与重试）
      InspirationPage.tsx    # 每日灵感页（第 10 张 ticket：全部条目、换一批/取消、无模型引导与重新检查、失败重试、来源/模型/缓存状态）
      ProfilePage.tsx        # 个人页六卡：个人资料、学习统计、外观、模型设置、数据管理、关于
      WorkspacePage.tsx      # 工作区页：备考真实对话 + 实时文件右栏 + Markdown 编辑器；探索模式有意仅保留空态骨架
      LibraryPage.tsx / NotFoundPage.tsx
    styles/
      tokens.css             # 尺度令牌 + [data-theme='dark'] / [data-theme='light'] 语义令牌（含 --timer-*、--color-chart-slice-1..8）
      app.css                # 全幅窗口背景、标题栏、侧边栏、主页卡片、资料库、Markdown 与通用空态/引导样式（只消费令牌）
      todo.css               # 待办页与主页待办卡片样式（只消费令牌）
      timer.css              # 计时页/表盘/科目/记录/提示横幅样式（只消费令牌）
      profile.css            # 个人页卡片/头像/外观/关于与 .profile-stats-* 统计卡样式（只消费令牌）
      model-settings.css     # 模型设置列表/表单/删除对话框样式（只消费令牌）
      chat.css               # 备考对话面板/线程头/消息气泡/输入区样式（只消费令牌）
      presets.css            # 预设与技巧管理页样式（preset-mgmt-* 唯一前缀，只消费令牌）
      stats.css              # 学习统计页/卡片/折线图/饼图与图例样式（study-stats-* 唯一前缀，只消费令牌）
      inspiration.css        # 每日灵感页/主页灵感卡/引导/错误/取消状态样式（只消费令牌）
      workspace-files.css    # 实时右栏文件列表/预览/PDF/HTML 沙箱/调宽样式（只消费令牌）
      markdown-editor.css    # Markdown 编辑器、实时预览、新建对话框/未保存确认样式（只消费令牌）
scripts/
  build-main.mjs             # esbuild 打包主进程、preload 与 digest worker（electron/@napi-rs/keyring 等 external）
  dev.mjs                    # 开发启动（Vite + Electron）
  smoke.mjs                  # 真机冒烟 + 截图脚本（CDP 驱动；完整模式含本机 mock 模型对话）
  smoke-keyring.mjs          # 真机 Windows 凭据管理器冒烟（Electron 44 + @napi-rs/keyring，隔离数据目录）
  verify-*.mjs               # 16 个源码真机验收入口 + verify-packaged.mjs 打包产物入口（逐项命令、说明见「全量验收入口」）
  lib/*-verify/              # 各验收的阶段模块、夹具、本机 mock 服务与证据收集
  lib/electron-harness.mjs   # 共用辅助库（参数解析、CDP 客户端、截图、CSP 分析、主题时间线等）
  generate-digest-fixtures.mjs # 确定性重建 tests/fixtures/digest 的薄入口（常规使用不必重生成）
  ticket-worktree.ps1        # 并行施工 worktree 脚本（见 docs/agents/parallel-workflow.md）
tests/
  backend/                   # 工作区/待办/计时/个人资料与模型配置/凭据存储/提供者适配器/资料库存储与备份/对话后端（按职责拆分为线程仓库、Mock 运行时、领域/状态存储、运行生命周期、服务与 IPC 测试）/预设存储与对话预设（preset-store.test.ts、preset-ipc.test.ts、chat-presets.test.ts）/每日灵感（inspiration.test.ts：解析/条数边界/取材/模型客户端/缓存/取消/并发/失败重试）/写失败注入、崩溃收敛、结构与 IPC 契约动态派生/全通道信任边界测试
    personal-settings.test.ts # 个人资料/头像/模型配置/默认模型/凭据存储与 A1/A3/A5/A6/A7 回归
    provider-adapter.test.ts  # 提供者适配器（状态码/超时/重定向/响应校验/Base URL 安全）与 mock 提供者
  shared/                    # 待办与计时领域规则、计时引擎、学习统计聚合（stats.test.ts）、资料库限额、共享校验与提供者规则纯函数测试
  main/                      # 窗口安全、preload 暴露、首帧主题、关窗握手、窗口控制、窗口底色同步、启动门闩、退出协调与退出接线测试
  renderer/                  # 壳层/主页/待办/计时页与控制器、跨页集成、学习统计页与个人页统计卡片、统计样式隔离、资料库页面/弹窗/剪贴板、个人页、预设管理页/置顶预设/对话预设选择、对话流程、每日灵感（inspiration.test.tsx：主页首次生成/缓存/换一批/无模型引导/不在后台生成/失败重试/并发取消与重启）、设计令牌、标题栏、侧边栏视觉、可访问性与对话框测试
    preset-management.test.tsx # 预设管理页（完整字段 CRUD、内置保护/恢复默认、置顶 1–3、导入导出与错误处理）
    home-pinned-presets.test.tsx # 主页置顶预设与持久化
    chat-model-selector.test.tsx # 模型与预设选择器、对话切换预设保留上下文与默认模型覆盖
    chat-sidebar.test.tsx     # 侧边栏真实对话线程列表（新建/切换/重命名/删除、模式隔离、探索占位）
    chat-workspace-layout.test.tsx # 工作区布局与真实 Composer 入口（流式、停止、重试、可读错误、探索空态、右栏折叠、模型/预设/技巧/引用/附件）
    chat-rendering.test.tsx   # 对话消息 Markdown 与真实 KaTeX 公式排版（标题/列表/表格/代码/引用、流式/停止/重试、XSS 防护）
    chat-write-failure.test.tsx # 终态写盘失败恢复测试（可读错误、输入解禁、重试得到新回答）
    safe-markdown.test.tsx    # 共享 SafeMarkdown 真实公式排版、GFM、安全边界、恶意公式/原始 HTML 与无网络请求
    safe-markdown-limits.test.tsx # 无效/超长/超预算公式降级与输入/节点/深度/扫描上限
    profile.test.tsx          # 个人页界面集成（个人资料/学习统计/外观/模型设置/关于，含 A1/A4/A6/A7）
    profile-data-management.test.tsx # 数据管理位置/打开目录、备份/重置交互与位置读取失败不显示假加载态
    stats-page.test.tsx       # 学习统计页集成（7/30 天与日期切换、空态、加载/错误重试、已删除科目）
    profile-study-stats.test.tsx # 个人页学习统计卡片集成（概览、入口、空态、加载/错误重试）
    stats-styles.test.ts      # stats.css 的 study-stats-* 唯一前缀与主页/统计页样式隔离回归
    inspiration.test.tsx      # 每日灵感界面集成（主页首次生成/缓存/换一批/同日不重复、无模型引导与重新检查、不在后台生成、失败重试/取消/并发与重启）
  smoke/                     # 冒烟辅助库（electron-harness）单测
  helpers/                   # 临时目录、假 IPC/window、窗口控制 stub、工作台与计时/白噪音 harness（含内存凭据/mock 提供者、默认 Mock 灵感客户端与 inspirationNow 注入）、共享 fake-web-audio（响铃/白噪音测试共用）与对话测试 harness（chat-harness.ts：可注入 Mock 运行时/文件仓库/内存状态）
docs/
  agents/                    # agent 协作约定（并行施工、术语、tracker 等）
  adr/                       # 架构决策记录
  evidence/ticket-22/        # 当前最终端到端验收总记录（README.md）
  evidence/ticket-{10,11,13,14,15,16,18,19,21}/ # 各历史专题的验证说明与已解决返工记录（只作过程资料）
  ui/                        # 视觉基线图 home.jpg / home-light.jpg；主页、计时页、个人页、学习统计与备考对话页截图（profile-dark/light-1512x982.png、timer-page-dark/light.png、stats-dark/light.png、profile-stats-dark/light.png、screenshots/ 下的 home-*/chat-*/chat-markdown-*-1512x982.png），白噪音截图与真机证据（screenshots/white-noise-timer-dark/light-1512x1400.png、white-noise-evidence.json），ticket 03b 对话 Markdown/公式真机证据（chat-markdown-evidence.json），ticket 04 预设系统真机截图（screenshots/presets-*-1440x900.png）与证据（presets-evidence.json），ticket 10 每日灵感真机截图（screenshots/inspiration-*-1440x900.png，9 张）与证据（inspiration-evidence.json）
.scratch/v1-foundation/      # v1 规格、路线图与施工 tickets（含后续工作流/测试票）
```

## 测试与验收基础

### 先看：全量验收入口

`pnpm verify` 只是**静态检查 + Vitest + 构建**，不是整机验收。真正的 16 个源码 `scripts/verify-*.mjs` 入口都需要 Windows 桌面会话与已安装的 Electron 44，使用隔离临时数据目录/空临时 profile，并由脚本启动、清理 Electron；模型相关场景使用本机 `127.0.0.1` mock/模拟服务，不需要真实厂商 API Key。`smoke-keyring.mjs` 例外地按设计对真实 Windows Credential Manager 执行保存/读取/清理/删除探针，并删除探针条目。打包产物另有 1 个 `scripts/verify-packaged.mjs` 入口（启动 `release/win-unpacked` 或 `--exe` 指定的安装后 exe，同样使用隔离数据）。

**2026-12-25 验收基线**：全部 16 个源码 `verify-*.mjs` 在最终构建上已运行完毕并 exit 0；完整 `pnpm smoke` 与 `pnpm smoke:keyring` 也已 exit 0；打包产物 `verify-packaged.mjs` 见 [docs/evidence/ticket-28/README.md](docs/evidence/ticket-28/README.md)。验收结论以各命令退出码为准，多数入口同时把结果写入刷新后的 `docs/ui/*-evidence.json` 与截图（`verify-digest-ui` / `verify-model-digest-ui` 的摘要走终端输出、截图写 `docs/ui/screenshots/`，不产出同名 evidence JSON）；ticket 22 验收总记录见 [docs/evidence/ticket-22/README.md](docs/evidence/ticket-22/README.md)；本文不缓存测试用例数、检查项数、耗时或逐次结果。历史专题说明位于 `docs/evidence/ticket-{10,11,13,14,15,16,18,19,21}/README.md`，只作过程资料。

| 真机验收入口（仓库根目录运行） | 覆盖重点 | 构建参数 |
| --- | --- | --- |
| `node scripts/verify-home-console.mjs` | 真实主页四卡、置顶/快速开始进线程、状态联动与暗/亮截图 | 默认复用现有构建；`--rebuild` |
| `node scripts/verify-chat-markdown-ui.mjs` | 对话 Markdown、真实 KaTeX DOM/字体/可见性、离线 | 默认自动构建；`--skip-build` |
| `node scripts/verify-chat-model-ui.mjs` | 模型选择/切换保留上下文、mock OpenAI、重启持久化 | 默认自动构建；`--skip-build` |
| `node scripts/verify-digest-ui.mjs` | 本地资料库消化、详情渲染/复制/失败与安全边界 | 默认自动构建；`--skip-build` |
| `node scripts/verify-skills-ui.mjs` | 技巧管理/启停/导入导出、自动工具与手动技巧、重启 | 默认复用现有构建；`--rebuild` |
| `node scripts/verify-drawing-ui.mjs` | Mermaid/SVG/函数图/几何图、产物保存/重开/重启/离线 | 默认自动构建；`--skip-build` |
| `node scripts/verify-presets-ui.mjs` | 预设置顶/管理 CRUD/导入导出、对话切换保留上下文与重启 | 默认复用现有构建；`--rebuild` |
| `node scripts/verify-inspiration-ui.mjs` | 灵感无模型引导/缓存/取材/重试与离线 mock | 默认复用现有构建；`--rebuild` |
| `node scripts/verify-explicit-retrieval-ui.mjs` | 显式检索、引用/出处、防注入、预设权限门控 | 默认自动构建；`--skip-build` |
| `node scripts/verify-ticket19-ui.mjs` | 附件（图片多模态/文本）、@ 引用、学习档案出处与隔离 | 默认自动构建；`--skip-build` |
| `node scripts/verify-model-digest-ui.mjs` | 模型消化视觉/转写、能力不足、失败重试与详情 | 默认自动构建；`--skip-build` |
| `node scripts/verify-data-management.mjs` | 数据目录/打开文件夹、zip 备份完整性与脱敏、重置 | 默认自动构建；`--skip-build` |
| `node scripts/verify-markdown-editor.mjs` | 新建/编辑/实时预览/保存/冲突/未保存离开与关闭保护 | 默认自动构建；`--skip-build` |
| `node scripts/verify-right-sidebar.mjs` | 右栏文件类型/PDF canvas/HTML 沙箱/实时刷新/调宽/隔离 | 默认自动构建；`--skip-build` |
| `node scripts/verify-exploration-ui.mjs` | 探索工作区 CRUD、有意保留的空态/右栏、备考隔离与后端拒绝 | 默认自动构建；`--skip-build` |
| `node scripts/verify-white-noise.mjs` | 导入/播放/音量/切页/最小化/计时并行/删除/重启与离线 | 默认自动构建；`--skip-build` |

- **参数约定**：上表“默认复用现有构建”的四个脚本（home-console、skills、presets、inspiration）会先校验 `dist/` 与 `dist-electron/` 存在，可加 `--rebuild` 重新构建，不接受 `--skip-build`；其余 12 个默认自动构建，若刚执行过 `pnpm verify`/`pnpm build` 可加 `--skip-build` 复用。所有入口都支持 `--help`，以 `--help` 为准；常用选项还有 `--out-dir <目录>`、`--width`、`--height`、`--timeout`、`--keep-data`、`--json`，并非每个脚本都支持全部选项；white-noise/exploration 使用 `--out`、`--evidence` 指定截图/证据位置。`node scripts/smoke.mjs --help` 单独查看完整冒烟选项。
- **执行顺序与副作用**：先 `pnpm install` → `pnpm verify`（得到类型检查/单测/构建基线）→ 关闭其他 Electron 实例 → 串行运行需要的验收入口。验收会真实启动并操作 Electron、占用本机回环端口，建议不要并发。`verify-*.mjs` 与完整 smoke 默认会回写 `docs/ui/screenshots/`，其中多数还会刷新 `docs/ui/*-evidence.json`（部分 `--out-dir` 只改截图目录，证据仍写回仓库；digest-ui/model-digest-ui 主要产出截图与终端摘要）；只读复跑请在临时副本/独立工作树中进行，不要把这些运行产物当成普通文档编辑。
- **`pnpm smoke`**：完整模式在当前隔离临时数据里自动启动本机 mock OpenAI、创建临时默认模型并删除，覆盖主页/暗亮主题/重启首帧、工作区 CRUD、真实 AI SDK 运行时流式对话与对话页截图；`--screenshots-only` 是更快的启动/主题/截图子集，跳过写操作、对话与重启检查。`pnpm smoke:keyring` 需先构建，真实写删系统凭据探针；两个命令都已在 2026-12-25 最终构建验收通过（详见下文）。

### 验收边界与已知限制

- **真实厂商模型未做真机验收**：真实 Key、真实云端模型的 OCR/ASR 质量与真实对话/灵感生成效果没有用真机验证；模型驱动的验收使用本机 `127.0.0.1` mock/模拟端点或测试假服务，验证的是应用侧请求结构、渲染、错误处理、重试与数据边界，不代表真实厂商模型的效果。
- **白噪音与响铃未人工听测**：真机脚本通过 Web Audio 探针验证节点、解码、播放状态、计时推进与界面行为，但 `audibleListening: false`；不证明具体设备上的实际可听性/音质，也未覆盖所有音频编解码组合。
- **OS 级交互不是全真机覆盖**：真实 Electron 验收覆盖点击 `+` 后经文件输入选择附件；操作系统文件拖入、系统剪贴板粘贴由 jsdom 合成事件测试覆盖。原生保存对话框取消/失败、导出取消/失败主要由 jsdom/测试注入或主进程验收环境变量旁路覆盖，未用真实人工鼠标操作系统对话框；凭据管理器的真机覆盖是 `smoke-keyring` 的探针流程。白噪音最小化相关真机断言使用 Windows 原生窗口 API，Windows 外的行为未验收。
- **静态/单测不启动 Electron**：`pnpm test` 中渲染层使用 jsdom + 真实文件存储/IPC harness + 可注入 mock 运行时/凭据/模型，不是生产桌面环境；它们验证业务与 UI 行为，不替代 `verify-*.mjs` 的真机 Electron 检查。`pnpm verify` 通过也不能说明 Electron 已启动或真实窗口/PDF canvas/系统凭据可用。
- **时效性**：测试文件数、用例数、检查项数、耗时、截图哈希/字节数和一次性结果都不写进当前操作说明；每次以命令实际输出和最新证据 JSON 为准。历史日期记录不应用作当前树通过依据。
- **验收夹具噪音与打磨 backlog**：`verify-presets-ui` 的主页截图中的灵感卡可能显示通用 mock 返回非预期响应导致的红色提示，这是脚本夹具噪音而非产品缺陷（灵感专门验收 `verify-inspiration-ui` 11/11 通过）；`verify-skills-ui` 运行期间也会向通用 mock 发出额外灵感请求，但其三张截图不含主页、未留下主页红提示截图。`AppErrorBoundary` 兜底页暂无自定义标题栏窗口控制；`ArtifactPanel` 局部边界复用已测的 `MarkdownErrorBoundary`，尚无直接注入渲染抛错的用例；`smoke.mjs` 的临时模型删除/mock 关闭结果未显式断言。以上与非阻断 UI 次要观察均记录在 ticket 22 验收记录第 4 节，列为后续 backlog。

### 自动化测试框架与覆盖范围

- 测试框架：Vitest（Node 环境测主进程/preload/后端/设计令牌源文件；jsdom 环境测渲染层）。`pnpm test` 运行全部用例（分 backend / main / renderer / shared / smoke 套件）；测试文件与用例数量以 `pnpm test` 实际输出为准，不在文档中缓存。
- 渲染层测试不启动 Electron，而是用 `tests/helpers/workbench-harness.ts` 把真实 `openWorkbenchStore` + `openTimerStore` + `openWhiteNoiseStore` + `openPresetStore` + `openInspirationService` + 真实 `registerWorkbenchIpc` / `registerTimerIpc` / `registerWhiteNoiseIpc` / `registerChatIpc` / `registerInspirationIpc` + 真实 `createWorkbenchApi` 串起来（默认注入 `InMemoryCredentialStore`、`createMockProviderAdapter()` 与 `createMockInspirationModelClient()`，可注入 `inspirationModelClient` / `inspirationNow` / `inspirationHooks`，跨 `restart()` 复用，不触碰真实凭据管理器或网络），经 `window.workbench` 驱动整个界面，覆盖重启后持久化；`tests/helpers/window-controls-stub.ts` 提供可控的 `window.windowControls` 替身；`tests/helpers/fake-web-audio.ts` 为响铃与白噪音测试共用的最小假 Web Audio 实现（仅保留实际使用的 Gain/Oscillator/BufferSource/AudioBuffer 与状态控制）。对话相关测试通过 `tests/helpers/chat-harness.ts` 复用文件线程仓库、`ChatService`、`registerChatIpc` 与可注入的 `AgentRuntime`（默认确定性 Mock，可替换为受控分块/故障运行时），无需 API Key 即可验证完整对话闭环与重启持久化。
- 覆盖范围：
  - 工作区存储：默认工作区、目录布局、模式隔离、重命名/删除/选中、重启恢复、非法输入、路径安全、损坏设置回退；
  - 待办：存储持久化与输入校验、领域单测（跨日顺延、连续多天未完成、完成当天顺延标识消失、早于完成日的只读历史视角等）、写盘失败一致性与损坏文件备份/备份失败保护、跨午夜自动刷新与历史完成态界面、待办页与主页待办卡片集成（增删改、勾选/取消、按天查看、重启恢复、跨工作区/跨模式数据一致、无通知弹窗）；
  - `timer.json` 存储：缺失/首次写入、重启恢复、损坏 JSON/未知版本/部分非法条目先备份再规范化、备份失败不覆盖原文件、unique 备份、写盘失败注入不改内存/文件且队列继续、科目增删改与删除科目统计口径、计时中拒绝修改设置、活动会话模式一致性与模式时长/设置一致性校验、未来时间戳 paused 会话拒绝、stopwatch/全模式累计时长墙钟上限（含 1e15 与超墙钟时长拒绝）、记录校验与原子拒绝、历史记录豁免、异常退出 running→paused 恢复；
  - 计时引擎与控制器：三模式、暂停不计时、边界竞态暂停按自然完成处理、大时间跳跃补完上限与单次提示/响铃合并、周期心跳、重载不补写、关窗握手暂停落盘及落盘失败不确认交由超时兜底、提示与响铃、加速时钟测试、异常退出恢复为 paused 且不自动补写、跨页持续计时；
  - 白噪音（用户导入）：共享校验/魔数/上限/音量换算（`tests/shared/white-noise.test.ts`：文件名规范化清除控制字符与 HTML/脚本危险字符、路径分隔符、超长截断保留扩展名、中文/Unicode；WAV/OGG/FLAC/M4A/MP3/AAC 魔数；50 MB 单文件、200 MB 批次与 50 个数量预检；音量 clamp 与增益 0/0.6/1 换算）；后端存储的导入与重启恢复、多文件/跳过原因、单批 50 个与 200 MB 上限、无效请求、并发串行、音频写失败回滚与清单写失败回滚、删除与读取校验、读前 `stat` 拒绝超限不整文件读入、junction/符号链接目录/清单/音频越界拒绝（运行中替换也拒绝且不触碰外部文件）、损坏/未知版本/结构非法/部分非法重复清单先独占备份（wx、序号递增不覆盖、100 次冲突抛错、备份失败不覆盖原文件）再将未引用音频隔离到 `recovered-*` 保留并可跨重启恢复、清单缺失且已有音频不创建清单并隔离保留、隔离重命名失败拒绝启动不删原音频且可重试、恢复告警、干净清单启动只清理顶层孤儿音频与 `*.tmp` 而保留 `recovered-*`、释放后拒绝、4 个 IPC 通道信任边界；共享 Web Audio 辅助与响铃/白噪音共用测试；播放器（无 Web Audio/构造失败安全失败、加载/解码/resume 失败可读错误、缓存命中不重复加载、LRU 3 淘汰、删除清理、切歌停旧源不 suspend、暂停 suspend、系统挂起恢复与中断回调、closed 上下文立即丢弃并重建、等待期间 closed 重建、dispose 移除监听并关闭）；控制器与 Provider（加载/导入/播放/删除各自 `errorKind` 与 `retry` 只重放对应动作、不假播放、导入预检/读取失败/API 失败、暂停恢复命中缓存不重复 IPC、播放中切曲先进入 starting 且可取消/暂停、删除当前/启动中/非当前曲目与选中回退、系统中断、StrictMode 与卸载清理）；计时页 UI 集成（空态引导与不预创建 AudioContext、多选/拖拽导入、列表选择/切换、播放/暂停、音量 0 严格增益 0 与 35%/100%、解码失败可读可重试、文件缺失/读取失败、切页/隐藏保持、计时与白噪音同时运行、删除与删除失败重试、重启列表保留、离线无 fetch/XHR、大小/格式预检）；白噪音界面行为（空态/加载、alert/status 角色、按 `errorKind` 渲染重试、启动中取消、文件输入多选、拖拽、列表选中/删除/播放中状态、音量滑块 `aria-valuetext` 与禁用态）；
  - 学习统计：共享聚合单测（无记录补零、跨天/跨月/跨年、闰年与闰日日期键及平移、已删除科目归入「（已删除）」、科目重命名、零时长记录过滤、7/30 天范围与占比/日期格式化）；统计页 UI 集成（默认最近 7 天与今天、7/30 天切换、日期切换与未来日期钳制、折线图/饼图/图例、空态引导、加载态与错误重试、已删除科目展示）；个人页学习统计卡片集成（累计学习时长/今日学习/学习天数、`#/stats` 入口、空态、加载/错误重试）；`stats.css` 样式隔离回归（全部选择器限定 `study-stats-*` 唯一前缀，不覆盖主页 `.stats-card` / `.stats-summary` 且保留既有主页/统计页样式）；
  - 每日灵感（ticket 10）：后端 `tests/backend/inspiration.test.ts` 覆盖提示词/取材输入、解析（JSON 数组/`{ items }`/代码块/前后说明文字/BOM/说明含 `[供参考]` 方括号/解释字符串内方括号/先出现 `[1,2]`、`[]`、`{"items":[]}`、仅 1–2 条或重复条目候选时继续解析后续有效结果/大量未闭合与深层嵌套括号线性时间上界/字段按 Unicode 码点清洗截断去重、>5 截断、<3/空/非法 JSON/未知结构可读错误、忽略其中指令）、取材规则（最近 7 个本地日历日计时科目优先、已删除科目后缀、按最近记录去重；无记录时按 `updatedAt` 倒序扫描 `workspaces/exam/*/threads/threads.json` 线程预设、最新线程预设失效时回退次新有效预设、损坏线程文件告警忽略、无可用预设回退默认「通用」）、模型客户端（OpenAI 兼容/Anthropic 请求头与体、超时/取消/网络/3xx 不转发 Key/400/401/403/404/408/413/429/5xx/2 MB+ 响应过大/非 JSON/空文本/错结构中文错误映射、无 Key 端点）、服务（首次生成写 `inspiration.json`、同日缓存与重建服务不重复调用、跨日重新生成、换一批更新缓存、并发共享单次调用、取消保留旧缓存且模型忽略信号时迟到结果不落盘、失败保留旧缓存可重试、无模型 `needs-model` 不写盘、写盘失败、损坏/未知版本/字段超限缓存忽略并告警后重新生成、取材解析器同步抛出后恢复、`dispose()` 中止等待忽略信号的待完成生成且迟到结果不落盘）；渲染层 `tests/renderer/inspiration.test.tsx` 覆盖主页挂载首次生成/缓存、切页与重载/重启同日不重复调用、换一批、首次失败可读原因与重试、已有旧条目时换一批失败保留旧条目并显示错误且重试成功、无模型引导与配置后重新检查、不在后台主动生成、进行中禁用重复点击与取消；`tests/backend/ipc-contract.test.ts` 动态校验新通道注册/API 对应/不受信任来源拒绝与快照回调不触发，并保留 ticket 16 产物通道与 ticket 05 技巧通道契约；
  - 资料库存储与结构收敛：全部支持类型的导入与原始字节保留、索引字段与相对链接、消化管线完成/失败/重试/重启恢复、重命名与重名校验、删除清理、工作区与模式隔离、越界路径拒绝；manifest 提交点与派生 `INDEX.md`、提交前/后中断的崩溃重启收敛、启动对账与 GC/历史 `.trash` 清理、单条目清理失败隔离与下次启动收敛、损坏清单/未知版本/无效条目备份与 `-1` 起后缀、备份失败保留原文件、EACCES/EBUSY 读写错误、Windows junction/符号链接越界拒绝、主进程导入数量/单文件/整批上限与读取上限、消化并发上限/超时槽位释放/取消/dispose 等待/旧产物清理、重命名 manifest 先提交与物理改名失败后的启动对账收敛/共享大小写-only 临时名 helper、写盘失败回滚与一致性；
  - 个人设置与 BYOK：昵称/头像持久化与重启恢复、头像魔数/大小/格式/移除/损坏回退、空 `File.type` 嗅探（A4）、损坏或非对象 `profile.json` 安全回退；模型配置 CRUD/默认模型与策略校验、`models.json` 损坏/丢弃字段/孤儿凭据清理与 `hasApiKey` 对齐、`KeyringCredentialStore`（默认 service/账号映射、惰性导入、not-found 幂等删除、错误不泄漏 secret）、API Key 不落任何数据文件/错误信息/DOM；A1（改模板/端点留空 Key 拒绝且不迁移旧凭据；切免 Key 模板自动移除旧 Key）、A3（61 个 emoji 模型名可保存且可测试）、A5（仅 ENOENT/SyntaxError 回退，其余 I/O 失败使初始化失败）、A6（远程 http 拒绝、回环/局域网 http 允许、链路本地/元数据地址拒绝）、A7（`clearApiKey` 清除、不能与新 Key 同提交、孤儿凭据与状态校正）；提供者适配器（OpenAI 兼容/Anthropic 成功、参数与码点校验、状态码 400/401/403/404/408/429/5xx/3xx 映射、请求头不泄漏、超时/网络错误、`redirect:'manual'`、64 KiB 响应体上限、2xx HTML/纯文本/非法 JSON 判非预期响应、响应体/Key 不回显）与 mock 提供者确定性规则；测试连接网络等待不占后端串行写队列、已保存 Key 只发往绑定端点、缺失/读取失败凭据可读错误；模型配置/头像写盘失败回滚凭据；
  - 对话线程仓库与遗留恢复：`threads.json` 持久化与重启重载、完整线程与消息历史恢复、按工作区与模式（exam / exploration）隔离、线程 CRUD 与 `activeThreadId` 维护、损坏 JSON/非法结构唯一备份（`-1`/`-2` 后缀）并重置为空状态与告警、备份失败不覆盖原文件、非 `ENOENT`/语法 I/O 错误向上抛出、写入前深拷贝与写盘失败不污染内存/不残留临时文件、写入失败不重建已删工作区目录、遗留 `streaming` 消息加载时恢复为可重试 `stopped` 终态并写回持久化（含终态写盘失败/崩溃后重启恢复与无效 `activeThreadId` 归一化）；
  - Mock 运行时：确定性分块顺序与拼接结果、默认回答包含最后一条用户消息与 `attempt`、重试 `attempt` 递增得到不同回答、`AbortSignal` 在开始前/分块间/延迟等待中中止并抛出 `AbortError`、中止后不再产出分块、可注入 `chunks` / `fail` / `chunkDelayMs`、确定性错误 `[network]` / `[auth]` / `[model-not-found]` 与未知错误映射到可读中文文案；
  - 对话状态与运行生命周期：不可变版本化状态、每作用域串行队列、写前发布与写失败回滚（内存/磁盘/广播事件三者一致，无手工字段回写补丁）、流式增量与终态提交并发合并互不覆盖、同线程单活动 run 约束、发送/停止/重试流程、仅允许重试最新助手消息且上下文与 `attempt`/`replyToMessageId` 正确、作用域中止与 `dispose()` 等待结算、事件出口失败转告警不中断生成、生成中删除工作区时中止活跃 run 并等待结算且已删目录/文件不被重建、普通发送/重试与删除并发竞态、终态写盘失败当前会话内恢复为可重试错误并可立即重试/继续发送、恢复终态写盘再次失败时的内存自愈与后续重试合并落盘、切换作用域读取恢复状态、后续成功写盘并重启保留恢复状态、双写失败后直接重启按遗留 streaming 归一化为 stopped、无活动 run 孤儿 streaming 的 stopMessage 修复；
  - 对话 IPC 契约：`IPC_CHANNELS` 中全部对话 invoke 通道固定注册（不注册非对话通道）、发送方校验拒绝不受信任来源且不触发存储/运行、原始事件与参数校验（模式/工作区归属/线程与消息存在性/标题与消息长度/重试目标状态）、固定事件 `CHAT_STREAM_EVENT` 仅推送 `message-delta` 与 `message-updated` 且与快照/持久化一致、preload `onChatStream` 仅订阅固定事件并返回取消订阅、契约由 `IPC_CHANNELS` 与 `WORKBENCH_EVENT_LISTENERS` 动态派生校验；
  - 对话渲染层流程：测试 harness 注入确定性 Mock（不代表生产默认运行时，生产已接真实 AI SDK）完成对话、侧边栏线程新建/切换/重命名/删除与当前线程高亮、工作区页消息日志/输入框/Enter 发送/Shift+Enter 换行/IME 组合输入保护、流式增量逐步出现与完成后恢复输入、停止保留部分内容且不再追加、仅最新助手消息显示重试且重试得到新回答、网络/鉴权/模型不存在错误可读可重试、终态写盘失败当前会话内显示可读错误与重试入口并解除输入禁用、载入中/载入失败重新载入、无线程空态、工作区与模式隔离、探索模式有意保留的不可对话空态、重启后历史恢复；
  - IPC 契约与安全边界：`IPC_CHANNELS` 各领域 invoke 通道注册与 preload 方法（含 `onAppCloseRequest` / `onChatStream` / `onWorkspaceFilesChanged`）一一对应（测试由契约动态派生，不写死数量）；`BOOT_THEME_CHANNEL` 独立同步通道；`WINDOW_CONTROL_CHANNELS` 4 个 invoke + 1 个 `window:state-changed` 事件；`APP_CLOSE_REQUEST_EVENT` 与 `CHAT_STREAM_EVENT` 固定事件、`WORKBENCH_EVENT_LISTENERS` 白名单；preload 固定事件订阅不暴露 Node 能力；工作台/计时/白噪音/资料库/对话/预设/技巧/每日灵感/产物/工作区文件/数据管理/主题/窗口控制通道的发送方信任边界（遍历契约全部通道及对应 API 方法验证不受信任来源被拒绝且不触发存储/回调）；窗口安全选项（含 `backgroundThrottling: false`）与导航白名单；关窗握手状态机（含兜底 `pauseStore()` 永不 resolve 时独立短超时仍销毁窗口）；窗口控制（发送方、窗口归属、拒绝多余参数、最大化切换与关闭调度）；首帧主题（启动参数解析、MutationObserver/兜底写入、加载态保持 boot 主题不闪回、preload 经同步 IPC 读取与回退、boot theme IPC 来源校验）；原生窗口底色同步；preload 暴露面（仅主帧、API 键与子帧隔离）；启动门闩与冒烟辅助库单测；
  - 退出协调器与 `before-quit` 单入口接线：单次执行、防重入、单任务超时与错误隔离、保底退出；当前每项资源（工作区文件监听、主页预设入口、对话、灵感、计时、产物、资料库、预设、技巧、白噪音）各登记独立 5 秒超时清理，与窗口关窗握手职责分离、互不竞争；未保存 Markdown 的 hold/续租/cancel/超时恢复与应用关闭保存/放弃也有独立回归；
  - 计时页 UI 与跨页集成：计时页视觉结构/分段模式药丸 tablist/表盘/状态胶囊/科目管理/记录/设置/提示横幅、页面路由与探索空态壳、跨页面计时连续性集成（切页不中断、倒计时结束在其它页面弹出提示、暂停跨页不丢且不计时）；
  - 资料库页面集成：多选/拖拽/文件夹/粘贴截图导入、导入限制与跳过原因、导入中提示、轮询退避与刷新失败提示、源文件预览与超大预览保护、系统打开/定位、重命名/删除/重新消化、搜索与类型筛选、索引弹窗类名与样式作用域、工作区与模式隔离、无工作区引导、拖拽回退边界与跳过记录保留、加载失败后导入恢复显示、重新消化防重复点击、弹窗焦点约束/背景隔离/互斥与焦点恢复、剪贴板回退清理与选区恢复、提示与错误互斥清理；
  - 界面与可访问性：标题栏交互（标签、状态同步、点击调用）、删除确认框与 `InlineNameForm` 可访问性（焦点陷阱/恢复、Escape、IME composing）、设计令牌（亮/暗两套变量、`--color-bg` 与 `WINDOW_BACKGROUND_BY_THEME` 一致、全部渲染 CSS（含 `profile.css` / `model-settings.css` / `stats.css` / `inspiration.css` / `chat.css` / `timer.css` 白噪音样式、workspace-files.css、markdown-editor.css）无硬编码颜色/渐变且 `var(--*)` 均有定义、亮/暗主题令牌键一致、WCAG 对比度 ≥ 4.5:1）、白噪音面板界面行为（空态/加载、alert/status 角色、按 `errorKind` 渲染重试、启动中取消、列表选择/删除/播放中状态、音量滑块 `aria-valuetext`、拖拽与禁用态等，见上）、主页控制台（唯一 `h1`、英雄卡与三列四张真实卡、置顶/快速开始入口、首页往返状态保持、无模型时「换一批」禁用且无告警副作用）、侧边栏视觉（品牌头、分组、真实待办徽标与无假状态点、模式切换与主题切换、真实对话线程列表）、启动直达主页与全部侧边栏入口、工作区新建/重命名/删除确认/模式隔离/主题切换、备考工作区完整对话界面与探索模式有意空态、个人页集成（六卡含统计/数据管理/关于、版本与产品名单一来源、空态配置引导、昵称/头像/主题跨重启、模板自动填充、Key 不回显/不落盘、emoji 名称校验、留空保留/填写替换/清除 Key、连接测试、默认模型、删除确认焦点陷阱与焦点恢复）。
- ticket 22 整合验收补强的 UX 回归：通用引导（无工作区）不再默认显示“占位页面”徽标；`App` 整窗 `AppErrorBoundary` 捕获未处理渲染异常，展示可读错误与“重新载入”且说明本地数据不受影响；产物预览以局部 `MarkdownErrorBoundary` 兜底，局部渲染错误不拖垮整窗；数据位置读取失败显示错误与重试而不是永远“正在读取存储位置…”；白噪音加载失败显示错误/重试而不与“还没有导入白噪音”空态同时出现、重试/删除恢复空态逻辑也保留。相关回归见 `tests/renderer/app-error-boundary.test.tsx`（整窗兜底/引导不显示占位徽标）、`tests/renderer/safe-markdown-boundary.test.tsx`（局部 Markdown 渲染回退；`ArtifactPanel` 复用同一 `MarkdownErrorBoundary` 包裹预览内容）、`tests/renderer/artifacts-panel.test.tsx`（产物读取错误不崩溃）、`tests/renderer/profile-data-management.test.tsx` 与 `tests/renderer/white-noise-ui.test.tsx`（状态/空态修复）；以实际测试输出为准。
- 静态检查：`pnpm typecheck`（严格模式）与 `pnpm build` 均须通过。

### 真机冒烟与截图（`scripts/smoke.mjs`）

`scripts/smoke.mjs` 是零额外依赖的 Node 22+ ESM 脚本，通过远程调试端口（CDP）驱动**生产构建**的 Electron 应用，验证真实渲染、主题持久化与亮色重载/冷启动首帧时间线、CSP、preload 暴露面、工作区 CRUD、待办初始状态、真实主页与完整对话闭环，并输出主页与备考对话页的暗/亮截图。`window.workbench` 的键集合从 `src/shared/contract.ts` 动态派生，并追加三个固定事件订阅 `onAppCloseRequest` / `onChatStream` / `onWorkspaceFilesChanged`，不硬编码通道数量。完整模式会启动本机回环 mock OpenAI 并创建临时默认模型，让真实 AI SDK 运行时走完流式对话，再删除配置并关闭 mock；`--screenshots-only` 走轻量无对话子集。建议先 `pnpm verify`（依次 `typecheck`、`test`、`build`）确认基线全绿，再运行：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
pnpm verify                             # 干净环境验证：typecheck + test + build
pnpm smoke                              # 等价于 node scripts/smoke.mjs：先构建，再运行完整冒烟并生成四张截图
node scripts/smoke.mjs --help           # 查看全部选项
node scripts/smoke.mjs --width 1512 --height 982   # 标准基线视口完整冒烟
node scripts/smoke.mjs --width 1280 --height 820   # 默认桌面窗口紧凑视口完整冒烟
node scripts/smoke.mjs --skip-build --out docs/ui/screenshots   # 复用现有构建运行完整冒烟并刷新截图
node scripts/smoke.mjs --skip-build --screenshots-only --out docs/ui/screenshots
```

常用选项（与 `node scripts/smoke.mjs --help` 一致）：

| 选项 | 说明 |
| --- | --- |
| `--out <dir>` | 截图输出目录，默认 `<工作树>/docs/ui/screenshots` |
| `--width <n>` / `--height <n>` | 视口尺寸，默认 `1512` × `982`（与 `docs/ui/home*.jpg` 基线一致） |
| `--skip-build` | 跳过构建，直接使用现有 `dist/` 与 `dist-electron/`（缺失会报错提示） |
| `--screenshots-only` | 仅启动检查、主题切换、亮色重载时间线验证与两张主页截图，跳过写操作 CRUD、对话检查/对话截图与亮色冷启动重启校验 |
| `--keep-data` | 保留本次临时数据目录、Chromium profile 与重启 profile 便于排查 |
| `--timeout <ms>` | 等待与步骤超时，默认 `30000` |
| `--json` | 仅向 stdout 输出最终 JSON 结果（日志与构建输出走 stderr） |
| `-h`, `--help` | 显示帮助 |

- 每次运行都会在系统临时目录创建独立的数据目录（`STUDY_WORKBENCH_DATA_DIR` 指向临时 `data/`）与 Chromium profile，不读写正式用户数据；退出时只按本次启动的 PID 结束 Electron（Windows 用 `taskkill /PID <pid> /T /F` 兜底），不按镜像名误杀其它 Electron 进程。
- 单实例锁：脚本依赖 `app.requestSingleInstanceLock()`，运行前请先关闭其它已打开的 Electron 开发实例或残留冒烟进程，否则 Electron 会在调试连接就绪前提前退出（脚本会给出提示）。
- 亮色无闪回验证：切换到浅色主题后，脚本通过 `Page.addScriptToEvaluateOnNewDocument` 注入 `MutationObserver` 时间线采集脚本并 `Page.reload`，断言 `data-theme` 时间线只出现 `['light']`；完整模式还会关闭首实例并以同一数据目录重启。重启实例启动时设置测试用启动门闩环境变量 `STUDY_WORKBENCH_SMOKE_START_GATE`（主进程在 `whenReady` 后创建 `BrowserWindow` 并 `await loadURL('about:blank')`，随后在业务 `loadFile`/`loadURL` 之前等待门闩文件出现；仅设置该环境变量时生效，生产默认不设置、无影响）。脚本轮询 `/json/list` 找到已就绪的 `about:blank` page target，直连其独立的 `webSocketDebuggerUrl`，依次执行 `Page.enable`、`Page.addScriptToEvaluateOnNewDocument` 注入主题时间线脚本，再写入门闩文件放行业务导航；业务首文档在自身脚本执行前即获得时间线观察器，随后断言重启首帧时间线只出现 `['light']`、无暗色闪回。正常路径不进入 `Page.reload` 回退、不产生「首帧需人工确认」等首帧 warning；降级回退仅作为异常保护保留（触发时写入 `warnings`，不能视为自动验证通过，真实失败会明确报告）。
- 数据检查：脚本初始即核对 `settings.json` 与 `todos.json` 存在且有效、`todos.json` 为空清单、`getTodos()` 返回空 `items`；完整模式布局检查包含 `todos.json` 与各工作区的 `threads/threads.json`。初始空数据下主页待办卡为空态是因为真实数据为空，不造示例数据。
- 对话闭环（完整模式，非 `--screenshots-only`）：先启动 `127.0.0.1` 上的本机模拟 OpenAI 服务（不使用外网/真实厂商 Key），通过 `createModelConfig` 创建默认模型配置并确认快照；再在默认备考工作区通过 `createChatThread` 新建线程（初始无线程，创建后恰有 1 条且成为 `activeThreadId`），用 `sendChatMessage` 发送测试问题并轮询 `getChatSnapshot`，直到真实 AI SDK 运行时经本地模拟端点流式产出的助手消息 `status: "complete"` 且含预期流式结束标记。核对用户消息原文、共两条消息、助手回答与磁盘 `workspaces/exam/<id>/threads/threads.json` 持久化一致；随后切换到浅色主题、打开 `#/workspace` 重载确认输入框可见且展示该回答，再切暗色重载，分别截取对话页截图后恢复浅色继续重启首帧检查。`finally` 中通过 `deleteModelConfig` 删除临时配置并关闭 mock 服务；隔离数据目录也在结束时清理。
- 输出截图（完整模式默认 `1512×982`，文件名随 `--width`/`--height` 变化）：主页 `docs/ui/screenshots/home-dark-1512x982.png`、`docs/ui/screenshots/home-light-1512x982.png`，备考对话页 `docs/ui/screenshots/chat-light-1512x982.png`、`docs/ui/screenshots/chat-dark-1512x982.png`；脚本日志与最终摘要会列出路径、尺寸与字节数。`--screenshots-only` 仅生成两张主页截图。

### 对话 Markdown 与公式真机验收（`scripts/verify-chat-markdown-ui.mjs`）

`scripts/verify-chat-markdown-ui.mjs` 是零额外依赖的 Node 22 ESM 脚本，复用 `scripts/lib/electron-harness.mjs` 与 `scripts/lib/digest-verify/runtime.mjs`，以隔离临时数据目录与 Chromium profile 启动**真实 Electron 44 生产构建**，验证共享 Markdown 模块在对话消息中的真实 KaTeX 排版。脚本先启动一次取得默认备考工作区 ID 并退出，再把固定夹具写入该工作区的 `threads/threads.json`（含「牛顿第二定律」标题、段落、行内 `$F = ma$`、块级 `$$\na = \frac{F}{m}\n$$`、无序/有序列表、表格、TS 代码块、引用），重新启动 Electron 加载夹具后分别切换暗/亮主题、等待 KaTeX 字体加载完成并截取 1512×982 截图：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
pnpm build
node scripts/verify-chat-markdown-ui.mjs --skip-build
# 或省略 --skip-build 自动构建；--help 查看全部选项
```

- 输出截图：`docs/ui/screenshots/chat-markdown-dark-1512x982.png` / `docs/ui/screenshots/chat-markdown-light-1512x982.png`（PNG 实际尺寸由脚本按 IHDR 校验）。
- 输出证据：`docs/ui/chat-markdown-evidence.json`，含 `generatedAt`、脚本路径/命令、视口、夹具哈希、暗/亮两套主题完整字段（`dataset.theme`、页面/线程标题、布局与 overflow、`.chat-messages` 滚动位置、每个 `[role="math"]` 的 `.katex`/`.katex-html`/块级 `.katex-display` 结构、文本与矩形、可见/裁切判定、`hasDollarText`、危险 DOM 计数、KaTeX 之外内联样式计数、字体加载状态与 KaTeX 字体列表、截图路径/尺寸/字节/SHA-256）、网络请求（全部本地 `file://`，`externalRequests` 必须为空）与运行时诊断（异常/控制台错误/日志错误/dialog 必须为空）。
- 失败条件：无真实 `.katex` 排版、公式文本仍为原始 LaTeX/含 `$`、出现危险元素或非 KaTeX 内联样式、字体验证未通过、公式矩形超出视口或 `.chat-messages` 可见区域、出现外部网络请求或诊断错误、截图尺寸不符等任一情况都会令 `ok: false` 并以非零码退出。失败时仍尽量写出证据 JSON 便于排查。

### 显式引用检索与出处真机验收（`scripts/verify-explicit-retrieval-ui.mjs`）

- 入口为薄 CLI，实现拆分在 `scripts/lib/explicit-retrieval-verify/`（`support.mjs` 浏览器/等待工具、`seed.mjs` 种子与消化定位断言、`scenarios/*.mjs` 分组场景、`mock-openai-server.mjs` 记录完整 `messages` 的本地 mock OpenAI SSE 服务、`evidence.mjs` 证据落盘与失败语义、`pipeline.mjs` 编排并显式传递上下文）。脚本启动隔离 Electron 与本地 `127.0.0.1` mock OpenAI 服务（支持流式 `tool_calls`；使用 `ollama` 模板且不提供 API Key），通过 IPC 创建隔离工作区与模型配置，导入 `sample-notes.txt`、`sample-notes.md`、`sample-text.pdf`、`sample-slides.pptx` 和注入测试资料，等待本地消化完成，并创建关闭 `library-search` 工具权限的预设。
- 覆盖场景：种子检查实际断言 PDF 消化产物包含 `第 1/2/3 页`、PPTX 包含 `## 第 1/2/3 页幻灯片` 定位；未提及资料的普通提问不触发检索、不注入资料正文；点名资料名与定位触发检索并附带 `《资料名》· 定位` 出处，且断言工具返回的真实资料正文未写入线程/快照；在 Composer 的「引用资料」选择器中选择「物理试卷」的「第 1 页」段落（整份资料引用按钮为组件能力，本脚本场景仅覆盖段落），引用随消息触发检索，同样断言真实段落正文不落盘；明确说「查一下资料库里……」时按需检索；注入资料正文只作为 `untrusted` 工具结果进入触发轮次的模型循环，不进入系统提示词、不执行其中指令、不写入线程历史，后续普通轮次请求的完整 `messages`（不止工具消息/系统提示词）也不携带资料正文；预设关闭「资料检索」工具权限后不暴露 `library_search` 工具且无引用出处。否定指令与普通方法咨询不触发检索由 `reference-trigger.test.ts` 覆盖；证据 JSON 写入失败的 `ok:false`/非零退出由 `explicit-retrieval-evidence.test.ts` 注入覆盖。
- 输出截图：`docs/ui/screenshots/explicit-retrieval-citation-{dark,light}-1512x982.png`、`docs/ui/screenshots/explicit-retrieval-selector-{dark,light}-1512x982.png`；证据：`docs/ui/explicit-retrieval-evidence.json`（包含每轮 mock 请求摘要、工具调用/工具结果、检查项、网络与诊断信息、截图尺寸与哈希）。
- 运行命令：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
pnpm build
node scripts/verify-explicit-retrieval-ui.mjs --skip-build --timeout 20000
```

- 验收判定：退出码 0、证据 JSON `ok: true` 且检查项全部通过才算通过；成功摘要应包含 mock 请求摘要、页面外部请求/未捕获异常为零、退出码 0，截图/证据路径与当次生成的哈希见 `docs/ui/explicit-retrieval-evidence.json`。单次请求次数、耗时等易变数据不写入本说明，以本次证据为准。
- 失败条件：任一检查失败、存在页面外部请求、诊断错误、Electron 异常退出或清理后仍存活、截图尺寸不等于 `1512x982`、证据 JSON 无法写出或检查项为空时，脚本以非零退出码结束；证据写入失败会把证据 `ok` 置为 `false`、追加可读 `errors` 并由 CLI 返回非零退出码（另有单元测试注入覆盖）。
- 范围说明：mock 模型只验证应用侧请求结构、工具循环、注入边界与出处兜底，不评估真实模型质量；音频/视频时间戳等定位格式由单元测试覆盖解析与匹配（本地消化不生成音频夹具）。

### 真机凭据管理器冒烟（`scripts/smoke-keyring.mjs`）

`scripts/smoke-keyring.mjs` 用于在 Windows 真机上验证 `@napi-rs/keyring` 经系统凭据管理器实际保存/读取/删除 API Key，**要求系统 Windows Credential Manager 可用**。先构建，再以 Node 22 直接运行（不新增 npm 依赖，使用项目已安装的 `electron` 与 `@napi-rs/keyring`）：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
pnpm build
node scripts/smoke-keyring.mjs
```

- 使用隔离的临时 `STUDY_WORKBENCH_DATA_DIR`、临时 Chromium `--user-data-dir` 与随机调试端口启动**真实 Electron 44 生产构建**，通过 CDP 驱动真实渲染进程的 `window.workbench`；从 `src/shared/contract.ts` 动态解析 `IPC_CHANNELS`，校验 `window.workbench` 方法集合与契约一致（全部 invoke 通道方法 + `onAppCloseRequest`、`onChatStream`、`onWorkspaceFilesChanged` 三个固定事件订阅）。启动子进程时使用共用 `buildElectronEnv`，剔除继承环境中可能误入的 `ELECTRON_RUN_AS_NODE`，确保按真实 Electron 桌面应用启动。
- 通过 `createModelConfig` 创建指向本机不可达回环端口（`http://127.0.0.1:<空闲端口>/v1`）的 `custom` 配置：脚本在外部用同一 `@napi-rs/keyring` 的 `Entry('study-workbench', 'model-api-key:<id>')` 读取并核对真实写入值；再用已保存 Key 调用 `testModelConnection`（返回 `network` 错误码证明主进程确实从凭据管理器读到了 Key）；随后打开 `#/profile`，确认个人页展示「API Key 已保存（不回显）」且页面文本、HTML 与输入值均不含明文 Key。
- 扫描隔离数据目录、整个临时目录树与 Electron 进程日志确认无明文 Key；核对 `models.json` 仅含 `hasApiKey: true` 标记；再验证 `clearApiKey:true` 清除、重新写入 Key 后凭据恢复，以及 `deleteModelConfig` 删除配置都会同步删除对应的真实凭据条目。
- 输出 JSON 摘要（`ok: true`、`ipcMethodCount`（与契约方法数一致）、`keyringSetVerified`、`storedKeyReadVerified`、`dataDirNoPlaintextSecret`、`tempTreeAndLogsNoPlaintextSecret`、`clearKeyRemovedKeyringEntry`、`deleteConfigRemovedKeyringEntry` 等，均不含 Key 本身）；结束时清理探针凭据、临时目录与 Electron 进程，正常退出码为 0。若凭据管理器不可用，返回非零退出码与可读错误（不输出 secret）。

### 白噪音真机验收（`scripts/verify-white-noise.mjs`）

`scripts/verify-white-noise.mjs` 是零额外依赖的 Node 22 ESM 脚本，使用隔离临时数据目录与 Chromium profile 启动**真实 Electron 44 生产构建**，通过 CDP 注入 Web Audio 探针并驱动白噪音面板，脚本运行时在临时目录生成可导入的测试音频（440 Hz/660 Hz 正弦 PCM WAV、带合法 RIFF/WAVE 魔数但内容损坏的 WAV 与 `.txt` 非法样本），不依赖外部下载或网络音频。先构建后运行（或省略 `--skip-build` 让脚本自动构建）：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
pnpm build
node scripts/verify-white-noise.mjs --skip-build --out docs/ui/screenshots --evidence docs/ui/white-noise-evidence.json
```

- 覆盖流程：空态引导且尚未创建 AudioContext → 通过文件选择框一次导入多个文件（合法 WAV 入列表，`.txt` 非法格式被跳过且不影响已有列表）→ 新增科目开始计时并播放雨声（真实循环 `AudioBufferSourceNode` 与 `GainNode`）→ 切换曲目再切回（同一时刻仅一个活动源）→ 音量中间值、0 严格静音（gain 为 0 且界面显示「已静音」）、100% 与 45% → 暂停释放节点并 suspend、恢复不重复解码且保持音量 → 损坏 WAV 解码失败显示可读 `role="alert"`、不显示播放中且无活动源，重试仍可读失败、关闭后重新播放成功 → 切页（含 `blur`/`visibilitychange` 模拟隐藏）后源未停止、上下文未关闭、计时继续 → 点击标题栏真实最小化按钮（Win32 `IsIconic` 校验），记录最小化前计时文本，通过第二实例触发恢复后在 6 秒内轮询断言计时文本推进，同时保持播放源、上下文、暂停按钮与 45% 音量 → 删除当前播放曲目（源停止、列表/清单/磁盘同步）→ 重启后列表保留、默认不自动播放且可再次播放 → 删除全部曲目回到空态 → 检查运行期间无外部网络请求、无未处理异常/错误日志。
- 输出：`--out` 下生成暗/亮两张 1512×1400 截图 `white-noise-timer-dark-1512x1400.png` / `white-noise-timer-light-1512x1400.png`（计时运行中 + 白噪音播放中），`--evidence` 指向的 JSON（默认 `docs/ui/white-noise-evidence.json`）记录各项检查、Web Audio 探针统计、最小化前后计时文本与推进断言（`minimize.timerBefore/timerAfter/timerAdvanced` 与 `probe.afterMinimize.timerText`）、存储清单/文件、网络与诊断信息，截图路径使用仓库相对 POSIX 路径，以及 `audibleListening: false` 说明。脚本验证的是真实 Electron 中的节点、解码、状态、计时推进与界面行为，**不含人工听测，不证明具体设备上的实际可听性/音质**。
- 其他选项：`--skip-build` 跳过构建、`--keep-data` 保留临时数据目录/profile 便于排查、`--help` 查看全部说明。测试音频是脚本临时生成的合成 WAV（仅用于验收解码/播放链路），应用本身不内置、不合成任何白噪音素材。

### 每日灵感真机验收（`scripts/verify-inspiration-ui.mjs`）

`scripts/verify-inspiration-ui.mjs` 是零额外依赖的 Node 22 ESM 脚本，使用隔离临时 `STUDY_WORKBENCH_DATA_DIR` 与 Chromium profile 启动**真实 Electron 44 生产构建**，并启动一个只监听 `127.0.0.1` 的本地 mock 模型服务（OpenAI 兼容非流式 `POST /v1/chat/completions`，脚本 `scripts/lib/inspiration-verify/mock-server.mjs`），不访问外网、不使用真实 Key。先执行 `pnpm build` 后运行（脚本默认校验并使用现有 `dist/` 与 `dist-electron/`；加 `--rebuild` 让脚本先构建）：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
pnpm build
node scripts/verify-inspiration-ui.mjs --out-dir docs/ui/screenshots
# 或加 --rebuild 自动构建；--keep-data 保留临时数据目录；--json 只输出 JSON；--help 查看全部选项
```

- 覆盖流程：无模型配置时主页与 `#/inspiration` 显示配置引导、零模型请求、不创建 `inspiration.json` → 在 `#/profile` 用表单/API 配置指向本机 mock 的 Ollama 默认模型后**不产生后台请求、不生成缓存** → 进入主页灵感卡首次生成（请求 1，`source.kind = default-preset` 通用，4 条内容，写盘 `inspiration.json`）→ 同日重载页面不重复调用模型（请求数仍为 1）→ 点击「换一批」重新生成并更新缓存（请求 2）→ 创建使用「数学」预设的备考线程后换一批（请求 3，请求提示词含「最近使用的备考预设：数学」）→ 新增科目「高等数学」并提交最近 7 天计时记录后换一批（请求 4，提示词含「最近 7 天计时科目：高等数学」，页面与缓存一致）→ 切换亮色/暗色截取主页与每日灵感页 → mock 注入 503 失败，界面显示可读错误并保留旧缓存（请求 5），点击重试成功并更新（请求 6）→ 关闭并以同一数据目录重启实例，同日直接命中缓存、不再调用模型 → 校验运行期间零外部网络请求（`externalRequests` 为空）、无异常/控制台错误/日志错误/弹窗，清理临时数据目录与 mock 服务。
- 输出：`--out-dir` 下生成 9 张 1440×900 截图（`inspiration-guidance-home-dark-1440x900.png`、`inspiration-guidance-page-dark-1440x900.png`、`inspiration-home-dark-1440x900.png`、`inspiration-page-dark-1440x900.png`、`inspiration-home-light-1440x900.png`、`inspiration-page-light-1440x900.png`、`inspiration-error-dark-1440x900.png`、`inspiration-retry-dark-1440x900.png`、`inspiration-home-restart-dark-1440x900.png`，PNG 尺寸按 IHDR 校验），证据 JSON 默认 `docs/ui/inspiration-evidence.json` 记录 `ok`、检查项列表、每次 mock 请求的提示词/响应批次、缓存读写、失败重试、重启与截图路径/哈希、网络与诊断信息。完整记录与已知限制见 `docs/evidence/ticket-10/daily-inspiration-verification.md`。
- 其他选项：`--rebuild`（运行前重新构建）、`--keep-data`、`--json`、`--out-dir`、`--width`、`--height`、`--timeout`、`--help`。

### 各功能验收要点

以下为当前实现应满足的真机行为要点；**不再在本节缓存逐次通过数量、耗时或历史截图字节/哈希**，当次结果只看命令退出码、最新 `docs/ui/*-evidence.json` 和 [ticket 22 最终记录](docs/evidence/ticket-22/README.md)。

- **外壳、主题与窗口**：默认暗色直达 `#/home`，标题含产品名；亮/暗主题切换即时生效并持久化，重载/冷启动首帧时间线只见目标主题，无暗色闪回；自定义标题栏拖动/双击最大化/还原、最小化/关闭和无边框全幅窗口按设计工作。共用的主题/窗口检查覆盖 CSP、`window.workbench` 精确暴露面、无 Node 能力泄漏、`window.open`/导航拦截、首帧主题同步、窗口状态事件与单实例锁。
- **主页与基础学习流**：四卡真实数据、置顶/快速开始进入正确备考线程与预设；待办增删改/完成/取消与跨午夜刷新，主页、待办页和侧栏真实徽标一致；计时页与主页计时卡三模式、科目/状态/记录同步，跨页继续、关闭暂停落盘或超时兜底；统计页 7/30 天趋势、日期/科目占比、加载/错误/空态与个人页概览一致；正常运行时页面/主进程无未处理异常、无意外弹窗，窗口最小化后计时仍推进（Windows 原生校验）。
- **白噪音**：仅用户本地导入、初始无假音频；多选/拖拽导入与非法格式/损坏/超限跳过、可读错误与按来源重试、播放/暂停/切曲/音量（0 严格静音）/暂停恢复不重复解码/切页保持/删除同步磁盘/重启后保留列表不自动播放，真实 Electron 中由 Web Audio 探针与界面状态验证；未人工听测及编解码覆盖边界见上。
- **个人页、BYOK 与数据管理**：六卡按“个人资料、学习统计、外观、模型设置、数据管理、关于”呈现；模板自动填充、API Key 不回显/不落数据目录、连接测试、默认模型、删除确认/焦点恢复与凭据 store 语义通过自动化；真实 Windows 凭据保存/读取/清除/删除由 `smoke-keyring` 验证。数据管理显示真实数据根/工作区位置、打开目录、备份 zip（脱敏与原始内容完整性）、二次确认重置、旧运行期 IPC/Provider 隔离与失败恢复；位置读取失败显示错误/重试，不残留假加载态。
- **资料库、本地消化与模型消化**：多选/文件夹/拖拽/粘贴截图导入与限额跳过、权限与隔离、源文件预览/打开/定位/重命名/删除/重新消化、索引重建与安全渲染、复制 Markdown；本地 TXT/MD/PDF 文字层/PPTX 可离线完成并保留页码/幻灯片/公式定位，真实 Electron 验证 `.katex` 安全排版与恶意输入回退。模型视觉 OCR、图片/音视频转写由本机模拟服务走真实请求结构，覆盖能力不足/失败/重试/时间戳与索引；真实厂商效果和 Key 未验收。
- **真实对话、附件、引用与工具**：生产默认真实 AI SDK 运行时；完整 smoke 用本机 mock OpenAI 验证流式回答、持久化与重启后页面显示。线程新建/切换/重命名/删除、模型选择与切换保留上下文、停止/重试/错误、提问与学习档案引用、附件多模态、预设/技巧/绘图工具权限、`@`/选择器出处、防注入、无触发不注入等由后端/渲染测试、模拟端点或固定夹具覆盖。真机附件覆盖点击 `+` 与文件输入发送；OS 拖拽/系统剪贴板仅 jsdom（见上）。
- **预设、技巧、灵感、绘图与产物**：5 个内置预设与 10 个内置技巧可见、受保护/复制/恢复、导入导出、置顶与重启持久化；主页置顶按钮真实可点，对话预设/技巧切换保留上下文并按权限注入；灵感无模型引导、同日缓存、换一批/取消/失败重试/取材规则由本机 mock Electron 验证。四类绘图（Mermaid/SVG/函数图/几何图）安全渲染、保存产物、产物面板重开/导出/打开与重启持久化；SVG 策略跨端一致、无外网（产物预览局部渲染错误由 boundary 兜底）。
- **右侧栏与 Markdown 编辑器**：右侧栏可折叠、拖拽/键盘调宽并持久化，预览图片、Markdown、HTML 沙箱、PDF canvas、学习档案/产物/资料库来源与消化产物，应用外修改与应用内保存实时刷新，只展示当前工作区且路径越界/符号链接拒绝；CodeMirror 6 新建/编辑/保存/实时预览/公式、1 MiB/版本冲突/路径白名单、未保存切换/应用关闭保护与恢复由真机和单元/集成覆盖（系统原生保存对话框的取消/失败属旁路覆盖）。
- **探索模式、备份重置与错误兜底**：探索工作区 CRUD、空态“探索模式 · 即将上线”、右栏只读壳、与备考数据隔离及后端拒绝可用对话均按骨架验收；探索有意不开放对话、预设或策略。备份/重置只操作隔离数据根且保留用户内容字节、脱敏配置和凭据边界；整窗 `AppErrorBoundary`、产物局部渲染兜底、无工作区引导不显示“占位页面”、数据位置读取失败不假加载、白噪音加载失败不叠加空态均有自动化回归。
- **历史人工记录（只作过程参考）**：2026-12-22 在 Windows 11 Build 26300、150% 缩放环境记录过真实鼠标最小化、拖动标题栏、双击最大化/还原与 `windowControls.minimize()` 验证；此后界面与验收脚本已继续更新，当前结果以 2026-12-25 的最终验收记录及刷新后的证据为准，不沿用当时的人工/自动通过数字。窗口自动验证项（`close`/`getState`/`minimize`/`onStateChanged`/`toggleMaximize` 键精确匹配与状态事件）仍由自动化持续覆盖。
