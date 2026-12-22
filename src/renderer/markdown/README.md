# 共享 Markdown + 公式渲染模块

本目录是渲染层唯一的 Markdown + 数学公式安全渲染实现。

## 复用约定（ticket 03b / 18 必须遵守）

- ticket 03b（对话消息渲染）与 ticket 18（Markdown 编辑器预览）等所有需要展示 Markdown + 公式的渲染层功能，必须直接复用本模块（`SafeMarkdown` / `parseMarkdown` / `renderMarkdown` / `MarkdownErrorBoundary`），不得在别处新增第二套 Markdown 解析或渲染器。
- 公共入口为 `src/renderer/markdown/index.ts`，`src/renderer/components/SafeMarkdown.tsx` 只是兼容旧导入路径的薄门面。
- 现有 `.library-md-*` 样式挂在 `.library-digest-rendered` 下（`src/renderer/styles/app.css`）；03b/18 复用时应在共享样式范围内复用这些类名或迁移为通用容器，不得复制解析逻辑。

## 公共 API

- `SafeMarkdown`：React 组件，接受 `markdown` 字符串或已解析的 `parsedDocument`；内部使用 `useMemo` 缓存解析结果，父组件重渲染不会重复解析。
- `parseMarkdown(markdown): MarkdownDocument`：纯函数解析为安全 AST；超出上限时返回降级提示/截断结果，不抛异常。
- `renderMarkdown(document): JSX.Element`：将 AST 渲染为 React 节点。
- `MarkdownErrorBoundary`：React 错误边界，默认回退文案「渲染失败，请复制 Markdown 原文查看」，调用方应包住 `SafeMarkdown` 并保留原文/复制入口。
- `MARKDOWN_LIMITS` / `MARKDOWN_LIMIT_NOTICES`：输入字符、行数、节点数、块级/行内/链接嵌套深度与扫描预算上限及提示文案。

## 安全契约与当前局限

- 不使用 `dangerouslySetInnerHTML`；所有文本由 React 转义，原始 HTML 只作为字面文本显示。
- Markdown 图片不生成 `<img>`、不发起网络请求，只显示「图片：alt」文本占位；链接不生成 `<a>`/`href`，只显示标签与安全的 URL 文本，危险协议（`javascript:`、`data:` 等）只保留标签。
- 公式当前以 `role="math"` 的安全样式文本展示（`$...$` 行内、`$$...$$` 块级），尚未接入 KaTeX/MathJax；后续如需接入，应替换渲染层（或通过同一组件 API 注入公式渲染器），保持 AST、安全边界与调用方 API 不变。
- 稳定性上限：输入 ≤ 400,000 字符、≤ 10,000 行、≤ 10,000 AST 节点、块级嵌套 ≤ 16、行内嵌套 ≤ 16、链接嵌套 ≤ 8，并带扫描步数预算；超限时安全降级为提示/纯文本，绝不从渲染中抛出或栈溢出。原文 `<pre>` 与复制按钮始终展示完整 Markdown。
