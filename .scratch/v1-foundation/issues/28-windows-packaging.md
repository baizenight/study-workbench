# 28: Windows 安装包与便携版打包

**What to build:** 为 v1 桌面应用增加可复现的 Windows x64 分发能力：使用 electron-builder 精确锁定版本，配置应用元数据/品牌图标/打包文件清单，新增 `pnpm package:win`，产出 **NSIS 安装包**与**免安装目录（zip）**。打包后的应用必须能正常启动并保核心功能（含本地消化 worker、`@napi-rs/keyring` 原生模块与现有用户数据目录语义）。补充 README 的打包、安装、卸载与限制说明（未签名/SmartScreen 提醒、无自动更新、仅 Windows x64）。`release/` 产物不提交 git。业务功能、数据 schema、IPC 契约与安全边界不变。

**Blocked by:** none

**Status:** done

## Testing Decisions

- `pnpm verify` 保持通过；新增打包脚本/配置不改变现有启动、测试与真机验收。
- `pnpm package:win` 可重复执行并 exit 0，在 `release/` 生成 NSIS 安装包、`win-unpacked/` 及免安装 zip；产物带正确应用图标、产品名/版本与可执行文件。
- 以隔离临时 `STUDY_WORKBENCH_DATA_DIR` + 临时 Chromium profile 启动打包后的 exe，验证 electron 窗口加载主页、`window.workbench.getSnapshot()` 正常、应用可创建/读取隔离数据；验证本地 TXT/MD 消化（digest worker）在打包环境成功；验证原生 keyring 可加载（如创建带 API Key 的模型配置并 `hasApiKey:true`）。
- 实际运行 NSIS 安装器到临时目录/临时测试副本并验证安装后的 exe 可启动；卸载器可清理；不写正式用户数据、不残留探针凭据。若无法无交互验证安装/卸载，须记录实际执行范围与原因。
- 检查打包内容不含源码、测试、文档或 devDependencies 的无关冗余；不包含真实 API Key/构建临时文件。

## Out of Scope

- 不做代码签名、不配置自动更新、不发布公开下载页、不产出 macOS/Linux 包。
- 不改业务 UI/功能/数据 schema/依赖版本（除新增精确锁定的打包 devDependency 与必要图标生成资产）。
- 不改变正式数据目录位置与现有 `STUDY_WORKBENCH_DATA_DIR` 语义；不把安装包或 `release/` 产物提交 git。

## 验收标准

- [x] electron-builder 精确锁定；`pnpm package:win` 能从干净构建产出 Windows x64 NSIS 安装包与免安装 zip，脚本可重复运行
- [x] 应用图标、产品名、版本与安装/卸载元数据正确；安装包可按用户选择目录安装并可卸载
- [x] 打包后的免安装 exe 与安装后的 exe 均可启动，主页与核心 IPC 正常；本地 digest worker 与原生 keyring 在打包环境可用
- [x] 打包体积/内容做清理（不打包源码、测试、docs、映射等无关文件；仅保留运行时必要文件），README 补充使用、安装/卸载、未签名与无自动更新限制
- [x] `pnpm verify` 通过；release/ 加入忽略；施工分支提交带 `(ticket 28)`；票文件未改

## Comments

### 2026-12-25 送审（round 1）

- 分支 `ticket/28-windows-packaging`；施工提交 `deca128`（实现 `5d3ff09` + 输出证据改名 `deca128`）。
- 最终打包（`pnpm package:win`，不手动设环境变量）exit 0，约 161s：`release/study-workbench-setup-0.1.0-x64.exe`（158,310,423 B，SHA-256 `5c017ef5…`）、`release/study-workbench-0.1.0-x64.zip`（200,461,585 B，SHA-256 `b069f703…`）、`release/win-unpacked/` 与 `SHA256SUMS.txt`。
- 验证：`pnpm verify` exit 0（172 文件 / 2564 用例 + build）；`scripts/verify-packaged.mjs` 对 win-unpacked 与**安装后的 exe** 均 4/4 通过（主页/标题/Electron 44.10.2、getSnapshot、本地 digest worker、原生 keyring 创建/删除配置且 models.json 无明文 Key）；NSIS 静默安装 exit 0、桌面/开始菜单快捷方式创建、静默卸载 exit 0 且安装目录与快捷方式清零；`resources/app` 只含 dist、dist-electron、node_modules、package.json，无 tests/src/README/maps。
- 关键修复：`pnpm-workspace.yaml` override `app-builder-lib>@electron/get: 3.1.0`（26.18 需要新枚举；3.0.0 崩溃）；`scripts/package-win.mjs` 默认 npmmirror 镜像（GitHub 下载超时）；`allowBuilds.electron-winstaller: false`（未用 Squirrel）；`asar:false` + `npmRebuild:false` 让 digest worker/原生 keyring 可靠加载；`build/` 品牌图标与 README「Windows 打包与安装」章节。
- 验收记录：`docs/evidence/ticket-28/README.md`、`packaged-verification.json`、`packaged-home.png`、`installed-verify.txt`、`SHA256SUMS.txt`。
- 已知限制：未代码签名（SmartScreen）、无自动更新、仅 Windows x64、安装器只实测静默安装/卸载（未逐屏点图形向导、未测覆盖升级）；详见验收记录。

### 2026-12-25 审核（round 1，双轴）

- **Spec：FAIL（阻塞）**。P1-1：打包内容只排除了 `*.map`，`resources/app/node_modules` 仍含大量源码/测试/文档（约 3101 个 `.ts/.tsx`、314 个 `.mdx`，按 `docs/src/test/tests/__tests__` 目录约 3546 文件 / 22.79 MB；zip 内同类 3967 项），违反“不打包源码、测试、docs…仅保留运行时必要文件”。`docs/evidence/ticket-28/README.md` 的“无 tests/src/README”仅对顶层成立，需修正措辞。其余验收项（构建、图标/元数据、打包后 exe、安装/卸载、worker/keyring、锁/override、README 主体）均通过。
- **Standards：PASS（无阻塞）**。非阻塞 P2 记录：安装后验证证据应含 exe 路径/哈希；`--keep-data` 未记录临时目录；keyring 清理失败无告警；默认镜像策略应可显式切回官方源；README 中 verify 入口计数需同步；主 README 补安装向导/升级实测边界；`copyright` 无权利人；打包验证可补 TXT 路径；后续评估 asar 取舍。
- 返工范围：只修 P1-1（`build.files` 递归排除 `node_modules` 非运行时文件 + `verify-packaged.mjs` 递归断言与文档订正 + 重打包/重验）；不触碰业务代码/Nsis 配置/验证逻辑核心。非阻塞 P2 记录为 backlog，不混入返工。

### 2026-12-25 返工完成并重新送审（round 2）

- 返工提交 `af283c1`（相对 round 1 Head `deca128`）：`build.files` 递归排除 `node_modules` 的 `.ts/.tsx/.mts/.cts/.md/.mdx/.map`、`*.test.*`/`*.spec.*` 与 `docs/doc/tests/test/__tests__/__mocks__/examples/example` 目录（保留运行时 `src/*.js`）；`verify-packaged.mjs` 新增递归内容断言（检查数 4→5）、写入 content 统计、`--keep-data` 记录临时目录；README 修正 verify 入口计数并补安装器实测边界；证据更新（`installed-verification.json` 含 exe 路径与 5 项检查）。
- 实测：重打包后 `resources/app` **5487 文件 / 121,637,341 字节**（返工前 9305 / 139.5MB；移除 3818 个非运行时文件 / 23.5MB），递归检查 `.ts/.tsx/.mts/.cts/.md/.mdx/.map`、test/spec、docs/tests/examples 残留均为 0。
- 验证：`pnpm verify` 返工后重跑 exit 0（172 文件 / 2564 用例 + build）；`pnpm package:win`（不手动设 env）exit 0（134.6s）；`verify-packaged` 对 win-unpacked 与安装后 exe 均 **5/5** 通过；静默安装 exit 0、安装后 exe 验收 exit 0、静默卸载 exit 0 且目录/快捷方式清零。
- 最终产物：setup `152,440,016 B` / SHA-256 `cf975d9b73904f7ecf8cd41c773a67720c2f4bb7f129231b30c4a484a2a5c322`；zip `193,588,353 B` / SHA-256 `d1c3896153c967a58416e59ec0a6b859a755277b68bfbbe09d0e32dcb943e8b2`；`SHA256SUMS.txt` 已同步。非阻塞 P2 继续记录为 backlog。

### 2026-12-25 round 2 复审后的追加修复（许可证保留）

- round 2 复核已确认 P1-1 修复：Spec PASS / Standards PASS；并指出 P2：一刀切排除 `*.md` 误删原生依赖的许可证声明（`@napi-rs/keyring-win32-x64-msvc/LICENSE.third-party.md` 等）。
- 追加提交 `2aa3ee5`：`.md` 排除收窄为 README/CHANGELOG/SPEC/SKILL 等文档名，保留 `LICENSE*`/`NOTICE*`/`COPYING*`；`verify-packaged.mjs` 递归断言允许许可证 `.md`，其余非运行时文件规则不变。
- 重打包（`pnpm package:win` exit 0，125s）后 `resources/app` 为 **5489 文件 / 121,737,187 字节**，仅保留 2 个许可证 `.md`，其余 `.ts/.tsx/.mts/.cts/.md/.mdx/.map`、test/spec、docs/tests 残留 0；`verify-packaged` 对 win-unpacked 与安装后 exe 均 5/5 exit 0；静默安装/卸载 exit 0 且安装目录/快捷方式清零。
- 最终产物更新：setup `152,447,070 B` / SHA-256 `51a75ef8357532abd6f8568095b094285b790bed6481a781a5ba367be3abaf8b`；zip `193,597,734 B` / SHA-256 `77ccd631af9ba9cdef3d069ef614173272d6ab02fa2fedcdf46a0647ad001761`；`SHA256SUMS.txt` 与证据已同步。请按本快照做最终 approve。

<!-- workflow-approval: {"Version":1,"Round":1,"Decision":"approved","Ticket":"28","ReviewedHead":"2aa3ee5198d743c93c750a2230e40b4bc06996f0","ReviewedBase":"a032716fb7bd149e2c02fb7d12ba3773dc35cda1","Reviewer":"DeepSeek Harness lead (independent subagent review-ticket28)","Evidence":"D:\\A资源\\AI智能开发\\review-records\\ticket28-round2-review.md","EvidenceHash":"5388d38e323c6ee50cb1eb9ffc94d33f0b0f39993c05495bfd0485a7fa976a91","SpecDecision":"PASS","StandardsDecision":"PASS","SkipReason":null,"SkipApprovedBy":null,"SkipFollowUp":null,"SkipExpiresUtc":null,"SpecHash":"94528fa6fc4faf66e1a1bb109283544a7cdb7b74ec385bf9434f02c12c98b357","ApprovedAtUtc":"2026-12-25T06:05:07.0660250Z"} -->
<!-- workflow-result: {"Version":1,"Ticket":"28","Base":"31ae3a180636b0e4372acb3f4014881c5ac0d344","Head":"2aa3ee5198d743c93c750a2230e40b4bc06996f0","Tree":"4afe70035fba3a15710c7d9bfff6bad31988bfa0","Extra":[],"Audit":"D:\\A资源\\AI智能开发\\超级备考学习系统\\.git\\workflow-verification\\4afe70035fba3a15710c7d9bfff6bad31988bfa0-10bbc9b1-6475-4396-a64b-bb467c79ada4.json","MergeCommit":"9b1cf18e0d047df4d592849e89b8fc000e5f7217","Closed":false,"Status":"PASS","Skip":false,"Reason":"","ApprovedBy":"","FollowUp":"","StartedUtc":"2026-12-25T06:05:14.8119042Z","ReviewedBase":"a032716fb7bd149e2c02fb7d12ba3773dc35cda1"} -->
