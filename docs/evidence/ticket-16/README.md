# Ticket 16 绘图与产物文件： fixtures 与真机验收记录

> 记录实际执行过的检查与证据；未执行的项目明确标注为未验证，不把设计意图写成已通过。

## 范围

本票实现：

- 对话中渲染四类绘图：Mermaid、SVG、函数图、几何图（`SafeMarkdown` 的 `drawings` 扩展点 + `src/renderer/drawing/`）。
- 绘图渲染全部本地打包：`mermaid@13.0.0`、`dompurify@3.5.2`；函数/几何图由自有纯函数场景计算并用内联 SVG 绘制，不执行用户脚本、不发起网络请求。
- 应用内工具接入 `AgentRuntime`：`draw_mermaid`、`draw_svg`、`draw_function`、`draw_geometry` 受预设权限 `drawing` 门控；`save_artifact` 受 `artifact-write` 门控且需要产物存储可用。权限模型与 ticket 04 的 `PresetToolId[]` 启用列表语义一致（`library-search` / `drawing` / `artifact-write`），未提供解析器时默认全关（fail-closed），主进程显式注入默认内置预设解析器。
- 产物文件写入工作区 `artifacts/`：`ArtifactService` 经 `SafeStoreFs` 校验工作区、路径穿越与符号链接；IPC 仅在可信来源下提供列表、保存、读取、打开、导出；导出目标由主进程原生对话框选择。
- 对话内绘图可一键「保存为产物」；标题栏「产物文件」打开独立产物面板，支持查看（Markdown/绘图重新渲染）、导出与用系统默认程序打开；不改右侧栏壳与预设管理页面。

## 验证用 fixtures

位置：`tests/fixtures/drawings/`

| 文件 | 类型 | 字节数 | SHA-256 |
| --- | --- | ---: | --- |
| `mermaid.mmd` | Mermaid 流程图 | 108 | `9bcf86005ad60319a516f678a737380c58201647ad9f83dc4e3b1e8ba4b13339` |
| `sample.svg` | SVG 矢量图 | 379 | `bf0e8c8a3c843fa1254571b4d05e17f15edc7748db51f0c03961a9d60c6c984e` |
| `function.json` | 函数图（两条曲线 `x^2/4-2` 与 `sin(x)`） | 124 | `8e383771b59909dd31b0a33ba586a42c5795f195056d957c8c070ef3c9e21690` |
| `geometry.json` | 几何图（三角形 + 圆 + 标签） | 277 | `b4b62d17d5c34017598b3f4f142ac381e96637d166335fddd1243888f9b2e496` |

## 自动化测试

命令（工作树根目录，Node 22）：

```powershell
$env:Path = "D:\devtools\node-v22.24.0-win-x64;" + $env:Path
pnpm verify
```

实际结果（exit 0）：

- `tsc --noEmit`：通过。
- `vitest run`：**120 个测试文件、1324 个测试用例全部通过**（约 59.4s）。
- `build:main` + `build:renderer`：通过；主进程/预加载/worker 与 Vite 渲染产物均生成。仅有 Vite `index` chunk 约 1.4 MB 的体积提示（Mermaid 被拆成本地 chunk），不影响离线运行。
- 相关专项覆盖：
  - `tests/shared/drawings.test.ts`：表达式解析、函数采样、几何校验与场景计算、绘图语言识别。
  - `tests/renderer/drawing-sanitize.test.tsx`、`drawing-render.test.tsx`：SVG 消毒（脚本/事件/`foreignObject`/外链/`javascript:`/危险 CSS）、四类绘图渲染及错误回退。
  - `tests/renderer/chat-drawings.test.tsx`：模拟真实工作台链路中，对话四类绘图渲染、逐个保存为产物、产物面板预览、导出、打开，并断言 `fetch` 零调用。
  - `tests/backend/builtin-tools.test.ts`、`drawing-tools-integration.test.ts`、`mock-agent-runtime-tools.test.ts`、`ai-sdk-agent-runtime-tools.test.ts`：工具权限门控、绘制/写入工具挂入运行时、工具结果显示到消息、AI SDK 工具定义注入。
  - `tests/backend/artifact-service.test.ts`、`artifact-ipc.test.ts`、`artifacts-restart.test.ts`、`ipc-contract.test.ts`：路径/符号链接/来源安全、可信 IPC、重启持久化、导出取消与成功、打开。
  - `tests/shared/tool-permissions.test.ts`、`artifacts.test.ts`：权限归一化与产物文件名/类型安全。
  - `tests/shared/drawings-limits.test.ts`、`artifacts-limits.test.ts`、`tests/backend/builtin-tools-safety.test.ts`、`tests/renderer/drawing-p2.test.tsx`：几何 bounds 幅度与源码长度、60 字冲突后缀/代理对截断、`draw_svg` 实体编码绕过、标题长度、IPC 错误前缀剥离。

## 真机 Electron 验收

命令：

```powershell
$env:Path = "D:\devtools\node-v22.24.0-win-x64;" + $env:Path
node scripts/verify-drawing-ui.mjs --skip-build
```

本次执行结果：**12/12 项检查通过**，生成 `docs/ui/drawing-evidence.json`（`ok: true`）与 4 张截图（均 1512×982）。

脚本流程（真实 Electron 进程，通过 CDP 驱动；使用临时 `STUDY_WORKBENCH_DATA_DIR` 与临时用户目录，不触碰真实用户数据）：

1. 校验构建产物存在（`--skip-build` 时直接使用已构建产物）。
2. 首次启动 Electron，找到默认 `exam` 工作区。
3. 关闭后将 `tests/fixtures/drawings/` 四个文件内容写入该工作区线程的助手消息（四个围栏代码块：`mermaid`、`svg`、`function`、`geometry`）。
4. 第二次启动并进入工作区，等待四类绘图全部渲染：Mermaid/SVG 为 `data:image/svg+xml` 的 `<img>`（图片加载完成）；函数图与几何图为内联 SVG 图形；无错误/加载中占位。
5. 暗色、亮色主题各截一张图。
6. 依次点击四个绘图块的「保存为产物」，通过真实 IPC 写入工作区 `artifacts/`；断言产物列表出现 4 个文件：`几何图形.geometry.json`（277B）、`函数图像.function.json`（124B）、`SVG-图.svg`（378B）、`Mermaid-图.mmd`（107B）。
7. 点击「产物文件」打开产物面板，选择函数图产物，断言从磁盘重新读取并渲染成功。
8. 断言整个二阶段窗口仅本地资源：网络请求记录 153 条，外部请求/外部资源均为 0；无未捕获异常、无 console/log error。
9. 关闭 Electron，用同一数据目录第三次启动；断言重启后 4 个产物仍存在，重新打开产物面板并重新渲染函数图成功；重启阶段 36 条请求，外部请求仍为 0。

### 截图证据

目录：`docs/ui/screenshots/`

| 文件 | 尺寸 | 字节数 | SHA-256 |
| --- | --- | ---: | --- |
| `drawing-dark-1512x982.png` | 1512×982 | 224703 | `ad6de38dded12182014812f9fb3122d46e1d2703e7f5ce0078c30746b9c3f049` |
| `drawing-light-1512x982.png` | 1512×982 | 228699 | `882a72265733cff739868435eaf1ef7af46195481e69e7ce8c2995c3aa8d774a` |
| `drawing-artifacts-panel-dark-1512x982.png` | 1512×982 | 152642 | `a942b7ebc0bb406e8b4e739ed925301b19cdbd3a72c67881d2a46755576f8fb0` |
| `drawing-artifact-restart-dark-1512x982.png` | 1512×982 | 153002 | `b3603f7c680d4f2eff82849dac4f4e00e3387849d8f8c2a876bd2309be8bbc12` |

完整 JSON 证据见 `docs/ui/drawing-evidence.json`。

### 真机验收边界说明

- 项目未安装 Playwright；真机验收沿用仓库既有 Electron + CDP 脚本方案（`scripts/lib/electron-harness.mjs`、`scripts/lib/digest-verify/runtime.mjs` 等）。
- 「导出」在真机脚本中未点击（会弹出系统原生保存对话框，自动化难以稳定选择路径）；导出成功/取消/失败与默认文件名已由 `artifact-ipc.test.ts`、`artifacts-restart.test.ts` 和 `chat-drawings.test.tsx`（注入假对话框/真实文件写入）验证；真机产物面板只验证打开、列表、读取与重渲染。此限制如实记录为真机未覆盖项。
- 真机使用测试会话中固定 fixture 渲染四类绘图并验证保存/重启；模型工具调用生成绘图的能力由 `drawing-tools-integration.test.ts`、`ai-sdk-agent-runtime-tools.test.ts`、`mock-agent-runtime-tools.test.ts` 的 mock/本地 HTTP 适配器验证，未在真机中调用真实外部模型服务。

## 两轴审查与修复记录

完成实现后按 `docs/agents/review-standards.md` 进行了 Spec 与 Standards 两轴只读审查，并修复了全部阻塞问题：

- **Spec P1-1 预设权限契约与生产接线**：删除旧布尔记录权限 schema，改为与 ticket 04 `Preset.tools` 完全一致的 `library-search` / `drawing` / `artifact-write` 启用列表；`normalizeToolPermissions` 对缺失返回 `[]`、非法输入抛出「工具权限无效」，新增 `toolPermissionsFromPreset({ tools })` 直接消费预设字段语义；`ChatService` 未注入解析器时默认全关（fail-closed），`main.ts` 显式注入默认内置预设解析器；补充 04 预设数组形态集成测试（含重试时重新解析权限）。
- **Spec P1-2 同步 master**：合并 master（含 ticket 20 `ModeRuntimeRegistry` 与探索模式对话门控），保留 `ModeRuntimeRegistry`、按模式 executor 与系统提示词装配，同时接入工具权限与 `artifactStore`；相关模式运行时/生命周期测试恢复通过。
- **Standards P1-1 服务端 SVG 安全边界**：新增 `src/main/backend/svg-safety.ts`，使用 `fast-xml-parser` 严格解析并镜像渲染端 SVG 白名单策略：拒绝非良构 XML、`DOCTYPE`/`ENTITY`、处理指令、脚本/`foreignObject`/动画/`a` 等禁用元素、事件属性、外部 `href`/`src`、外链或 `@import` CSS；`ArtifactService` 在保存、读取、打开前校验、导出前统一校验，`draw_svg` 工具也复用同一校验器，防止绕过渲染端消毒器。
- **Standards P1-2 并发保存覆盖**：`ArtifactService.save` 使用 `SerialQueue` 串行化「查找冲突文件名 + 写入 + 刷新列表」，并增加 `Promise.all` 并发同名保存回归测试，确保生成不同文件名且内容均保留。
- **P2 修复**：产物名冲突时预留后缀长度并按码点截断（避免切裂代理对）；几何图 bounds 复用 ±1e6 幅度限制；函数/几何图源码长度上限 8000 在共享校验器与渲染视图中双重约束；`niceStep`/`niceTicks` 增加有限数保护；`save_artifact` 与 `ArtifactService` 统一校验标题不超过 120 字符；`DrawingBlock` 保存失败提示改用 `getUserFacingErrorMessage` 剥离 Electron IPC 包装前缀。
- **未阻塞项**：`AgentRuntimeRequest.toolPermissions` 作为运行时请求可观测字段保留，供 ticket 04 mock 请求断言权限；`MermaidDiagram` 仍静态打包本地 Mermaid（仅有 Vite chunk 体积提示，离线可用）；`shared/drawings.ts` 与验收脚本已按职责拆分，降低单文件复杂度。
