/**
 * Electron 通过 IPC 转发主进程错误时，会把 Error 序列化成带 `Error: ` 前缀的字符串
 *（甚至可能因多次包装而出现多个前缀）。这里取最后一个 `Error: ` 之后的纯消息，
 * 让界面只展示领域错误原因，而不是内部调用栈或 Electron 前缀。
 */
export function getUserFacingErrorMessage(error: unknown, fallback = '操作失败，请重试'): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const marker = 'Error: ';
  const markerIndex = raw.lastIndexOf(marker);
  const candidate = (markerIndex >= 0 ? raw.slice(markerIndex + marker.length) : raw).trim();
  return candidate.length > 0 ? candidate : fallback;
}
