# Ticket 16 绘图与产物文件：fixtures 与真机验收记录

> 记录实际执行过的检查与证据；未执行的项目明确标注为未验证，不把设计意图写成已通过。

## 范围

本票实现：

- 对话中渲染四类绘图：Mermaid、SVG、函数图、几何图（`SafeMarkdown` 的 `drawings` 扩展 + `src/renderer/drawing/`）。
- 绘图渲染全部本地打包：`mermaid@13.0.0`、`dompurify@3.5.2`；函数与几何图由自有纯函数场景计算并用内联 SVG 绘制，不执行用户脚本、不发起网络请求。
- 应用内工具接入 `AgentRuntime`：`draw_mermaid`、`draw_svg`、`draw_function`、`draw_geometry` 受预设权限 `drawing` 门控；`save_artifact` 受 `artifact-write` 门控且需要产物存储可用。权限模型直接复用 ticket 04 `src/shared/presets.ts` 的 `PRESET_TOOL_IDS` / `PresetToolId` / `normalizeTools` 启用列表语义（`library-search` / `drawing` / `artifact-write`）；`ChatService.sendMessage` 与 `retryMessage` 通过同一次 `resolvePresetForThread` 解析结果派生工具权限（无解析器、无预设或预设缺失默认预设时按实际解析结果处理，无解析器/无预设时全部关闭，fail-closed）。生产入口 `src/main/main.ts` 的 `createChatService` 注入真实 `resolvePreset: (presetId) => activePresetStore.getPreset(presetId)` 与 `artifactStore: artifactService`；线程所选预设被删除/找不到时由 `resolvePresetForThread` 回退默认预设 `builtin-general` 的权限。
- 产物文件写入工作区 `artifacts/`：`ArtifactService` 复用 `SafeStoreFs` 校验工作区、路径穿越与符号链接；IPC 仅在可信来源下提供列表、保存、读取、打开、导出；导出目标由主进程原生对话框选择。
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
- `vitest run`：**130 个测试文件 / 1418 个测试用例全部通过**（约 87.9s）。
- `build:main` + `build:renderer`：通过；主进程 / preload / worker 与 Vite 渲染产物均生成。Vite 仅提示 `index` chunk 超过 500 kB（约 1.9 MB，Mermaid 已拆分本地 chunk），不影响离线运行。
- 相关专项覆盖：
  - `tests/shared/drawings.test.ts`：表达式解析、函数采样、几何校验与场景计算、绘图语言识别与源码基础结构约束。
  - `tests/backend/drawing-tools-integration.test.ts`：使用真实 `PresetStore`（临时目录）与线程 `presetId` 驱动 `ChatService`，覆盖 `tools: []`、仅 `drawing`、仅 `artifact-write`、全开权限预设的发送与重试，断言注入 `AgentRuntime` 的工具名集合与工具执行结果，并覆盖预设删除后回退默认预设权限与重试前预设更新。
  - `tests/renderer/svg-policy-consistency.test.tsx`：跨端一致性回归，验证命名空间事件属性（`xlink:onload` / `foo:action`）、非标准 `xmlns:foo`、不安全 `<style>` / `<image>` 等输入在 `validateSvgForStorage` 与 `sanitizeSvgMarkup` 两侧判定一致；合法文本 `javascript: 是协议` 与默认安全 SVG 两侧均接受。
  - `tests/renderer/drawing-sanitize.test.tsx`、`drawing-render.test.tsx`：SVG 共享策略拒绝/接受、四类绘图渲染及错误回退。
  - `tests/renderer/chat-drawings.test.tsx`：模拟真实工作台链路中，对话四类绘图渲染、逐个保存为产物、产物面板预览、导出、打开，并断言 `fetch` 零调用。
  - `tests/backend/builtin-tools.test.ts`、`mock-agent-runtime-tools.test.ts`、`ai-sdk-agent-runtime-tools.test.ts`：工具权限门控、绘图/写入工具挂入运行时、工具结果显示到消息、AI SDK 工具定义注入。
  - `tests/backend/chat-presets.test.ts`、`preset-ipc.test.ts`、`preset-store.test.ts`：预设策略提示词、输出约束、默认模型、`selectPreset`、存储持久化与 IPC。
  - `tests/backend/artifact-service.test.ts`、`artifact-ipc.test.ts`、`artifacts-restart.test.ts`、`ipc-contract.test.ts`：路径/符号链接/来源安全、可信 IPC、重启持久化、导出取消与成功、打开；`ipc-contract` 动态通道测试覆盖 `preset` / `workspace-files` / `artifact` 全部通道注册与 API 对应。
  - `tests/shared/tool-permissions.test.ts`、`artifacts.test.ts`：预设工具权限归一化（复用 `presets.ts` 单一口径）与产物文件名/类型安全。
  - `tests/shared/drawings-limits.test.ts`、`artifacts-limits.test.ts`、`tests/backend/builtin-tools-safety.test.ts`、`tests/renderer/drawing-p2.test.tsx`：几何 bounds 幅度与源码长度、超 80 字冲突后缀/代理对截断、`draw_svg` 实体编码绕过、标题长度、IPC 错误前缀剥离。
- 本轮返工后定向命令实际执行结果：
  - `pnpm test -- tests/backend/drawing-tools-integration.test.ts tests/backend/ipc-contract.test.ts tests/shared/tool-permissions.test.ts tests/backend/chat-presets.test.ts`：4 文件 / 27 用例通过。
  - `pnpm test -- tests/renderer/svg-policy-consistency.test.tsx tests/renderer/drawing-sanitize.test.tsx tests/renderer/drawing-render.test.tsx tests/shared/drawings.test.ts tests/backend/artifact-service.test.ts tests/backend/builtin-tools.test.ts tests/backend/builtin-tools-safety.test.ts`：7 文件 / 128 用例通过。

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
| `drawing-dark-1512x982.png` | 1512×982 | 225060 | `1d264502d4e83634ca0509517d16c0f2eb89f0738f622e479a5cc0f3a2b93468` |
| `drawing-light-1512x982.png` | 1512×982 | 227753 | `e3126ebac6398533e26553a79f78e6f3c09abd18ef0ebe11e4fae910edfa448a` |
| `drawing-artifacts-panel-dark-1512x982.png` | 1512×982 | 162506 | `f28b1b9f5cd9bb98b0fcaca4a760d8271daf474a8bec14a63b15f0dbccf4024c` |
| `drawing-artifact-restart-dark-1512x982.png` | 1512×982 | 162695 | `e4222dfa2ad5ec8da0052810738be249b41f230ce033d624522e1ecc2fc1c807` |

完整 JSON 证据见 `docs/ui/drawing-evidence.json`。

### 真机验收边界说明

- 项目未安装 Playwright；真机验收沿用仓库既有 Electron + CDP 脚本方案（`scripts/lib/electron-harness.mjs`、`scripts/lib/digest-verify/runtime.mjs` 等）。
- 「导出」在真机脚本中未点击（会弹出系统原生保存对话框，自动化难以稳定选择路径）；导出成功/取消/失败与默认文件名已由 `artifact-ipc.test.ts`、`artifacts-restart.test.ts` 与 `chat-drawings.test.tsx`（注入假对话 + 真实文件写入）验证；真机产物面板只验证打开、列表、读取与重渲染。此限制如实记录为真机未覆盖项。
- 真机使用测试会话中固定 fixture 渲染四类绘图并验证保存/重启；模型工具调用生成绘图的能力由 `drawing-tools-integration.test.ts`、`ai-sdk-agent-runtime-tools.test.ts`、`mock-agent-runtime-tools.test.ts` 在 mock/本地 HTTP 适配器下验证，未在真机中调用真实外部模型服务。
- 预设关闭 `drawing` / `artifact-write` 的权限门控由真实 `PresetStore` 集成测试覆盖，未额外编写真机 Electron 脚本探测（真机脚本固定写入 fixture，不经过模型工具调用）。

## 返工与审查修复记录（2026-12-23）

本轮按 PM 复审结论只修复 P1-1、P1-2 两项阻塞项，未处理 P2 backlog，也未修改 `.scratch/` 票据文件、`docs/agents/`、`AGENTS.md`。

### P1-1：预设工具权限生产接线与去重

- 在 Node 22 下合并 `master`（含 ticket 04 预设系统、17 右栏文件查看、20 `ModeRuntimeRegistry` / 探索模式），解决 9 个冲突文件：`agent-runtime.ts`、`chat-run-manager.ts`、`chat-service.ts`、`main.ts`、`preload/api.ts`、`ChatPanel.tsx`、`contract.ts`、`ipc-contract.test.ts`、`workbench-harness.ts`。保留预设提示词段、输出约束、默认模型覆盖、`selectPreset`、预设存储生命周期、右栏文件查看、探索模式与全部既有测试；`contract.ts` / `preload/api.ts` / `ChatPanel.tsx` / `ipc-contract.test.ts` 同时保留双方新增项；`workbench-harness.ts` 同时创建/重启/释放 `presetStore`、`workspace-file` 服务与 `artifactService`，并注册 preset / workspace-files / artifact 全部 IPC。
- 删除 `DEFAULT_BUILTIN_PRESET_TOOLS` 与独立 `resolveToolPermissions` 解析路径。`main.ts` 的 `createChatService` 注入真实 `resolvePreset: (presetId) => activePresetStore.getPreset(presetId)` 与 `artifactStore: artifactService`。
- `ChatService.sendMessage` / `retryMessage` 只调用一次 `resolvePresetForThread(threadBefore)` 得到 `preset`，由 `toolPermissions = preset ? toolPermissionsFromPreset(preset) : []` 派生权限；系统提示词、默认模型、`request.preset` 与工具权限使用同一来源；无解析器/无预设 fail-closed。
- 复用 `src/shared/presets.ts` 的 `PRESET_TOOL_IDS` / `PresetToolId` / `isPresetToolId` 并增量导出 `normalizeTools`、`ToolPermissions`、`ALL_TOOL_PERMISSIONS`、`toolPermissionsFromPreset`、`isToolPermissionEnabled`；删除重复的 `src/shared/tool-permissions.ts`。
- 修正 `chat-service.ts`、`chat-run-manager.ts`、`agent-runtime.ts` 中与实现相反的缺省注释，统一为“缺省视为全部关闭（fail-closed）”。
- `tests/backend/drawing-tools-integration.test.ts` 改为真实 `PresetStore` + 线程 `presetId` 驱动，覆盖 `tools: []`、仅 `drawing`、仅 `artifact-write`、全开预设的发送与重试、工具执行结果、预设删除回退默认预设权限以及重试前预设更新；`ipc-contract.test.ts` 增加 preset / workspace-files 往返调用并继续断言全部动态通道注册。

### P1-2：SVG 安全策略单一共享模块

- 新增平台无关 `src/shared/svg-policy.ts`，集中禁用标签/属性集合、命名空间与事件属性判定（含命名空间属性本地名）、`isSafeSvgUri`、XML 实体严格解码、CSS 转义/规范化/安全 URL 检查、`<style>` / `<image>` / `href` 判定以及 DOCTYPE/ENTITY/PI 检测。
- 主进程 `src/main/backend/svg-safety.ts` 与渲染端 `src/renderer/drawing/sanitize.ts` 只调用该共享策略，不再复制规则。两端采用同一严格判定口径：`xlink:onload` / `foo:action`、非标准 `xmlns:*`、不安全 `<style>` / `<image>`、危险 `style` 属性等输入在两侧均被拒绝（主进程抛错、渲染端返回 `null`）；安全 SVG 与合法文本 `javascript: 是协议` 两侧均接受。渲染端通过策略预检后再经 DOMPurify 消毒并序列化。
- `src/shared/drawing/source-validation.ts` 删除第三套 SVG 正则安全预检，只保留空值、NUL、长度与基本 `<svg>` 根元素等输入约束；不再误伤 `<text>javascript: 是协议</text>` 等合法文本内容。
- 新增 `tests/renderer/svg-policy-consistency.test.tsx` 跨端一致性回归测试，并更新 `drawing-sanitize.test.tsx`、`drawing-render.test.tsx`、`drawings.test.ts` 以匹配统一后的拒绝/接受口径。

### 上一轮已完成的修复（保留）

- **并发保存覆盖**：`ArtifactService.save` 使用 `SerialQueue` 串行化「查找冲突文件名 + 写入 + 刷新列表」，并增加 `Promise.all` 并发同名保存回归测试，确保生成不同文件名且内容均保留。
- **P2 修复**：产物名冲突时预留后缀长度并按码点截断（避免切裂代理对）；几何图 bounds 复用 ±1e6 幅度限制；函数/几何图源码长度上限 8000 在共享校验器与渲染视图中双重约束；`niceStep`/`niceTicks` 增加有限数保护；`save_artifact` 与 `ArtifactService` 统一校验标题不超过 120 字符；`DrawingBlock` 保存失败提示改用 `getUserFacingErrorMessage` 剥离 Electron IPC 包装前缀。
- **未阻塞项**：`AgentRuntimeRequest.toolPermissions` 作为运行时请求可观测字段保留；`MermaidDiagram` 仍静态打包本地 Mermaid（仅 Vite chunk 体积提示，离线可用）；`shared/drawings.ts` 与验收脚本已按职责拆分，降低单文件复杂度。
