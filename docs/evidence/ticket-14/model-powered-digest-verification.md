# Ticket 14：模型驱动消化（扫描 PDF OCR / 图片理解 / 音视频转写）验证记录

本文档记录 ticket 14 的实现范围、离线/测试策略、自动化验证与真机 Electron 验证结果。**未实际运行的验证不会标记为通过。** 本次未使用任何真实模型 API Key，真机验证通过本机 `127.0.0.1` 临时假模型服务完成；真实 key 可选冒烟未运行（工作树不保存真实 key）。

## 1. 能力与接入点

- **模型能力声明**：`ModelConfig.capabilities?: ('vision' | 'audio')[]`（`src/shared/domain.ts`、`src/shared/contract.ts`、`src/main/backend/workbench-store.ts` 持久化到 `models.json`；旧 `models.json` 缺失字段回退为 `[]`）。个人 → 模型设置表单可勾选「视觉理解（图片识别 / 扫描件 OCR）」「音频转写（音频 / 视频）」，列表展示「消化能力」；未勾选时模型消化会失败并给出清晰中文原因。
- **处理器组合与类型化错误**：`src/main/backend/digest/model-processors.ts` 提供 `createModelDigestProcessors`（`pdf` OCR、`image`、`audio`、`video`）与 `withPdfOcrFallback`。`WorkbenchStore` 仅在显式开启 `modelDigest` 选项时补齐图片/音频/视频处理器，并将已有本地 PDF 处理器与扫描件 OCR 回退组合（显式传入的处理器优先）；`src/main/main.ts` 生产接入 `modelDigest: {}`；测试 harness 默认注入 mock 模型客户端与 mock 音频抽取，不联网。`PdfDigestError` 携带 `code`（`PDF_INVALID` / `PDF_ENCRYPTED` / `PDF_NO_TEXT_LAYER` / `PDF_PARSE_FAILED`），worker 协议透传 `errorCode`；`withPdfOcrFallback` 仅在 `PDF_NO_TEXT_LAYER` 时回退 OCR，非扫描/加密/取消/超时即使文案含「扫描件」「OCR」也不回退。
- **运行时模型解析**：`FileWorkbenchStore.resolveDigestModel(capability)` 在串行队列内读取当前默认模型配置、能力声明与 Windows 凭据管理器中的 API Key（仅允许已保存 key 发往绑定模板/Base URL，错误信息不含 key），模型网络请求在队列外执行；未配置默认模型、能力不足（视觉/音频）、缺 Key、Anthropic 协议不支持音频转写均返回中文可读原因并入 `digest.error`，不崩溃、可点击「重新消化」重试。
- **共享模型 HTTP / PDF 输入 / 源读取**：`src/main/backend/model-http.ts` 供 `provider-adapter.ts` 与 `digest/model-client.ts` 共用（配置校验、HTTP 状态分类、禁止自动重定向、超时/外部取消、受限响应体读取、读取超限/失败时 `reader.cancel()` 与 `releaseLock()`、类型化 `ModelHttpError.kind`）。`digest/model-client.ts` 同时使用类型化 `DigestModelError.code`，不再按中文错误文案前缀分类。PDF 头/大小校验与自有字节规范化统一在 `digest/pdf/input.ts` 与 `digest/bytes.ts`（worker 字节转移复用）；源读取与错误归一统一在 `digest/processor-utils.ts`（保留控制错误与 `PdfDigestError` 类型）。
- **模型客户端与 mock**：`DigestModelClient`（`vision` / `transcribe`）与 `createProviderDigestModelClient`：OpenAI 兼容 `/chat/completions`（图片 data URL）与 `/audio/transcriptions`（multipart，`response_format=verbose_json` 解析 `segments` 为毫秒时间戳，无 segments 时按 text+duration 兜底）；Anthropic `/v1/messages`（image base64 block，音频转写拒绝并提示协议不支持）；响应大小上限 8 MB、超时/取消中止、错误响应体不读取不拼入以避免泄露 key；单次视觉请求最多 4 张图片、图片总大小 ≤16 MB，超限给出中文原因；system prompt 明确资料为不可信输入、不得执行其中指令。`createMockDigestModelClient` 提供确定性离线输出。
- **扫描 PDF OCR 与预算**：本地 PDF 处理器对无文字层 PDF 抛 `PDF_NO_TEXT_LAYER` 后，`withPdfOcrFallback` 回退到视觉 OCR；`worker_threads` 任务 `pdf-ocr-images`（`src/main/backend/digest/pdf/ocr-images.ts`）用 `pdfjs-dist` 在 worker 内按页提取页面内嵌图像（RGB/RGBA/1bpp 转 PNG，手写 PNG 编码），每页发送给主线程并在主线程处理完成后 ack 才继续下一页，避免全量 base64 累积；上限：最多 50 页、每页 8 图、单图 ≤16M 像素、单图 PNG ≤8 MB、整份 PDF 总 PNG ≤32 MB。主线程逐页把多图按 ≤4 张且 ≤16 MB 拆批调用视觉模型，产物含 `> 第 N 页` 与 `> 图片位置：第 N 页 · 第 i 张（W×H）`。模型消化产物 Markdown 总长度上限 `1,000,000` 字符，超限返回可读失败原因（`DigestResourceLimitError`）。
- **图片理解**：经 `SafeStoreFs` 读取源文件（图片输入 ≤16 MB），调用视觉模型，产物保留 `> 图片位置：<fileName>` 定位说明与结构化 Markdown 正文。
- **音视频转写**：`MediaAudioExtractor` 可注入接口 + 默认 `createPassThroughMediaExtractor`（原始字节与 MIME 直通给 OpenAI 兼容转写端点）；产物含 `> 来源：<fileName>（音频/视频）`、每段 `> 时间戳：mm:ss - mm:ss` 与转写正文。`buildDigestMetadata` 已将时间戳/来源/图片位置定位行排除在摘要之外。
- **媒体抽取与离线打包策略（评估 ffmpeg-static）**：本票**未引入 `ffmpeg-static`**，因此不新增原生/大体积二进制、不改变锁定依赖与 Electron 版本、离线安装/打包与 CI 无需额外下载 ffmpeg；常见音视频容器（mp3/m4a/wav/flac/mp4/webm 等）由 OpenAI 兼容转写端点直接解析。若部署环境需要端点不支持的容器（如部分 mkv/avi/mov），可通过注入 `MediaAudioExtractor`（在 `OpenWorkbenchStoreOptions.modelDigest.mediaExtractor` 或 `createModelDigestProcessors`）接入 ffmpeg-static 或等价本地抽取，处理器与测试无需改动；自动化测试使用 mock 模型客户端与可注入 fake extractor，不调用本机外部二进制或真实网络。
- **产物沉淀与 UI**：产物继续写入 `digested/<id>.md`，由 `buildDigestMetadata` 生成摘要/关键词并自动更新 `INDEX.md`；ticket 13 的详情渲染视图、Markdown 原文复制、失败原因展示与「重新消化」按钮直接复用，定位行在安全渲染视图中显示。

## 2. 自动化验证（真实执行结果）

在 Node v22.24.0、pnpm 11.22.0 下：

| 命令 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过 |
| `pnpm test` | 91 个测试文件、1080 个测试全部通过（含新增 `tests/backend/model-digest.test.ts`、`tests/backend/model-digest-rework.test.ts`、`tests/backend/fake-model-server.test.ts`、`tests/renderer/model-digest.test.tsx` 及更新后的既有测试） |
| `pnpm verify` | 通过（typecheck + test + build；main.js 325.8 kB、preload 11.1 kB、digest-worker 105.7 kB、renderer 413.88 kB JS / 144.37 kB CSS） |

自动化测试覆盖（行为级证据）：
- **类型化错误与回退**：扫描 PDF 经真实 worker 保留 `PdfDigestError` + `PDF_NO_TEXT_LAYER`；加密/取消/超时/普通错误文案含「扫描件」「OCR」也不触发 OCR 回退；真实 OCR worker 在途取消（`DigestCancelledError`）与超时（`DigestTimeoutError`）测试；多图页面按 ≤4 张拆分视觉请求并保留页码/图片定位。
- **PNG 编码与 PDF 图像提取行为**：解码 `encodePdfImageObject` 生成的 base64 PNG，校验签名、IHDR（宽高/位深/颜色类型 2/6）、每块 CRC、zlib 解压像素内容（RGB/RGBA/1bpp 三类）；从真实扫描夹具流式提取并解码 16×16 RGB PNG；覆盖页数/每页图片数/像素/单图字节/总 PNG 字节上限及非法 PDF。
- **模型请求与产物预算**：视觉客户端拒绝超过 4 张或总大小超过 16 MB 的请求；模型产物超过 1,000,000 字符时失败原因可读；共享 HTTP 模块测试 reader 超限/读取失败时的 `cancel`/`releaseLock`、非 2xx 不读取正文、超时与外部取消类型化错误；模型客户端读取失败时取消 reader 并输出安全中文错误；无 segments 时按 `text + duration` 兜底生成分段。
- **配置与集成**：模型能力表单勾选/回显/编辑保存、`capabilities` 校验与持久化兼容旧文件；`WorkbenchStore` + harness 集成扫描 PDF/图片/音视频完成并写入索引；未配置模型、能力不足（不发起转写请求）、缺 Key、模型报错均给出中文原因并可重试恢复；扫描件缺模型保留「文字层 / OCR / 模型」提示。
- **假模型服务**：独立测试启动真实假服务，验证其解码并校验上传 PNG（非法 PNG 返回 400）及模拟音频 500 后恢复行为。
- **渲染层**：详情渲染视图/复制 Markdown 原文/索引链接保留定位信息，失败原因展示与重试成功更新索引。

## 3. 真机 Electron 验证（mock 模型本地服务）

脚本：`scripts/verify-model-digest-ui.mjs`（入口）与 `scripts/lib/model-digest-verify/fake-model-server.mjs`。复用 `scripts/lib/electron-harness.mjs` 与 `scripts/lib/digest-verify/` 的隔离数据目录、CDP、安全探针与截图能力；假模型服务仅监听 `127.0.0.1` 随机端口，校验 `Authorization: Bearer verify-key`，不访问外网，并对上传的 PNG data URL 解码校验签名、IHDR、chunk CRC 与 zlib 像素长度（非法 PNG 返回 400）。

运行命令（需先 `pnpm build` 或省略 `--skip-build`；使用 Node 22）：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node scripts/verify-model-digest-ui.mjs --skip-build
```

本次真实运行结果：**7/7 项通过，退出码 0，假模型请求 5 次（鉴权全部通过，其中视觉 2 次完成 PNG 校验、音频 3 次含 1 次模拟 500 失败与 2 次界面重试），视图 1512×982**：

1. 启动隔离 Electron、连接 CDP 并注入安全探针。
2. 创建隔离工作区并配置仅含视觉能力的默认模型（OpenAI 兼容模板，Base URL 指向本机假模型服务）。
3. 导入 `scan-no-text.pdf`（现有夹具）、合法 1×1 PNG、dummy MP3、dummy MP4。
4. 扫描 PDF 经视觉 OCR 完成，产物含 `> 第 1 页` 与模拟 OCR 内容；图片完成，产物含 `> 图片位置：diagram.png` 与图片理解描述；假模型服务累计校验到 ≥2 张合法 PNG。
5. 音频/视频因未启用音频转写能力失败，失败原因含「音频」「能力」中文提示；假模型服务未收到转写请求；索引标记「未生成」；UI 展示失败原因并截图。
6. 通过 `updateModelConfig` 启用音频能力后，设置假模型下次转写返回 500；在音频详情点击 UI「重新消化」后界面显示「模型服务暂时不可用」失败原因并截图（与能力不足截图内容不同）；再次点击 UI「重新消化」音频成功；随后选择视频详情并点击 UI「重新消化」使其成功；音频与视频产物均含 `> 时间戳：00:00 - 00:02`、转写正文，索引包含 `digested/<id>.md` 链接。
7. 扫描 PDF 详情区渲染视图包含 OCR 内容，点击「复制 Markdown 原文」后显示「已复制」并在该状态下截图；全程页面无 JS 异常、无 console/log error、无意外弹窗、渲染页面无外部网络请求。

截图证据（`docs/ui/screenshots/`）：
- `digest-model-scan-pdf-ocr.png`：扫描 PDF 模型 OCR 产物详情渲染视图与「已复制」状态。
- `digest-model-audio-capability-failed.png`：未启用音频能力时的中文失败原因与「重新消化」入口。
- `digest-model-transcribe-failed.png`：音频转写服务返回 500 时的失败原因展示（与能力不足截图文件哈希不同）。

可选真实 key 冒烟：本机工作树未配置真实模型 key，本次未运行；如需真实冒烟，可在个人 → 模型设置中配置并勾选视觉/音频能力后，用同一界面导入扫描 PDF / 图片 / 音视频验证，真实 key 不应写入仓库。

## 4. 已知限制与非阻塞项

- 扫描 PDF OCR 依赖 PDF 页面内嵌图像；纯矢量绘制且无内嵌图像的页面不在 v1 OCR 范围（失败原因可读、可重试）。PDF OCR 上限 50 页/每页 8 图/单图 16M 像素与 8 MB PNG/整份总 PNG 32 MB；单次视觉请求 ≤4 图且 ≤16 MB；模型产物 Markdown ≤1,000,000 字符。
- 模型能力为手动声明，不自动探测；能力声明与实际模型不符时以模型服务错误返回中文原因。
- 音视频默认直通原文件给转写端点，不本地转码/抽取关键帧；不支持容器可通过注入 `MediaAudioExtractor` 扩展。
- 假模型服务仅用于真机 UI 流程验收，不替代真实模型输出质量评估。
