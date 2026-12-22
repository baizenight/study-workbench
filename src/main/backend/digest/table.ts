/**
 * 本地解析器共享的 Markdown 表格转义 / 渲染 helper，避免 PDF/TXT/PPTX 各自维护一份表格规则。
 */
export function escapeMarkdownTableCell(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\n+/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** 把行数据渲染为 GFM 表格；空行会被跳过，列数按最宽行补齐（第一行作表头）。 */
export function renderMarkdownTable(rows: readonly (readonly string[])[]): string {
  const cleaned = rows
    .map((row) => row.map(escapeMarkdownTableCell))
    .filter((row) => row.length > 0 && row.some((cell) => cell.length > 0));
  if (cleaned.length === 0) return '';
  let width = 1;
  for (const row of cleaned) {
    if (row.length > width) width = row.length;
  }
  const pad = (row: readonly string[]): string[] => {
    const next = [...row];
    while (next.length < width) next.push('');
    return next;
  };
  const lines: string[] = [];
  const first = pad(cleaned[0]!);
  lines.push(`| ${first.join(' | ')} |`);
  lines.push(`| ${Array.from({ length: width }, () => '---').join(' | ')} |`);
  for (const row of cleaned.slice(1)) {
    lines.push(`| ${pad(row).join(' | ')} |`);
  }
  return lines.join('\n');
}
