# Ticket 28 Windows 安装包与免安装版打包：验收记录

- 日期：2026-12-25
- 环境：Windows x64；Node **v22.24.0**；pnpm **11.22.0**；Electron **44.10.2**；electron-builder **26.18.0**
- 工作树/分支：`ticket/28-windows-packaging`
- 方法：在干净工作树运行构建与打包；用 `scripts/verify-packaged.mjs` 以隔离的临时 `STUDY_WORKBENCH_DATA_DIR` + Chromium profile 启动打包后的 exe（不是 `electron .`）；静默安装/卸载到临时目录，不触碰正式数据。

## 结论

**通过。** `pnpm package:win`（不手动设置环境变量，由 `scripts/package-win.mjs` 默认镜像）在最终代码上 exit 0；产出 NSIS 安装包、免安装 zip 与 `win-unpacked` 目录。打包后的 `win-unpacked\study-workbench.exe` 与**实际安装后的 exe** 均通过 5 项打包验收（主页/标题/渲染层隔离、快照、打包内容递归清理检查、本地 digest worker、原生 keyring）。NSIS 静默安装 exit 0，桌面/开始菜单快捷方式创建成功，静默卸载 exit 0 且安装目录与快捷方式清理干净。

## 最终产物（release/，gitignored）

| 产物 | 字节数 | SHA-256 |
| --- | --- | --- |
| `study-workbench-setup-0.1.0-x64.exe`（NSIS 安装包） | 152,447,070 | `51a75ef8357532abd6f8568095b094285b790bed6481a781a5ba367be3abaf8b` |
| `study-workbench-0.1.0-x64.zip`（免安装版） | 193,597,734 | `77ccd631af9ba9cdef3d069ef614173272d6ab02fa2fedcdf46a0647ad001761` |
| `win-unpacked/study-workbench.exe` | 246,294,016 | （在 win-unpacked 目录内） |

`release/SHA256SUMS.txt` 为最终两行标准清单（也见本目录 `SHA256SUMS.txt`）。版本来自 `package.json` 的 `0.1.0`；界面 `v1.0` 标签是产品显示名，不影响安装版本。安装包约 145 MiB（152,447,070 B），免安装 zip 约 185 MiB（193,597,734 B）。

## 验证结果

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| `pnpm verify` | **exit 0**（约 103.8s） | typecheck 通过；Vitest **172 files / 2564 tests passed**；build 成功 |
| `pnpm package:win`（不手动设镜像环境变量，内容裁剪后最终运行） | **exit 0**（约 134.6s） | 生成 NSIS `study-workbench-setup-0.1.0-x64.exe`、`study-workbench-0.1.0-x64.zip`、`win-unpacked/`、blockmap、SHA256SUMS.txt |
| `node scripts/verify-packaged.mjs --out-dir docs/evidence/ticket-28` | **exit 0** | 5/5 检查通过；见 `packaged-verification.json`、`packaged-home.png` |
| NSIS 静默安装（`setup.exe /S /D=<临时目录>`） | **exit 0** | 安装出 exe、`Uninstall study-workbench.exe`、图标；桌面与开始菜单快捷方式存在 |
| 安装后的 exe 跑 `verify-packaged.mjs --exe ...` | **exit 0** | 5/5 检查通过；结构化结果保存为 `installed-verification.json` |
| 静默卸载（`Uninstall study-workbench.exe /S`） | **exit 0** | 安装目录已不存在；桌面/开始菜单中与产品相关的快捷方式计数均为 0 |

### 打包后真机验收的 5 项（`scripts/verify-packaged.mjs`）

1. 打包应用能加载主页；`document.title` 包含产品名；`h1` 为「主页」；`navigator.userAgent` 为 Electron/44.10.2；渲染层不暴露 `window.require`/`window.process`。
2. `window.workbench.getSnapshot()` 正常，默认备考工作区存在。
3. 递归扫描 `resources/app`：不存在 `.ts/.tsx/.mts/.cts/.mdx/.map` 文件、`*.test.*`/`*.spec.*` 文件与非许可证 `.md` 文档（仅保留 `LICENSE*`/`NOTICE*`/`COPYING*` 开头的 `.md` 许可证），也不存在 `docs/doc/tests/test/__tests__/__mocks__/examples/example` 目录；同时记录文件数与字节数（结果：**5489 个文件 / 121,737,187 字节**）。
4. 通过 IPC 导入 `packaged-smoke.md`，本地 **digest worker** 完成消化、状态为 `done`，`readLibraryDigest` 包含预期原文——确认 `pdfjs-dist` / `fflate` / `fast-xml-parser` 与 worker 路径在打包环境可用。
5. 通过 `createModelConfig` 写入带临时 API Key 的模型配置（`hasApiKey:true`、默认模型正确）→ `models.json` 与数据目录扫描无明文 Key → `deleteModelConfig` 删除配置；确认打包环境中原生 **`@napi-rs/keyring`** 可加载并读写。

### 打包内容

`release/win-unpacked/resources/app/` 顶层只包含 `dist/`、`dist-electron/`、`node_modules/`、`package.json`；不含仓库源码、测试、文档。**递归**检查也已通过：无 `.ts/.tsx/.mts/.cts/.mdx/.map`、无 `*.test.*`/`*.spec.*`、无 `docs/doc/tests/test/__tests__/__mocks__/examples/example` 目录，共计 **5489 个文件 / 121,737,187 字节（约 116 MiB）**；只保留 2 个许可证 `.md`：`@napi-rs/keyring-win32-x64-msvc/LICENSE.third-party.md` 与 `@workflow/serde/LICENSE.md`。`node_modules` 中少量 `src/` 目录仍可能含运行时 JS（例如 `fast-xml-parser` 的入口就在 `src/`），这是为运行时正确性有意保留的；不是源代码文件。`release/` 已加入 `.gitignore`，不提交 git。`electron-builder` 日志会提示 `asar usage is disabled`（有意取舍，见下）。

> 返工记录（独立评审 round 1 的 P1）：首次打包只排除了 `*.map`，依赖包内仍带入约 3101 个 `.ts/.tsx`、314 个 `.mdx` 与 docs/tests 文件（9305 文件 / 139.5 MB）。已在 `build.files` 增加负向规则并在 `verify-packaged.mjs` 增加递归断言；重打包后为 5489 文件 / 116.1 MB（约移除 3816 个非运行时文件 / 23.4 MB），新安装包与安装后 exe 重新验收均 5/5 通过。评审同时指出一刀切排除 `.md` 会误删许可证声明；最终规则已收窄为只排除 README/CHANGELOG/SPEC/SKILL 等文档名，保留 `LICENSE*`/`NOTICE*`/`COPYING*` 的 `.md` 许可证文件（最终 2 个），并再次重打包与验证通过。

## 过程中修复的问题

1. **electron-builder 26.18.0 在准备 Electron 时崩溃**：`Cannot read properties of undefined (reading 'ReadWrite')`。原因是 pnpm 把 `app-builder-lib` 的 `@electron/get` 解析为旧的 3.0.0，而 26.18 需要 3.1.0 才有的 `ElectronDownloadCacheMode`；`pnpm-workspace.yaml` 增加 `overrides.app-builder-lib>@electron/get: '3.1.0'` 后正常。`pnpm-workspace.yaml` 的 `allowBuilds.electron-winstaller: false` 明确禁用不使用的 Squirrel 安装器脚本。
2. **本机到 GitHub 的下载超时**（`connect ETIMEDOUT`）：`scripts/package-win.mjs` 在未设置环境变量时默认将 `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` 指向 npmmirror 镜像；`pnpm package:win` 在最终代码上不手动设环境变量即 exit 0。下载的工具（electron zip、7zip、NSIS、nsis-resources）会缓存；可用环境变量覆盖镜像。
3. **打包后 worker/keyring 路径风险**：采用 `asar:false`，不解包原始 asar，保证 `digest-worker.mjs` 能按真实路径找到外部化依赖（`pdfjs-dist`/`fflate`/`fast-xml-parser`）与原生 `@napi-rs/keyring`；`npmRebuild:false` 使用预编译原生模块。已由打包后真机验收证明可用。
4. **安装/卸载元数据**：`oneClick:false`、`perMachine:false`、可选安装目录；创建桌面与开始菜单快捷方式；`deleteAppDataOnUninstall:false` 保留应用数据；卸载器在安装目录中显示为 `Uninstall study-workbench.exe`。

## 已知限制 / 非阻塞

- **未做代码签名**：安装包会触发 Windows SmartScreen「未知发布者」，需要选择「更多信息 → 仍要运行」；未验证受信任发布者/签名信任链。仅从本仓库 `release/` 获取安装包，并核对本目录 `SHA256SUMS.txt`。
- **无自动更新**；新版本需要重新运行 `pnpm package:win` 并手动安装覆盖（未验证跨版本覆盖升级）。
- **仅 Windows x64**；未产出 macOS/Linux 包。
- 安装器只做了**静默安装/卸载**实测；图形向导的逐屏点击、安装路径选择、用户取消等交互未自动化验证（配置已设置 `oneClick:false`、`allowToChangeInstallationDirectory:true`）。
- `asar:false` 会让安装体积较大（约 145 MiB 安装包 / 185 MiB zip），且 electron-builder 会提示 asar 警告；这是为保证 worker/原生模块可靠加载的有意取舍，后续可评估 asar + asarUnpack 优化。
- `release/*.blockmap` 是 electron-builder 更新元数据；当前没有自动更新功能，可忽略。
- 打包验证使用独立临时数据目录，没有读写/清空正式 `%APPDATA%\香香软软小南梁专属可爱学习大集吧\workbench-data`；正式安装后首次启动的数据目录预计与源码运行一致（由 `app.getPath('userData')` 的应用名决定），本次未单独在正式数据路径上做变更测试。

## 复跑方式

```powershell
# 仓库根目录，Node 22 在 PATH 首位，已完成 pnpm install
pnpm verify
pnpm package:win              # NSIS 安装包 + zip + win-unpacked
node scripts/verify-packaged.mjs --out-dir docs/evidence/ticket-28
# 验证已安装的 exe（路径按实际安装目录）
node scripts/verify-packaged.mjs --exe "C:\Users\<你>\AppData\Local\Programs\study-workbench\study-workbench.exe"
```

静默安装测试（仅用于验收时临时目录；静默参数 `-ArgumentList @('/S', "/D=$installDir")`）与卸载（`Uninstall study-workbench.exe /S`）已在临时目录完成，安装目录与快捷方式已清理。打包产物不提交 git；如需分发，直接把 `release/` 里的安装包/zip 带给接收方并按 README 的说明安装。

## 证据索引

- `docs/evidence/ticket-28/README.md`（本文件）
- `docs/evidence/ticket-28/packaged-home.png` — 打包后应用主页截图
- `docs/evidence/ticket-28/packaged-verification.json` — win-unpacked 真机验收结构化结果
- `docs/evidence/ticket-28/installed-verification.json` — 安装后 exe 的验收结构化结果（含 exe 路径、5 项检查与内容统计）
- `docs/evidence/ticket-28/SHA256SUMS.txt` — 最终安装包/zip 哈希
- `build/icon.svg` / `build/icon.png` / `build/icon.ico` — 品牌图标与多尺寸 ico
- `scripts/package-win.mjs`、`scripts/verify-packaged.mjs`、`package.json`（build 字段与脚本）、`pnpm-workspace.yaml`（overrides/allowBuilds）、`.gitignore`（release/）
