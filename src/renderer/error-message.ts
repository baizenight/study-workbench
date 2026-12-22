export function getUserFacingErrorMessage(error: unknown, fallback = '操作失败，请重试'): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const marker = 'Error: ';
  const markerIndex = raw.lastIndexOf(marker);
  const candidate = (markerIndex >= 0 ? raw.slice(markerIndex + marker.length) : raw).trim();
  return candidate.length > 0 ? candidate : fallback;
}
