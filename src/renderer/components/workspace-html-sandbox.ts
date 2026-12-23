/**
 * 右侧栏 HTML 预览的沙箱文档构造工具。
 *
 * 预览 iframe 本身使用 `sandbox=""`（不含任何 allow-* 令牌，脚本完全禁用），
 * 这里再向文档最前面注入一条严格的 CSP，作为纵深防御：
 * - 禁止脚本（default-src / script-src 均为 'none'，不含 'unsafe-inline'、'unsafe-eval'）；
 * - 禁止网络请求、文件访问、嵌套框架与表单提交；
 * - 仅允许内联样式与 data:/blob: 图片、字体、音视频资源。
 */
export const WORKSPACE_HTML_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "object-src 'none'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ');

const SANDBOX_CSP_META = `<meta http-equiv="Content-Security-Policy" content="${WORKSPACE_HTML_SANDBOX_CSP}">`;
const LEADING_DOCTYPE = /^\uFEFF?\s*<!doctype[^>]*>/i;

/**
 * 把 CSP meta 放在文档最前面（紧跟起始 DOCTYPE，若存在）。
 *
 * 不通过正则搜索 `<head>` 注入：恶意/异常 HTML 可以在注释、脚本或属性里放置
 * 伪造的 `<head>`，让正则插入的 meta 落进注释或正文而失效。直接放在 DOCTYPE
 * 之后/文档开头时，HTML 解析器会先创建 `<head>` 并解析该 meta，保证在任何
 * 注释、标签或脚本之前就生效；原始 HTML 内容保持原样，返回值完全确定。
 */
export function buildSandboxedHtmlDocument(html: string): string {
  const doctypeMatch = LEADING_DOCTYPE.exec(html);
  if (doctypeMatch) {
    const insertAt = doctypeMatch[0].length;
    return `${html.slice(0, insertAt)}${SANDBOX_CSP_META}${html.slice(insertAt)}`;
  }
  return `${SANDBOX_CSP_META}${html}`;
}
