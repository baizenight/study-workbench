import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerWhiteNoiseIpc } from '../../src/main/backend/white-noise-ipc';
import {
  openWhiteNoiseStore,
  type OpenWhiteNoiseStoreOptions,
  type WhiteNoiseStore,
  type WhiteNoiseStoreHooks
} from '../../src/main/backend/white-noise-store';
import { createWorkbenchApi } from '../../src/preload/api';
import { IPC_CHANNELS } from '../../src/shared/contract';
import {
  WHITE_NOISE_IMPORT_MESSAGES,
  WHITE_NOISE_MAX_BATCH_FILES,
  WHITE_NOISE_MAX_FILE_BYTES,
  type WhiteNoiseTrack
} from '../../src/shared/white-noise';
import { createFakeIpcMain } from '../helpers/fake-ipc';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';

const FIXED_NOW = '2026-12-22T08:00:00.000Z';
const STAMP = FIXED_NOW.replace(/[^A-Za-z0-9_-]/g, '');

function encoder(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function makeWavBytes(extra = 'data'): Uint8Array {
  const payload = encoder(extra);
  const bytes = new Uint8Array(12 + payload.length);
  bytes.set(encoder('RIFF'), 0);
  bytes.set([36, 0, 0, 0], 4);
  bytes.set(encoder('WAVE'), 8);
  bytes.set(payload, 12);
  return bytes;
}

function makeOggBytes(extra = 'payload'): Uint8Array {
  const ogg = encoder('OggS');
  const payload = encoder(extra);
  const bytes = new Uint8Array(ogg.length + payload.length);
  bytes.set(ogg, 0);
  bytes.set(payload, ogg.length);
  return bytes;
}

function sequentialIds(prefix = 'wn'): () => string {
  let counter = 0;
  return () => `${prefix}_${(counter += 1)}`;
}

function backupName(attempt: number): string {
  return `white-noise.json.bak-${STAMP}-${attempt}`;
}
async function writeManifest(dataRoot: string, value: unknown): Promise<void> {
  const pathToWrite = path.join(dataRoot, 'white-noise.json');
  await fs.writeFile(pathToWrite, `${JSON.stringify(value, null, 2)}\n`);
}
async function writeAudio(dataRoot: string, name: string, bytes: Uint8Array): Promise<string> {
  const target = path.join(dataRoot, 'white-noise', name);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, bytes);
  return target;
}
async function readBytes(filePath: string): Promise<Uint8Array> {
  return new Uint8Array(await fs.readFile(filePath));
}
async function recoveredFiles(dataRoot: string): Promise<{ dir: string; names: string[] }[]> {
  const audioDir = path.join(dataRoot, 'white-noise');
  const dirs = (await fs.readdir(audioDir)).filter((name) => name.startsWith('recovered-')).sort();
  return Promise.all(dirs.map(async (dir) => ({ dir, names: (await fs.readdir(path.join(audioDir, dir))).sort() })));
}
async function removeDirLink(linkPath: string): Promise<void> {
  try {
    await fs.rmdir(linkPath);
  } catch {
    await fs.rm(linkPath, { recursive: true, force: true }).catch(() => undefined);
  }
}

describe('白噪音存储与 IPC', () => {
  let dataRoot: string;
  let stores: WhiteNoiseStore[];
  let outsideDirs: string[];
  let links: string[];

  beforeEach(async () => {
    dataRoot = await createTempDir('study-white-noise-test-');
    stores = [];
    outsideDirs = [];
    links = [];
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const store of stores) await store.dispose().catch(() => undefined);
    for (const link of links) await removeDirLink(link);
    for (const dir of outsideDirs) await removeTempDir(dir);
    await removeTempDir(dataRoot);
  });

  async function makeOutside(): Promise<string> {
    const dir = await createTempDir('study-white-noise-outside-');
    outsideDirs.push(dir);
    return dir;
  }

  async function makeDirLink(target: string, linkPath: string): Promise<void> {
    await fs.symlink(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    links.push(linkPath);
  }

  async function openStore(
    options: Omit<OpenWhiteNoiseStoreOptions, 'dataRoot'> = {}
  ): Promise<WhiteNoiseStore> {
    const store = await openWhiteNoiseStore({ dataRoot, ...options });
    stores.push(store);
    return store;
  }

  it('空数据目录返回空快照且不强制创建 manifest', async () => {
    const store = await openStore();
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    expect(await pathExists(path.join(dataRoot, 'white-noise.json'))).toBe(false);
  });

  it('导入 WAV/OGG 多文件：规范化名称、落盘音频与 manifest，重启后可读且内容一致', async () => {
    const ids = ['wn_a', 'wn_b'];
    const store = await openStore({
      makeId: () => ids.shift() ?? 'wn_extra',
      now: () => new Date(FIXED_NOW)
    });
    const wavBytes = makeWavBytes('rain');
    const oggBytes = makeOggBytes('wind');
    const result = await store.importWhiteNoiseFiles({
      files: [
        { name: 'C:\\音乐\\雨声.wav', bytes: wavBytes },
        { name: '  风声.ogg  ', bytes: oggBytes }
      ]
    });

    expect(result.importedIds).toEqual(['wn_a', 'wn_b']);
    expect(result.skipped).toEqual([]);
    const tracks = result.snapshot.tracks;
    expect(tracks).toEqual([
      { id: 'wn_a', name: '雨声.wav', extension: '.wav', mimeType: 'audio/wav', size: wavBytes.byteLength, importedAt: FIXED_NOW },
      { id: 'wn_b', name: '风声.ogg', extension: '.ogg', mimeType: 'audio/ogg', size: oggBytes.byteLength, importedAt: FIXED_NOW }
    ]);
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks });
    const manifest = JSON.parse(await fs.readFile(path.join(dataRoot, 'white-noise.json'), 'utf8')) as {
      version: number;
      tracks: WhiteNoiseTrack[];
    };
    expect(manifest).toEqual({ version: 1, tracks });
    expect(new Uint8Array(await fs.readFile(path.join(dataRoot, 'white-noise', 'wn_a.wav')))).toEqual(wavBytes);
    expect(new Uint8Array(await fs.readFile(path.join(dataRoot, 'white-noise', 'wn_b.ogg')))).toEqual(oggBytes);

    await store.dispose();
    const reopened = await openStore();
    const audio = await reopened.readWhiteNoiseAudio({ id: 'wn_a' });
    expect(audio).toMatchObject({ id: 'wn_a', name: '雨声.wav', mimeType: 'audio/wav' });
    expect(audio.bytes).toEqual(wavBytes);
  });

  it('非法文件与超限文件进入 skipped，不影响已有列表，空批次不写 manifest', async () => {
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    const first = await store.importWhiteNoiseFiles({
      files: [{ name: 'rain.wav', bytes: makeWavBytes() }]
    });
    const existing = first.snapshot.tracks;
    expect(existing).toHaveLength(1);

    const tooLarge = new Uint8Array(WHITE_NOISE_MAX_FILE_BYTES + 1);
    tooLarge.set(encoder('RIFF'), 0);
    tooLarge.set(encoder('WAVE'), 8);

    const result = await store.importWhiteNoiseFiles({
      files: [
        { name: 'notes.txt', bytes: encoder('hello') },
        { name: 'empty.wav', bytes: new Uint8Array(0) },
        { name: 'fake.wav', bytes: encoder('this is not a wav file') },
        { name: 'huge.wav', bytes: tooLarge },
        { name: '../bad.wav', bytes: { length: 4 } as unknown as Uint8Array },
        { name: 'ok.ogg', bytes: makeOggBytes() }
      ]
    });

    expect(result.importedIds).toHaveLength(1);
    expect(result.snapshot.tracks).toHaveLength(2);
    expect(result.snapshot.tracks[0]).toEqual(existing[0]);
    expect(result.skipped).toEqual([
      { name: 'notes.txt', reason: WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat },
      { name: 'empty.wav', reason: WHITE_NOISE_IMPORT_MESSAGES.emptyFile },
      { name: 'fake.wav', reason: WHITE_NOISE_IMPORT_MESSAGES.invalidAudio },
      { name: 'huge.wav', reason: WHITE_NOISE_IMPORT_MESSAGES.fileTooLarge },
      { name: 'bad.wav', reason: WHITE_NOISE_IMPORT_MESSAGES.unreadableFile }
    ]);

    const manifestBefore = await fs.readFile(path.join(dataRoot, 'white-noise.json'), 'utf8');
    const emptyResult = await store.importWhiteNoiseFiles({ files: [] });
    expect(emptyResult).toEqual({ snapshot: await store.getWhiteNoiseSnapshot(), importedIds: [], skipped: [] });
    expect(await fs.readFile(path.join(dataRoot, 'white-noise.json'), 'utf8')).toBe(manifestBefore);
  });

  it('单批超过 50 个文件时超出部分进入 skipped tooManyFiles', async () => {
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    const files = Array.from({ length: WHITE_NOISE_MAX_BATCH_FILES + 1 }, (_, index) => ({
      name: `track-${index}.wav`,
      bytes: makeWavBytes(`x${index}`)
    }));
    const result = await store.importWhiteNoiseFiles({ files });
    expect(result.importedIds).toHaveLength(WHITE_NOISE_MAX_BATCH_FILES);
    expect(result.snapshot.tracks).toHaveLength(WHITE_NOISE_MAX_BATCH_FILES);
    expect(result.skipped).toEqual([
      { name: 'track-50.wav', reason: WHITE_NOISE_IMPORT_MESSAGES.tooManyFiles }
    ]);
  });

  it('单批总大小超过 200 MB 的后续条目进入 skipped，前序合法条目仍导入', async () => {
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    const big = new Uint8Array(WHITE_NOISE_MAX_FILE_BYTES);
    big.set(encoder('RIFF'), 0);
    big.set(encoder('WAVE'), 8);
    const audioDir = path.join(dataRoot, 'white-noise');
    const realWriteFile = fs.writeFile.bind(fs);
    const spy = vi.spyOn(fs, 'writeFile').mockImplementation(((
      filePath: unknown,
      data: unknown,
      options?: unknown
    ) => {
      if (typeof filePath === 'string' && path.dirname(filePath) === audioDir && filePath.endsWith('.tmp')) {
        return (realWriteFile as (p: string, d: Uint8Array, o?: unknown) => Promise<void>)(
          filePath,
          makeWavBytes('stub'),
          options
        );
      }
      return (realWriteFile as (p: unknown, d: unknown, o?: unknown) => Promise<void>)(filePath, data, options);
    }) as typeof fs.writeFile);
    try {
      const result = await store.importWhiteNoiseFiles({
        files: [
          { name: 'a.wav', bytes: big },
          { name: 'b.wav', bytes: big },
          { name: 'c.wav', bytes: big },
          { name: 'd.wav', bytes: big },
          { name: 'e.wav', bytes: makeWavBytes('small') }
        ]
      });
      expect(result.importedIds).toHaveLength(4);
      const limit = WHITE_NOISE_MAX_FILE_BYTES;
      expect(result.snapshot.tracks.map((track) => track.size)).toEqual([limit, limit, limit, limit]);
      expect(result.skipped).toEqual([
        { name: 'e.wav', reason: WHITE_NOISE_IMPORT_MESSAGES.batchTooLarge }
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it('拒绝无效的导入请求形状', async () => {
    const store = await openStore();
    await expect(store.importWhiteNoiseFiles(null as never)).rejects.toThrow('导入请求无效');
    await expect(store.importWhiteNoiseFiles({ files: 'x' } as never)).rejects.toThrow('导入请求无效');
  });

  it('makeId 返回非法路径或不安全字符时回退为安全唯一 id', async () => {
    const customIds = ['../evil', 'wn_dup', 'wn_dup'];
    const store = await openStore({
      makeId: () => customIds.shift() ?? 'bad/id',
      now: () => new Date(FIXED_NOW)
    });
    const result = await store.importWhiteNoiseFiles({
      files: [
        { name: 'one.wav', bytes: makeWavBytes('1') },
        { name: 'two.wav', bytes: makeWavBytes('2') },
        { name: 'three.wav', bytes: makeWavBytes('3') }
      ]
    });
    const ids = result.snapshot.tracks.map((track) => track.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids[1]).toBe('wn_dup');
    for (const id of ids) {
      expect(id).toMatch(/^wn_[A-Za-z0-9_-]+$/);
      expect(id).not.toContain('..');
    }
    for (const track of result.snapshot.tracks) {
      expect(await pathExists(path.join(dataRoot, 'white-noise', `${track.id}${track.extension}`))).toBe(true);
    }
  });

  it('并发导入通过内部队列串行落盘，不丢失任何条目', async () => {
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    const [first, second] = await Promise.all([
      store.importWhiteNoiseFiles({ files: [{ name: 'a.wav', bytes: makeWavBytes('a') }] }),
      store.importWhiteNoiseFiles({ files: [{ name: 'b.ogg', bytes: makeOggBytes('b') }] })
    ]);
    expect(first.importedIds).toHaveLength(1);
    expect(second.importedIds).toHaveLength(1);
    const snapshot = await store.getWhiteNoiseSnapshot();
    expect(snapshot.tracks.map((track) => track.name).sort()).toEqual(['a.wav', 'b.ogg']);
    const manifest = JSON.parse(await fs.readFile(path.join(dataRoot, 'white-noise.json'), 'utf8')) as {
      tracks: WhiteNoiseTrack[];
    };
    expect(manifest.tracks).toEqual(snapshot.tracks);
  });

  it('音频写入失败进入 skipped 且不留文件，其它条目仍可导入', async () => {
    let failNextAudio = false;
    const store = await openStore({
      makeId: sequentialIds(),
      now: () => new Date(FIXED_NOW),
      hooks: {
        beforeWrite(kind) {
          if (kind === 'audio' && failNextAudio) {
            failNextAudio = false;
            throw new Error('注入音频写失败');
          }
        }
      }
    });
    const first = await store.importWhiteNoiseFiles({
      files: [{ name: 'keep.wav', bytes: makeWavBytes('keep') }]
    });
    expect(first.importedIds).toEqual(['wn_1']);
    failNextAudio = true;
    const result = await store.importWhiteNoiseFiles({
      files: [
        { name: 'broken.wav', bytes: makeWavBytes('broken') },
        { name: 'ok.ogg', bytes: makeOggBytes('ok') }
      ]
    });
    expect(result.importedIds).toEqual(['wn_3']);
    expect(result.skipped).toEqual([{ name: 'broken.wav', reason: '写入音频文件失败' }]);
    expect(result.snapshot.tracks.map((track) => track.id)).toEqual(['wn_1', 'wn_3']);
    expect((await fs.readdir(path.join(dataRoot, 'white-noise'))).sort()).toEqual([
      'wn_1.wav',
      'wn_3.ogg'
    ]);
    const manifest = JSON.parse(await fs.readFile(path.join(dataRoot, 'white-noise.json'), 'utf8')) as {
      tracks: WhiteNoiseTrack[];
    };
    expect(manifest.tracks.map((track) => track.id)).toEqual(['wn_1', 'wn_3']);
  });

  it('清单写入失败时回滚本批新音频并保留原清单与已有文件', async () => {
    let failManifest = false;
    const store = await openStore({
      makeId: sequentialIds(),
      now: () => new Date(FIXED_NOW),
      hooks: {
        beforeWrite(kind) {
          if (kind === 'manifest' && failManifest) throw new Error('注入清单写失败');
        }
      }
    });
    const first = await store.importWhiteNoiseFiles({
      files: [{ name: 'old.wav', bytes: makeWavBytes('old') }]
    });
    const oldTrack = first.snapshot.tracks[0]!;
    const audioDir = path.join(dataRoot, 'white-noise');
    const oldPath = path.join(audioDir, `${oldTrack.id}${oldTrack.extension}`);
    const oldBytes = await fs.readFile(oldPath);
    const manifestPath = path.join(dataRoot, 'white-noise.json');
    const manifestBefore = await fs.readFile(manifestPath, 'utf8');
    failManifest = true;
    await expect(
      store.importWhiteNoiseFiles({
        files: [
          { name: 'new-a.wav', bytes: makeWavBytes('a') },
          { name: 'new-b.ogg', bytes: makeOggBytes('b') }
        ]
      })
    ).rejects.toThrow('保存白噪音清单失败，请重试');
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [oldTrack] });
    expect(await fs.readFile(manifestPath, 'utf8')).toBe(manifestBefore);
    expect(await fs.readFile(oldPath)).toEqual(oldBytes);
    expect(await fs.readdir(audioDir)).toEqual(['wn_1.wav']);
  });

  it('删除条目会更新 manifest、删除音频文件；缺失文件仍可删除；不存在或非法请求报错且列表不变', async () => {
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    const imported = await store.importWhiteNoiseFiles({
      files: [
        { name: 'a.wav', bytes: makeWavBytes('a') },
        { name: 'b.ogg', bytes: makeOggBytes('b') }
      ]
    });
    const [first, second] = imported.snapshot.tracks as [WhiteNoiseTrack, WhiteNoiseTrack];
    expect(await store.deleteWhiteNoiseTrack({ id: first.id })).toEqual({ tracks: [second] });
    expect(await pathExists(path.join(dataRoot, 'white-noise', `${first.id}${first.extension}`))).toBe(false);
    expect(await pathExists(path.join(dataRoot, 'white-noise', `${second.id}${second.extension}`))).toBe(true);
    const manifest = JSON.parse(await fs.readFile(path.join(dataRoot, 'white-noise.json'), 'utf8')) as {
      tracks: WhiteNoiseTrack[];
    };
    expect(manifest.tracks).toEqual([second]);

    await expect(store.deleteWhiteNoiseTrack({ id: 'wn_missing' })).rejects.toThrow('音频不存在或已被删除');
    await expect(store.deleteWhiteNoiseTrack(null as never)).rejects.toThrow('删除请求无效');
    await expect(store.deleteWhiteNoiseTrack({ id: '   ' })).rejects.toThrow('删除请求无效');
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [second] });

    await fs.rm(path.join(dataRoot, 'white-noise', `${second.id}${second.extension}`));
    expect(await store.deleteWhiteNoiseTrack({ id: second.id })).toEqual({ tracks: [] });
  });

  it('读取音频校验 id、文件存在性与大小并在读取前拒绝不一致/超限文件', async () => {
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    const imported = await store.importWhiteNoiseFiles({
      files: [{ name: 'a.wav', bytes: makeWavBytes('abc') }]
    });
    const track = imported.snapshot.tracks[0]!;
    const audioDir = path.join(dataRoot, 'white-noise');
    const filePath = path.join(audioDir, `${track.id}${track.extension}`);
    await fs.rm(filePath);
    await expect(store.readWhiteNoiseAudio({ id: track.id })).rejects.toThrow('音频文件不存在，请删除后重新导入');
    await expect(store.readWhiteNoiseAudio({ id: '../x' })).rejects.toThrow('音频不存在或已被删除');
    await store.deleteWhiteNoiseTrack({ id: track.id });
    await expect(store.readWhiteNoiseAudio({ id: track.id })).rejects.toThrow('音频不存在或已被删除');
    await expect(store.readWhiteNoiseAudio(null as never)).rejects.toThrow('读取音频请求无效');
    await expect(store.readWhiteNoiseAudio({ id: '' })).rejects.toThrow('读取音频请求无效');

    const diskBytes = makeWavBytes('disk');
    await fs.writeFile(path.join(audioDir, 'wn_mismatch.wav'), diskBytes);
    await fs.writeFile(path.join(audioDir, 'wn_zero.wav'), diskBytes);
    await fs.writeFile(path.join(audioDir, 'wn_huge.wav'), diskBytes);
    const mismatchTrack: WhiteNoiseTrack = {
      id: 'wn_mismatch', name: 'mismatch.wav', extension: '.wav',
      mimeType: 'audio/wav', size: diskBytes.byteLength + 99, importedAt: FIXED_NOW
    };
    await writeManifest(dataRoot, {
      version: 1,
      tracks: [
        { ...mismatchTrack, id: 'wn_zero', name: 'zero.wav', size: 0 },
        { ...mismatchTrack, id: 'wn_huge', name: 'huge.wav', size: WHITE_NOISE_MAX_FILE_BYTES + 1 },
        mismatchTrack
      ]
    });
    const limited = await openStore();
    await expect(limited.readWhiteNoiseAudio({ id: 'wn_zero' })).rejects.toThrow('音频文件内容为空');
    await expect(limited.readWhiteNoiseAudio({ id: 'wn_huge' })).rejects.toThrow('音频文件超过 50 MB 上限');
    const realReadFile = fs.readFile.bind(fs);
    const calls: string[] = [];
    const spy = vi.spyOn(fs, 'readFile').mockImplementation(((
      filePath: unknown,
      ...rest: unknown[]
    ) => {
      calls.push(String(filePath));
      return (realReadFile as (...args: unknown[]) => Promise<unknown>)(filePath, ...rest);
    }) as typeof fs.readFile);
    try {
      await expect(limited.readWhiteNoiseAudio({ id: 'wn_mismatch' })).rejects.toThrow(
        '音频文件大小与记录不一致'
      );
    } finally {
      spy.mockRestore();
    }
    expect(calls).not.toContain(path.join(audioDir, 'wn_mismatch.wav'));
  });

  it('损坏 JSON、结构非法与未知版本先备份原始字节，再写回规范化空清单', async () => {
    const manifestPath = path.join(dataRoot, 'white-noise.json');
    await fs.writeFile(path.join(dataRoot, backupName(1)), 'occupied-1');
    await fs.writeFile(path.join(dataRoot, backupName(2)), 'occupied-2');
    const broken = '{not valid json';
    await fs.writeFile(manifestPath, broken);
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    expect(await fs.readFile(path.join(dataRoot, backupName(3)), 'utf8')).toBe(broken);
    expect(await fs.readFile(path.join(dataRoot, backupName(1)), 'utf8')).toBe('occupied-1');
    expect(await fs.readFile(path.join(dataRoot, backupName(2)), 'utf8')).toBe('occupied-2');
    expect(JSON.parse(await fs.readFile(manifestPath, 'utf8'))).toEqual({ version: 1, tracks: [] });
    const imported = await store.importWhiteNoiseFiles({
      files: [{ name: 'ok.wav', bytes: makeWavBytes() }]
    });
    expect(imported.snapshot.tracks).toHaveLength(1);
    await store.dispose();

    const unknown = `${JSON.stringify({ version: 2, tracks: [] })}\n`;
    await fs.writeFile(manifestPath, unknown);
    const reopened = await openStore({ now: () => new Date(FIXED_NOW) });
    expect(await reopened.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    expect(await fs.readFile(path.join(dataRoot, backupName(4)), 'utf8')).toBe(unknown);
    expect(await fs.readFile(path.join(dataRoot, backupName(3)), 'utf8')).toBe(broken);
    expect(JSON.parse(await fs.readFile(manifestPath, 'utf8'))).toEqual({ version: 1, tracks: [] });
    await reopened.dispose();

    const badStructure = '{"version":1,"tracks":{}}\n';
    await fs.writeFile(manifestPath, badStructure);
    const reopenedAgain = await openStore({ now: () => new Date(FIXED_NOW) });
    expect(await reopenedAgain.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    expect(await fs.readFile(path.join(dataRoot, backupName(5)), 'utf8')).toBe(badStructure);
    expect(JSON.parse(await fs.readFile(manifestPath, 'utf8'))).toEqual({ version: 1, tracks: [] });
  });

  it('部分非法与重复条目先备份原始清单，再只写回合法去重条目', async () => {
    const audioDir = path.join(dataRoot, 'white-noise');
    await fs.mkdir(audioDir, { recursive: true });
    const validBytes = makeWavBytes('ok');
    await fs.writeFile(path.join(audioDir, 'wn_valid.wav'), validBytes);
    await fs.writeFile(path.join(dataRoot, 'evil.wav'), makeWavBytes('outside'));
    const validTrack: WhiteNoiseTrack = {
      id: 'wn_valid', name: 'valid.wav', extension: '.wav',
      mimeType: 'audio/wav', size: validBytes.byteLength, importedAt: FIXED_NOW
    };
    const polluted = {
      version: 1,
      tracks: [
        validTrack,
        { ...validTrack, name: 'duplicate.wav' },
        { ...validTrack, id: '../evil' },
        { ...validTrack, id: 'wn_bad_ext', extension: '.txt' },
        { ...validTrack, id: 'wn_empty_name', name: '   ' },
        { ...validTrack, id: 'wn_bad_size', size: -1 },
        { ...validTrack, id: 'wn_float_size', size: 1.5 },
        { ...validTrack, id: 'wn_bad_date', importedAt: 'not-a-date' },
        { ...validTrack, id: 'wn_bad_mime', mimeType: 42 },
        'garbage',
        null
      ]
    };
    const raw = `${JSON.stringify(polluted, null, 2)}\n`;
    await fs.writeFile(path.join(dataRoot, 'white-noise.json'), raw);
    const store = await openStore({ now: () => new Date(FIXED_NOW) });
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [validTrack] });
    expect(await fs.readFile(path.join(dataRoot, backupName(1)), 'utf8')).toBe(raw);
    expect(JSON.parse(await fs.readFile(path.join(dataRoot, 'white-noise.json'), 'utf8'))).toEqual({
      version: 1,
      tracks: [validTrack]
    });
    expect((await store.readWhiteNoiseAudio({ id: 'wn_valid' })).bytes).toEqual(validBytes);
    await expect(store.readWhiteNoiseAudio({ id: '../evil' })).rejects.toThrow('音频不存在或已被删除');
    expect(await pathExists(path.join(dataRoot, 'evil.wav'))).toBe(true);
  });

  it('损坏 JSON 恢复时备份并规范化清单，但已有音频被隔离保留且重启后仍完整', async () => {
    const audioDir = path.join(dataRoot, 'white-noise'), dirName = 'recovered-2026-12-22T080000000Z';
    const savedBytes = makeWavBytes('saved');
    await writeAudio(dataRoot, 'wn_saved.wav', savedBytes);
    await fs.writeFile(path.join(audioDir, 'stray.tmp'), 'temp');
    const manifestPath = path.join(dataRoot, 'white-noise.json'), broken = '{not valid json';
    await fs.writeFile(manifestPath, broken);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = await openStore({ now: () => new Date(FIXED_NOW) });
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    expect(await fs.readFile(path.join(dataRoot, backupName(1)), 'utf8')).toBe(broken);
    expect(JSON.parse(await fs.readFile(manifestPath, 'utf8'))).toEqual({ version: 1, tracks: [] });
    expect(await recoveredFiles(dataRoot)).toEqual([{ dir: dirName, names: ['wn_saved.wav'] }]);
    expect(await pathExists(path.join(audioDir, 'wn_saved.wav'))).toBe(false);
    expect(await readBytes(path.join(audioDir, dirName, 'wn_saved.wav'))).toEqual(savedBytes);
    expect(warn.mock.calls.flat().join(' ')).toContain(dirName);
    await store.dispose();
    const reopened = await openStore({ now: () => new Date(FIXED_NOW) });
    expect(await reopened.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    expect(await readBytes(path.join(audioDir, dirName, 'wn_saved.wav'))).toEqual(savedBytes);
    expect((await fs.readdir(audioDir)).sort()).toEqual([dirName]);
  });

  it.each([
    ['未知版本', JSON.stringify({ version: 2, tracks: [] })],
    ['结构非法', '{"version":1,"tracks":{}}']
  ])('%s 清单恢复时隔离已有音频并记录告警', async (_label, raw) => {
    const bytes = makeOggBytes('kept');
    await writeAudio(dataRoot, 'wn_old.ogg', bytes);
    await fs.writeFile(path.join(dataRoot, 'white-noise.json'), raw);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = await openStore({ now: () => new Date(FIXED_NOW) });
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    expect(await fs.readFile(path.join(dataRoot, backupName(1)), 'utf8')).toBe(raw);
    expect(JSON.parse(await fs.readFile(path.join(dataRoot, 'white-noise.json'), 'utf8'))).toEqual({ version: 1, tracks: [] });
    const recovered = await recoveredFiles(dataRoot);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]!.names).toEqual(['wn_old.ogg']);
    expect(await readBytes(path.join(dataRoot, 'white-noise', recovered[0]!.dir, 'wn_old.ogg'))).toEqual(bytes);
    expect(warn).toHaveBeenCalled();
  });

  it('部分非法与重复条目恢复时合法音频留在 active，非法/重复/孤儿音频进入 recovered 且重启后保留', async () => {
    const validBytes = makeWavBytes('valid'), dupBytes = makeOggBytes('dup');
    const badBytes = makeWavBytes('bad'), orphanBytes = makeWavBytes('orphan');
    const audioFiles: [string, Uint8Array][] = [
      ['wn_valid.wav', validBytes], ['wn_valid.ogg', dupBytes], ['wn_bad_name.wav', badBytes], ['wn_orphan.wav', orphanBytes]
    ];
    for (const [name, bytes] of audioFiles) await writeAudio(dataRoot, name, bytes);
    const validTrack: WhiteNoiseTrack = {
      id: 'wn_valid', name: 'valid.wav', extension: '.wav',
      mimeType: 'audio/wav', size: validBytes.byteLength, importedAt: FIXED_NOW
    };
    const polluted = [validTrack, { ...validTrack, extension: '.ogg', mimeType: 'audio/ogg' }, { ...validTrack, id: 'wn_bad_name', name: '   ' }];
    const raw = `${JSON.stringify({ version: 1, tracks: polluted }, null, 2)}\n`;
    await fs.writeFile(path.join(dataRoot, 'white-noise.json'), raw);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = await openStore({ now: () => new Date(FIXED_NOW) });
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [validTrack] });
    expect(await fs.readFile(path.join(dataRoot, backupName(1)), 'utf8')).toBe(raw);
    expect(JSON.parse(await fs.readFile(path.join(dataRoot, 'white-noise.json'), 'utf8'))).toEqual({ version: 1, tracks: [validTrack] });
    expect(await readBytes(path.join(dataRoot, 'white-noise', 'wn_valid.wav'))).toEqual(validBytes);
    const recovered = await recoveredFiles(dataRoot);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]!.names).toEqual(['wn_bad_name.wav', 'wn_orphan.wav', 'wn_valid.ogg']);
    for (const [name, bytes] of [['wn_valid.ogg', dupBytes], ['wn_bad_name.wav', badBytes], ['wn_orphan.wav', orphanBytes]] as const) {
      expect(await readBytes(path.join(dataRoot, 'white-noise', recovered[0]!.dir, name))).toEqual(bytes);
    }
    expect(warn).toHaveBeenCalled();
    await store.dispose();
    const reopened = await openStore({ now: () => new Date(FIXED_NOW) });
    expect(await reopened.getWhiteNoiseSnapshot()).toEqual({ tracks: [validTrack] });
    expect((await reopened.readWhiteNoiseAudio({ id: 'wn_valid' })).bytes).toEqual(validBytes);
    expect(await recoveredFiles(dataRoot)).toEqual(recovered);
  });

  it('清单缺失但已有音频时不创建清单、不删除并隔离保留，后续导入重启后旧音频仍在', async () => {
    const oldBytes = makeWavBytes('legacy'), manifestPath = path.join(dataRoot, 'white-noise.json');
    await writeAudio(dataRoot, 'wn_legacy.wav', oldBytes);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = await openStore({ now: () => new Date(FIXED_NOW) });
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    expect(await pathExists(manifestPath)).toBe(false);
    expect(await pathExists(path.join(dataRoot, 'white-noise', 'wn_legacy.wav'))).toBe(false);
    const recovered = await recoveredFiles(dataRoot);
    expect(recovered).toHaveLength(1);
    const recoveredPath = path.join(dataRoot, 'white-noise', recovered[0]!.dir, 'wn_legacy.wav');
    expect(await readBytes(recoveredPath)).toEqual(oldBytes);
    expect(warn).toHaveBeenCalled();
    await store.dispose();
    const reopened = await openStore({ now: () => new Date(FIXED_NOW) });
    expect(await pathExists(manifestPath)).toBe(false);
    expect(await recoveredFiles(dataRoot)).toEqual(recovered);
    const imported = await reopened.importWhiteNoiseFiles({ files: [{ name: 'new.wav', bytes: makeWavBytes('new') }] });
    await reopened.dispose();

    const finalStore = await openStore({ now: () => new Date(FIXED_NOW) });
    expect(await finalStore.getWhiteNoiseSnapshot()).toEqual(imported.snapshot);
    expect((await finalStore.readWhiteNoiseAudio({ id: imported.importedIds[0]! })).bytes).toEqual(makeWavBytes('new'));
    expect(await recoveredFiles(dataRoot)).toEqual(recovered);
    expect(await readBytes(recoveredPath)).toEqual(oldBytes);
  });

  it('隔离重命名失败时拒绝启动且不删除原音频，解除故障后重试成功隔离', async () => {
    const bytes = makeWavBytes('saved');
    const originalPath = await writeAudio(dataRoot, 'wn_saved.wav', bytes);
    const manifestPath = path.join(dataRoot, 'white-noise.json'), broken = '{broken';
    await fs.writeFile(manifestPath, broken);
    const realRename = fs.rename.bind(fs);
    let failQuarantine = true;
    const renameSpy = vi.spyOn(fs, 'rename').mockImplementation(((from: unknown, to: unknown) => {
      if (failQuarantine && typeof to === 'string' && to.includes('recovered-')) {
        failQuarantine = false;
        return Promise.reject(new Error('注入隔离移动失败'));
      }
      return realRename(from as string, to as string);
    }) as typeof fs.rename);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(openStore({ now: () => new Date(FIXED_NOW) })).rejects.toThrow(/隔离.*注入隔离移动失败/);
    expect(await readBytes(originalPath)).toEqual(bytes);
    expect(await fs.readFile(manifestPath, 'utf8')).toBe(broken);
    const store = await openStore({ now: () => new Date(FIXED_NOW) });
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    expect(JSON.parse(await fs.readFile(manifestPath, 'utf8'))).toEqual({ version: 1, tracks: [] });
    expect(await pathExists(originalPath)).toBe(false);
    const recovered = await recoveredFiles(dataRoot);
    const withFile = recovered.find((entry) => entry.names.includes('wn_saved.wav'));
    expect(withFile).toBeDefined();
    expect(await readBytes(path.join(dataRoot, 'white-noise', withFile!.dir, 'wn_saved.wav'))).toEqual(bytes);
    expect(warn).toHaveBeenCalled();
  });

  it('备份失败或规范化写回失败时拒绝启动、不覆盖原清单且不删除已隔离音频', async () => {
    const manifestPath = path.join(dataRoot, 'white-noise.json'), broken = 'not json at all';
    const audioPath = await writeAudio(dataRoot, 'wn_audio.wav', makeWavBytes('x'));
    await fs.writeFile(manifestPath, broken);
    const backupHook: WhiteNoiseStoreHooks = {
      beforeBackup() {
        throw new Error('注入备份失败');
      }
    };
    await expect(
      openStore({ hooks: backupHook, now: () => new Date(FIXED_NOW) })
    ).rejects.toThrow(/无法备份白噪音清单.*注入备份失败/);
    expect(await fs.readFile(manifestPath, 'utf8')).toBe(broken);
    expect((await fs.readdir(dataRoot)).filter((name) => name.includes('.bak-'))).toEqual([]);
    expect(await pathExists(audioPath)).toBe(true);
    const writeHook: WhiteNoiseStoreHooks = {
      beforeWrite(kind) {
        if (kind === 'manifest') throw new Error('注入清单写失败');
      }
    };
    await expect(
      openStore({ hooks: writeHook, now: () => new Date(FIXED_NOW) })
    ).rejects.toThrow('注入清单写失败');
    expect(await fs.readFile(manifestPath, 'utf8')).toBe(broken);
    expect(await fs.readFile(path.join(dataRoot, backupName(1)), 'utf8')).toBe(broken);
    expect(await pathExists(audioPath)).toBe(false);
    expect((await recoveredFiles(dataRoot)).some((entry) => entry.names.includes('wn_audio.wav'))).toBe(true);
  });

  it('备份名 100 次冲突时抛出可读错误且原清单不变', async () => {
    const manifestPath = path.join(dataRoot, 'white-noise.json');
    const broken = '{broken';
    await fs.writeFile(manifestPath, broken);
    for (let attempt = 1; attempt <= 100; attempt += 1) {
      await fs.writeFile(path.join(dataRoot, backupName(attempt)), `old-${attempt}`);
    }
    await expect(openStore({ now: () => new Date(FIXED_NOW) })).rejects.toThrow(
      /无法备份白噪音清单.*备份文件名冲突过多/
    );
    expect(await fs.readFile(manifestPath, 'utf8')).toBe(broken);
    expect(await fs.readFile(path.join(dataRoot, backupName(1)), 'utf8')).toBe('old-1');
    expect(await fs.readFile(path.join(dataRoot, backupName(100)), 'utf8')).toBe('old-100');
    expect(
      (await fs.readdir(dataRoot)).filter((name) => name.startsWith('white-noise.json.bak-'))
    ).toHaveLength(100);
  });

  it('启动对账清理孤儿音频与残留临时文件，保留清单引用文件与 recovered 隔离目录', async () => {
    const audioDir = path.join(dataRoot, 'white-noise');
    await fs.mkdir(audioDir, { recursive: true });
    const keepBytes = makeWavBytes('keep');
    await fs.writeFile(path.join(audioDir, 'wn_keep.wav'), keepBytes);
    await fs.writeFile(path.join(audioDir, 'wn_orphan.wav'), makeWavBytes('orphan'));
    await fs.writeFile(path.join(audioDir, 'wn_keep.wav.123.456.abcd.tmp'), 'temp');
    await fs.writeFile(path.join(audioDir, 'stray.tmp'), 'temp2');
    await fs.writeFile(path.join(audioDir, 'notes.txt'), 'keep unrelated');
    const recoveredBytes = makeWavBytes('recovered');
    await writeAudio(dataRoot, 'recovered-old/wn_saved.wav', recoveredBytes);
    const track: WhiteNoiseTrack = {
      id: 'wn_keep', name: 'keep.wav', extension: '.wav',
      mimeType: 'audio/wav', size: keepBytes.byteLength, importedAt: FIXED_NOW
    };
    await writeManifest(dataRoot, { version: 1, tracks: [track] });
    const store = await openStore({ now: () => new Date(FIXED_NOW) });
    expect((await fs.readdir(audioDir)).sort()).toEqual(['notes.txt', 'recovered-old', 'wn_keep.wav']);
    expect(await store.readWhiteNoiseAudio({ id: 'wn_keep' })).toMatchObject({ bytes: keepBytes });
    expect(await readBytes(path.join(audioDir, 'recovered-old', 'wn_saved.wav'))).toEqual(recoveredBytes);
  });

  it('white-noise 目录为符号链接/junction 时拒绝打开且不触碰外部目录', async () => {
    const outside = await makeOutside();
    const victim = path.join(outside, 'victim.wav');
    await fs.writeFile(victim, 'outside');
    await makeDirLink(outside, path.join(dataRoot, 'white-noise'));
    await expect(openStore()).rejects.toThrow(/符号链接|重解析点/);
    expect(await fs.readFile(victim, 'utf8')).toBe('outside');
    expect(await pathExists(path.join(dataRoot, 'white-noise.json'))).toBe(false);
  });

  it('white-noise.json 为符号链接/junction 时拒绝打开，运行中替换也为拒绝写入并回滚', async () => {
    const outside = await makeOutside();
    const victim = path.join(outside, 'keep.txt');
    await fs.writeFile(victim, 'outside');
    const manifestPath = path.join(dataRoot, 'white-noise.json');
    await makeDirLink(outside, manifestPath);
    await expect(openStore()).rejects.toThrow(/符号链接|重解析点/);
    expect(await fs.readFile(victim, 'utf8')).toBe('outside');
    expect((await fs.readdir(dataRoot)).filter((name) => name.includes('.bak-'))).toEqual([]);
    await fs.rmdir(manifestPath);
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    await makeDirLink(outside, manifestPath);
    await expect(
      store.importWhiteNoiseFiles({ files: [{ name: 'new.wav', bytes: makeWavBytes('new') }] })
    ).rejects.toThrow(/符号链接|重解析点/);
    expect(await fs.readFile(victim, 'utf8')).toBe('outside');
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    expect(await fs.readdir(path.join(dataRoot, 'white-noise'))).toEqual([]);
  });

  it('音频文件被替换为 junction 时读取、删除与再次启动均拒绝且外部文件不受影响', async () => {
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    const imported = await store.importWhiteNoiseFiles({
      files: [{ name: 'a.wav', bytes: makeWavBytes('a') }]
    });
    const track = imported.snapshot.tracks[0]!;
    const audioPath = path.join(dataRoot, 'white-noise', `${track.id}${track.extension}`);
    const outside = await makeOutside();
    const victim = path.join(outside, 'victim.wav');
    await fs.writeFile(victim, 'outside-audio');
    await fs.rm(audioPath);
    await makeDirLink(outside, audioPath);
    await expect(store.readWhiteNoiseAudio({ id: track.id })).rejects.toThrow(/符号链接|重解析点/);
    await expect(store.deleteWhiteNoiseTrack({ id: track.id })).rejects.toThrow(/符号链接|重解析点/);
    expect((await store.getWhiteNoiseSnapshot()).tracks).toEqual([track]);
    expect(await fs.readFile(victim, 'utf8')).toBe('outside-audio');
    await store.dispose();
    await expect(openStore({ now: () => new Date(FIXED_NOW) })).rejects.toThrow(/符号链接|重解析点/);
    expect(await fs.readFile(victim, 'utf8')).toBe('outside-audio');
  });

  it('导入时音频写入路径为 junction 时拒绝写入且不触碰外部目录', async () => {
    const store = await openStore({ makeId: () => 'wn_link', now: () => new Date(FIXED_NOW) });
    const outside = await makeOutside();
    const victim = path.join(outside, 'victim.wav');
    await fs.writeFile(victim, 'outside-write');
    await makeDirLink(outside, path.join(dataRoot, 'white-noise', 'wn_link.wav'));
    await expect(
      store.importWhiteNoiseFiles({ files: [{ name: 'a.wav', bytes: makeWavBytes('a') }] })
    ).rejects.toThrow(/符号链接|重解析点/);
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    expect(await fs.readFile(victim, 'utf8')).toBe('outside-write');
    expect(await pathExists(path.join(dataRoot, 'white-noise.json'))).toBe(false);
  });

  it('dispose 等待队列排空后拒绝后续操作且幂等', async () => {
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    const imported = await store.importWhiteNoiseFiles({
      files: [{ name: 'a.wav', bytes: makeWavBytes('a') }]
    });
    const id = imported.snapshot.tracks[0]!.id;
    await Promise.all([store.dispose(), store.dispose()]);
    await expect(store.dispose()).resolves.toBeUndefined();
    await expect(store.getWhiteNoiseSnapshot()).rejects.toThrow('白噪音存储已关闭');
    await expect(
      store.importWhiteNoiseFiles({ files: [{ name: 'b.wav', bytes: makeWavBytes('b') }] })
    ).rejects.toThrow('白噪音存储已关闭');
    await expect(store.deleteWhiteNoiseTrack({ id })).rejects.toThrow('白噪音存储已关闭');
    await expect(store.readWhiteNoiseAudio({ id })).rejects.toThrow('白噪音存储已关闭');
  });

  it('IPC 注册四个固定白噪音通道，拒绝不受信任来源且可信来源可驱动真实存储', async () => {
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    const untrusted = createFakeIpcMain();
    registerWhiteNoiseIpc(untrusted.ipcMain, store, { isTrustedSender: () => false });
    const whiteNoiseChannels = [
      IPC_CHANNELS.getWhiteNoiseSnapshot,
      IPC_CHANNELS.importWhiteNoiseFiles,
      IPC_CHANNELS.deleteWhiteNoiseTrack,
      IPC_CHANNELS.readWhiteNoiseAudio
    ];
    expect(untrusted.channels).toEqual(whiteNoiseChannels);
    for (const channel of whiteNoiseChannels) {
      await expect(untrusted.invoke(channel, { id: 'x' })).rejects.toThrow('拒绝来自不受信任来源的请求');
    }
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    expect(await pathExists(path.join(dataRoot, 'white-noise.json'))).toBe(false);

    const trusted = createFakeIpcMain();
    registerWhiteNoiseIpc(trusted.ipcMain, store, { isTrustedSender: () => true });
    const api = createWorkbenchApi(trusted.invoke);
    expect(await api.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    const imported = await api.importWhiteNoiseFiles({
      files: [{ name: 'rain.wav', bytes: makeWavBytes('rain') }]
    });
    const id = imported.importedIds[0]!;
    const audio = await api.readWhiteNoiseAudio({ id });
    expect(audio.bytes).toEqual(makeWavBytes('rain'));
    expect(audio.name).toBe('rain.wav');
    expect(await api.deleteWhiteNoiseTrack({ id })).toEqual({ tracks: [] });
  });
});
