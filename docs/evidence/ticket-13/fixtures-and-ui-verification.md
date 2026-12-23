# Ticket 13 夹具与真机 UI 验证脚本说明

本文档记录本地消化测试夹具（`tests/fixtures/digest/`）的生成方式、结构自检结果，以及真机 Electron 验证脚本（`scripts/verify-digest-ui.mjs`）的用法与当前状态。**未运行的验证不会在本文档中标记为通过。**

## 1. 夹具生成器

- 入口：`scripts/generate-digest-fixtures.mjs`（Node 22+ 薄入口）
- 模块：`scripts/lib/digest-fixtures/`（ZIP/XML 工具、PDF 构造与校验、PPTX 部件/幻灯片构造与校验、OMML 构造与校验、文本夹具、夹具清单）
- 依赖：项目已精确锁定的 `fflate@0.8.4`、`fast-xml-parser@5.12.1` 与 Node 内置 `node:zlib`，不新增额外依赖
- 输出目录：`tests/fixtures/digest/`
- 命令：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node scripts/generate-digest-fixtures.mjs            # 生成并自检
node scripts/generate-digest-fixtures.mjs --check    # 只校验现有夹具与确定性输出一致且结构合法
```

确定性措施：

- ZIP/PPTX：条目顺序固定，DOS 时间固定为 `1980-01-01 00:00:00`，使用 `fflate` 固定压缩参数（level 9），不写入任何临时路径或当前时间。
- PDF：对象编号与顺序固定，内容流与图片使用 `deflateSync(level: 9)`，xref 偏移由实际字节长度计算。
- 文本：固定 LF 换行、UTF-8 无 BOM。
- 已实际验证：`--check` 校验通过，全部夹具 SHA-256 与生成器输出一致。

## 2. 夹具清单（已生成，最终字节）

| 文件 | 大小 | SHA-256 | 内容要点 |
| --- | ---: | --- | --- |
| `sample-notes.txt` | 1010 B | `5fa9ba691999614a3cc4313b2de458f9f4864bd92ceafd5ca2553222cd15dadb` | UTF-8 文本：下划线标题（`第1章`/`第1节`…）、4×4 制表符表格、独立纯数学公式行 `E = mc^2`、嵌套列表、显式 `[第 1 页]` 定位标记 |
| `sample-notes.md` | 1143 B | `8136e9fda1f3e17c45d74abf446fea2ba3667231f6f03fd2566285d76621fdaf` | Markdown：h1–h3 多级标题、3 列表格、`$...$` 行内公式与 `$$...$$` 块级公式、`![示意图：学习笔记插图](images/diagram.png)` 图片位置 |
| `sample-text.pdf` | 2096 B | `8e7872b55e8ac9615df152bf98fe579779c061256d85db6abb09be4aeb731412` | PDF 1.4，3 页，FlateDecode 内容流：第 1 页 Helvetica-Bold 20 标题 + Helvetica 12 段落；第 2 页 Helvetica 11 四列对齐表格（5 行 × 4 列，单行 BT 内用 `Tm` 定位）；第 3 页独立公式行 `E = mc^2` 与 2×2 RGB Image XObject |
| `sample-slides.pptx` | 8274 B | `124ca04feaa8af2f2b3f74b9943b3a910e8340a82bb4637f88f4fc50924fa3cb` | 合法 ZIP/PPTX，16 个条目：第 1 页标题占位符 + 三级别项目符号；第 2 页标题 + 4×3 表格；第 3 页标题 + 结构化 OMML：`m:r` 前缀 `E = m` + `m:sSup(m:e=c, m:sup=2)`（输出 `E = mc^2`）与 `m:f(m:num=a, m:den=b)`（输出 `\frac{a}{b}`），`p:pic` 经 slide3 rels `rId2 → ../media/image1.png` 指向 1×1 RGB PNG |
| `scan-no-text.pdf` | 875 B | `558f5fdf802a3976cdb94cea81195828f2009e9a41626c925ddbb477187b2a26` | PDF 1.4，1 页，仅 16×16 RGB 图片 XObject 与无文字绘制操作符的内容流；用于失败状态与可读原因验证 |
| `sample-malicious.md` | 786 B | `dc8ac2ea814fa812235aa6619a36f06291c2fb36d6d639e1f747f8415ebd42d1` | 安全验证用 Markdown：`<script>`、带 `onerror` 的远程 `<img>`、`<svg onload>`、远程 `<iframe>`、`javascript:` 链接、`$E = mc^2$` 与正常表格/段落；所有载荷触发时写入 `window.__digestXss` 数组 |

## 3. 已执行的结构自检

以下检查均为实际运行结果：

1. **生成器内置自检**（`node scripts/generate-digest-fixtures.mjs --check`，退出码 0）：
   - PDF：校验 `%PDF-1.4` 头与二进制注释、`startxref`、xref 表条目格式、trailer `/Size` 与 `/Root`、in-use 偏移指向 `N 0 obj`、`/Length` 与流字节长度一致、FlateDecode 可解压、页树 `/Count` 与 `/Type /Page` 数量一致；`sample-text.pdf` 3 页且第 2 页表格 4 列 × 5 行坐标、第 3 页公式与 `/Im1 Do` 2×2 RGB 图片；`scan-no-text.pdf` 1 页无文字操作符且 16×16 图片合法。
   - PPTX：使用 `fflate` 解压并校验 ZIP 条目 CRC/长度，使用 `fast-xml-parser` `XMLValidator` 校验全部 XML/rels 良构；解析 `presentation.xml` + rels 的幻灯片顺序与关系目标；检查第 1 页标题/`lvl=0/1/2`、第 2 页 4 行×12 单元格表格、第 3 页结构化 OMML（`oMathPara`×2；`m:sSup(m:e=c, m:sup=2)` 与前缀 `m:r "E = m"` → `E = mc^2`；`m:f(m:num=a, m:den=b)` → `\frac{a}{b}`）以及 `p:pic → rId2 → ppt/media/image1.png`（1×1 PNG）。
   - 文本夹具：检查必需标记（标题/表格/公式/图片/列表/恶意载荷/正常内容）存在且无 CR。
2. **外部工具交叉验证**（2026-12-22 返工后重新运行）：
   - Python `zipfile.testzip()` 对 `sample-slides.pptx` 返回 `None`，16 个条目；`xml.etree.ElementTree` 成功解析全部 XML/rels，`slide3.xml` 含结构化 `m:sSup`。
   - Python `PyMuPDF` 打开两份 PDF：`sample-text.pdf` 3 页，第 3 页可提取 `E = mc^2` 且图片数量为 1；`scan-no-text.pdf` 1 页、文本为空、图片数量为 1。

## 4. 真机 Electron 验证脚本

- 入口：`scripts/verify-digest-ui.mjs`（薄入口，复用 `scripts/lib/electron-harness.mjs`，不修改 `scripts/smoke.mjs`）
- 模块：`scripts/lib/digest-verify/`：`cli`、`runtime`、`selectors`、`probes`、`ipc`、`expectations`、`pipeline`、`summary` 与 `stages/*`（准备、启动、资料库准备、消化产物、详情渲染、详情复制、失败态、全局检查）；页面选择器集中在 `selectors.mjs`，其余模块不内联 CSS 选择器。
- 前置条件：夹具已生成；已执行 `pnpm build`（或让脚本先完整构建）。
- 用法：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node scripts/verify-digest-ui.mjs                    # 先完整构建，再启动真机 Electron 验证
node scripts/verify-digest-ui.mjs --skip-build       # 使用已有 dist-electron/ 与 dist/renderer/
node scripts/verify-digest-ui.mjs --json             # 输出 JSON 结果
node scripts/verify-digest-ui.mjs --help             # 查看全部参数
```

- 隔离方式：在 `os.tmpdir()` 创建独立临时根目录，分别作为 `STUDY_WORKBENCH_DATA_DIR` 与 `--user-data-dir`，以生产构建（`dist/renderer/index.html`）启动真实 `node_modules/electron/dist/electron.exe`，验证结束后默认清理临时目录（`--keep-data` 可保留）。
- 验证步骤（全部通过真实 preload IPC 与 CDP 操作）：
  1. 连接页面 target，启用 `Page/Runtime/Log/Network`；注入安全探针脚本（记录 `fetch`/XHR/WebSocket/EventSource/`sendBeacon`/`window.open` 调用与页面错误）并重新加载页面；设置视口（默认 1512×982 @1x）。
  2. 调用 `window.workbench.getSnapshot/createWorkspace/selectWorkspace` 在隔离数据目录创建并选中备考工作区「T13 消化验证」。
  3. 调用 `window.workbench.importLibraryFiles` 导入 6 个夹具；轮询 `getLibrary` 等待全部离开 `digesting`。
  4. 校验消化状态（主夹具为 `done` 且有摘要/关键词；`scan-no-text.pdf` 为 `failed` 且错误信息包含「文字层」与「OCR」）、源文件字节不变、`readLibraryDigest` 产物 Markdown 结构，以及 `readLibraryIndex` 索引已更新。PPTX 原文必须精确包含 `$$E = mc^2$$` 与 `\frac{a}{b}`，且不得出现扁平化的 `mc2`；渲染视图同样要求精确公式文本且禁止 `mc2`。
  5. 导航到 `#/library`（`Page.reload` 等待新工作区与资料列表就绪），逐项打开详情：
     - 渲染视图：标题元素、`<table>` 及预期单元格、公式 `E = mc^2` / `\frac{a}{b}`（无未渲染的 `$` 定界符）、图片位置占位文本；
     - 无编辑入口：无 `textarea/input/select/contenteditable`、无「编辑/保存/修改」按钮；
     - 安全：渲染容器内无 `<script>`、`on*` 事件属性、`iframe/object/embed`、`javascript:` 或 `example.invalid` 属性；`window.__digestXss` 无执行标记；
     - 复制：点击「复制 Markdown 原文」按钮后出现「已复制」状态；用 `navigator.clipboard.readText()` 与 `readLibraryDigest` 原文比对（Windows 剪贴板 LF→CRLF 先规范为 LF）；
     - 失败状态：扫描件详情显示失败状态、可读原因与可点击的「重新消化」；
     - 全程全局校验：CDP Network 无 `http/https/ws/wss` 外部请求、页面探针无网络 API 调用、无 JS 弹窗、无未捕获异常 / `console.error` / 日志错误。
  6. 截图输出（默认目录 `docs/ui/screenshots/`）：
     - `digest-detail-rendered-{md,txt,pdf,pptx,malicious}.png`（点击复制前）
     - `digest-detail-copy-{md,txt,pdf,pptx,malicious}.png`（点击复制、显示「已复制」后）

### 当前状态与限制（如实记录）

- **已验证通过（2026-12-22 返工后，本工作树）**：
  - `pnpm verify`：类型检查通过，`61` 个测试文件 / `687` 个测试全部通过；构建成功：`dist-electron/main/main.js` 216.1kb、`dist-electron/preload/preload.js` 9.1kb、`dist-electron/main/digest-worker.mjs` 95.3kb、渲染层 `370.02kb JS / 112.20kb CSS`。
  - `pnpm smoke`：Electron 真机冒烟 `39/39` 项通过（截图 `docs/ui/screenshots/home-dark-1512x982.png`、`home-light-1512x982.png`）。
  - `node scripts/verify-digest-ui.mjs --skip-build`：真机 Electron 本地消化验证 `48/48` 项通过（耗时约 9.0s，视图 1512×982）：隔离数据目录创建并选中工作区 → 导入 6 个夹具 → 主夹具 `done` 且含摘要/关键词、扫描件 `failed` 且原因含「文字层」与「OCR」→ 源文件字节不变、产物 Markdown 结构完整（PPTX 严格校验 `$$E = mc^2$$`、`\frac{a}{b}` 且无 `mc2`）、索引条目更新 → 详情渲染视图（标题/表格/公式/图片位置）与安全探针（无编辑入口、无脚本/事件属性/危险 URL、全程零外部网络请求、XSS 载荷未执行）→ 点击「复制 Markdown 原文」显示「已复制」且剪贴板内容与原文一致 → 扫描件失败详情与可点击「重新消化」。
  - 已重新生成 10 张真机截图（`docs/ui/screenshots/digest-detail-{rendered,copy}-{txt,md,pdf,pptx,malicious}.png`，均为 1512×982）。
  - 本地消化架构与 PDF 解析决策见 `docs/adr/0002-pdf-local-parsing.md`；解析在独立 `worker_threads` 中执行，经 `SafeStoreFs.readFileBytes` / `DigestInput.readSource` 安全读取源文件，取消/超时/删除/dispose 通过真实 worker 终止与调度器测试验证。
- 脚本选择器依赖当前资料库/详情实现约定（集中维护于 `scripts/lib/digest-verify/selectors.mjs`）；若后续实现改动这些结构，需要同步调整该模块。
- 剪贴板内容校验依赖页面上下文允许 `navigator.clipboard.readText()`。
- 夹具生成器依赖项目已锁定的 `fflate`/`fast-xml-parser` 包，运行前需已完成 `pnpm install`。
