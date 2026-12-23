// drawing-verify 的主流程证据 defaults 与非 JSON 人类可读摘要。
import { THREAD_ID, TICKET_ID } from './fixture.mjs';

export function createEvidenceDocument({ options }) {
  return {
    ok: false,
    ticket: TICKET_ID,
    generatedAt: new Date().toISOString(),
    viewport: { width: options.width, height: options.height, devicePixelRatio: 1 },
    checks: [],
    screenshots: [],
    fixtures: { threadId: THREAD_ID, workspaceId: null, kinds: [] },
    artifacts: { savedByUi: [], afterRestart: [] },
    network: { requests: [], externalRequests: [] },
    console: { exceptions: [], consoleErrors: [], logErrors: [] }
  };
}

export function formatSummary(evidence) {
  const checks = evidence.checks;
  const failed = checks.filter((entry) => !entry.ok);
  const lines = [
    `[verify] ${evidence.ok ? '全部通过' : '未通过'}：${checks.length - failed.length}/${checks.length} 项检查通过，截图 ${evidence.screenshots.length} 张`
  ];
  for (const shot of evidence.screenshots) {
    lines.push(
      `  - ${shot.path} (${shot.width}x${shot.height}, ${shot.bytes} bytes, sha256=${shot.sha256.slice(0, 12)}…)`
    );
  }
  if (evidence.error) lines.push(`  错误：${evidence.error}`);
  return lines.join('\n');
}
