# 03b: 工作界面渲染与布局骨架

**What to build:** 在 03a 最小对话闭环之上补齐备考工作界面的呈现层：Codex 式中栏对话区布局（顶部显示当前对话标题与工作区信息；右上角右栏折叠按钮，点击折叠/展开一个空壳右栏容器，真实文件内容归 17）；消息流 Markdown 渲染（标题、列表、表格、代码块、引用）与行内/块级数学公式渲染；底部 Composer 骨架（`+` 附件入口占位、预设选择占位、模型选择占位由 03c 接实、发送/停止按钮），并补齐对话线程重命名/删除的清晰界面入口。流式输出、停止、重试与线程持久化行为保持 03a 契约不变。

**Blocked by:** 03a：对话线程与 AgentRuntime 最小闭环；23：架构 prefactor：共享 fs-store 内核与统一退出协调（用户确认 03a 后插入，再开 03b/03c）

**Status:** ready-to-merge

## Testing Decisions

- Markdown/公式渲染组件：用固定 fixture 测试标题、列表、表格、代码块、引用与行内 `$...$` / 块级 `$$...$$` 数学公式的渲染结果；原始 HTML 不得执行（防 XSS）；渲染依赖本地打包、不访问网络。
- 布局与交互：jsdom 渲染测试覆盖顶部标题/工作区信息、右栏折叠/展开（空壳）、Composer 占位入口可见且不误导为已实现、线程重命名/删除入口；设计令牌测试扫描新 CSS/TSX 无硬编码颜色，亮/暗令牌均可用。
- 回归：03a 的发送/流式/停止/重试与线程持久化测试全部保持通过；不改变既有 IPC 约定（如确需新增通道，按动态派生契约补测试与发送方校验）。
- `pnpm verify` 通过；如本票修改主界面样式，附 1512×982 暗/亮截图或由自检 harness 证明布局不裁切（截图证据写入交付报告）。

## Out of Scope

- 真实模型适配器、真实模型流式对话、模型切换、真实错误映射与系统提示词扩展点（归 03c）。
- 预设/技巧的真实内容与管理页（04/05）；本票的 Composer 预设入口只是占位/禁用态或展示当前默认占位，不接 04 数据。
- 右侧栏真实文件列表/预览/HTML 沙箱（17）、Markdown 编辑器（18）、附件与 @ 引用（19）、绘图（16）。
- 探索模式可用对话（20）；不改变现有外壳、标题栏、侧边栏结构与令牌命名（只允许加法增补语义令牌）。

## 验收标准

- [x] 备考工作区呈现 Codex 式布局：中栏顶部显示当前对话标题与工作区信息；右上角有右栏折叠按钮，可折叠/展开空壳右栏容器且不丢失对话状态
- [x] 消息流支持 Markdown 标题、列表、表格、代码块、引用渲染，以及行内/块级数学公式正确渲染（不显示未解析的 `$` 定界符）；原始 HTML 不被执行
- [x] 流式输出、停止、重试在 Markdown/公式渲染下仍正常；线程重命名、删除有可操作的界面入口
- [x] 底部 Composer 包含 `+` 附件入口占位、预设选择占位、模型选择占位（不声称已实现后续功能）、发送/停止按钮，发送行为与 03a 一致
- [x] 侧边栏真实线程列表与工作界面线程状态一致（切换工作区/模式时正确更新）
- [x] 新样式只消费现有设计令牌，亮/暗主题对比度测试通过；原有 01/02/06/07/12 页面与测试不回归
- [x] `pnpm verify` 通过；测试覆盖 Markdown/公式 fixture、右栏折叠、Composer 占位与线程重命名/删除入口

## Comments

- 2026-12-23 PM 复审（基于 `ticket/03b-chat-ui-rendering-and-layout` @ `23232c9`，两轴只读子审查 + PM 复跑）：**需要返工（Spec 轴阻塞 1 项；Standards 轴通过）**。
  - 已通过且可复核的部分：Codex 式布局与右栏空壳（`WorkspacePage.tsx` 顶部工作区信息、右栏折叠按钮 `aria-expanded/aria-controls`、`hidden` 空壳容器、折叠/展开时对话草稿与状态保留）；Markdown 标题/列表/表格/代码块/引用与 XSS 防护（复用共享 `SafeMarkdown`，固定 fixture 与流式/停止/重试测试通过）；Composer 占位（附件/预设/模型禁用占位，明确标注后续接入，发送/停止与 03a 契约一致）；线程重命名/删除入口与侧边栏线程列表同步；新样式仅消费设计令牌，暗/亮对比度与既有页面回归测试通过；`app.css` 将 `.library-digest-rendered` 后代选择器迁至 `.library-digest-markdown` 与共享 Markdown 根 DOM 一致。PM 在工作树运行 `pnpm verify` 全绿；Standards 轴子审查定向测试 8 文件 78 用例通过；无票外改动、未改票文件/依赖/契约、commit 带 `(ticket 03b)`。
  - **阻塞项（Spec 轴 P1，公式未真正渲染）**：`src/renderer/markdown/render.tsx:36-46,154-164` 仅把公式源码放入 `role="math"` 的普通 `<span>`/`<div>`，界面与截图中显示的仍是字面 LaTeX（如 `a = \frac{F}{m}`）；`tests/renderer/chat-rendering.test.tsx:225-231` 也只断言字面字符串，未验证排版结果。票验收要求「行内/块级数学公式正确渲染」且 Testing Decisions 要求「渲染依赖本地打包、不访问网络」，当前未满足（`src/renderer/markdown/README.md:23` 与根 README:205 也承认公式渲染器尚未接入）。
  - **返工范围（仅修阻塞项及因此失效的证据/文档）**：在共享 `src/renderer/markdown` 渲染层接入本地打包、离线可用的成熟公式渲染器（如固定精确版本的 KaTeX；不改既有 Electron/核心锁定版本，不引入 CDN/远程字体或网络资源），保留既有安全 AST/原始 HTML 不执行/长度与节点上限/解析失败兜底；无效公式或超限时必须显示可读兜底而非崩溃或裸源码误导。补充行为级测试：断言真实排版 DOM（如 `.katex` 排版节点/数学结构）而不仅是字面源码、无效公式兜底、行内/块级公式在流式输出与普通消息中均正常、渲染过程无网络请求；重新生成 1512×982 暗/亮截图与 `docs/ui/chat-markdown-evidence.json`（含真实排版证据），同步更新 `src/renderer/markdown/README.md` 与根 `README.md` 中公式渲染/03b 状态描述。完成后跑 `pnpm verify` 与真机截图/自检 harness 并提供证据。返工前先在工作树内 `git merge master`（已合入 23 与 14，README 可能冲突，保留双方内容），commit 带 `(ticket 03b)`，不改票文件，不合并 master。
  - 非阻塞 backlog（不混入本轮返工）：顶部栏展示工作区信息而线程标题位于第二层头部、右栏按钮位置可按 Codex 视觉再调；证据 JSON 缺生成脚本/时间戳且亮色段字段不全、`y=-140` 为自动滚动导致的上滚节点并非裁切；`tests/renderer/chat-*.test.tsx` 脚手架与 `chat-workspace.test.tsx` 重复，宜抽共享渲染层对话测试 helper；`app.css` 选择器迁移缺一致性断言测试且 `markdown/README.md:9` 仍写旧类名；`ChatPanel.tsx:47-53` 使用默认 `MarkdownErrorBoundary` 但无「复制原文」入口，建议自定义兜底文案或补复制入口；流式输出每个 delta 全量重解析 Markdown（受解析预算约束），长回答后续可节流/增量；根 README:15 与测试/截图清单在合并收尾时统一同步；删除线程暂缺确认；亮/暗对比度组合可在后续样式测试中显式列出。
- 2026-12-23 PM 返工复审（基于 `ticket/03b-chat-ui-rendering-and-layout` @ `6cf0ef6`，已合入 master `29a01af` 为 `d1cda96`；Spec + Standards 两轴只读子审查 + PM 复跑）：**需要返工（Spec 轴通过；Standards 轴阻塞 1 项 P1）**。
  - Spec 轴通过：公式渲染改用本地精确锁定 `katex@0.19.1`（`src/renderer/main.tsx` 引入打包 CSS/字体，无 CDN/网络资源；`render.tsx:63-120` `MathFormula` 在 `useLayoutEffect` 中以 `trust:false`、`throwOnError:true`、`strict:'ignore'`、`output:'html'`、`maxExpand`/`maxSize` 渲染到 `aria-hidden` 视觉宿主，保留外层 `role="math"` 可读标签）；`MATH_LIMITS`/`MATH_LIMIT_NOTICES` 预算与兜底（单条 >2000 字符、>200 条、总字符 >20000、无效公式/渲染异常显示可读兜底且不泄露裸 `$`）；XSS 恶意命令（`\href{javascript:…}`、`\includegraphics{https://…}` 等）不产生链接/图片或外部请求，样式断言只允许 `.katex` 内部安全 style；`chat-rendering.test.tsx` 断言真实 `.katex`/`.katex-display`/`.mfrac` DOM 及流式/停止/重试，`safe-markdown.test.tsx`/`safe-markdown-limits.test.tsx` 覆盖无效公式、超长、200 条、总字符预算与无 fetch/XHR；README 与 `src/renderer/markdown/README.md` 已同步。PM 复跑 `pnpm verify` 全绿（93 文件 / 1090 用例 + build）；复跑真机 `node scripts/verify-chat-markdown-ui.mjs --skip-build` 32/32 项通过（暗/亮各 2 个 `.katex`、1 个 `.katex-display`、0 fallback、字体已加载、无外部请求，截图与哈希一致，随后还原脚本仅时间戳变化的证据文件保持工作树干净）；17 个文件改动均在合理范围，未改票文件。
  - **阻塞项（Standards 轴 P1-1，巨型验证脚本）**：新增 `scripts/verify-chat-markdown-ui.mjs` 单文件 1732 行混合 CLI 解析、fixture/注入探针、Electron 启动/主题/滚动、32 项校验、报告默认值/摘要、证据/截图/清理等多职责；`runVerification`（`:861-1698`）约 839 行，`COLLECT_EXPRESSION`（`:166-437`）内嵌 272 行页面 JS，报告默认值与探针结构重复；与既有 `scripts/lib/digest-verify/{cli,summary}.mjs` 的 `parseCliArgs`/`formatHelp`/`formatSummary` 重复；`fallbackCount===0` 在 `:1320` 与 `:1350` 重复；暗/亮校验块在循环内复制粘贴（`:1240-1461`）。功能上不是自证测试，但违反仓库「不新建 >500 行且混合职责模块、抽共享 helper」的 Standards 要求（对比 13/14 已拆脚本先例）。
  - **返工范围（仅修阻塞项）**：把 `scripts/verify-chat-markdown-ui.mjs` 拆成薄入口 + `scripts/lib/chat-markdown-verify/` 下小模块（至少 CLI/参数与 fixture、浏览器探针表达式、报告默认值与摘要、暗/亮校验阶段），把 `runVerification` 拆为可读的 stage 函数，复用或抽取与 `digest-verify` 共享的 CLI/摘要 helper，删除重复的 `fallbackCount` 断言与重复空报告定义；保持 CLI 用法、32 项校验语义与证据 JSON 结构兼容；重跑真机脚本更新证据/截图并确保工作树干净；跑 `pnpm verify` 与真机脚本，commit 带 `(ticket 03b)`，不改票文件，不合并 master。
  - 非阻塞 backlog（P2，不混入本轮返工）：`expectOnlyKatexInlineStyles`/`DANGEROUS_SELECTOR`/harness 辅助在多个渲染测试重复，可抽共享 helper；`.katex` 内 style 黑名单可改白名单；`aria-label` 使用原始 LaTeX 预览且兜底重复播报，可改为可读公式文本；公式预算下极端宏展开与兜底预览可再补边界测试；`trust:false` 下 `\href` 显示为字面红色文本而 README 称不显示原始源码，可统一文案或兜底；markdown README 称无 fetch/XHR/WebSocket 但测试只 spy fetch/XHR，可补 WebSocket 断言或收窄文案；根 README:328 仍称 WorkspacePage 使用 PageShell 卡片样式（实际仅探索态使用）、:336 称「仅令牌」但新增相对字号；证据 JSON 的 `generatedAt`/耗时/随机 workspaceId 会造成重跑噪声（产物 artifact 噪声，非阻塞）；KaTeX 全量 59 个字体约 1.07 MB 离线可接受，后续可评估按需子集。
- 2026-12-23 PM 返工复审（二次返工，基于 `ticket/03b-chat-ui-rendering-and-layout` @ `ec8bd12`，已合入 master `597aeee` 为 `79d490e`；Spec 轴沿用上轮通过结论复核 + Standards 轴复核 + PM 复跑）：**通过（ready-to-merge）**。
  - 上轮唯一阻塞项 Standards P1-1（1732 行巨型验证脚本）已闭环：`scripts/verify-chat-markdown-ui.mjs` 缩为 55 行薄入口；拆出 `scripts/lib/chat-markdown-verify/` 下 12 个小模块（`cli` 62、`fixture` 70、`helpers` 36、`probes` 374、`browser` 141、`pipeline` 163、`report` 177、`assertions` 216、`stages/lifecycle` 202、`stages/theme` 271、`stages/global` 72、`stages/cleanup` 89 行），全部 ≤374 行、职责单一，`runVerification` 缩为 33 行阶段编排；`stage/theme` 按主题循环复用校验阶段，不再复制暗/亮检查块；`fallbackCount===0` 断言收口为 `assertNoRawMathFallback` 单点；空报告默认值收口为单一定义。
  - 共享 helper 已抽取：`scripts/lib/verify-cli.mjs`（`parseArgv`/`parsePositiveInteger`）与 `scripts/lib/verify-summary.mjs`（`formatDurationMs`/`formatCheckList`），`scripts/lib/digest-verify/{cli,summary}.mjs` 改为复用且保持原 flag、取整语义与摘要输出格式不变。原 `ec8bd12` 仅改脚本与共享 helper，渲染层/KaTeX 公式实现未改动，Spec 轴上轮通过结论保持有效。
  - 验证：PM 在工作树复跑 `pnpm verify` 全绿（93 文件 / 1090 用例 + build）；复跑真机 `node scripts/verify-chat-markdown-ui.mjs --skip-build` 32/32 项通过（暗/亮各 2 个 `role=math`/2 个 `.katex`/1 个 `.katex-display`/0 fallback、字体加载、`scrollTop=0`、无危险节点、无非法内联样式、无外部请求、12 个本地 `file://` 请求；截图尺寸 1512×982 与哈希写入证据）。证据重跑仅产生时间戳/耗时/随机 workspaceId 及亮色截图字节差异（234190 字节，截图时机导致的非阻塞产物噪声），已还原以保持工作树干净；功能与 32 项校验语义未变。
  - 验收 7 项全部勾选通过。残留 P2 backlog 沿用上轮并补充：真机验证脚本重跑会因时间戳/随机工作区 ID/亮色截图捕获时机产生证据抖动；渲染脚本未改动，本轮不阻塞合并。
