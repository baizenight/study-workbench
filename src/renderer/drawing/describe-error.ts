export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message.length > 0) return message;
  }
  const text = String(error ?? '').trim();
  return text.length > 0 ? text : '未知错误';
}
