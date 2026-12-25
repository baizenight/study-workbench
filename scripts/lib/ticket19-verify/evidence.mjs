import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createCheckRunner } from '../electron-harness.mjs';
import { createState } from '../digest-verify/runtime.mjs';
import { createMonitor } from '../chat-markdown-verify/helpers.mjs';
import { runChecks } from './pipeline.mjs';

const EVIDENCE_RELATIVE_PATH = 'docs/ui/ticket19-evidence.json';

export async function runVerification(options, { root, log }) {
  const startedAt = Date.now();
  const outDir = options.outDir === null ? path.join(root, 'docs', 'ui', 'screenshots') : path.resolve(process.cwd(), options.outDir);
  const evidencePath = path.join(root, EVIDENCE_RELATIVE_PATH);
  const runner = createCheckRunner({
    onResult: (record) => log(record.ok ? `[verify] 通过：${record.name}` : `[verify] 失败：${record.name}：${record.error ?? '未知错误'}`)
  });
  const ctx = {
    options,
    root,
    log,
    outDir,
    evidencePath,
    runner,
    monitor: createMonitor(),
    state: createState(),
    errors: [],
    tempRoot: null,
    workspaceId: null,
    client: null,
    assertAlive: null,
    evidence: {
      ok: false,
      generatedAt: new Date().toISOString(),
      durationMs: 0,
      script: 'scripts/verify-ticket19-ui.mjs',
      command: ['node scripts/verify-ticket19-ui.mjs', ...process.argv.slice(2)].join(' ').trim(),
      viewport: { width: options.width, height: options.height, devicePixelRatio: 1 },
      screenshots: [],
      checks: []
    }
  };
  await runChecks(ctx);
  const evidence = ctx.evidence;
  evidence.durationMs = Date.now() - startedAt;
  evidence.generatedAt = new Date().toISOString();
  evidence.diagnostics = {
    exceptions: ctx.monitor.exceptions,
    consoleErrors: ctx.monitor.consoleErrors,
    logErrors: ctx.monitor.logErrors,
    dialogs: ctx.monitor.dialogs,
    errors: ctx.errors.slice()
  };
  evidence.checks = ctx.runner.checks.map((check) =>
    check.ok ? { name: check.name, ok: true } : { name: check.name, ok: false, error: check.error ?? '未知错误' }
  );
  evidence.ok =
    evidence.checks.length === 5 &&
    evidence.screenshots.length === 3 &&
    evidence.checks.every((check) => check.ok) &&
    evidence.diagnostics.errors.length === 0 &&
    (evidence.network?.externalRequests?.length ?? 0) === 0;
  await mkdir(path.dirname(evidencePath), { recursive: true });
  await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  return { evidence, evidencePath };
}
