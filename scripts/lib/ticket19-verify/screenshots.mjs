import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { assert, captureScreenshot, readPngDimensions, sleep } from '../electron-harness.mjs';
import { sha256Hex } from '../chat-markdown-verify/helpers.mjs';
import { ev } from './browser.mjs';

export async function shot(ctx, theme, fileName, key) {
  await sleep(250);
  const actualTheme = await ev(ctx.client, 'document.documentElement.dataset.theme', ctx.options.timeoutMs);
  assert(actualTheme === theme, '截图主题不符');
  const filePath = path.join(ctx.outDir, fileName);
  const captured = await captureScreenshot(ctx.client, { filePath, width:ctx.options.width, height:ctx.options.height, timeoutMs:ctx.options.timeoutMs, log:ctx.log });
  const buffer = await readFile(filePath);
  const dims = readPngDimensions(buffer);
  assert(dims.width === ctx.options.width && dims.height === ctx.options.height, '截图尺寸不符');
  const summary = { theme:actualTheme, path:path.relative(ctx.root, filePath).split(path.sep).join('/'), width:dims.width, height:dims.height, bytes:buffer.length, sha256:sha256Hex(buffer) };
  assert(summary.bytes === captured.bytes, '截图字节数异常');
  ctx.evidence[key] = summary;
  ctx.evidence.screenshots.push(summary);
  return summary;
}
