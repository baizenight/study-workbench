# 14: 模型驱动的消化（扫描 PDF OCR、图片、音视频）

**What to build:** 扫描版 PDF 的 OCR、图片理解、音频与视频转写走用户配置的模型 API（模型需具备相应视觉/语音能力）：扫描 PDF 逐页 OCR、图片理解生成结构化 Markdown 消化产物、音视频转写为带时间戳的文本；为了把音视频交给模型，可在本地抽取音轨/关键帧（可用 `ffmpeg-static` 等本地工具）。未配置模型或模型能力不符时给出清晰原因、可重试，不崩溃。产物同样并入 13 的消化产物详情渲染、复制与索引条目更新，并保留定位信息（页码 / 时间戳）。配合自动化验收提供 mock 模型提供者。

**Blocked by:** 02：个人设置与模型配置（BYOK）；13：本地消化（TXT/MD、PDF 文字层、PPTX）

**Status:** ready-to-merge

- [x] 扫描 PDF 经视觉模型 OCR 得到带页码定位的消化产物
- [x] 图片可经模型理解生成消化产物
- [x] 音频与视频可转写得到带时间戳的消化产物
- [x] 模型未配置或能力不符时显示清晰原因，不崩溃，可重试
- [x] 产物并入详情区渲染、复制与索引条目
- [x] 自动化验收使用 mock 模型提供者；配置真实 key 时可做冒烟

## Comments

- 2026-12-23 PM 审核（基于 `ticket/14-model-powered-digest` @ `0c196c1`，基线 master `7f120f1`；Spec 轴与 Standards 轴只读子审查 + PM 复跑）：**需要返工（Spec 轴通过；Standards 轴阻塞）**。做得好的方面：范围控制干净，未夹带票外功能、未改票文件、无新增依赖或锁文件变更；模型能力声明（`ModelConfig.capabilities?: ('vision'|'audio')[]`）、表单勾选/回显/持久化与旧 `models.json` 兼容、模型客户端与离线 mock、扫描 PDF OCR worker、图片/音视频处理器、定位行摘要排除、详情渲染/复制/索引复用均有行为测试与真机假模型服务证据；真实 key 未运行已在验证文档如实标注；`pnpm verify` 复跑通过（首轮 `tests/renderer/library-page.test.tsx:350` 并行负载抖动单跑 28/28 通过，二轮全量通过，非本票回归）。
  - **Spec 轴：通过**。6 条验收项逐条核验均已实现：扫描 PDF 经视觉模型 OCR 带页码与图片位置定位（`model-processors.ts:297-354`、`ocr-images.ts:269-315`）；图片理解生成结构化 Markdown 与定位（`model-processors.ts:165-195`）；音视频转写带时间戳（`model-processors.ts:197-262`、`model-client.ts:264-295,383-408`）；未配置/能力不符/缺 Key/协议不支持等中文可读原因不崩溃可重试（`workbench-store.ts:1261-1314`、`model-client.ts:92-204`）；产物并入详情渲染、复制与索引（`model-digest.test.tsx:125-199`、`verify-model-digest-ui.mjs:348-398`）；mock 模型自动化 + 真机假模型截图证据齐全，真实 key 可选冒烟未跑已如实标注。
  - **Standards 轴阻塞项（返工范围，只修这些 P1）**：
    - **P1-1 用中文错误文案匹配驱动控制流**：`model-processors.ts:336-355` `withPdfOcrFallback` 依赖 `describeError(error).includes('扫描件') && includes('OCR')`；`:276-278` 把模型解析错误包成扫描件提示；`model-client.ts:190-198` 按 `message.startsWith('模型'|'API Key'|'提交给模型')` / `includes('内容过大')` 分类错误，与既有 `provider-adapter.ts` 的 `isTimeoutError`/`isNetworkError` 类型化判定不一致。要求引入类型化错误（如 worker/PDF 错误码 `PDF_NO_TEXT_LAYER`、模型客户端错误类别/类）驱动 OCR 回退与错误分类，消息文案仅用于展示；补非扫描件不回退、在途取消/超时测试。
    - **P1-2 OCR 无总预算且全量 base64 常驻内存/IPC**：`ocr-images.ts:30-33,185,296-311` 只有单页/单图上限（50 页/每页 8 图/16M 像素/8MB PNG），无总输出字节预算；所有 PNG base64 一次挂在 worker 返回的 `pages` 上（`worker/entry.ts:51-54`），主线程全量持有后再调模型；`model-processors.ts:305-323` 单次视觉请求最多可拼 8×8MB 图（约 85MB JSON），再在 `model-client.ts:367-372` `JSON.stringify`，worker 堆上限 256MB，50 页扫描件有 OOM 风险。另无总 Markdown 输出上限：`model-client.ts:69` 仅单响应 8MB，但 `library-store.ts:527,539` 读取产物上限 20MB、`library-manifest.ts:183-201` 无长度上限，可能“消化完成但打不开”。要求增加总 PNG/字节预算、单次请求图片数/字节上限与 16MB 对齐、按页提取/调用而不是全量累积、Markdown 总长度上限与可读失败原因。
    - **P1-3 HTTP/PDF 基底逻辑与既有实现重复并已漂移**：`model-client.ts:116-204` 重复 `provider-adapter.ts:185-333,365-435` 的重定向/超时/受限响应体/reader 释放/状态码逻辑，且已出现差异（读取异常未 cancel reader、未识别 `TimeoutError`/`error.cause`）；`ocr-images.ts:236-263` 的 PDF 头校验/规范化与 `pdf-digest.ts:21-53`、`worker/client.ts:58-65` `ownedBytes` 三处重复；`model-processors.ts:109-163` 重复 `local-processors.ts:27-79` 的源读取/错误规范化。要求抽取共享模型 HTTP 模块供 provider-adapter 与 model-client 共用，并统一 PDF 输入校验/规范化与源读取/错误规范化，不得继续保留两份漂移实现。
    - **P1-4 自写 PNG 编码器/PDF 图片提取缺少行为级验证，测试与证据有夸大**：`ocr-images.ts:91-187` 的 PNG 编码（CRC/IHDR/1bpp/2/3 号图像种类）与 PDF 图像提取只被 mock 字节覆盖；假模型服务 `fake-model-server.mjs:50-63` 只统计 `image_url` 不解码 PNG；缺 50 页/8 图/16M 像素/8MB 上限、非法 PDF、取消/超时、无 segments 时 text+duration 兜底、非扫描件不回退等测试。`model-digest.test.ts:611-636` 标题称取消读取但只断言报错，`:638-656` 只测预取消信号而非在途取消；验证文档 `verification.md:52` 称音视频都经 UI 重试（实际视频走 IPC `retryLibraryDigest`），`:56` 称截图展示复制状态（实际截图是“已重新开始消化” toast），`:31` 称已测流取消但未断言 `reader.cancel`。要求补行为测试（解码 base64 校验 PNG 签名/IHDR/CRC/zlib 像素、各图像种类、限制与非法 PDF、真实在途取消与 reader.cancel、无 segments 兜底、非扫描不回退），假模型服务解码校验 PNG，并修正验证文档措辞。
    - **P1-5 分支落后 master（03a 已合并）存在必然冲突**：分支基线 `7f120f1` 未含 03a，已与 master 在 `workbench-store.ts:569-603,1836-1841`（03a 的 `beforeWorkspaceDelete` 同位置构造/选项）、`main.ts:85-89`、`tests/helpers/workbench-harness.ts:1-9,34-46,85-101`（03a 的 ChatService 生命周期）、`src/shared/contract.ts:1`、`README.md:3,15,50`（仍有 03a 前的对话占位描述，约 159 行重叠）冲突。要求先合并最新 master 并保留双方功能与文档，再完成返工；返工后 `pnpm verify` 全绿，并重跑真机 Electron 验证脚本 `node scripts/verify-model-digest-ui.mjs --skip-build`。
  - **非阻塞 backlog（P2，不混入返工）**：
    - Spec P2：混合型 PDF（有封面文字层 + 扫描页）不会触发扫描页 OCR；`ocr-images.ts:207-232` 只查 `page.objs` 未覆盖跨页复用 `commonObjs`，且缺多页扫描件夹具测试；资料库允许的 `.bmp`/`.svg` 与部分音视频容器未前置转换或说明；证据文档（截图/重试路径/测试覆盖）表述需按实际修正；`model-digest.test.ts:154` mock 自行回显定位行导致单测断言偏自证（集成/渲染测试已兜底）；50 页串行 OCR 易超 120s 默认任务超时、音视频 50MB 直通与重复拷贝的内存风险。
    - Standards P2：音视频无输入大小上限且模型解析前就整文件读取/拷贝；扫描 PDF 读取解析两遍；未处理 `paintImageMaskXObject`/`paintImageXObjectRepeat`；未检测模型 `finish_reason`/`stop_reason` 截断；能力规范化/标签/提示词注入防护有重复；`model-digest.test.ts` 717 行混合职责、`verify-model-digest-ui.mjs` 425 行选择器与未使用 `disableModelDigest`、mock client 与生产客户端同文件；`workbench-store.ts` 1844 行持续增长；`worker/entry.ts:29-30` 死分支。
  - 返工完成后 commit 带 `(ticket 14)`，不改票文件，不合并 master，先在工作树内 `git merge master` 解决冲突并读取最新票与审核标准，交付报告提供两轴 self-review 与证据。
- 2026-12-23 PM 复审（返工后 `ticket/14-model-powered-digest` @ `bd2ca07`，含 master 合并 `9657694`；Spec + Standards 两轴只读子审查 + PM 复跑）：**通过（ready-to-merge）**。上一轮 5 项 P1 全部闭环：
  - P1-1 类型化错误：`PdfDigestError.code='PDF_NO_TEXT_LAYER'` 经 worker 协议 `errorCode/errorName` 透传并重建，`withPdfOcrFallback` 仅按 code 回退；`DigestModelError.code` + `ModelHttpError.kind` 分类，控制流不再匹配中文文案。行为测试覆盖非扫描/加密/取消/超时/普通错误不回退。
  - P1-2 预算与流式：OCR worker 逐页发送并等待主线程 `onPage` 后 ack 才继续；总 PNG 32 MB、单图 8 MB、16M 像素、≤4 图/≤16 MB 单请求、产物 Markdown 上限 1,000,000 字符并给出可读资源错误。
  - P1-3 共享去重：新增 `model-http.ts` 供 `provider-adapter` 与 `model-client` 共用（重定向/超时/取消/受限响应体/reader cancel/releaseLock）；PDF 输入校验集中在 `pdf/input.ts`/`bytes.ts`，源读取与错误归一在 `processor-utils.ts`，旧重复实现已删除。
  - P1-4 行为级验证与诚实证据：独立解码验证 PNG 签名/IHDR/CRC/zlib 像素与 RGB/RGBA/1bpp，真实夹具 16×16 PNG 提取、上限、在途取消/超时、reader cancel、`text+duration` 兜底、假模型服务 PNG 校验与非法 400 均有测试；验证文档与测试标题已修正（音视频均经 UI 重试、复制“已复制”状态截图、真实 key 未跑如实标注）。
  - P1-5 已合并 master 并保留 03a `beforeWorkspaceDelete`/ChatService 生命周期与 23 退出协调；README 更新 03a/23 已合入与 14 实现说明；未改票文件、未新增依赖/锁文件。
  - 验证：PM 在 14 工作树复跑 `pnpm verify` 全绿（91 文件 / 1080 用例 + build）；复跑真机 `node scripts/verify-model-digest-ui.mjs --skip-build` 7/7 通过（假模型请求 5 次、3 张截图更新，工作树保持干净）；复审子代理定向测试 118+17 用例通过。
  - 非阻塞 backlog（不阻塞本票）：`pdf-digest.ts:36` 非法页数默认 code 语义可显式 `PDF_INVALID`；音视频仍无输入大小上限/有额外字节拷贝，`loader.ts` 的 `maxImageSize` 与 OCR 16M 像素预算可对齐；`processor-utils` 边界降级 `DigestModelError`、`isNetworkError` 将任意 Error cause 归网络错误可细化；`workbench-store.ts` 1833 行与 700+ 行测试/脚本后续拆分；`disableModelDigest` 无调用、`worker/entry.ts` 分支死代码、`model-digest.test.ts:154` mock 自回显；混合型 PDF、`commonObjs`/image mask 操作符、50 页 OCR 默认 120s 超时；README 遗留“待合并 master”措辞与验证文档措辞微调。
