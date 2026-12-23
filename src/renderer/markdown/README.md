# 共享 Markdown + 公式渲染模块

本目录是渲染层唯一的 Markdown + 数学公式安全渲染实现。

## 复用约定（ticket 03b / 18 必须遵守）

- ticket 03b（对话消息渲染）与 ticket 18（Markdown 编辑器预览）等所有需要展示 Markdown + 公式的渲染层功能，必须直接复用本模块（`SafeMarkdown` / `parseMarkdown` / `renderMarkdown` / `MarkdownErrorBoundary`），不得在别处新增第二套 Markdown 解析或渲染器。
- 公共入口为 `src/renderer/markdown/index.ts`，`src/renderer/components/SafeMarkdown.tsx` 只是兼容旧导入路径的薄门面。
- 现有 `.library-md-*` 样式挂在共享容器 `.library-digest-markdown` 下（`src/renderer/styles/app.css`，`.library-digest-rendered` 仅作为消化产物视图的外层包装）；对话消息与消化产物视图共用同一套类名与样式，03b/18 复用时不得复制解析逻辑。

## 公共 API

- `SafeMarkdown`：React 组件，接受 `markdown` 字符串或已解析的 `parsedDocument`；内部使用 `useMemo` 缓存解析结果，父组件重渲染不会重复解析。
- `parseMarkdown(markdown): MarkdownDocument`：纯函数解析为安全 AST；超出上限时返回降级提示/截断结果，不抛异常。
- `renderMarkdown(document): JSX.Element`：将 AST 渲染为 React 节点；每次调用创建独立公式预算，行内/块级公式使用本地打包的 KaTeX 排版。
- `MarkdownErrorBoundary`：React 错误边界，默认回退文案「渲染失败，请复制 Markdown 原文查看」，调用方应包住 `SafeMarkdown` 并保留原文/复制入口。
- `MARKDOWN_LIMITS` / `MARKDOWN_LIMIT_NOTICES`：输入字符、行数、节点数、块级/行内/链接嵌套深度与扫描预算上限及提示文案。
- `MATH_LIMITS` / `MATH_LIMIT_NOTICES`：公式长度、文档公式数量/总字符预算、宏展开次数与尺寸上限及降级提示文案。

## 安全契约与当前实现

- 不使用 `dangerouslySetInnerHTML`；所有 Markdown 文本由 React 转义，原始 HTML 只作为字面文本显示。
- Markdown 图片不生成 `<img>`、不发起网络请求，只显示「图片：alt」文本占位；链接不生成 `<a>`/`href`，只显示标签与安全的 URL 文本，危险协议（`javascript:`、`data:` 等）只保留标签。
- 公式使用精确锁定并本地打包的 `katex@0.19.1`（`katex/dist/katex.min.css` 在 `src/renderer/main.tsx` 引入，字体资源由 Vite 随应用本地打包），不引入 CDN、远程字体或外部数学资源，渲染时不发起 fetch/XHR/WebSocket 请求。
- 公式渲染以 `trust: false`、`throwOnError: true`、`strict: 'ignore'`、`output: 'html'` 调用 `katex.render`，写入由 React 管理的专用宿主 `<span aria-hidden="true">`；外层保留 `role="math"` 与 `aria-label`（`行内公式：…` / `块级公式：…`），不使用 KaTeX 输出作为 HTML 字符串注入。`\href`/`\includegraphics`/`\htmlStyle` 等受信任模式命令在 `trust: false` 下不会生成链接、图片或样式注入。
- 公式降级：单条公式超过 `MATH_LIMITS.maxFormulaChars`（2000 字符）、文档公式数量超过 200 条或公式总长度超过 20000 字符时跳过排版并显示可读 `.library-md-math-fallback` 提示；KaTeX 解析失败（如无效 LaTeX）同样捕获并显示可读降级提示与截断原文，不崩溃、不显示未解析的 `$` 定界符或把裸源码当作正常公式误导用户。宏展开与尺寸分别受 `maxMacroExpansions`（1000）与 `maxDelimiterSizeEm`（20em）限制。
- 稳定性上限：输入 ≤ 400,000 字符、≤ 10,000 行、≤ 10,000 AST 节点、块级嵌套 ≤ 16、行内嵌套 ≤ 16、链接嵌套 ≤ 8，并带扫描步数预算；公式另受上条预算限制；超限时安全降级为提示/纯文本，绝不从渲染中抛出或栈溢出。原文 `<pre>` 与复制按钮始终展示完整 Markdown。
- 样式与真机证据：公式/降级样式位于 `src/renderer/styles/app.css` 的 `.library-md-math-*`，只消费设计令牌；`docs/ui/screenshots/chat-markdown-{dark,light}-1512x982.png` 与 `docs/ui/chat-markdown-evidence.json` 由 `node scripts/verify-chat-markdown-ui.mjs` 在真实 Electron 中生成并验证 `.katex` 排版 DOM、字体加载、可见性与零外部网络请求。
