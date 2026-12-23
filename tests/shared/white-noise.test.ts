import { describe, expect, it } from 'vitest';
import {
  WHITE_NOISE_EXTENSIONS,
  WHITE_NOISE_IMPORT_MESSAGES,
  WHITE_NOISE_MAX_BATCH_BYTES,
  WHITE_NOISE_MAX_BATCH_FILES,
  WHITE_NOISE_MAX_FILE_BYTES,
  clampWhiteNoiseVolume,
  extensionForWhiteNoiseFileName,
  formatForWhiteNoiseExtension,
  formatWhiteNoiseFileSize,
  isWhiteNoiseExtension,
  mimeTypeForWhiteNoiseExtension,
  normalizeWhiteNoiseFileName,
  precheckWhiteNoiseImportFiles,
  validateWhiteNoiseImportFile,
  whiteNoiseGainValue,
  type WhiteNoiseExtension
} from '../../src/shared/white-noise';

function bytesFromAscii(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index);
  return bytes;
}

function wavBytes(riff = 'RIFF', wave = 'WAVE'): Uint8Array {
  const bytes = new Uint8Array(12);
  bytes.set(bytesFromAscii(riff), 0);
  bytes.set(bytesFromAscii(wave), 8);
  return bytes;
}

function oggBytes(): Uint8Array {
  return bytesFromAscii('OggS');
}

function flacBytes(): Uint8Array {
  return bytesFromAscii('fLaC');
}

function m4aBytes(): Uint8Array {
  const bytes = new Uint8Array(12);
  bytes.set([0x00, 0x00, 0x00, 0x18], 0);
  bytes.set(bytesFromAscii('ftyp'), 4);
  bytes.set(bytesFromAscii('M4A '), 8);
  return bytes;
}

function id3Bytes(): Uint8Array {
  return new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
}

function mp3SyncAt(offset: number, length = offset + 2): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes[offset] = 0xff;
  bytes[offset + 1] = 0xfb;
  return bytes;
}

function expectSafeDisplayName(value: string): void {
  expect(value).not.toMatch(/[<>"'`]/);
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    expect(codeUnit < 0x20 || codeUnit === 0x7f).toBe(false);
  }
}

function fakeFile(name: string, size = 1024): { name: string; size: number } {
  return { name, size };
}

function expectInvalid(name: unknown, bytes: unknown, expectedName: string, expectedReason: string): void {
  expect(validateWhiteNoiseImportFile({ name, bytes: bytes as Uint8Array })).toEqual({
    ok: false,
    name: expectedName,
    reason: expectedReason
  });
}

describe('normalizeWhiteNoiseFileName 文件名安全规范化', () => {
  it('非字符串、空串与纯空白返回空字符串', () => {
    for (const raw of [null, undefined, 42, true, {}, []]) expect(normalizeWhiteNoiseFileName(raw)).toBe('');
    expect(normalizeWhiteNoiseFileName('')).toBe('');
    expect(normalizeWhiteNoiseFileName('   \t\n  ')).toBe('');
    expect(normalizeWhiteNoiseFileName('\u0000\u0001  \u007f')).toBe('');
  });

  it('剥离 Windows/Unix 路径与上级目录，仅保留最后一段', () => {
    expect(normalizeWhiteNoiseFileName('C:\\Music\\rain.wav')).toBe('rain.wav');
    expect(normalizeWhiteNoiseFileName('C:\\evil\\..\\a.wav')).toBe('a.wav');
    expect(normalizeWhiteNoiseFileName('../../x.ogg')).toBe('x.ogg');
    expect(normalizeWhiteNoiseFileName('/home/me/audio/ocean.flac')).toBe('ocean.flac');
    expect(normalizeWhiteNoiseFileName('folder/sub\\song.mp3')).toBe('song.mp3');
    expect(normalizeWhiteNoiseFileName('C:\\music\\')).toBe('');
  });

  it('去除控制字符并保留合法中文、空格与括号', () => {
    expect(normalizeWhiteNoiseFileName('bad\u0000name\u001f\u007f.wav')).toBe('badname.wav');
    expect(normalizeWhiteNoiseFileName('  \u0001风声\u0002 .ogg ')).toBe('风声 .ogg');
    expect(normalizeWhiteNoiseFileName('雨声 白噪音 (夜晚版).wav')).toBe('雨声 白噪音 (夜晚版).wav');
    expect(normalizeWhiteNoiseFileName('  森林（晨间）.ogg  ')).toBe('森林（晨间）.ogg');
  });

  it('清理 HTML/脚本注入字符并使扩展名仍可识别', () => {
    const samples: Array<[string, WhiteNoiseExtension]> = [
      ['<script>alert(1)</script>.wav', '.wav'],
      ['<img src=x onerror=alert(1)>.wav', '.wav'],
      ['"\"><svg onload=alert(1)>.mp3', '.mp3'],
      ["'; alert('xss').ogg", '.ogg'],
      ['`whoami` $(id).flac', '.flac'],
      ['C:\\evil\\<img src=x onerror=alert(1)>.m4a', '.m4a']
    ];
    for (const [raw, extension] of samples) {
      const normalized = normalizeWhiteNoiseFileName(raw);
      expect(normalized.length).toBeGreaterThan(0);
      expectSafeDisplayName(normalized);
      expect(normalized.includes('/') || normalized.includes('\\')).toBe(false);
      expect(extensionForWhiteNoiseFileName(normalized)).toBe(extension);
    }
  });

  it('一并清理 Windows 非法/危险文件名字符', () => {
    const normalized = normalizeWhiteNoiseFileName('a|b?c*d:e.wav');
    expect(normalized).toBe('abcde.wav');
    expect(normalized).not.toMatch(/[|?*:]/);
  });

  it('超长名称保留受支持扩展名且总长不超过 200', () => {
    const longWav = `${'A'.repeat(250)}.wav`;
    const normalizedWav = normalizeWhiteNoiseFileName(longWav);
    expect(normalizedWav.length).toBeLessThanOrEqual(200);
    expect(normalizedWav.endsWith('.wav')).toBe(true);
    expect(extensionForWhiteNoiseFileName(longWav)).toBe('.wav');
    expect(extensionForWhiteNoiseFileName(normalizedWav)).toBe('.wav');
    const normalizedOgg = normalizeWhiteNoiseFileName(`${'b'.repeat(300)}.ogg`);
    expect(normalizedOgg.length).toBeLessThanOrEqual(200);
    expect(normalizedOgg.endsWith('.ogg')).toBe(true);
    expect(extensionForWhiteNoiseFileName(normalizedOgg)).toBe('.ogg');
    const normalizedUpper = normalizeWhiteNoiseFileName(`${'c'.repeat(260)}.WAV`);
    expect(normalizedUpper.length).toBeLessThanOrEqual(200);
    expect(normalizedUpper.endsWith('.WAV')).toBe(true);
    expect(extensionForWhiteNoiseFileName(normalizedUpper)).toBe('.wav');
  });

  it('不同超长名称截断后仍保持可区分', () => {
    const first = normalizeWhiteNoiseFileName(`rain-${'x'.repeat(260)}.wav`);
    const second = normalizeWhiteNoiseFileName(`ocean-${'y'.repeat(260)}.wav`);
    expect(first).not.toBe(second);
    expect(first.length).toBeLessThanOrEqual(200);
    expect(second.length).toBeLessThanOrEqual(200);
    expect(first.endsWith('.wav')).toBe(true);
    expect(second.endsWith('.wav')).toBe(true);
  });

  it('恰好 200 长度保持不变；无受支持扩展名时直接截断到 200', () => {
    const exact = `${'d'.repeat(196)}.wav`;
    expect(normalizeWhiteNoiseFileName(exact)).toBe(exact);
    expect(normalizeWhiteNoiseFileName('e'.repeat(250))).toBe('e'.repeat(200));
    const longTxt = `${'f'.repeat(240)}.txt`;
    expect(normalizeWhiteNoiseFileName(longTxt)).toBe('f'.repeat(200));
    expect(extensionForWhiteNoiseFileName(longTxt)).toBeNull();
  });
});

describe('扩展名、MIME、格式与文件大小换算', () => {
  it('extensionForWhiteNoiseFileName 不区分大小写识别受支持扩展名', () => {
    expect(extensionForWhiteNoiseFileName('rain.wav')).toBe('.wav');
    expect(extensionForWhiteNoiseFileName('RAIN.WAV')).toBe('.wav');
    expect(extensionForWhiteNoiseFileName('Song.Mp3')).toBe('.mp3');
    expect(extensionForWhiteNoiseFileName('C:\\music\\wind.OGG')).toBe('.ogg');
    expect(extensionForWhiteNoiseFileName(`长名称${'x'.repeat(260)}.flac`)).toBe('.flac');
    expect(extensionForWhiteNoiseFileName('rain.txt')).toBeNull();
    expect(extensionForWhiteNoiseFileName('wav')).toBeNull();
    expect(extensionForWhiteNoiseFileName('')).toBeNull();
    expect(extensionForWhiteNoiseFileName('archive.wav.zip')).toBeNull();
  });

  it('为全部受支持扩展名返回稳定的 MIME 与格式标签', () => {
    const expected: Array<[WhiteNoiseExtension, string, string]> = [
      ['.mp3', 'audio/mpeg', 'MP3'],
      ['.wav', 'audio/wav', 'WAV'],
      ['.ogg', 'audio/ogg', 'OGG'],
      ['.m4a', 'audio/mp4', 'M4A'],
      ['.flac', 'audio/flac', 'FLAC'],
      ['.aac', 'audio/aac', 'AAC']
    ];
    expect(WHITE_NOISE_EXTENSIONS).toEqual(expected.map(([extension]) => extension));
    for (const [extension, mimeType, format] of expected) {
      expect(mimeTypeForWhiteNoiseExtension(extension)).toBe(mimeType);
      expect(formatForWhiteNoiseExtension(extension)).toBe(format);
    }
  });

  it('isWhiteNoiseExtension 仅接受白名单中的小写扩展名', () => {
    for (const extension of WHITE_NOISE_EXTENSIONS) expect(isWhiteNoiseExtension(extension)).toBe(true);
    for (const value of ['.WAV', 'wav', 'mp3', '', null, undefined, 1, false, {}]) expect(isWhiteNoiseExtension(value)).toBe(false);
  });

  it('formatWhiteNoiseFileSize 按 B/KB/MB 展示，负数与非法值回退 0 B', () => {
    const cases: Array<[number, string]> = [
      [0, '0 B'], [512, '512 B'], [1023, '1023 B'], [1024, '1.0 KB'], [1536, '1.5 KB'],
      [1024 * 1024, '1.0 MB'], [5.5 * 1024 * 1024, '5.5 MB'], [-1, '0 B'],
      [Number.NaN, '0 B'], [Number.POSITIVE_INFINITY, '0 B']
    ];
    for (const [bytes, expected] of cases) expect(formatWhiteNoiseFileSize(bytes)).toBe(expected);
  });
});

describe('validateWhiteNoiseImportFile 魔数与上限校验', () => {
  it('接受各受支持格式并返回规范化展示名、扩展名与 MIME', () => {
    const samples: Array<{ label: string; name: string; bytes: Uint8Array; extension: WhiteNoiseExtension; mimeType: string }> = [
      { label: 'WAV', name: 'rain.wav', bytes: wavBytes(), extension: '.wav', mimeType: 'audio/wav' },
      { label: 'OGG', name: 'wind.ogg', bytes: oggBytes(), extension: '.ogg', mimeType: 'audio/ogg' },
      { label: 'FLAC', name: 'ocean.flac', bytes: flacBytes(), extension: '.flac', mimeType: 'audio/flac' },
      { label: 'M4A', name: 'night.m4a', bytes: m4aBytes(), extension: '.m4a', mimeType: 'audio/mp4' },
      { label: 'MP3 ID3', name: 'talk.mp3', bytes: id3Bytes(), extension: '.mp3', mimeType: 'audio/mpeg' },
      { label: 'MP3 sync', name: 'stream.MP3', bytes: mp3SyncAt(0), extension: '.mp3', mimeType: 'audio/mpeg' },
      { label: 'AAC ID3', name: 'voice.aac', bytes: id3Bytes(), extension: '.aac', mimeType: 'audio/aac' },
      { label: 'AAC f0', name: 'f0.aac', bytes: new Uint8Array([0xff, 0xf0]), extension: '.aac', mimeType: 'audio/aac' },
      { label: 'AAC f1', name: 'f1.aac', bytes: new Uint8Array([0xff, 0xf1]), extension: '.aac', mimeType: 'audio/aac' }
    ];
    for (const sample of samples) {
      const result = validateWhiteNoiseImportFile({ name: sample.name, bytes: sample.bytes });
      if (!result.ok) throw new Error(`应接受 ${sample.label}：${result.reason}`);
      expect(result.extension).toBe(sample.extension);
      expect(result.mimeType).toBe(sample.mimeType);
      expect(result.displayName).toBe(normalizeWhiteNoiseFileName(sample.name));
    }
  });

  it('MP3 只在前 4096 字节窗口内识别 frame sync', () => {
    expect(validateWhiteNoiseImportFile({ name: 'ahead.mp3', bytes: mp3SyncAt(4000, 5000) }).ok).toBe(true);
    expect(validateWhiteNoiseImportFile({ name: 'edge.mp3', bytes: mp3SyncAt(4094, 4096) }).ok).toBe(true);
    expect(validateWhiteNoiseImportFile({ name: 'outside.mp3', bytes: mp3SyncAt(4095, 4097) }).ok).toBe(false);
    expect(validateWhiteNoiseImportFile({ name: 'far.mp3', bytes: mp3SyncAt(5000, 6000) }).ok).toBe(false);
    expect(validateWhiteNoiseImportFile({ name: 'bad.mp3', bytes: new Uint8Array([0xff, 0x1f, 0x00]) }).ok).toBe(false);
  });

  it('AAC 接受 ID3 与 ADTS 头部，拒绝非 ADTS 同步字节', () => {
    for (const header of [[0xff, 0xf0], [0xff, 0xf1], [0xff, 0xf8], [0xff, 0xf9]]) {
      expect(validateWhiteNoiseImportFile({ name: 'adts.aac', bytes: new Uint8Array(header) }).ok).toBe(true);
    }
    for (const header of [[0xff, 0xf2], [0xff, 0xf3], [0xff, 0xfa], [0xff, 0xfb]]) {
      expect(validateWhiteNoiseImportFile({ name: 'not-adts.aac', bytes: new Uint8Array(header) }).ok).toBe(false);
    }
  });

  it('格式与魔数不匹配时返回 invalidAudio', () => {
    const samples = [
      { name: 'fake.wav', bytes: oggBytes() },
      { name: 'wrong-wave.wav', bytes: wavBytes('RIFF', 'WAVX') },
      { name: 'fake.ogg', bytes: wavBytes() },
      { name: 'fake.flac', bytes: bytesFromAscii('not flac') },
      { name: 'short.m4a', bytes: bytesFromAscii('ftyp1234') },
      { name: 'wrong-offset.m4a', bytes: bytesFromAscii('ftyp12345678') },
      { name: 'fake.mp3', bytes: bytesFromAscii('not mp3') },
      { name: 'fake.aac', bytes: new Uint8Array([0xff, 0xf2, 0x00]) }
    ];
    for (const sample of samples) {
      const result = validateWhiteNoiseImportFile(sample);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.name).toBe(sample.name);
        expect(result.reason).toBe(WHITE_NOISE_IMPORT_MESSAGES.invalidAudio);
      }
    }
  });

  it('空名称、非字符串名称、不支持格式、空字节与非 Uint8Array 均有兜底', () => {
    expectInvalid('   ', wavBytes(), '未命名文件', WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat);
    expectInvalid(null, wavBytes(), '未命名文件', WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat);
    expectInvalid('notes.txt', wavBytes(), 'notes.txt', WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat);
    expectInvalid('empty.wav', new Uint8Array(0), 'empty.wav', WHITE_NOISE_IMPORT_MESSAGES.emptyFile);
    expectInvalid('broken.wav', { length: 4 }, 'broken.wav', WHITE_NOISE_IMPORT_MESSAGES.unreadableFile);
    expectInvalid('null-bytes.wav', null, 'null-bytes.wav', WHITE_NOISE_IMPORT_MESSAGES.unreadableFile);
  });

  it('导入校验清理 HTML/脚本文件名、剥离路径并保留长名称扩展名', () => {
    const injected = '<img src=x onerror=alert(1)>.wav';
    const injectedResult = validateWhiteNoiseImportFile({ name: injected, bytes: wavBytes() });
    expect(injectedResult.ok).toBe(true);
    if (injectedResult.ok) {
      expect(injectedResult.extension).toBe('.wav');
      expect(injectedResult.mimeType).toBe('audio/wav');
      expect(injectedResult.displayName).toBe(normalizeWhiteNoiseFileName(injected));
      expectSafeDisplayName(injectedResult.displayName);
      expect(injectedResult.displayName.endsWith('.wav')).toBe(true);
    }
    expect(validateWhiteNoiseImportFile({ name: 'C:\\音乐\\../../evil/雨声.WAV', bytes: wavBytes() })).toEqual({
      ok: true, extension: '.wav', mimeType: 'audio/wav', displayName: '雨声.WAV'
    });
    const longResult = validateWhiteNoiseImportFile({ name: `${'x'.repeat(260)}.wav`, bytes: wavBytes() });
    expect(longResult.ok).toBe(true);
    if (longResult.ok) {
      expect(longResult.displayName.length).toBeLessThanOrEqual(200);
      expect(longResult.extension).toBe('.wav');
    }
  });

  it('超过单文件 50 MB 上限时返回 fileTooLarge', () => {
    const oversized = new Uint8Array(WHITE_NOISE_MAX_FILE_BYTES + 1);
    expectInvalid('huge.wav', oversized, 'huge.wav', WHITE_NOISE_IMPORT_MESSAGES.fileTooLarge);
  });
});

describe('precheckWhiteNoiseImportFiles 读取前预检', () => {
  it('按输入顺序接受合法文件并跳过非法、超限文件，跳过项名称规范化', () => {
    const okWav = fakeFile('C:\\Music\\rain.wav', 2048);
    const okOgg = fakeFile('  风声.ogg  ', 4096);
    const injectedName = 'C:\\evil\\<script>alert(1)</script>.txt';
    const files = [
      okWav, fakeFile('notes.txt', 10), fakeFile(injectedName, 10),
      fakeFile('huge.wav', WHITE_NOISE_MAX_FILE_BYTES + 1), okOgg, fakeFile('   ', 0)
    ];
    const result = precheckWhiteNoiseImportFiles(files);
    expect(result.accepted).toEqual([okWav, okOgg]);
    expect(result.accepted[0]).toBe(okWav);
    expect(result.accepted[1]).toBe(okOgg);
    expect(result.skipped).toEqual([
      { name: 'notes.txt', reason: WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat },
      { name: normalizeWhiteNoiseFileName(injectedName) || '未命名文件', reason: WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat },
      { name: 'huge.wav', reason: WHITE_NOISE_IMPORT_MESSAGES.fileTooLarge },
      { name: '未命名文件', reason: WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat }
    ]);
    for (const item of result.skipped) expectSafeDisplayName(item.name);
  });

  it('单批最多接受 50 个文件，超出部分进入 tooManyFiles', () => {
    const files = Array.from({ length: WHITE_NOISE_MAX_BATCH_FILES + 2 }, (_, index) => fakeFile(`track-${index + 1}.wav`, 128));
    const result = precheckWhiteNoiseImportFiles(files);
    expect(result.accepted).toHaveLength(WHITE_NOISE_MAX_BATCH_FILES);
    expect(result.accepted[0]).toBe(files[0]);
    expect(result.accepted[WHITE_NOISE_MAX_BATCH_FILES - 1]).toBe(files[WHITE_NOISE_MAX_BATCH_FILES - 1]);
    const overflowNames = files.slice(WHITE_NOISE_MAX_BATCH_FILES).map((file) => file.name);
    expect(result.skipped).toEqual(overflowNames.map((name) => ({ name, reason: WHITE_NOISE_IMPORT_MESSAGES.tooManyFiles })));
    const afterLimitInvalid = precheckWhiteNoiseImportFiles([...files.slice(0, WHITE_NOISE_MAX_BATCH_FILES), fakeFile('notes.txt', 1)]);
    expect(afterLimitInvalid.accepted).toHaveLength(WHITE_NOISE_MAX_BATCH_FILES);
    expect(afterLimitInvalid.skipped).toEqual([{ name: 'notes.txt', reason: WHITE_NOISE_IMPORT_MESSAGES.tooManyFiles }]);
  });

  it('单文件大小边界：等于 50 MB 接受，超过 1 字节即 fileTooLarge', () => {
    const exact = fakeFile('exact.wav', WHITE_NOISE_MAX_FILE_BYTES);
    const tooLarge = fakeFile('over.wav', WHITE_NOISE_MAX_FILE_BYTES + 1);
    const result = precheckWhiteNoiseImportFiles([exact, tooLarge]);
    expect(result.accepted).toEqual([exact]);
    expect(result.skipped).toEqual([{ name: 'over.wav', reason: WHITE_NOISE_IMPORT_MESSAGES.fileTooLarge }]);
  });

  it('累计大小超过 200 MB 时保留前序、后续进入 batchTooLarge', () => {
    const fourFull = Array.from({ length: 4 }, (_, index) => fakeFile(`part-${index + 1}.wav`, WHITE_NOISE_MAX_BATCH_BYTES / 4));
    const result = precheckWhiteNoiseImportFiles([...fourFull, fakeFile('extra.wav', 1), fakeFile('extra.ogg', 1024)]);
    expect(result.accepted).toEqual(fourFull);
    expect(result.skipped).toEqual([
      { name: 'extra.wav', reason: WHITE_NOISE_IMPORT_MESSAGES.batchTooLarge },
      { name: 'extra.ogg', reason: WHITE_NOISE_IMPORT_MESSAGES.batchTooLarge }
    ]);
  });

  it('空批次返回空的接受与跳过列表', () => {
    expect(precheckWhiteNoiseImportFiles([])).toEqual({ accepted: [], skipped: [] });
  });
});

describe('音量钳制与增益换算', () => {
  it('clampWhiteNoiseVolume 限制到 0–100 并四舍五入', () => {
    const cases: Array<[number, number]> = [
      [0, 0], [60, 60], [100, 100], [-20, 0], [180, 100], [34.4, 34], [34.5, 35], [59.6, 60],
      [Number.NaN, 0], [Number.POSITIVE_INFINITY, 0], [Number.NEGATIVE_INFINITY, 0],
      ['60' as unknown as number, 0]
    ];
    for (const [input, expected] of cases) expect(clampWhiteNoiseVolume(input)).toBe(expected);
  });

  it('whiteNoiseGainValue 把 0 严格映为 0，其余按钳制后的百分比换算', () => {
    const cases: Array<[number, number]> = [
      [0, 0], [-5, 0], [60, 0.6], [35, 0.35], [100, 1], [150, 1], [34.5, 0.35], [34.4, 0.34],
      [Number.NaN, 0], [Number.POSITIVE_INFINITY, 0], [Number.NEGATIVE_INFINITY, 0]
    ];
    for (const [volume, expected] of cases) expect(whiteNoiseGainValue(volume)).toBe(expected);
    expect(Object.is(whiteNoiseGainValue(0), 0)).toBe(true);
  });
});
