/**
 * TXT / Markdown 字节解码：优先识别 UTF-16LE / UTF-16BE BOM，
 * 其余按 UTF-8 解码并去 BOM；TXT 在替换字符过多时回退 GB18030。
 */

export function hasUtf16Bom(bytes: Uint8Array): boolean {
  if (bytes.length < 2) return false;
  const first = bytes[0];
  const second = bytes[1];
  return (first === 0xff && second === 0xfe) || (first === 0xfe && second === 0xff);
}

/** 含 NUL 或明显控制字节比例过高的原始字节按二进制处理。 */
export function hasBinaryBytes(bytes: Uint8Array): boolean {
  let controlCount = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index]!;
    if (byte === 0) return true;
    const isAllowedWhitespace = byte === 0x09 || byte === 0x0a || byte === 0x0d || byte === 0x0c;
    if (byte === 0x7f || (byte < 0x20 && !isAllowedWhitespace)) controlCount += 1;
  }
  if (controlCount === 0) return false;
  return controlCount > 4 || controlCount / bytes.length > 0.02;
}

/** 已解码文本仍含 NUL 或异常控制字符时按二进制处理（用于 UTF-16 BOM 输入）。 */
export function hasBinaryText(text: string): boolean {
  let controlCount = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code === 0) return true;
    const isAllowedWhitespace = code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0c;
    if (code === 0x7f || (code < 0x20 && !isAllowedWhitespace)) controlCount += 1;
  }
  if (controlCount === 0) return false;
  return controlCount > 4 || controlCount / text.length > 0.02;
}

export function decodeText(bytes: Uint8Array, allowGb18030Fallback: boolean): string {
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      return stripBom(new TextDecoder('utf-16le', { fatal: false }).decode(bytes));
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      return stripBom(new TextDecoder('utf-16be', { fatal: false }).decode(bytes));
    }
  }
  return stripBom(decodeUtf8OrGb18030(bytes, allowGb18030Fallback));
}

function decodeUtf8OrGb18030(bytes: Uint8Array, allowGb18030Fallback: boolean): string {
  const text = decodeUtf8(bytes);
  if (!allowGb18030Fallback) return text;
  const replacements = countReplacementChars(text);
  if (replacements === 0 || replacements / Math.max(text.length, 1) < 0.05) return text;
  try {
    const fallback = new TextDecoder('gb18030', { fatal: false }).decode(bytes);
    if (countReplacementChars(fallback) < replacements) return fallback;
  } catch {
    // 环境不支持 GB18030 时保留 UTF-8 解码结果
  }
  return text;
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return Buffer.from(bytes).toString('utf8');
  }
}

function countReplacementChars(text: string): number {
  let count = 0;
  for (const char of text) {
    if (char === '\uFFFD') count += 1;
  }
  return count;
}

function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}
