// 确定性 ZIP / PNG 构造与读取：基于 fflate，固定条目顺序与 DOS 时间，固定压缩等级。
import { deflateSync } from 'node:zlib';
import { unzipSync, zipSync } from 'fflate';
import { assert, FIXED_ZIP_MTIME } from './shared.mjs';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 按传入顺序写 ZIP：每个条目独立指定固定 mtime 与 deflate level 9。
 * 所有条目名均为 ASCII 且不含整数索引键，对象插入顺序保持稳定。
 */
export function buildZip(entries) {
  const files = {};
  for (const entry of entries) {
    assert(typeof entry.name === 'string' && entry.name.length > 0, 'ZIP 条目缺少文件名');
    assert(!(entry.name in files), `ZIP 存在重复条目：${entry.name}`);
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    files[entry.name] = [raw, { level: 9, mtime: FIXED_ZIP_MTIME }];
  }
  return Buffer.from(zipSync(files, { level: 9, mtime: FIXED_ZIP_MTIME }));
}

/** 解压 ZIP 为 Map<name, Buffer>，顺序保持 ZIP 中央目录记录顺序。 */
export function unzipZip(buffer, label = 'ZIP') {
  const raw = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  try {
    const decoded = unzipSync(raw);
    const entries = new Map();
    for (const [name, data] of Object.entries(decoded)) {
      entries.set(name, Buffer.from(data));
    }
    return entries;
  } catch (error) {
    throw new Error(`${label}: ZIP 解析失败：${error && error.message ? error.message : String(error)}`);
  }
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, checksum]);
}

export function buildPng1x1(red, green, blue) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.from([0, red, green, blue]);
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}
