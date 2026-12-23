# Ticket 14：模型驱动消化（扫描 PDF OCR / 图片理解 / 音视频转写）验证记录

本文档记录 ticket 14 的实现范围、离线/测试策略、自动化验证与真机 Electron 验证结果。**未实际运行的验证不会标记为通过。** 本次未使用任何真实模型 API Key，真机验证通过本机 `127.0.0.1` 临时假模型服务完成；真实 key 可选冒烟未运行（工作树不保存真实 key）。

## 1. 能力与接入点

- **模型能力声明**：`ModelConfig.capabilities?: ('vision' | 'audio')[]`（`src/shared/domain.ts`、`src/shared/contract.ts`、`src/main/backend/workbench-store.ts` 持久化到 `models.json`；旧 `models.json` 缺失字段回退为 `[]`）。个人 → 模型设置表单可勾选「视觉理解（图片识别 / 扫描件 OCR）」「音频转写（音频 / 视频）」，列表展示「消化能力」；未勾选时模型消化会失败并给出清晰中文原因。
- **处理器组合**：`src/main/backend/digest/model-processors.ts` 提供 `createModelDigestProcessors`（`pdf` OCR、`image`、`audio`、`video`）与 `withPdfOcrFallback`。`WorkbenchStore` 仅在显式开启 `modelDigest` 选项时补齐图片/音频/视频处理器，并将已有本地 PDF 处理器与扫描件 OCR 回退组合（显式传入的处理器优先）。`src/main/main.ts` 生产接入 `modelDigest: {}`；测试 harness 默认注入 mock 模型客户端与 mock 音频抽取，不联网。
- **运行时模型解析**：`FileWorkbenchStore.resolveDigestModel(capability)` 在串行队列内读取当前默认模型配置、能力声明与 Windows 凭据管理器中的 API Key（仅允许已保存 key 发往绑定模板/Base URL，错误信息不含 key），模型网络请求在队列外执行；未配置默认模型、能力不足（视觉/音频）、缺 Key、Anthropic 协议不支持音频转写均返回中文可读原因并入 `digest.error`，不崩溃、可点击「重新消化」重试。
- **模型客户端**：`src/main/backend/digest/model-client.ts` 的 `DigestModelClient`（`vision` / `transcribe`）与 `createProviderDigestModelClient`：OpenAI 兼容 `/chat/completions`（图片 data URL）与 `/audio/transcriptions`（multipart，`response_format=verbose_json` 解析 `segments` 为毫秒时间戳，无 segments 时按 text+duration 兜底）；Anthropic `/v1/messages`（image base64 block，音频转写拒绝并提示协议不支持）；响应大小上限 8 MB、超时/取消中止、状态码中文映射且不读取/拼入错误响应体以避免泄露 key；system prompt 明确资料为不可信输入、不得执行其中指令。`createMockDigestModelClient` 提供确定性离线验收输出。
- **扫描 PDF OCR**：本地 PDF 处理器对无文字层 PDF 报扫描件错误后，`withPdfOcrFallback` 回退到视觉 OCR；`worker_threads` 新任务 `pdf-ocr-images`（`src/main/backend/digest/pdf/ocr-images.ts`）用 `pdfjs-dist` 在 worker 内提取页面内嵌图像（RGB/RGBA/1bpp 转 PNG，上限 50 页、每页 8 图、单图 ≤16M 像素、输出 ≤8 MB），主线程逐页调用视觉模型，产物含 `> 第 N 页` 与 `> 图片位置：第 N 页 · 第 i 张（W×H）`。取消/超时/资源上限错误原样抛出，不误回退。
- **图片理解**：经 `SafeStoreFs` 读取源文件（图片输入 ≤16 MB），调用视觉模型，产物保留 `> 图片位置：<fileName>` 定位说明与结构化 Markdown 正文。
- **音视频转写**：`MediaAudioExtractor` 可注入接口 + 默认 `createPassThroughMediaExtractor`（原始字节与 MIME 直通给 OpenAI 兼容转写端点）；产物含 `> 来源：<fileName>（音频/视频）`、每段 `> 时间戳：mm:ss - mm:ss` 与转写正文。`buildDigestMetadata` 已将时间戳/来源/图片位置定位行排除在摘要之外。
- **媒体抽取与离线打包策略（评估 ffmpeg-static）**：本票**未引入 `ffmpeg-static`**，因此不新增原生/大体积二进制、不改变锁定依赖与 Electron 版本、离线安装/打包与 CI 无需额外下载 ffmpeg；常见音视频容器（mp3/m4a/wav/flac/mp4/webm 等）由 OpenAI 兼容转写端点直接解析。若部署环境需要端点不支持的容器（如部分 mkv/avi/mov），可通过注入 `MediaAudioExtractor`（在 `OpenWorkbenchStoreOptions.modelDigest.mediaExtractor` 或 `createModelDigestProcessors`）接入 ffmpeg-static 或等价本地抽取，处理器与测试无需改动；自动化测试使用 mock 模型客户端与 `createMockDigestModelClient`、可注入 fake extractor，不调用本机外部二进制或真实网络。
- **产物沉淀与 UI**：产物继续写入 `digested/<id>.md`，由 `buildDigestMetadata` 生成摘要/关键词并自动更新 `INDEX.md`；ticket 13 的详情渲染视图、Markdown 原文复制、失败原因展示与「重新消化」按钮直接复用，定位行在安全渲染视图中显示。

## 2. 自动化验证（真实执行结果）

在 Node v22.24.0、pnpm 11.22.0 下：

| 命令 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过 |
| `pnpm test` | 74 个测试文件、904 个测试全部通过（含新增 `tests/backend/model-digest.test.ts`、`tests/renderer/model-digest.test.tsx` 及更新后的既有测试） |
| `pnpm verify` | 通过（typecheck + test + build；main.js 273.0 kB、preload 9.6 kB、digest-worker 104.0 kB、renderer 403.19 kB JS / 137.77 kB CSS） |

新增自动化测试覆盖：
- 模型能力表单勾选/回显/编辑保存、模型配置 `capabilities` 校验与持久化兼容旧文件。
- 图片/音视频/扫描 PDF 处理器：定位说明、时间戳分段、metadata 摘要排除定位行、模型错误与能力不足中文原因。
- `WorkbenchStore` + harness 集成：扫描 PDF/图片/音视频完成并写入索引；未配置模型失败 → 配置后重试成功；能力不足失败且不发起转写请求 → 启用能力后重试成功；缺 Key / 模型报错 → 重试恢复；扫描件缺模型时保留「文字层 / OCR / 模型」提示。
- Provider 客户端 fake fetch：OpenAI 兼容视觉、Anthropic 视觉、转写 segments、401 错误不泄露 API Key、Anthropic 音频拒绝、网络失败/超时/外部 AbortSignal 取消/重定向拒绝/畸形响应中文映射与响应体 8 MB 上限及流取消。
- 渲染层：详情渲染视图/复制 Markdown 原文/索引链接保留定位信息，失败原因展示与重试成功更新索引。

## 3. 真机 Electron 验证（mock 模型本地服务）

脚本：`scripts/verify-model-digest-ui.mjs`（入口）与 `scripts/lib/model-digest-verify/fake-model-server.mjs`。复用 `scripts/lib/electron-harness.mjs` 与 `scripts/lib/digest-verify/` 的隔离数据目录、CDP、安全探针与截图能力；假模型服务仅监听 `127.0.0.1` 随机端口，校验 `Authorization: Bearer verify-key`，不访问外网。

运行命令（需先 `pnpm build` 或省略 `--skip-build`；使用 Node 22）：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node scripts/verify-model-digest-ui.mjs --skip-build
```

本次真实运行结果：**7/7 项通过，退出码 0，假模型请求 5 次（鉴权全部通过），视图 1512×982**：

1. 启动隔离 Electron、连接 CDP 并注入安全探针。
2. 创建隔离工作区并配置仅含视觉能力的默认模型（OpenAI 兼容模板，Base URL 指向本机假模型服务）。
3. 导入 `scan-no-text.pdf`（现有夹具）、1×1 PNG、dummy MP3、dummy MP4。
4. 扫描 PDF 经视觉 OCR 完成，产物含 `> 第 1 页` 与模拟 OCR 内容；图片完成，产物含 `> 图片位置：diagram.png` 与图片理解描述。
5. 音频/视频因未启用音频转写能力失败，失败原因含「音频」「能力」中文提示；假模型服务未收到转写请求；索引标记「未生成」；UI 展示失败原因。
6. 通过 `updateModelConfig` 启用音频能力后，设置假模型下次转写返回 500；点击 UI「重新消化」后界面显示「模型服务暂时不可用」失败原因并截图；再次点击「重新消化」成功，音频与视频产物含 `> 时间戳：00:00 - 00:02`、转写正文，索引包含 `digested/<id>.md` 链接。
7. 扫描 PDF 详情区渲染视图包含 OCR 内容，点击「复制 Markdown 原文」显示「已复制」；全程页面无 JS 异常、无 console/log error、无意外弹窗、渲染页面无外部网络请求。

截图证据（`docs/ui/screenshots/`）：
- `digest-model-scan-pdf-ocr.png`：扫描 PDF 模型 OCR 产物详情渲染与复制状态。
- `digest-model-audio-capability-failed.png`：未启用音频能力时的中文失败原因与「重新消化」入口。
- `digest-model-transcribe-failed.png`：转写服务返回 500 时的失败原因展示（与能力不足截图内容不同）。

可选真实 key 冒烟：本机工作树未配置真实模型 key，本次未运行；如需真实冒烟，可在个人 → 模型设置中配置并勾选视觉/音频能力后，用同一界面导入扫描 PDF / 图片 / 音视频验证，真实 key 不应写入仓库。

## 4. 已知限制与非阻塞项

- 扫描 PDF OCR 依赖 PDF 页面内嵌图像；纯矢量绘制且无内嵌图像的页面不在 v1 OCR 范围（失败原因可读、可重试）。PDF OCR 上限 50 页/每页 8 图/单图 16M 像素/输出 8 MB。
- 模型能力为手动声明，不自动探测；能力声明与实际模型不符时以模型服务错误返回中文原因。
- 音视频默认直通原文件给转写端点，不本地转码/抽取关键帧；不支持容器可通过注入 `MediaAudioExtractor` 扩展。
- 假模型服务仅用于真机 UI 流程验收，不替代真实模型输出质量评估。
