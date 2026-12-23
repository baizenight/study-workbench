/**
 * 归一化可转移的输入字节：
 * Buffer 可能与其它缓冲区共享内存池，子视图会转移整个底层 ArrayBuffer；
 * 仅当视图精确覆盖自身 ArrayBuffer 且不是 Buffer 时直接复用，否则复制一份自有副本。
 */
export function normalizeOwnedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const isExactOwnedView =
    !Buffer.isBuffer(bytes) &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer;
  if (isExactOwnedView) return bytes as Uint8Array<ArrayBuffer>;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

/** 估算 base64 字符串解码后的字节数（不实际解码，用于请求/预算上限校验）。 */
export function decodedBase64Bytes(base64: string): number {
  const cleaned = base64.replace(/\s+/gu, '');
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
}
