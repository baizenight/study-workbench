// 人类可读的验证结果摘要（纯文本，不直接写标准输出）。
export function formatSummary(result) {
  const lines = [];
  lines.push('Ticket 13 本地消化 · Electron 真机 UI 验证');
  lines.push(`结论：${result.ok ? '通过' : '失败'}`);
  lines.push(`耗时：${((result.durationMs ?? 0) / 1000).toFixed(1)}s`);
  lines.push(`视口：${result.options.width}x${result.options.height} @1x`);
  lines.push(`截图目录：${result.outDir}`);
  lines.push(`夹具目录：${result.fixturesDir}`);
  lines.push('');
  const checks = Array.isArray(result.checks) ? result.checks : [];
  const failed = checks.filter((check) => !check.ok);
  lines.push(`检查：${checks.length - failed.length} 通过 / ${failed.length} 失败（共 ${checks.length} 项）`);
  for (const check of checks) {
    lines.push(check.ok ? `  ✓ ${check.name}` : `  ✗ ${check.name}：${check.error ?? '未知错误'}`);
  }
  const warnings = Array.isArray(result.warnings) ? result.warnings : [];
  if (warnings.length > 0) {
    lines.push('');
    lines.push(`警告（${warnings.length} 条）：`);
    for (const warning of warnings) lines.push(`  ! ${warning}`);
  }
  const screenshots = Array.isArray(result.screenshots) ? result.screenshots : [];
  if (screenshots.length > 0) {
    lines.push('');
    lines.push(`截图（${screenshots.length} 张）：`);
    for (const shot of screenshots) {
      lines.push(`  - ${shot.kind}：${shot.path}（${shot.width}x${shot.height}，${shot.bytes} 字节）`);
    }
  }
  const errors = Array.isArray(result.errors) ? result.errors : [];
  if (errors.length > 0) {
    lines.push('');
    lines.push('阶段错误：');
    for (const error of errors) lines.push(`  - [${error.stage}] ${error.message}`);
  }
  return lines.join('\n');
}
