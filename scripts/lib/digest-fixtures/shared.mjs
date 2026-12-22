// 夹具库共享工具：复用 electron-harness 的断言，统一内容哈希与固定 ZIP 时间。
import { createHash } from 'node:crypto';
import { assert, errorMessage } from '../electron-harness.mjs';

export { assert, errorMessage };

/** 固定 DOS 时间 1980-01-01 00:00:00（本地时间字段，fflate 按本地时间写 ZIP 头）。 */
export const FIXED_ZIP_MTIME = new Date(1980, 0, 1, 0, 0, 0);

export function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function utf8ByteLength(text) {
  return Buffer.byteLength(text, 'utf8');
}
