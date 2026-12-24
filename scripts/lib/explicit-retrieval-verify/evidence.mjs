import path from 'node:path';
import { mkdir as fsMkdir, writeFile as fsWriteFile } from 'node:fs/promises';
import { errorMessage } from '../electron-harness.mjs';
import { isExternalUrl, uniqueSorted } from '../chat-markdown-verify/helpers.mjs';
import { SCRIPT_RELATIVE_PATH } from './config.mjs';
import { buildEvidence } from './report.mjs';

export function exitCodeForEvidence(evidence) {
  return evidence && evidence.ok === true ? 0 : 1;
}

export function evaluateElectronExit(launchState) {
  if (launchState?.error) {
    return {
      ok: false,
      code: launchState?.exitInfo?.code ?? null,
      signal: launchState?.exitInfo?.signal ?? null,
      error: `Electron 运行异常：${errorMessage(launchState.error)}`
    };
  }
  if (!launchState?.exited) {
    return {
      ok: false,
      code: null,
      signal: null,
      error: 'Electron 进程清理后仍存活'
    };
  }
  const exitInfo = launchState.exitInfo;
  const code = exitInfo?.code ?? null;
  const signal = exitInfo?.signal ?? null;
  if (signal !== null || code !== 0) {
    return {
      ok: false,
      code,
      signal,
      error: `Electron 非正常退出（code=${code}，signal=${signal}）`
    };
  }
  return { ok: true, code: 0, signal: null };
}

/**
 * 写入证据 JSON；写入/序列化失败时把证据本身标记为失败并追加可读 errors，
 * 同时让 CLI 以非零退出码结束，绝不静默忽略落盘失败。
 */
export async function writeEvidenceDocument(input) {
  const { evidence, evidencePath, log } = input;
  const mkdirImpl = input.mkdirImpl ?? fsMkdir;
  const writeFileImpl = input.writeFileImpl ?? fsWriteFile;
  try {
    await mkdirImpl(path.dirname(evidencePath), { recursive: true });
    await writeFileImpl(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    return { ok: true };
  } catch (error) {
    const message = `证据 JSON 写入失败：${errorMessage(error)}`;
    evidence.ok = false;
    if (
      typeof evidence.diagnostics !== 'object' ||
      evidence.diagnostics === null ||
      Array.isArray(evidence.diagnostics)
    ) {
      evidence.diagnostics = {
        exceptions: [],
        consoleErrors: [],
        logErrors: [],
        dialogs: [],
        errors: []
      };
    }
    if (!Array.isArray(evidence.diagnostics.errors)) {
      evidence.diagnostics.errors = [];
    }
    evidence.diagnostics.errors.push(message);
    log?.(message);
    return { ok: false, error: message };
  }
}

export async function finalizeVerificationEvidence(input) {
  const {
    startedAt,
    options,
    evidencePath,
    log,
    monitor,
    mockServer,
    screenshots,
    fixtures,
    scenarios,
    workspace,
    checks,
    errors,
    electronExitCode = null
  } = input;
  const diagnostics = {
    exceptions: monitor.exceptions,
    consoleErrors: monitor.consoleErrors,
    logErrors: monitor.logErrors,
    dialogs: monitor.dialogs,
    errors: [...errors]
  };
  const requestUrls = uniqueSorted(monitor.requests);
  const externalRequests = uniqueSorted(
    monitor.externalRequests.length > 0
      ? monitor.externalRequests
      : monitor.requests.filter(isExternalUrl)
  );
  const mockRequests = mockServer?.requests ?? [];
  const evidence = buildEvidence({
    ok: false,
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    script: SCRIPT_RELATIVE_PATH,
    command: options.command ?? '',
    viewport: { width: options.width, height: options.height, devicePixelRatio: 1 },
    workspace,
    fixtures,
    scenarios,
    mockModel: {
      requestCount: mockRequests.length,
      requests: mockRequests.map((request) => ({
        index: request.index,
        path: request.path,
        model: request.model,
        stream: request.stream,
        authorizationPresent: request.authorizationPresent,
        lastUserContent: request.lastUserContent,
        messageRoles: request.messageRoles,
        toolNames: request.toolNames,
        toolMessages: request.toolMessages,
        systemContainsInjection: request.systemContainsInjection,
        systemPromptExcerpt: request.systemPrompt.slice(0, 1200)
      }))
    },
    network: {
      requestCount: requestUrls.length,
      requests: requestUrls,
      externalRequests,
      mockModelRequestCount: mockRequests.length
    },
    diagnostics,
    screenshots,
    checks,
    electronExitCode
  });
  await writeEvidenceDocument({ evidence, evidencePath, log });
  return evidence;
}
