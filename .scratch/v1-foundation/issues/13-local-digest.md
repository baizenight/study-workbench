# 13: 本地消化（TXT/MD、PDF 文字层、PPTX）

**What to build:** 导入即消化（本地解析）：TXT/MD、PDF 文字层、PPTX 三种来源在导入后自动生成一份干净、结构完整的 Markdown 消化产物——保留标题层级、表格、公式、图片位置与定位信息（PDF 页码、PPT 幻灯片页）；源文件原样保留。消化状态显示 消化中 / 已完成 / 失败（可重试，失败原因可读）。资料详情区可渲染查看消化产物，并可复制 Markdown 原文；v1 不支持直接手改消化产物（可重新消化）。消化完成后更新索引条目（简短说明/关键词、位置链接）。

**Blocked by:** 12：资料库基础与源文件操控

**Status:** ready-to-merge

- [x] 导入 TXT/MD/PDF（文字版）/PPTX 后自动进入消化并最终完成
- [x] 消化产物为结构化 Markdown，保留标题层级、表格、公式、图片位置与页码/幻灯片定位
- [x] 源文件保持不变；重新消化可再次生成产物
- [x] 失败状态可见、原因可读、可重试
- [x] 详情区可渲染查看与复制 Markdown 原文；不可直接编辑
- [x] 消化完成后索引条目更新
- [x] 使用测试夹具验收（多页/表格/公式/带图 PDF 与多页 PPTX）

## Comments

- 2026-12-22 PM 审核（基于 `ticket/13-local-digest` @ `3856a4c`，两轴并行子审查 + PM 复跑，按 `docs/agents/review-standards.md`）：**需返工（两轴均阻塞）**。主体流程、安全方向与证据链确实做了很多工作：`main.ts` 仅注入本地处理器；TXT/MD/PDF 文字层/PPTX 主体可导入完成；源文件不变、索引更新、失败重试、详情渲染/复制、离线无网络、XSS 探针与 10 张真机截图有诚意；定向测试 54–66 项通过，夹具 `--check` 通过，PM 单独复跑 `pnpm verify` 52 文件 619 用例全过、build 通过（并发审查时曾因机器负载超时，非逻辑失败）。但存在以下阻塞项：
  - **P1 公式语义丢失**：`pptx-digest.ts:504-517` 只按顺序拼接所有 `m:t` 文本，夹具 `m:sSup(c,2)` 实际输出 `$$E = mc2$$`（应 `E = mc^2`），`m:f(a,b)` 输出 `ab` 丢失除法；`pptx-digest.test.ts:229-239` 只用字面量 `<m:t>E = mc^2</m:t>` 未覆盖结构，`scripts/verify-digest-ui.mjs:590` 正则 `/E\s*=\s*m\s*c\s*\^?\s*2/` 放过缺陷，证据文档 `docs/evidence/ticket-13/fixtures-and-ui-verification.md:90` 声称 `E = mc^2` 与真实输出不符。要求实现结构化 OMML→LaTeX 转换（至少 `sSup/sSub/sSubSup/f/rad/nary/d/func/limLow` 等），补真实夹具结构测试，收紧验证断言并重新生成证据。
  - **P1 同步 CPU 解析阻塞主进程，超时/取消失效**：`local-processors.ts:43-55` 在 `readFile` 后同步执行 `run(...)`，PDF/PPTX 解析同步；`digest-scheduler.ts:156-183` 的 120s 超时依赖 `setTimeout`，解析期间事件循环被占满无法触发 abort；删除/`dispose`/退出等待对在途解析失效，大文件可冻结整个主进程与全部 IPC。要求将重解析移出主进程事件循环（`worker_threads`/子进程，或真正异步分片并检查实际时钟预算），确保 scheduler 超时、AbortSignal 取消、删除/dispose 生效，并补真取消/超时测试；同时把流解码 `number[]` 逐字节 push 改为 `Uint8Array`/分块、流数据惰性读取，控制内存峰值与总时间预算。
  - **P1 超大混合职责模块（违反 >500 行且混合职责标准）**：`pdf-digest.ts` 2657 行（对象模型/词法/xref/7 种过滤器+LZW/对象流/CMap/内容解释器/版面表格公式/Markdown 混在一起）、`pptx-digest.ts` 1092 行（ZIP/CRC/XML/OOXML/渲染）、`SafeMarkdown.tsx` 858 行（解析+渲染）、`scripts/generate-digest-fixtures.mjs` 1480 行、`scripts/verify-digest-ui.mjs` 1786 行。要求按职责拆分到单一职责 ≤500 行模块或换用锁定版本的成熟纯 JS 依赖；PPTX 的 ZIP/CRC/XML 属重造已有能力，优先 `fflate` + `fast-xml-parser`/`saxes`（不改锁定核心依赖、保持离线）；PDF 必须评估 `pdfjs-dist` legacy/worker 与本项目自研封装的取舍并写 ADR（理由、已知不支持项、真实语料验证），不能无 ADR 继续维系 2657 行自研引擎；`local-processors.ts:28-37` 直接 `fs.readFile(input.sourcePath)` 绕过 `SafeStoreFs.resolveSafePath` 单一入口，需改走安全入口或记录明确安全假设。
  - **P1 SafeMarkdown 崩溃与性能**：`SafeMarkdown.tsx:79-82` 引用/行内/列表递归无深度与节点上限，恶意 `.md` 深层 `>`/嵌套链接可触发 `RangeError` 打崩渲染进程；无 `useMemo`，`LibraryDigestView` 点击复制触发重渲染会重新解析整份 Markdown（上限 20MB），且同时挂载渲染视图与全量 `<pre>`；存在 O(n²) 倾向。要求加深度/节点/输入规模上限与降级/ErrorBoundary、`useMemo`、极端输入测试（深层引用/嵌套链接/大文档）；同时明确与 ticket 03b/18 Markdown+公式渲染的复用方案，避免 858 行第二套解析器长期并存（抽共享模块或记录阻塞依赖）。
  - **P2 PPTX 损坏 XML 静默 done**：`pptx-digest.ts:251-404` 轻量 XML 解析遇损坏标签直接 break 返回部分树，损坏的 `presentation.xml`/`slide1.xml` 会产出空标题并 `done`，违反失败可读可重试；需校验 XML 良构/根标签/标签栈闭合并抛可读中文错误，补损坏 XML 单测。
  - **P2 PPTX 解压全部媒体**：`pptx-digest.ts:77-195,942-952,1057` 缓存解压全部 ZIP 条目（含图片/媒体）并做 CRC，而渲染只需 rels 目标名，大 PPTX 白耗内存/CPU；需按需/惰性只读取 XML/rels 并补上限/性能测试。
  - **P2 重复实现与测试问题**：`CANCEL_MESSAGE/throwIfAborted` 在 4 个文件重复；表格转义在 text/pdf/pptx 3 份重复；`local-processors.ts:58` 用 `message.includes` 判断取消（应专用错误类型）；夹具生成器与测试里第二套 ZIP/PDF 构造器重复；`local-digest.test.ts:347-353` 源码字符串断言自证；`pdf-digest.test.ts:611-619`/`pptx-digest.test.ts:534-545` 用 getter 伪 AbortSignal 断言读取次数；PDF 缺对应 PPTX 的压缩炸弹/深度/超限/时限安全测试。要求抽公共 `digest/abort.ts`、表格 helper、错误类型；收敛脚本单体重函数与选择器表；修正测试为真实行为/真实 AbortController，补 PDF 安全上限测试。
  - **P2 README/证据修正**：`README.md:15` 仍写「资料库的实际解析器由 ticket 13、14 接入；在此之前…尚未接入」与新增小节矛盾；L50 测试清单未更新；证据文档与截图需按真实输出（修复后的 OMML）重跑 `scripts/verify-digest-ui.mjs` 后更新。
  - **同批建议修复（P2/P3 格式边界）**：`text-digest.ts:214-230` 丢失 TXT 嵌套列表缩进（夹具含嵌套列表但产物被平铺）；`text-digest.ts:91-96` 去掉行尾空格破坏 Markdown 硬换行；UTF-16 BOM 文本被当二进制拒绝；PDF 缺 `/Encoding /Differences` 与 Type0 无 ToUnicode 时可能乱码；`ObjectStream` 同名对象优先级不一致；`readContentArray` 递归深度限制、模块级 `/g` 正则 `lastIndex` 残留（`pdf-digest.ts:559-560`）、大数组 `String.fromCharCode(...units)` 参数上限风险。
  - **非阻塞建议**：PDF 真实世界语料（中文教材/CID/旋转页/多栏）回归；详情区 20MB 级产物延迟渲染/分页；截图精简；`renderHeading` 动态标签与 aria role；已删除科目/公式渲染与 03b/18 统一。
  - 返工范围以上述阻塞项为准；如 PDF worker/拆分为多张子任务工作量过大，先停下报告 PM 决定拆票。完成后 `pnpm verify` + 真机验证脚本全绿并重生成证据，commit 带 `(ticket 13)`，不改票文件，不合并 master。
- 2026-12-22 返工复审通过（PM + 两轴并行子审查）：基于 `ticket/13-local-digest` @ `ca2aa28`（含合并 master 的 `2b3579f`）。两轴均判定**通过、无阻塞项**：结构化 OMML 转换（sSup/sSub/sSubSup/f/rad/nary/d/func/limLow 等）经真实夹具与单测验证输出正确公式并收紧验证断言；PDF 改用精确锁定 `pdfjs-dist@6.5.438` legacy 并写 ADR 0002，PPTX 使用 `fflate@0.8.4` + `fast-xml-parser@5.12.1`；`worker_threads` 隔离解析（字节转移、取消/超时/dispose 直接 terminate、资源上限与主线程不阻塞测试）；原超大模块已整体拆分为 ≤500 行单一职责模块且旧实现无残留；源文件读取改走 `SafeStoreFs.readFileBytes`；SafeMarkdown 拆入 `renderer/markdown/*` 并设深度/节点/扫描上限、ErrorBoundary、useMemo 缓存与共享复用说明，极端输入测试齐全；损坏 XML 失败、PPTX 按需解压与 CRC 校验、TXT 嵌套列表/Markdown 硬换行/UTF-16 BOM 等修复；夹具 `--check` 6/6 通过，PDM 实测定向测试 122/122、真机 `verify-digest-ui.mjs` 48/48 通过并更新 10 张截图与证据文档；Standards 轴复跑 `pnpm verify` 61 文件 687 用例全过、build 通过。结论：验收通过，进入 `ready-to-merge`，由 `finish` 门禁合并。非阻塞 backlog：主线程 `buildDigestMetadata` 可移入 worker、`worker/entry.ts` 静态导入 pdfjs 可懒加载、PDF 测试构造器/ZIP writer 去重、额外补齐加密 ZIP/必需部件坏 CRC/XML 深度单测、TXT/PPTX 输出上限与 `readDigest` 20MB 读取上限统一、LibraryDigestView 切换条目瞬间旧产物 key/重置、README 分支时间措辞与“输出规模上限/内置 worker”措辞精确化、worker 耗时阈值在负载下放宽。
