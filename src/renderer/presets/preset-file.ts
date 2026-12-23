import type { PresetExportFile } from '../../shared/presets';

const FALLBACK_DOWNLOAD_PREFIX = 'data:application/json;charset=utf-8,';

/**
 * 读取本地文件文本：优先使用 File.text()，在缺少该 API 的环境（如 jsdom）回退到 FileReader。
 */
export async function readPresetFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('无法读取预设文件'));
    };
    reader.readAsText(file);
  });
}

/**
 * 通过临时 <a download> 触发本地 JSON 文件下载；缺少 URL.createObjectURL 时回退为 data URL。
 * 下载完成后立即移除锚点并释放对象 URL，返回实际使用的下载地址。
 */
export function triggerPresetDownload(file: PresetExportFile): string {
  const content = file.content;
  let url: string | null = null;
  let shouldRevoke = false;

  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    try {
      const blob = new Blob([content], { type: 'application/json' });
      url = URL.createObjectURL(blob);
      shouldRevoke = true;
    } catch {
      url = null;
    }
  }
  if (url === null) {
    url = `${FALLBACK_DOWNLOAD_PREFIX}${encodeURIComponent(content)}`;
    shouldRevoke = false;
  }

  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    if (shouldRevoke && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }
  return url;
}
