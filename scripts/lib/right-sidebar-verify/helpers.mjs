// 右侧栏真机验证辅助：参数解析、DOM 探针表达式与工作区/文件点击。
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { assert, errorMessage, evaluate, sleep } from '../electron-harness.mjs';
import { waitForCondition } from '../digest-verify/runtime.mjs';
import { parseArgv, parsePositiveInteger } from '../verify-cli.mjs';

export const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** 生成一个带可见文字的合法单页 PDF，用于真机内嵌预览验证。 */
export function minimalPdfBuffer() {
  const stream = 'BT /F1 18 Tf 20 45 Td (PDF Preview OK) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 120] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const PDF_PROBE = `(() => {
  const container = document.querySelector('#chat-right-panel .workspace-files-preview .workspace-file-pdf');
  if (!container) return null;
  const canvases = [...container.querySelectorAll('canvas.workspace-file-pdf-page')];
  const first = canvases[0] || null;
  const rect = container.getBoundingClientRect();
  let width = 0;
  let height = 0;
  let hasPixels = false;
  if (first) {
    width = first.width;
    height = first.height;
    const context = first.getContext('2d');
    if (context && width > 0 && height > 0) {
      const data = context.getImageData(0, 0, width, height).data;
      let inkPixels = 0;
      for (let index = 0; index < data.length; index += 4) {
        if (data[index + 3] > 0 && (data[index] < 240 || data[index + 1] < 240 || data[index + 2] < 240)) {
          inkPixels += 1;
          if (inkPixels > 20) break;
        }
      }
      hasPixels = inkPixels > 20;
    }
  }
  const canvasRect = first ? first.getBoundingClientRect() : null;
  return {
    status: container.getAttribute('data-status'),
    canvasCount: canvases.length,
    width,
    height,
    hasPixels,
    visible: Boolean(first && canvasRect && rect.width >= 120 && rect.height >= 120 && canvasRect.width >= 120 && canvasRect.height >= 80),
    containerWidth: Math.round(rect.width),
    containerHeight: Math.round(rect.height)
  };
})()`;

export async function waitForRenderedPdfPreview(client, timeoutMs, alive) {
  await waitCycle(
    client,
    `(() => {
      const probe = ${PDF_PROBE};
      return Boolean(probe && probe.status === 'ready' && probe.canvasCount > 0 && probe.hasPixels && probe.visible);
    })()`,
    'PDF 页面完成画布渲染并可见',
    timeoutMs,
    alive,
    120
  );
  return evaluate(client, PDF_PROBE, {
    awaitPromise: false,
    returnByValue: true,
    timeoutMs: 5000
  });
}

function parseViewport(raw, flag) {
  const value = parsePositiveInteger(raw, flag);
  if (value < 1100) throw new Error(`${flag} 至少为 1100 才能验证可调宽右侧栏，收到「${value}」`);
  return value;
}

export function parseArgs(argv) {
  return parseArgv(argv, {
    defaults: {
      skipBuild: false,
      keepData: false,
      json: false,
      outDir: 'docs/ui/screenshots',
      width: 1512,
      height: 982,
      timeoutMs: 60000
    },
    booleanOptions: {
      '--skip-build': 'skipBuild',
      '--keep-data': 'keepData',
      '--json': 'json',
      '--help': 'help'
    },
    valueOptions: {
      '--out-dir': { key: 'outDir' },
      '--width': { key: 'width', parse: (value, flag) => parseViewport(value, flag) },
      '--height': { key: 'height', parse: (value, flag) => parsePositiveInteger(value, flag) },
      '--timeout': { key: 'timeoutMs', parse: (value, flag) => parsePositiveInteger(value, flag) }
    }
  });
}

export function createMonitor() {
  return {
    requests: [],
    externalRequests: [],
    exceptions: [],
    consoleErrors: [],
    logErrors: [],
    dialogs: []
  };
}

export const previewTextContains = (text) =>
  `(() => { const preview = document.querySelector('#chat-right-panel .workspace-files-preview'); return Boolean(preview && (preview.textContent || '').includes(${JSON.stringify(text)})); })()`;

const findFileButton = (name) =>
  `[...document.querySelectorAll('#chat-right-panel button')].find((button) => { const label = button.querySelector('.workspace-files-item-name'); return Boolean(label && label.textContent === ${JSON.stringify(name)}); })`;

export const fileButtonExists = (name) => `Boolean(${findFileButton(name)})`;

const clickFileButton = (name) =>
  `(() => { const button = ${findFileButton(name)}; if (!button) return false; button.click(); return true; })()`;

export async function waitCycle(client, expression, description, timeoutMs, alive, intervalMs = 120) {
  await waitForCondition(client, expression, {
    timeoutMs,
    description,
    intervalMs,
    beforePoll: alive
  });
}

export async function clickWorkspace(client, timeoutMs, alive, name) {
  const expression = `(() => { const button = [...document.querySelectorAll('.workspace-name-button')].find((candidate) => candidate.getAttribute('title') === ${JSON.stringify(name)}); if (!button) return false; button.click(); return true; })()`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    alive();
    const clicked = await evaluate(client, expression, {
      awaitPromise: false,
      returnByValue: true,
      timeoutMs: 5000
    });
    if (clicked) return;
    await sleep(150);
  }
  throw new Error(`未找到工作区按钮：${name}`);
}

export async function clickFile(client, timeoutMs, alive, name) {
  await waitCycle(client, fileButtonExists(name), `右侧栏出现文件 ${name}`, timeoutMs, alive);
  const clicked = await evaluate(client, clickFileButton(name), {
    awaitPromise: false,
    returnByValue: true,
    timeoutMs: 5000
  });
  assert(clicked === true, `无法点击文件按钮 ${name}`);
}

export async function verifyPdfPreview({
  client,
  alive,
  timeoutMs,
  securityCases,
  screenshots,
  capture
}) {
  await clickFile(client, 8000, alive, 'paper.pdf');
  const inspection = await waitForRenderedPdfPreview(client, timeoutMs, alive);
  assert(inspection && inspection.visible === true, `PDF 画布不可见：${JSON.stringify(inspection)}`);
  securityCases.pdfCanvasRendered = inspection.status === 'ready' && inspection.canvasCount > 0;
  securityCases.pdfCanvasHasPixels = inspection.hasPixels === true;
  securityCases.pdfCanvasVisible = inspection.visible === true;
  assert(securityCases.pdfCanvasRendered, `PDF 页面未完成渲染：${JSON.stringify(inspection)}`);
  assert(securityCases.pdfCanvasHasPixels, `PDF 画布没有可见内容：${JSON.stringify(inspection)}`);
  await sleep(300);
  screenshots.push(await capture('right-sidebar-pdf-dark.png'));
}

/** 仅当全部检查通过时写入证据，避免失败运行覆盖上一次有效真机证据。 */
export async function writePassingEvidence(root, result, ok) {
  if (!ok) {
    result.evidencePath = null;
    result.evidenceWritten = false;
    return { ok: false, written: false };
  }
  const evidencePath = path.join(root, 'docs', 'ui', 'right-sidebar-evidence.json');
  try {
    await mkdir(path.dirname(evidencePath), { recursive: true });
    result.evidencePath = 'docs/ui/right-sidebar-evidence.json';
    result.evidenceWritten = true;
    await writeFile(evidencePath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    return { ok: true, written: true };
  } catch (error) {
    result.evidencePath = null;
    result.evidenceWritten = false;
    result.errors.push({ stage: 'evidence', message: errorMessage(error) });
    result.ok = false;
    return { ok: false, written: false };
  }
}
