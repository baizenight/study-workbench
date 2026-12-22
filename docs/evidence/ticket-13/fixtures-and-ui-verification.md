# Ticket 13 夹具与真机 UI 验证脚本说明

本文档记录本地消化测试夹具（`tests/fixtures/digest/`）的生成方式、结构自检结果，以及真机 Electron 验证脚本（`scripts/verify-digest-ui.mjs`）的用法与当前状态。**未运行的验证不会在本文档中标记为通过。**

## 1. 夹具生成器

- 脚本：`scripts/generate-digest-fixtures.mjs`（Node 22+，零依赖 ESM）
- 输出目录：`tests/fixtures/digest/`
- 命令：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node scripts/generate-digest-fixtures.mjs            # 生成并自检
node scripts/generate-digest-fixtures.mjs --check    # 只校验现有夹具与确定性输出一致且结构合法
```

确定性措施：

- ZIP/PPTX：条目顺序固定，DOS 时间固定为 `1980-01-01 00:00:00`，统一 `deflateRawSync(level: 9)`，不写入任何临时路径或当前时间。
- PDF：对象编号与顺序固定，内容流与图片使用 `deflateSync(level: 9)`，xref 偏移由实际字节长度计算。
- 文本：固定 LF 换行、UTF-8 无 BOM。
- 已实际验证：连续运行两次生成器，全部夹具 SHA-256 完全一致；`--check` 校验通过。

## 2. 夹具清单（已生成，最终字节）

| 文件 | 大小 | SHA-256 | 内容要点 |
| --- | ---: | --- | --- |
| `sample-notes.txt` | 1010 B | `5fa9ba691999614a3cc4313b2de458f9f4864bd92ceafd5ca2553222cd15dadb` | UTF-8 文本：下划线标题（`第1章`/`第1节`…）、4×4 制表符表格、独立纯数学公式行 `E = mc^2`、嵌套列表、显式 `[第 1 页]` 定位标记 |
| `sample-notes.md` | 1143 B | `8136e9fda1f3e17c45d74abf446fea2ba3667231f6f03fd2566285d76621fdaf` | Markdown：h1–h3 多级标题、3 列表格、`$...$` 行内公式与 `$$...$$` 块级公式、`![示意图：学习笔记插图](images/diagram.png)` 图片位置 |
| `sample-text.pdf` | 2096 B | `8e7872b55e8ac9615df152bf98fe579779c061256d85db6abb09be4aeb731412` | PDF 1.4，3 页，FlateDecode 内容流：第 1 页 Helvetica-Bold 20 标题 + Helvetica 12 段落；第 2 页 Helvetica 11 四列对齐表格（5 行 × 4 列，单行 BT 内用 `Tm` 定位，单元格如 `Concept`/`Formula`/`Unit`/`Page`、`Kinetic Energy`、`Mass-Energy`、`E = mc^2`）；第 3 页独立公式行 `E = mc^2`（Helvetica 12）与 2×2 RGB Image XObject（`q 160 0 0 100 72 560 cm /Im1 Do Q`） |
| `sample-slides.pptx` | 8221 B | `630b7dec82d6a64e90b0b561040fb1ca0c6ea109602eeecaa6172a9b5eb784d0` | 合法 ZIP/PPTX，16 个条目：第 1 页标题占位符 + 三级别项目符号（`lvl="0"/"1"/"2"`）；第 2 页标题 + 4×3 表格；第 3 页标题 + `m:oMathPara`/`m:t` OMML 公式（`E = mc2`）+ `p:pic` 经 slide3 rels `rId2 → ../media/image1.png` 指向 1×1 RGB PNG；含 `[Content_Types].xml`、`_rels/.rels`、`ppt/presentation.xml` 与 rels、slide1..3 及各自 rels、slideLayout1、slideMaster1、theme1 及关系 |
| `scan-no-text.pdf` | 875 B | `558f5fdf802a3976cdb94cea81195828f2009e9a41626c925ddbb477187b2a26` | PDF 1.4，1 页，仅 16×16 RGB 图片 XObject（`q 595 0 0 842 0 0 cm /Im1 Do Q`），内容流无 `BT/Tj/TJ/Tf/Td/Tm` 等文字绘制操作符；保留未使用的 Helvetica 字体资源以贴近扫描件解析路径；用于失败状态与可读原因验证 |
| `sample-malicious.md` | 786 B | `dc8ac2ea814fa812235aa6619a36f06291c2fb36d6d639e1f747f8415ebd42d1` | 安全验证用 Markdown：`<script>`、带 `onerror` 的远程 `<img>`、`<svg onload>`、远程 `<iframe>`、`javascript:` 链接、`$E = mc^2$` 与正常表格/段落；所有载荷触发时写入 `window.__digestXss` 数组，供脚本检测 |

## 3. 已执行的结构自检

以下检查均为实际运行结果：

1. **生成器内置自检**（`node scripts/generate-digest-fixtures.mjs` 与 `--check`，均退出码 0）：
   - PDF：校验 `%PDF-1.4` 头与二进制注释、`startxref`、xref 表条目格式（每项 20 字节）、trailer `/Size` 与 `/Root`、每个 in-use 偏移确实指向 `N 0 obj`、`/Length` 与 stream 字节长度一致、FlateDecode 可解压、页树 `/Count` 与 `/Type /Page` 数量一致。
     - `sample-text.pdf`：3 页、3 个 FlateDecode 内容流；第 1 页含 `/F2 20 Tf` 与标题文本、`/F1 12 Tf` 段落；第 2 页为 `/F1 11 Tf`，解析到 4 个不同 x 坐标（每列 5 个单元格）与 5 个 y 行；第 3 页含 `(E = mc^2) Tj`、`cm`、`/Im1 Do`，页面资源 `/XObject << /Im1 11 0 R >>`，图片 XObject 为 2×2 DeviceRGB 8-bit、解压后 12 字节。
     - `scan-no-text.pdf`：1 页、1 个 FlateDecode 内容流、含 `/Im1 Do` 且内容流无 `BT/Tj/TJ/Tf/Td/Tm` 文字操作符、图片解压后 16×16×3 字节。
   - PPTX：校验 ZIP 本地头/中央目录/EOCD、条目 CRC32 与解压长度、全部 XML/rels 标签配对；解析 `presentation.xml` 的 `p:sldId` 顺序并通过 `presentation.xml.rels` 解析为 `ppt/slides/slide1..3.xml`；检查 slide rels → slideLayout → slideMaster → theme 关系目标存在；检查第 1 页标题占位符与 `lvl=0/1/2`、第 2 页 4 行×12 单元格表格、第 3 页 `m:oMathPara` + `m:t` 文本（拼接含 `E`/`m`/`c`/`2`）与 `p:pic` → `rId2` → `ppt/media/image1.png`（1×1 PNG，IHDR 合法）。
   - 文本夹具：检查必需标记（标题/表格/公式/图片/列表/恶意载荷/正常内容）存在且无 CR。
2. **外部工具交叉验证**（针对已生成文件实际运行）：
   - PowerShell/.NET `System.IO.Compression.ZipFile::OpenRead` 成功打开 `sample-slides.pptx`，列出 16 个条目。
   - Python 3.14 `zipfile.testzip()` 返回 `None`；`xml.etree.ElementTree` 成功解析全部 15 个 XML/rels；`ppt/media/image1.png` 以合法 PNG 魔数开头。
   - Python `pypdf` 与 `PyMuPDF (fitz)` 均成功打开两份 PDF：
     - `sample-text.pdf`：3 页；第 1 页提取到标题与段落；第 2 页提取到全部表格单元格文本；第 3 页提取到 `E = mc^2`，且图片数量为 1（第 1/2 页为 0）。
     - `scan-no-text.pdf`：1 页，文本为空，图片数量为 1。

## 4. 真机 Electron 验证脚本

- 脚本：`scripts/verify-digest-ui.mjs`（Node 22+，复用 `scripts/lib/electron-harness.mjs`，不新增依赖，不修改 `scripts/smoke.mjs`）
- 前置条件：
  1. `tests/fixtures/digest/` 夹具已生成（缺失时会报错并提示运行生成器）。
  2. ticket 13 的本地消化器（TXT/MD/PDF/PPTX）与资料详情渲染已接入主进程/渲染层。
- 用法：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node scripts/verify-digest-ui.mjs                    # 先完整构建，再启动真机 Electron 验证
node scripts/verify-digest-ui.mjs --skip-build       # 使用已有 dist-electron/ 与 dist/renderer/
node scripts/verify-digest-ui.mjs --json             # 输出 JSON 结果
node scripts/verify-digest-ui.mjs --help             # 查看全部参数
```

- 隔离方式：在 `os.tmpdir()` 创建独立临时根目录，分别作为 `STUDY_WORKBENCH_DATA_DIR` 与 `--user-data-dir`，以生产构建（`dist/renderer/index.html`）启动 `node_modules/electron/dist/electron.exe`（通过 `import electron from 'electron'` 解析路径），验证结束后默认清理临时目录（`--keep-data` 可保留）。
- 验证步骤（全部通过真实 preload IPC 与 CDP 操作）：
  1. 连接页面 target，启用 `Page/Runtime/Log/Network`；注入安全探针脚本（记录 `fetch`/XHR/WebSocket/EventSource/`sendBeacon`/`window.open` 调用与页面错误）并重新加载页面；设置视口（默认 1512×982 @1x）。
  2. 调用 `window.workbench.getSnapshot/createWorkspace/selectWorkspace` 在隔离数据目录创建并选中备考工作区「T13 消化验证」。
  3. 调用 `window.workbench.importLibraryFiles` 导入 TXT/MD/PDF/PPTX、扫描件 PDF 与恶意 Markdown 夹具；轮询 `getLibrary` 等待全部离开 `digesting`。
  4. 校验消化状态（四个主夹具 + 恶意 MD 为 `done` 且有摘要/关键词；`scan-no-text.pdf` 为 `failed` 且错误信息包含“文字层”与 `OCR`）、源文件字节不变、`readLibraryDigest` 产物 Markdown 结构（标题/表格/公式/页码与幻灯片定位/图片位置），以及 `readLibraryIndex` 索引已更新。
  5. 导航到 `#/library`，逐项打开详情：
     - 渲染视图：标题元素、`<table>` 及预期单元格、公式 `E = mc^2`（无未渲染的 `$` 定界符）、图片位置元素/占位文本；
     - 无编辑入口：无 `textarea/input/select/contenteditable`、无“编辑/保存/修改”按钮；
     - 安全：渲染容器内无 `<script>`、`on*` 事件属性、`iframe/object/embed`、`javascript:` 或 `example.invalid` 属性；`window.__digestXss` 无执行标记；
     - 复制：点击「复制 Markdown 原文」按钮后出现“已复制”状态；尝试用 `navigator.clipboard.readText()` 与 `readLibraryDigest` 原文比对（若系统不允许读取剪贴板，则记为警告，不伪造通过）；
     - 失败状态：扫描件详情显示失败状态、可读原因与可点击的「重新消化」；
     - 全程全局校验：CDP Network 无 `http/https/ws/wss` 外部请求、页面探针无网络 API 调用、无 JS 弹窗、无未捕获异常 / `console.error` / 日志错误。
  6. 截图输出（默认目录 `docs/ui/screenshots/`）：
     - `digest-detail-rendered-md.png`、`digest-detail-rendered-txt.png`、`digest-detail-rendered-pdf.png`、`digest-detail-rendered-pptx.png`、`digest-detail-rendered-malicious.png`（点击复制前）
     - `digest-detail-copy-md.png`、`digest-detail-copy-txt.png`、`digest-detail-copy-pdf.png`、`digest-detail-copy-pptx.png`、`digest-detail-copy-malicious.png`（点击复制、显示“已复制”后）

### 当前状态与限制（如实记录）

- **已验证通过（2026-12-22，本工作树）**：
  - `pnpm verify`：类型检查通过，`52` 个测试文件 / `619` 个测试全部通过，主进程与渲染层构建成功（`dist-electron/main/main.js` 320.3kb）。
  - `pnpm smoke`：Electron 真机冒烟 `39/39` 项通过（截图 `docs/ui/screenshots/home-dark-1512x982.png`、`home-light-1512x982.png`）。
  - `node scripts/verify-digest-ui.mjs --skip-build`：真机 Electron 本地消化验证 `48/48` 项通过（耗时约 8.6s，视图 1512×982）：隔离数据目录创建并选中工作区「T13 消化验证」→ 导入 6 个夹具 → 全部主夹具 `done` 且含摘要/关键词、扫描件 `failed` 且原因含「文字层」与「OCR」→ 源文件字节不变、产物 Markdown 结构完整、索引条目更新 → 资料详情渲染视图（标题/表格/公式 `E = mc^2`/图片位置）与安全探针（无编辑入口、无脚本/事件属性/危险 URL、全程零外部网络请求、XSS 载荷未执行）→ 点击「复制 Markdown 原文」显示「已复制」且剪贴板内容与原文一致（按 Windows 剪贴板 CRLF 规范化后逐字符比较）→ 扫描件失败详情与可点击「重新消化」。
  - 已生成 10 张真机截图（`docs/ui/screenshots/digest-detail-{rendered,copy}-{txt,md,pdf,pptx,malicious}.png`，均为 1512×982）。
- 验证过程中修复的脚本问题（非产品缺陷）：(1) 创建/选中工作区与导入夹具走的是后端 IPC，渲染层需 `Page.reload` 后才会加载新工作区的资料库与快照；(2) Windows 剪贴板会把 LF 规范为 CRLF，剪贴板比对先做 `\r\n` → `\n` 规范化再逐字符比较。
- 脚本选择器依赖当前资料库/详情实现约定：`.library-workbench`、`.library-list .library-entry`（`.library-entry-title` + `.library-type-badge`）、`.library-detail-pane`、`.library-detail-meta`、`#library-tabpanel`、`.library-digest-rendered`（不存在时回退到 `#library-tabpanel`）、按钮文本「复制 Markdown 原文」/「重新消化」、状态文本「已复制」。若后续实现改动这些结构，需要同步调整脚本中的选择器。
- 剪贴板内容校验依赖页面上下文允许 `navigator.clipboard.readText()`；不可用时脚本会在汇总中输出警告，仅以页面“已复制”状态作为复制动作通过依据。
