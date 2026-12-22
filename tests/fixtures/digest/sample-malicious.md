# 安全测试：恶意 HTML 与脚本

本夹具用于验证消化产物渲染不会执行脚本或加载外部资源。

<script>window.__digestXss = (window.__digestXss || []).concat('script-tag');</script>

<img src="https://example.invalid/pixel.png" alt="远程追踪像素" onerror="window.__digestXss = (window.__digestXss || []).concat('img-onerror')">

<svg onload="window.__digestXss = (window.__digestXss || []).concat('svg-onload')"></svg>

<iframe src="https://example.invalid/frame" title="恶意框架"></iframe>

[恶意链接](javascript:window.__digestXss=(window.__digestXss||[]).concat('js-link'))

**正常内容**：这是一段应当正常渲染的 Markdown 文本。

| 列 A | 列 B |
| --- | --- |
| 安全 | 内容 |

正常公式 $E = mc^2$ 仍应可见。
