import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerWhiteNoiseIpc } from '../../src/main/backend/white-noise-ipc';
import {
  openWhiteNoiseStore,
  type WhiteNoiseStore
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

async function writeManifest(dataRoot: string, value: unknown): Promise<void> {
  await fs.writeFile(path.join(dataRoot, 'white-noise.json'), `${JSON.stringify(value, null, 2)}\n`);
}

describe('白噪音存储与 IPC', () => {
  let dataRoot: string;
  let stores: WhiteNoiseStore[];

  beforeEach(async () => {
    dataRoot = await createTempDir('study-white-noise-test-');
    stores = [];
  });

  afterEach(async () => {
    for (const store of stores) {
      await store.dispose().catch(() => undefined);
    }
    await removeTempDir(dataRoot);
  });

  async function openStore(
    options: { makeId?: () => string; now?: () => Date } = {}
  ): Promise<WhiteNoiseStore> {
    const store = await openWhiteNoiseStore({
      dataRoot,
      ...(options.makeId ? { makeId: options.makeId } : {}),
      ...(options.now ? { now: options.now } : {})
    });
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
      {
        id: 'wn_a',
        name: '雨声.wav',
        extension: '.wav',
        mimeType: 'audio/wav',
        size: wavBytes.byteLength,
        importedAt: FIXED_NOW
      },
      {
        id: 'wn_b',
        name: '风声.ogg',
        extension: '.ogg',
        mimeType: 'audio/ogg',
        size: oggBytes.byteLength,
        importedAt: FIXED_NOW
      }
    ]);
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks });

    const manifest = JSON.parse(
      await fs.readFile(path.join(dataRoot, 'white-noise.json'), 'utf8')
    ) as { version: number; tracks: WhiteNoiseTrack[] };
    expect(manifest).toEqual({ version: 1, tracks });

    const wavPath = path.join(dataRoot, 'white-noise', 'wn_a.wav');
    const oggPath = path.join(dataRoot, 'white-noise', 'wn_b.ogg');
    expect(new Uint8Array(await fs.readFile(wavPath))).toEqual(wavBytes);
    expect(new Uint8Array(await fs.readFile(oggPath))).toEqual(oggBytes);

    await store.dispose();
    const reopened = await openStore();
    expect(await reopened.getWhiteNoiseSnapshot()).toEqual({ tracks });
    const audio = await reopened.readWhiteNoiseAudio({ id: 'wn_a' });
    expect(audio.id).toBe('wn_a');
    expect(audio.name).toBe('雨声.wav');
    expect(audio.mimeType).toBe('audio/wav');
    expect(audio.bytes).toBeInstanceOf(Uint8Array);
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
    expect(ids.filter((id) => id !== 'wn_dup')).toHaveLength(2);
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
    const manifest = JSON.parse(
      await fs.readFile(path.join(dataRoot, 'white-noise.json'), 'utf8')
    ) as { tracks: WhiteNoiseTrack[] };
    expect(manifest.tracks).toEqual(snapshot.tracks);
  });

  it('manifest 写入失败时清理本批新音频文件并保留原有列表', async () => {
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    const paths = path.join(dataRoot, 'white-noise.json');
    await fs.mkdir(paths, { recursive: true });

    await expect(
      store.importWhiteNoiseFiles({ files: [{ name: 'new.wav', bytes: makeWavBytes() }] })
    ).rejects.toThrow('保存白噪音清单失败，请重试');

    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    const audioDir = path.join(dataRoot, 'white-noise');
    expect(await pathExists(audioDir) ? await fs.readdir(audioDir) : []).toEqual([]);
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

    const afterFirstDelete = await store.deleteWhiteNoiseTrack({ id: first.id });
    expect(afterFirstDelete.tracks).toEqual([second]);
    expect(await pathExists(path.join(dataRoot, 'white-noise', `${first.id}${first.extension}`))).toBe(false);
    expect(await pathExists(path.join(dataRoot, 'white-noise', `${second.id}${second.extension}`))).toBe(true);
    const manifest = JSON.parse(
      await fs.readFile(path.join(dataRoot, 'white-noise.json'), 'utf8')
    ) as { tracks: WhiteNoiseTrack[] };
    expect(manifest.tracks).toEqual([second]);

    await expect(store.deleteWhiteNoiseTrack({ id: 'wn_missing' })).rejects.toThrow(
      '音频不存在或已被删除'
    );
    await expect(store.deleteWhiteNoiseTrack(null as never)).rejects.toThrow('删除请求无效');
    await expect(store.deleteWhiteNoiseTrack({ id: '   ' })).rejects.toThrow('删除请求无效');
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [second] });

    await fs.rm(path.join(dataRoot, 'white-noise', `${second.id}${second.extension}`));
    expect(await store.deleteWhiteNoiseTrack({ id: second.id })).toEqual({ tracks: [] });
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
  });

  it('读取音频校验 id 与文件大小/存在性，拒绝路径穿越与非法请求', async () => {
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    const imported = await store.importWhiteNoiseFiles({
      files: [{ name: 'a.wav', bytes: makeWavBytes('abc') }]
    });
    const track = imported.snapshot.tracks[0]!;
    const filePath = path.join(dataRoot, 'white-noise', `${track.id}${track.extension}`);

    await fs.rm(filePath);
    await expect(store.readWhiteNoiseAudio({ id: track.id })).rejects.toThrow(
      '音频文件不存在，请删除后重新导入'
    );
    await expect(store.readWhiteNoiseAudio({ id: '../x' })).rejects.toThrow('音频不存在或已被删除');
    await expect(store.readWhiteNoiseAudio({ id: track.id })).rejects.toThrow(
      '音频文件不存在，请删除后重新导入'
    );
    await store.deleteWhiteNoiseTrack({ id: track.id });
    await expect(store.readWhiteNoiseAudio({ id: track.id })).rejects.toThrow('音频不存在或已被删除');
    await expect(store.readWhiteNoiseAudio(null as never)).rejects.toThrow('读取音频请求无效');
    await expect(store.readWhiteNoiseAudio({ id: '' })).rejects.toThrow('读取音频请求无效');

    // 手工构造 size 为 0 与超过上限的 manifest 条目（配以实际音频文件）验证读取限制。
    const zeroId = 'wn_zero';
    const hugeId = 'wn_huge';
    await fs.writeFile(
      path.join(dataRoot, 'white-noise', `${zeroId}.wav`),
      makeWavBytes('zero')
    );
    await fs.writeFile(
      path.join(dataRoot, 'white-noise', `${hugeId}.wav`),
      makeWavBytes('huge')
    );
    await writeManifest(dataRoot, {
      version: 1,
      tracks: [
        {
          id: zeroId,
          name: 'zero.wav',
          extension: '.wav',
          mimeType: 'audio/wav',
          size: 0,
          importedAt: FIXED_NOW
        },
        {
          id: hugeId,
          name: 'huge.wav',
          extension: '.wav',
          mimeType: 'audio/wav',
          size: WHITE_NOISE_MAX_FILE_BYTES + 1,
          importedAt: FIXED_NOW
        }
      ]
    });
    const limited = await openStore();
    await expect(limited.readWhiteNoiseAudio({ id: zeroId })).rejects.toThrow('音频文件内容为空');
    await expect(limited.readWhiteNoiseAudio({ id: hugeId })).rejects.toThrow('音频文件超过 50 MB 上限');
  });

  it('损坏或结构非法的 manifest 会被隔离改名并以空列表启动，之后可正常导入', async () => {
    const manifestPath = path.join(dataRoot, 'white-noise.json');
    await fs.writeFile(manifestPath, '{not valid json');

    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    expect(await pathExists(manifestPath)).toBe(false);
    const entries = await fs.readdir(dataRoot);
    const corruptNames = entries.filter((name) => name.startsWith('white-noise.json.corrupt-'));
    expect(corruptNames).toHaveLength(1);
    expect(await fs.readFile(path.join(dataRoot, corruptNames[0]!), 'utf8')).toBe('{not valid json');

    const imported = await store.importWhiteNoiseFiles({
      files: [{ name: 'ok.wav', bytes: makeWavBytes() }]
    });
    expect(imported.snapshot.tracks).toHaveLength(1);
    expect(await pathExists(manifestPath)).toBe(true);
    await store.dispose();

    await fs.writeFile(manifestPath, JSON.stringify({ version: 2, tracks: [] }));
    const reopened = await openStore();
    expect(await reopened.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });
    const corruptAfter = (await fs.readdir(dataRoot)).filter((name) =>
      name.startsWith('white-noise.json.corrupt-')
    );
    expect(corruptAfter).toHaveLength(2);
  });

  it('加载 manifest 时逐项校验并丢弃非法、重复与路径越界条目', async () => {
    const audioDir = path.join(dataRoot, 'white-noise');
    await fs.mkdir(audioDir, { recursive: true });
    const validTrack: WhiteNoiseTrack = {
      id: 'wn_valid',
      name: 'valid.wav',
      extension: '.wav',
      mimeType: 'audio/wav',
      size: 16,
      importedAt: FIXED_NOW
    };
    await fs.writeFile(path.join(audioDir, 'wn_valid.wav'), makeWavBytes('ok'));
    await writeManifest(dataRoot, {
      version: 1,
      tracks: [
        validTrack,
        { ...validTrack, id: 'wn_valid', name: 'duplicate.wav' },
        { ...validTrack, id: '../evil' },
        { ...validTrack, id: 'wn_bad_ext', extension: '.txt' },
        { ...validTrack, id: 'wn_empty_name', name: '   ' },
        { ...validTrack, id: 'wn_bad_size', size: -1 },
        { ...validTrack, id: 'wn_float_size', size: 1.5 },
        { ...validTrack, id: 'wn_bad_date', importedAt: 'not-a-date' },
        { ...validTrack, id: 'wn_bad_mime', mimeType: 42 },
        { ...validTrack, id: 'wn_bad_name', name: 42 },
        'garbage',
        null
      ]
    });
    await fs.writeFile(path.join(dataRoot, 'evil.wav'), makeWavBytes('outside'));

    const store = await openStore();
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [validTrack] });
    const audio = await store.readWhiteNoiseAudio({ id: 'wn_valid' });
    expect(audio.bytes).toEqual(makeWavBytes('ok'));
    await expect(store.readWhiteNoiseAudio({ id: '../evil' })).rejects.toThrow('音频不存在或已被删除');
  });

  it('dispose 等待队列排空后拒绝后续操作且幂等', async () => {
    const store = await openStore({ makeId: sequentialIds(), now: () => new Date(FIXED_NOW) });
    const imported = await store.importWhiteNoiseFiles({
      files: [{ name: 'a.wav', bytes: makeWavBytes() }]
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
      await expect(untrusted.invoke(channel, { id: 'x' })).rejects.toThrow(
        '拒绝来自不受信任来源的请求'
      );
    }
    expect(await store.getWhiteNoiseSnapshot()).toEqual({ tracks: [] });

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
    const afterDelete = await api.deleteWhiteNoiseTrack({ id });
    expect(afterDelete.tracks).toEqual([]);
  });
});
