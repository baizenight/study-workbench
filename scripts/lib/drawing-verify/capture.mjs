// drawing-verify 截图采集：保存 PNG、校验尺寸/字节数并记录摘要到证据。
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { assert, captureScreenshot, readPngDimensions } from '../electron-harness.mjs';
import { sha256Hex, toRepoRelativePosixPath } from '../chat-markdown-verify/helpers.mjs';

export async function captureEvidenceScreenshot(ctx, client, fileName, meta = {}) {
  const { outDir, options, root, log, evidence } = ctx;
  await mkdir(outDir, { recursive: true });
  const filePath = path.join(outDir, fileName);
  const shot = await captureScreenshot(client, {
    filePath,
    width: options.width,
    height: options.height,
    timeoutMs: options.timeoutMs,
    log
  });
  const buffer = await readFile(filePath);
  const dims = readPngDimensions(buffer);
  assert(
    dims.width === options.width && dims.height === options.height,
    `截图尺寸不符：期望 ${options.width}x${options.height}，实际 ${dims.width}x${dims.height}`
  );
  assert(buffer.length > 0 && buffer.length === shot.bytes, '截图字节数异常');
  const summary = {
    ...meta,
    path: toRepoRelativePosixPath(root, filePath),
    width: dims.width,
    height: dims.height,
    bytes: buffer.length,
    sha256: sha256Hex(buffer)
  };
  evidence.screenshots.push(summary);
  return summary;
}
