// 通过 preload IPC 调用工作台接口与读取详情 DOM 快照（全部经 CDP evaluate）。
import { assert, evaluate } from '../electron-harness.mjs';
import { buildInspectDetailExpression } from './selectors.mjs';

export async function callWorkbench(client, method, arg, timeoutMs) {
  const methodLiteral = JSON.stringify(method);
  const argLiteral = arg === undefined ? '' : JSON.stringify(arg);
  const expression = `(async () => {
    try {
      const api = window.workbench;
      if (!api || typeof api[${methodLiteral}] !== 'function') {
        return { ok: false, error: 'window.workbench.${method.replace(/[^A-Za-z0-9_]/g, '')} 不可用' };
      }
      const value = await api[${methodLiteral}](${argLiteral});
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error: error && error.message ? String(error.message) : String(error) };
    }
  })()`;
  const outcome = await evaluate(client, expression, {
    awaitPromise: true,
    returnByValue: true,
    timeoutMs
  });
  if (!outcome || typeof outcome !== 'object') return { ok: false, error: 'workbench 调用返回无效结果' };
  return outcome;
}

export async function importFixturesViaIpc(client, { mode, workspaceId, fixtures }, timeoutMs) {
  const payload = {
    mode,
    workspaceId,
    files: fixtures.map((fixture) => ({
      name: fixture.file,
      base64: fixture.data.toString('base64')
    }))
  };
  const expression = `(async () => {
    try {
      const payload = ${JSON.stringify(payload)};
      const files = payload.files.map((file) => {
        const binary = atob(file.base64);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        return { name: file.name, bytes };
      });
      const value = await window.workbench.importLibraryFiles({
        mode: payload.mode,
        workspaceId: payload.workspaceId,
        files
      });
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error: error && error.message ? String(error.message) : String(error) };
    }
  })()`;
  const outcome = await evaluate(client, expression, {
    awaitPromise: true,
    returnByValue: true,
    timeoutMs
  });
  if (!outcome || typeof outcome !== 'object') return { ok: false, error: 'importLibraryFiles 返回无效结果' };
  return outcome;
}

export async function readSourceBase64(client, request, timeoutMs) {
  const expression = `(async () => {
    try {
      const source = await window.workbench.readLibrarySource(${JSON.stringify(request)});
      let bytes;
      if (source.bytes instanceof Uint8Array) bytes = source.bytes;
      else if (ArrayBuffer.isView(source.bytes)) bytes = new Uint8Array(source.bytes.buffer, source.bytes.byteOffset, source.bytes.byteLength);
      else if (Array.isArray(source.bytes)) bytes = new Uint8Array(source.bytes);
      else if (source.bytes && typeof source.bytes === 'object') bytes = new Uint8Array(Object.values(source.bytes));
      else bytes = new Uint8Array(0);
      let binary = '';
      const chunk = 0x8000;
      for (let index = 0; index < bytes.length; index += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunk));
      }
      return {
        ok: true,
        value: {
          fileName: source.fileName,
          type: source.type,
          mimeType: source.mimeType,
          length: bytes.length,
          base64: btoa(binary)
        }
      };
    } catch (error) {
      return { ok: false, error: error && error.message ? String(error.message) : String(error) };
    }
  })()`;
  return evaluate(client, expression, { awaitPromise: true, returnByValue: true, timeoutMs });
}

export async function inspectDetail(client, timeoutMs) {
  const snapshot = await evaluate(client, buildInspectDetailExpression(), {
    awaitPromise: false,
    returnByValue: true,
    timeoutMs
  });
  assert(snapshot && snapshot.ok === true, `读取资料详情 DOM 失败：${snapshot?.error ?? '未知原因'}`);
  return snapshot;
}
