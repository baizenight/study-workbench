// 真机验收摘要共享的格式化片段（digest-verify 与 chat-markdown-verify 复用）。
export function formatDurationMs(durationMs) {
  return `${((durationMs ?? 0) / 1000).toFixed(1)}s`;
}

export function formatCheckList(checks) {
  const list = Array.isArray(checks) ? checks : [];
  const failed = list.filter((check) => !check.ok);
  const lines = [
    `检查：${list.length - failed.length} 通过 / ${failed.length} 失败（共 ${list.length} 项）`
  ];
  for (const check of list) {
    lines.push(check.ok ? `  ✓ ${check.name}` : `  ✗ ${check.name}：${check.error ?? '未知错误'}`);
  }
  return lines;
}
