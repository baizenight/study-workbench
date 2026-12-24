export function describeError(error: unknown, fallback = '未知错误'): string {
  if (error instanceof Error) {
    return error.message.trim().length > 0 ? error.message : fallback;
  }
  if (typeof error === 'string') {
    return error.trim().length > 0 ? error : fallback;
  }
  if (error === undefined || error === null) return fallback;
  const text = String(error);
  return text.length > 0 ? text : fallback;
}
