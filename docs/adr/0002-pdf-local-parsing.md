# 本地 PDF 解析改用 pdfjs-dist（legacy 构建）

把自研的 2600+ 行 PDF 解析器替换为固定版本的 `pdfjs-dist@6.5.438` legacy 构建（`pdfjs-dist/legacy/build/pdf.mjs`），在 Node 22 的消化 worker 内直接运行；对外仍保留 `digestPdf(bytes, { title, signal }): Promise<string>` 门面与现有 Markdown 结构（`# 标题`、`> 第 N 页`、按字号分级的标题、段落、GFM 表格、`$$` 公式、`> 图片位置`）。PDF 语法解析、xref/对象流、字体/CMap、加密检测交给 pdfjs-dist，标题/表格/公式/图片定位等产品规则留在本地模块中。

## Considered Options

- **pdfjs-dist legacy 构建（选中）**：Apache-2.0、久经使用，覆盖 xref 表/流、对象流、CID/Type0/ToUnicode/WinAnsi 字体、标准字体与 CMap、损坏文件容错和加密识别（`PasswordException`）；Node 22 下无需自建 worker 即可运行，固定精确版本避免上游 API 漂移。代价是依赖体积较大，且 pdfjs 的文本抽取有自己的裁剪/合行规则（例如页面 MediaBox 外的字形会被裁剪、字距过大时可能插入空格），需要在外层启发式里做适配并如实记录限制。
- **pdfjs-dist 显式 worker / 独立线程**：可用 `PDFWorker` 把解析再放进一层线程，但对本项目收益有限：应用已经把整个 PDF 解析放在 `worker_threads` 的 `digest-worker.mjs` 中，由主进程控制超时、取消、终止与资源上限；再开线程会增加 Electron/ESM 打包、worker 路径与生命周期复杂度。Node 下 pdfjs 的 legacy 构建本身走 fake worker（同线程消息循环），因此直接用这个隔离边界即可。
- **继续维护自研解析器**：零第三方依赖、规则完全可控，但需要长期维护 PDF 词法、对象流、压缩/预测器、字体 CMap、加密判断与各种畸形恢复，旧测试甚至需要手工构造非规范对象流才能验证；缺陷面与维护成本远高于封装 pdfjs 加启发式层。

## 决策与架构

`package.json` 精确锁定 `"pdfjs-dist": "6.5.438"`（不带 `^`/`~`）；升级必须重新跑 fixtures、合成用例与安全用例。门面 `src/main/backend/digest/pdf-digest.ts` 只做校验、预算、编排与错误归一，按职责拆分：

| 自研解析器职责 | 新模块 / 机制 |
| --- | --- |
| PDF 结构、xref、对象流、加密检测、字体/CMap 解码 | `pdfjs-dist/legacy/build/pdf.mjs`（`pdf/loader.ts` 配置），`pdf/errors.ts` 映射 `PasswordException`/`InvalidPDFException` 等 |
| 内容流词法与文字定位 | pdfjs `page.getTextContent()`，`pdf/text-extract.ts` 将文本项按坐标重排为行/单元格 |
| 标题层级、段落、表格、公式、页码输出 | `pdf/render.ts` 复用共享 `digest/table.ts` 的 `renderMarkdownTable` |
| 图片操作符与 CTM 定位 | `pdf/image-extract.ts` 遍历 `page.getOperatorList()`，跟踪 `save/restore/transform`，处理 `paintImageXObject`/`paintImageXObjectRepeat`/`paintInlineImageXObject`/`paintImageMaskXObject` |
| 取消、超时与资源上限 | `pdf/limits.ts` 的 `PdfBudget` 与 `PDF_LIMITS`；门面在页间/循环/异步调用处检查 `AbortSignal` 与真实时钟 |
| 流解压炸弹与超大流预检 | `pdf/stream-guard.ts` 线性扫描流字典，限制声明长度、流数量与非图片 FlateDecode 解压总量 |
| 测试 | `tests/backend/pdf-digest.test.ts`、`pdf-digest-features.test.ts`、`pdf-digest-safety.test.ts` |

### 安全与资源边界

- **worker_threads 隔离**：主进程经 `runDigestWorker` 把 PDF 字节转移给独立 `worker_threads`，解析期间主进程事件循环不被阻塞，取消/超时/dispose 可直接终止 worker；worker 不接收文件路径，PDF 字节由主进程安全读取后传入。Node 下 pdfjs legacy 构建使用 fake worker 同线程执行，不再嵌套线程。
- **无网络 / 无 eval**：`getDocument` 只传内存 `data`，设置 `useWorkerFetch: false`、`isEvalSupported: false`（pdfjs v6 已移除 eval 选项与相关路径，保留该字段作防御性声明）、`useSystemFonts: false`、`useWasm: false`、`disableFontFace: true`，不传 `url`/`range`。
- **无用户文件系统访问**：门面与解析模块不导入 `fs`；pdfjs 在 Node 下读取标准字体/CMap 时只使用由 `require.resolve('pdfjs-dist/package.json')` 解析出的随包固定目录 `cmaps/`、`standard_fonts/`，不接受调用方路径。若包资源不可解析则省略这两个 URL，内嵌字体的 PDF 仍可解析。
- **缓冲区所有权**：精确覆盖自身 `ArrayBuffer` 的 `Uint8Array` 直接交给 pdfjs（pdfjs v6 会转移并 detach `data.buffer`，worker 场景正好转移所有权，避免多余拷贝）；`Buffer`、子视图或共享缓冲才复制一次，避免 pdfjs 拒绝 `Buffer` 或 detach 共享内存池。`loadingTask.destroy()` 在 `finally` 中调用，`page.cleanup()` 在每页 `finally` 中调用（pdfjs v6 的文档代理没有 `destroy()` 方法）。
- **上限**：输入 256 MB、2000 页、单页 10000 个文字项/50 万字符、累计 400 万字符、输出 Markdown 200 万字符、单页 100 万操作符/10000 张图片、流声明长度 64 MB、单流解压 32 MB/总解压 64 MB、流对象 20000 个、约 90 秒本地时间预算（外加 worker 超时与取消信号）。越界或深层嵌套（栈溢出）统一抛 `DigestResourceLimitError`；深层 PDF 栈溢出由错误映射识别为资源上限而不是进程崩溃。

### 已知限制

- 扫描件不做 OCR：没有任何可见文字层时抛出 `PDF 缺少可提取的文字层（扫描件暂不支持 OCR）`；加密 PDF 不询问密码，直接抛出 `PDF 已加密，无法提取文字层`。
- 复杂多栏排版仅按 y 聚类 + x 分列排序，阅读顺序可能不符合人类预期；旋转文本可能被 pdfjs 裁剪或错位（当前不支持）。
- pdfjs 会裁剪页面 MediaBox 之外的字形；字距/字符间距过大的文本可能被 pdfjs 拆成带空格的片段；表格启发式只识别连续、列数一致的文本行，不处理合并单元格/跨页表。
- 公式识别仍是短行数学符号启发式，只输出原始 `$...$` 内容，不做 LaTeX 转换；图片只输出位置与像素尺寸，不提取图片内容或替代文本。
- 少数 CID/编码映射边界依赖 pdfjs 实现；流预检只覆盖非图片 FlateDecode 流（其它过滤器链/图片流交由 pdfjs 与 `maxImageSize`/worker 资源上限兜底）。

## 真实语料验证

- 仓库夹具：`tests/fixtures/digest/sample-text.pdf`（3 页）输出 `> 第 1/2/3 页`、标题层级、第 2 页 4 列 GFM 表格、第 3 页 `$$\nE = mc^2\n$$` 与 `> 图片位置：第 3 页 · 第 1 张（2×2）`；`scan-no-text.pdf` 被拒绝为扫描件缺少文字层错误。
- 合成 PDF 测试：标题层级/段落/表格/公式/图片顺序、Type0+ToUnicode 中文（`bfchar`/`bfrange`）、WinAnsi 回退与 ToUnicode 覆盖、内容流数组/转义/TJ/TL/TD/T*、inline image、公式误判防护、加密/非法/仅图片/畸形/循环页树、压缩炸弹/超大流声明/深层数组与对象/超页数/超文字量/超文字项/输出上限、真实 `AbortController` 取消与超时。
- PyMuPDF 1.28.2 临时生成中文语料（未提交仓库）：使用内置 `china-s` 字体时，标题、中文段落、公式、图片定位和表格结构均正确，但表格表头“符号”“单位”两格被 pdfjs 解码为 `··`（该生成字体的编码/ToUnicode 边界）；改用嵌入系统 SimHei TrueType 字体重新生成后，中文标题、段落、三列表头/数据行、公式 `E = mc^2` 与 4×4 图片位置全部正确提取。
