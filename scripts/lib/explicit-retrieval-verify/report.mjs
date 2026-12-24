import { EVIDENCE_RELATIVE_PATH, SCRIPT_RELATIVE_PATH } from './config.mjs';

export function buildEvidence(parts) {
  const checks = parts.checks ?? [];
  const diagnostics = parts.diagnostics ?? {
    exceptions: [],
    consoleErrors: [],
    logErrors: [],
    dialogs: [],
    errors: []
  };
  const externalRequests = parts.network?.externalRequests ?? [];
  const diagnosticsEmpty =
    diagnostics.exceptions.length === 0 &&
    diagnostics.consoleErrors.length === 0 &&
    diagnostics.logErrors.length === 0 &&
    diagnostics.dialogs.length === 0 &&
    diagnostics.errors.length === 0;
  const ok =
    checks.length > 0 &&
    checks.every((check) => check.ok) &&
    diagnosticsEmpty &&
    externalRequests.length === 0;
  return {
    ok,
    generatedAt: parts.generatedAt ?? new Date().toISOString(),
    durationMs: parts.durationMs ?? 0,
    script: SCRIPT_RELATIVE_PATH,
    command: parts.command ?? `node ${SCRIPT_RELATIVE_PATH}`,
    viewport: parts.viewport,
    workspace: parts.workspace ?? null,
    fixtures: parts.fixtures ?? [],
    scenarios: parts.scenarios ?? {},
    mockModel: parts.mockModel ?? { requestCount: 0, requests: [] },
    network: parts.network ?? { requestCount: 0, requests: [], externalRequests: [] },
    diagnostics,
    screenshots: parts.screenshots ?? [],
    checks,
    electronExitCode: parts.electronExitCode ?? null
  };
}

export function formatSummary(evidence, { evidencePath } = {}) {
  const passed = evidence.checks.filter((check) => check.ok).length;
  const lines = [
    `Ticket 15 显式引用检索真机验收：${evidence.ok ? '通过' : '失败'}`,
    `检查项：${passed}/${evidence.checks.length} 项通过，mock 模型请求 ${evidence.mockModel.requestCount} 次，耗时 ${evidence.durationMs} ms`,
    `证据 JSON：${EVIDENCE_RELATIVE_PATH}`
  ];
  for (const check of evidence.checks) {
    lines.push(`  ${check.ok ? '[通过]' : '[失败]'} ${check.name}${check.ok ? '' : `：${check.error ?? ''}`}`);
  }
  if (evidence.screenshots.length > 0) {
    lines.push('截图：');
    for (const shot of evidence.screenshots) {
      lines.push(`  - ${shot.path} (${shot.width}x${shot.height}, ${shot.bytes} bytes)`);
    }
  }
  if (!evidence.ok) {
    const diagnostics = evidence.diagnostics;
    const errors = [
      ...(diagnostics.errors ?? []),
      ...(diagnostics.exceptions ?? []),
      ...(diagnostics.consoleErrors ?? []),
      ...(diagnostics.logErrors ?? []),
      ...(diagnostics.dialogs ?? [])
    ];
    if (errors.length > 0) {
      lines.push('诊断/错误：');
      for (const error of errors.slice(0, 8)) lines.push(`  - ${typeof error === 'string' ? error : JSON.stringify(error)}`);
    }
    if ((evidence.network?.externalRequests ?? []).length > 0) {
      lines.push('页面外部网络请求：');
      for (const request of evidence.network.externalRequests.slice(0, 8)) lines.push(`  - ${request}`);
    }
  }
  if (evidencePath) lines.push(`证据文件：${evidencePath}`);
  return lines.join('\n');
}
