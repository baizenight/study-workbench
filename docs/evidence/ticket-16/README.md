# Ticket 16 绘图与产物文件： fixtures 与真机验收记录

> 记录实际执行过的检查与证据；未执行的项目明确标注为未验证，不把设计意图写成已通过。

## 范围

本票实现：

- 对话中渲染四类绘图：Mermaid、SVG、函数图、几何图（`SafeMarkdown` 的 `drawings` 扩展点 + `src/renderer/drawing/`）。
- 绘图渲染全部本地打包：`mermaid@13.0.0`、`dompurify@3.5.2`；函数/几何图由自有纯函数场景计算并用内联 SVG 绘制，不执行用户脚本、不发起网络请求。
- 应用内工具接入 `AgentRuntime`：`draw_mermaid`、`draw_svg`、`draw_function`、`draw_geometry` 受预设权限 `drawing` 门控；`save_artifact` 受 `artifactWrite` 门控且需要产物存储可用。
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
- `vitest run`：**115 个测试文件、1297 个测试用例全部通过**（约 59.7s）。
- `build:main` + `build:renderer`：通过；主进程/预加载/worker 与 Vite 渲染产物均生成。仅有 Vite `index` chunk 约 1.4 MB 的体积提示（Mermaid 被拆成本地 chunk），不影响离线运行。
- 相关专项覆盖：
  - `tests/shared/drawings.test.ts`：表达式解析、函数采样、几何校验与场景计算、绘图语言识别。
  - `tests/renderer/drawing-sanitize.test.tsx`、`drawing-render.test.tsx`：SVG 消毒（脚本/事件/`foreignObject`/外链/`javascript:`/危险 CSS）、四类绘图渲染及错误回退。
  - `tests/renderer/chat-drawings.test.tsx`：模拟真实工作台链路中，对话四类绘图渲染、逐个保存为产物、产物面板预览、导出、打开，并断言 `fetch` 零调用。
  - `tests/backend/builtin-tools.test.ts`、`drawing-tools-integration.test.ts`、`mock-agent-runtime-tools.test.ts`、`ai-sdk-agent-runtime-tools.test.ts`：工具权限门控、绘制/写入工具挂入运行时、工具结果显示到消息、AI SDK 工具定义注入。
  - `tests/backend/artifact-service.test.ts`、`artifact-ipc.test.ts`、`artifacts-restart.test.ts`、`ipc-contract.test.ts`：路径/符号链接/来源安全、可信 IPC、重启持久化、导出取消与成功、打开。
  - `tests/shared/tool-permissions.test.ts`、`artifacts.test.ts`：权限归一化与产物文件名/类型安全。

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
| `drawing-artifacts-panel-dark-1512x982.png` | 1512×982 | 152312 | `8d7b088975fc1b911a50938dc3c23f6dbd2599c190a769c422acfc31ad0ec08b` |
| `drawing-artifact-restart-dark-1512x982.png` | 1512×982 | 152669 | `9e0f20878c34ca21275cc23c23f7cf30cc3574d22c6993d6a656025f4f008e63` |

完整 JSON 证据见 `docs/ui/drawing-evidence.json`。

### 真机验收边界说明

- 项目未安装 Playwright；真机验收沿用仓库既有 Electron + CDP 脚本方案（`scripts/lib/electron-harness.mjs`、`scripts/lib/digest-verify/runtime.mjs` 等）。
- 「导出」在真机脚本中未点击（会弹出系统原生保存对话框，自动化难以稳定选择路径）；导出成功/取消/失败与默认文件名已由 `artifact-ipc.test.ts`、`artifacts-restart.test.ts` 和 `chat-drawings.test.tsx`（注入假对话框/真实文件写入）验证；真机产物面板只验证打开、列表、读取与重渲染。此限制如实记录为真机未覆盖项。
- 真机使用测试会话中固定 fixture 渲染四类绘图并验证保存/重启；模型工具调用生成绘图的能力由 `drawing-tools-integration.test.ts`、`ai-sdk-agent-runtime-tools.test.ts`、`mock-agent-runtime-tools.test.ts` 的 mock/本地 HTTP 适配器验证，未在真机中调用真实外部模型服务。
