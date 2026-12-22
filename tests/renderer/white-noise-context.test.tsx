// @vitest-environment jsdom
import { StrictMode, type ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WhiteNoiseProvider,
  useWhiteNoiseController
} from '../../src/renderer/white-noise/WhiteNoiseContext';
import { createWhiteNoiseController } from '../../src/renderer/white-noise/controller';
import type { WorkbenchApi } from '../../src/shared/contract';
import {
  WHITE_NOISE_DEFAULT_VOLUME,
  WHITE_NOISE_IMPORT_MESSAGES,
  WHITE_NOISE_MAX_FILE_BYTES,
  type DeleteWhiteNoiseTrackRequest,
  type ImportWhiteNoiseFilesRequest,
  type ReadWhiteNoiseAudioRequest,
  type WhiteNoiseAudioContent,
  type WhiteNoiseImportResult,
  type WhiteNoiseSnapshot,
  type WhiteNoiseTrack
} from '../../src/shared/white-noise';
import {
  FakeAudioContext,
  installFakeAudioContext,
  resetFakeAudioContext,
  type FakeAudioContextOptions
} from '../helpers/fake-web-audio';

let audioOptions: FakeAudioContextOptions = {};
class TestAudioContext extends FakeAudioContext {
  constructor() { super(audioOptions); }
}
beforeEach(() => {
  audioOptions = {};
  resetFakeAudioContext();
  installFakeAudioContext(TestAudioContext);
});
afterEach(() => {
  cleanup();
  resetFakeAudioContext();
});

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
interface Deferred<T> { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void; }
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function makeTrack(id: string): WhiteNoiseTrack {
  return { id, name: `${id}.mp3`, extension: '.mp3', mimeType: 'audio/mpeg', size: 4, importedAt: '2026-12-22T00:00:00.000Z' };
}
function audioContent(id: string): WhiteNoiseAudioContent {
  return { id, name: `${id}.mp3`, mimeType: 'audio/mpeg', bytes: new Uint8Array([1, 2, 3, 4]) };
}
function makeFile(name: string, bytes: number[] = [1, 2, 3, 4]): File {
  return new File([new Uint8Array(bytes)], name, { type: 'audio/mpeg' });
}
function sourceCount(): number {
  return FakeAudioContext.instances.reduce((total, ctx) => total + ctx.bufferSources.length, 0);
}
const t1 = makeTrack('t1');
const t2 = makeTrack('t2');
const t3 = makeTrack('t3');

function createApiStub() {
  const getWhiteNoiseSnapshot = vi.fn(async (): Promise<WhiteNoiseSnapshot> => ({ tracks: [] }));
  const importWhiteNoiseFiles = vi.fn(async (_input: ImportWhiteNoiseFilesRequest): Promise<WhiteNoiseImportResult> => ({
    snapshot: { tracks: [] }, importedIds: [], skipped: []
  }));
  const deleteWhiteNoiseTrack = vi.fn(async (_input: DeleteWhiteNoiseTrackRequest): Promise<WhiteNoiseSnapshot> => ({ tracks: [] }));
  const readWhiteNoiseAudio = vi.fn(async (input: ReadWhiteNoiseAudioRequest): Promise<WhiteNoiseAudioContent> => audioContent(input.id));
  const api = { getWhiteNoiseSnapshot, importWhiteNoiseFiles, deleteWhiteNoiseTrack, readWhiteNoiseAudio } as unknown as WorkbenchApi;
  return { api, getWhiteNoiseSnapshot, importWhiteNoiseFiles, deleteWhiteNoiseTrack, readWhiteNoiseAudio };
}

function mount(api: WorkbenchApi, strict = false) {
  return renderHook(() => useWhiteNoiseController(), {
    wrapper: ({ children }: { children: ReactNode }) => {
      const tree = <WhiteNoiseProvider api={api}>{children}</WhiteNoiseProvider>;
      return strict ? <StrictMode>{tree}</StrictMode> : tree;
    }
  });
}
async function mountReady(api: WorkbenchApi, strict = false) {
  const view = mount(api, strict);
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  return view;
}
async function playAndWait(view: ReturnType<typeof mount>): Promise<void> {
  await act(async () => { view.result.current.play(); await flush(); });
  await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
}

describe('WhiteNoiseContext', () => {
  it('在 WhiteNoiseProvider 外使用 useWhiteNoiseController 会抛出明确错误', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => renderHook(() => useWhiteNoiseController())).toThrow('useWhiteNoiseController 必须在 WhiteNoiseProvider 内使用');
    spy.mockRestore();
  });

  it('初始加载成功：loading 结束后载入曲目并自动选第一条，默认音量 60', async () => {
    const stub = createApiStub();
    const snapshotDeferred = deferred<WhiteNoiseSnapshot>();
    stub.getWhiteNoiseSnapshot.mockReturnValueOnce(snapshotDeferred.promise);
    const view = mount(stub.api);
    expect(view.result.current).toMatchObject({
      loading: true, tracks: [], selectedId: null, selectedTrack: null,
      volume: WHITE_NOISE_DEFAULT_VOLUME, isPlaying: false, starting: false,
      busy: false, error: null, errorKind: null
    });

    await act(async () => { snapshotDeferred.resolve({ tracks: [t1, t2] }); await flush(); });
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1', 't2']);
    expect(view.result.current.selectedId).toBe('t1');
    expect(view.result.current.selectedTrack?.id).toBe('t1');
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.errorKind).toBeNull();
    expect(stub.getWhiteNoiseSnapshot).toHaveBeenCalledTimes(1);
  });

  it('加载失败设置 errorKind=load 与可读错误，retry 重新加载并支持空错误兜底', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot
      .mockRejectedValueOnce(new Error('db locked'))
      .mockRejectedValueOnce(new Error(''))
      .mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    expect(view.result.current.error).toContain('读取白噪音列表失败');
    expect(view.result.current.error).toContain('db locked');
    expect(view.result.current.errorKind).toBe('load');
    expect(view.result.current.tracks).toEqual([]);

    await act(async () => { view.result.current.retry(); await flush(); });
    await waitFor(() => expect(view.result.current.error).toBe('读取白噪音列表失败，请重试'));
    expect(view.result.current.errorKind).toBe('load');
    expect(view.result.current.loading).toBe(false);
    expect(stub.getWhiteNoiseSnapshot).toHaveBeenCalledTimes(2);

    await act(async () => { view.result.current.retry(); await flush(); });
    await waitFor(() => expect(view.result.current.tracks).toHaveLength(1));
    expect(view.result.current.selectedId).toBe('t1');
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.errorKind).toBeNull();
    expect(view.result.current.loading).toBe(false);
    expect(stub.getWhiteNoiseSnapshot).toHaveBeenCalledTimes(3);
  });

  it('importFiles 多文件成功导入：更新列表、自动选中第一条并显示成功提示', async () => {
    const stub = createApiStub();
    const view = await mountReady(stub.api);
    stub.importWhiteNoiseFiles.mockResolvedValueOnce({
      snapshot: { tracks: [t1, t2] }, importedIds: ['t1', 't2'], skipped: []
    });
    await act(async () => {
      await view.result.current.importFiles([makeFile('rain.mp3', [1, 2, 3]), makeFile('ocean.wav', [4, 5])]);
    });
    expect(stub.importWhiteNoiseFiles).toHaveBeenCalledTimes(1);
    const request = stub.importWhiteNoiseFiles.mock.calls[0]![0];
    expect(request.files.map((file) => file.name)).toEqual(['rain.mp3', 'ocean.wav']);
    expect(request.files.every((file) => file.bytes instanceof Uint8Array)).toBe(true);
    expect(Array.from(request.files[0]!.bytes)).toEqual([1, 2, 3]);
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1', 't2']);
    expect(view.result.current.selectedTrack?.id).toBe('t1');
    expect(view.result.current.importNotice).toBe('已导入 2 首音频');
    expect(view.result.current).toMatchObject({ error: null, errorKind: null, busy: false });
    expect(FakeAudioContext.instances).toHaveLength(0);
  });

  it('全部预检拒绝时显示准确中文提示且不调用 API、已有列表不变，可关闭提示', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    const unsupported = { name: 'notes.txt', size: 12 } as unknown as File;
    const oversized = { name: 'huge.mp3', size: WHITE_NOISE_MAX_FILE_BYTES + 1 } as unknown as File;
    await act(async () => { await view.result.current.importFiles([unsupported, oversized]); });

    expect(stub.importWhiteNoiseFiles).not.toHaveBeenCalled();
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1']);
    expect(view.result.current.selectedId).toBe('t1');
    expect(view.result.current).toMatchObject({ error: null, errorKind: null, busy: false });
    const notice = view.result.current.importNotice ?? '';
    expect(notice).toContain('本批没有导入任何音频');
    expect(notice).not.toContain('未导入任何音频');
    expect(notice).toContain('notes.txt');
    expect(notice).toContain(WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat);
    expect(notice).toContain('huge.mp3');
    expect(notice).toContain(WHITE_NOISE_IMPORT_MESSAGES.fileTooLarge);
    act(() => view.result.current.dismissImportNotice());
    expect(view.result.current.importNotice).toBeNull();
  });

  it('超过单次数量上限时跳过超出部分并显示可读原因', async () => {
    const stub = createApiStub();
    const view = await mountReady(stub.api);
    const files = Array.from({ length: 51 }, (_, index) => makeFile(`track-${index}.mp3`, [1]));
    const importedTracks = Array.from({ length: 50 }, (_, index) => makeTrack(`t${index}`));
    stub.importWhiteNoiseFiles.mockResolvedValueOnce({
      snapshot: { tracks: importedTracks }, importedIds: importedTracks.map((track) => track.id), skipped: []
    });
    await act(async () => { await view.result.current.importFiles(files); });
    expect(stub.importWhiteNoiseFiles).toHaveBeenCalledTimes(1);
    expect(stub.importWhiteNoiseFiles.mock.calls[0]![0].files).toHaveLength(50);
    expect(view.result.current.tracks).toHaveLength(50);
    expect(view.result.current.selectedId).toBe('t0');
    const notice = view.result.current.importNotice ?? '';
    expect(notice).toContain('已导入 50 首');
    expect(notice).toContain('跳过 1 个');
    expect(notice).toContain('track-50.mp3');
    expect(notice).toContain(WHITE_NOISE_IMPORT_MESSAGES.tooManyFiles);
  });

  it('合并预检、读取失败与 API skipped 为准确提示（最多列 3 个）', async () => {
    const stub = createApiStub();
    const view = await mountReady(stub.api);
    stub.importWhiteNoiseFiles.mockResolvedValueOnce({
      snapshot: { tracks: [t1] }, importedIds: ['t1'],
      skipped: [{ name: 'c.mp3', reason: WHITE_NOISE_IMPORT_MESSAGES.invalidAudio }]
    });
    const bad1 = { name: 'bad1.txt', size: 1 } as unknown as File;
    const bad2 = { name: 'bad2.txt', size: 1 } as unknown as File;
    const broken = makeFile('broken.mp3', [3]);
    Object.defineProperty(broken, 'arrayBuffer', { value: () => Promise.reject(new Error('io error')) });
    await act(async () => {
      await view.result.current.importFiles([makeFile('a.mp3', [1]), makeFile('b.mp3', [2]), bad1, bad2, broken]);
    });

    expect(stub.importWhiteNoiseFiles.mock.calls[0]![0].files.map((file) => file.name)).toEqual(['a.mp3', 'b.mp3']);
    const notice = view.result.current.importNotice ?? '';
    expect(notice).toContain('已导入 1 首');
    expect(notice).toContain('跳过 4 个');
    expect(notice).toContain('bad1.txt');
    expect(notice).toContain('bad2.txt');
    expect(notice).toContain(WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat);
    expect(notice).toContain('broken.mp3');
    expect(notice).toContain(WHITE_NOISE_IMPORT_MESSAGES.unreadableFile);
    expect(notice).not.toContain('c.mp3');
    expect(view.result.current).toMatchObject({ error: null, errorKind: null });
  });

  it('导入 IPC 失败记 errorKind=import 并保留列表与文件，retry 仅重试导入不触发播放', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1, t2] });
    const view = await mountReady(stub.api);
    stub.importWhiteNoiseFiles
      .mockRejectedValueOnce(new Error('磁盘已满'))
      .mockResolvedValueOnce({ snapshot: { tracks: [t1, t2, t3] }, importedIds: ['t3'], skipped: [] });
    await act(async () => { await view.result.current.importFiles([makeFile('rain.mp3', [1, 2, 3])]); });
    expect(view.result.current.error).toContain('导入白噪音失败');
    expect(view.result.current.error).toContain('磁盘已满');
    expect(view.result.current.errorKind).toBe('import');
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1', 't2']);
    expect(view.result.current).toMatchObject({ selectedId: 't1', importNotice: null, busy: false });
    expect(stub.readWhiteNoiseAudio).not.toHaveBeenCalled();
    expect(FakeAudioContext.instances).toHaveLength(0);

    await act(async () => { view.result.current.retry(); await flush(); });
    await waitFor(() => expect(view.result.current.tracks).toHaveLength(3));
    expect(stub.importWhiteNoiseFiles).toHaveBeenCalledTimes(2);
    const retried = stub.importWhiteNoiseFiles.mock.calls[1]![0];
    expect(retried.files.map((file) => file.name)).toEqual(['rain.mp3']);
    expect(Array.from(retried.files[0]!.bytes)).toEqual([1, 2, 3]);
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1', 't2', 't3']);
    expect(view.result.current).toMatchObject({
      selectedId: 't1', importNotice: '已导入 1 首音频', error: null, errorKind: null, busy: false
    });
    expect(stub.readWhiteNoiseAudio).not.toHaveBeenCalled();
    expect(FakeAudioContext.instances).toHaveLength(0);

    stub.importWhiteNoiseFiles.mockRejectedValueOnce(new Error(''));
    await act(async () => { await view.result.current.importFiles([makeFile('dry.mp3', [4])]); });
    expect(view.result.current).toMatchObject({ error: '导入白噪音失败，请重试', errorKind: 'import' });
    expect(view.result.current.tracks).toHaveLength(3);
    expect(stub.importWhiteNoiseFiles).toHaveBeenCalledTimes(3);

    act(() => view.result.current.dismissError());
    expect(view.result.current).toMatchObject({ error: null, errorKind: null });
    await act(async () => { view.result.current.retry(); await flush(); });
    expect(stub.importWhiteNoiseFiles).toHaveBeenCalledTimes(3);
    expect(stub.readWhiteNoiseAudio).not.toHaveBeenCalled();
  });

  it('全部不可读文件记 errorKind=import 并保留文件，retry 重新读取同一文件并成功导入', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    const file = makeFile('broken.mp3', [1, 2, 3]);
    const arrayBuffer = vi.fn()
      .mockRejectedValueOnce(new Error('io error'))
      .mockResolvedValueOnce(new Uint8Array([1, 2, 3]).buffer);
    Object.defineProperty(file, 'arrayBuffer', { value: arrayBuffer });
    await act(async () => { await view.result.current.importFiles([file]); });

    expect(stub.importWhiteNoiseFiles).not.toHaveBeenCalled();
    expect(view.result.current.error).toContain('读取音频文件失败');
    expect(view.result.current.error).toContain('broken.mp3');
    expect(view.result.current.error).toContain(WHITE_NOISE_IMPORT_MESSAGES.unreadableFile);
    expect(view.result.current).toMatchObject({ errorKind: 'import', busy: false });
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1']);

    stub.importWhiteNoiseFiles.mockResolvedValueOnce({
      snapshot: { tracks: [t1, t2] }, importedIds: ['t2'], skipped: []
    });
    await act(async () => { view.result.current.retry(); await flush(); });
    await waitFor(() => expect(view.result.current.tracks).toHaveLength(2));
    expect(arrayBuffer).toHaveBeenCalledTimes(2);
    const request = stub.importWhiteNoiseFiles.mock.calls[0]![0];
    expect(request.files.map((item) => item.name)).toEqual(['broken.mp3']);
    expect(Array.from(request.files[0]!.bytes)).toEqual([1, 2, 3]);
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1', 't2']);
    expect(view.result.current).toMatchObject({
      selectedId: 't1', importNotice: '已导入 1 首音频', error: null, errorKind: null, busy: false
    });
  });

  it('未播放选择不读取音频不创建 AudioContext；播放中切曲会换源且不挂起上下文', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1, t2] });
    const view = await mountReady(stub.api);
    act(() => view.result.current.selectTrack('t2'));
    expect(view.result.current).toMatchObject({ selectedId: 't2', selectedTrack: { id: 't2' } });
    expect(stub.readWhiteNoiseAudio).not.toHaveBeenCalled();
    expect(FakeAudioContext.instances).toHaveLength(0);
    act(() => view.result.current.selectTrack('missing'));
    expect(view.result.current.selectedId).toBe('t2');

    await playAndWait(view);
    expect(stub.readWhiteNoiseAudio).toHaveBeenCalledWith({ id: 't2' });
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.gains[0]!.gain.value).toBe(0.6);

    await act(async () => { view.result.current.selectTrack('t1'); await flush(); });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    await waitFor(() => expect(ctx.bufferSources).toHaveLength(2));
    expect(stub.readWhiteNoiseAudio).toHaveBeenCalledWith({ id: 't1' });
    expect(view.result.current).toMatchObject({ selectedId: 't1', starting: false });
    expect(ctx.bufferSources[0]!.stoppedAt).toHaveLength(1);
    expect(ctx.bufferSources[0]!.disconnected).toBe(true);
    expect(ctx.gains[0]!.disconnected).toBe(true);
    expect(ctx.bufferSources[1]!.startedAt).toHaveLength(1);
    expect(ctx.gains[1]!.gain.value).toBe(0.6);
    expect(ctx.gains[1]!.disconnected).toBe(false);
    expect(ctx.suspendCalls).toBe(0);
    expect(ctx.resumeCalls).toBe(0);
    expect(ctx.state).toBe('running');
  });

  it('play 启动期间 starting=true/busy=false/isPlaying=false，仅在 player.play 成功后 isPlaying=true', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    const readDeferred = deferred<WhiteNoiseAudioContent>();
    stub.readWhiteNoiseAudio.mockReturnValueOnce(readDeferred.promise);
    act(() => view.result.current.play());
    expect(view.result.current).toMatchObject({ isPlaying: false, starting: true, busy: false });
    await waitFor(() => expect(stub.readWhiteNoiseAudio).toHaveBeenCalledWith({ id: 't1' }));
    expect(view.result.current.starting).toBe(true);
    expect(sourceCount()).toBe(0);

    await act(async () => { readDeferred.resolve(audioContent('t1')); await flush(); });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    expect(view.result.current).toMatchObject({ starting: false, busy: false, error: null });
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.bufferSources[0]!.startedAt).toHaveLength(1);
    expect(ctx.gains[0]!.gain.value).toBe(0.6);
  });

  it('读取音频失败时 isPlaying=false、errorKind=play，retry 重新播放', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    stub.readWhiteNoiseAudio.mockRejectedValueOnce(new Error('文件丢失'));
    await act(async () => { view.result.current.play(); await flush(); });
    await waitFor(() => expect(view.result.current.error).not.toBeNull());
    expect(view.result.current.error).toContain('读取音频失败');
    expect(view.result.current.error).toContain('文件丢失');
    expect(view.result.current).toMatchObject({
      isPlaying: false, starting: false, busy: false, errorKind: 'play', selectedId: 't1'
    });
    expect(sourceCount()).toBe(0);

    await act(async () => { view.result.current.retry(); await flush(); });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    expect(view.result.current).toMatchObject({ error: null, errorKind: null });
    expect(stub.readWhiteNoiseAudio).toHaveBeenCalledTimes(2);
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.bufferSources[0]!.startedAt).toHaveLength(1);
    expect(ctx.gains[0]!.gain.value).toBe(0.6);
  });

  it('解码失败时不假播放（errorKind=play + 可读错误），修复后 retry 可播放', async () => {
    audioOptions.decodeImpl = () => Promise.reject(new Error('unsupported codec'));
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    await act(async () => { view.result.current.play(); await flush(); });
    await waitFor(() => expect(view.result.current.error).not.toBeNull());
    expect(view.result.current.error).toBe('无法解码音频文件，请确认格式受支持且文件未损坏');
    expect(view.result.current).toMatchObject({
      isPlaying: false, starting: false, busy: false, errorKind: 'play'
    });
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.bufferSources).toHaveLength(0);
    expect(ctx.decodedInputs).toHaveLength(1);

    audioOptions.decodeImpl = undefined;
    await act(async () => { view.result.current.retry(); await flush(); });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    expect(view.result.current).toMatchObject({ error: null, errorKind: null });
    expect(stub.readWhiteNoiseAudio).toHaveBeenCalledTimes(2);
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.bufferSources[0]!.startedAt).toHaveLength(1);
    expect(ctx.decodedInputs).toHaveLength(2);
  });

  it('暂停/恢复命中解码缓存不再读取音频，setVolume 同步到播放器增益', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    await playAndWait(view);
    const ctx = FakeAudioContext.instances[0]!;
    const gain0 = ctx.gains[0]!;
    expect(gain0.gain.value).toBe(0.6);
    expect(stub.readWhiteNoiseAudio).toHaveBeenCalledTimes(1);
    expect(ctx.decodedInputs).toHaveLength(1);

    for (const [input, volume, gain] of [[35, 35, 0.35], [0, 0, 0], [100, 100, 1], [150, 100, 1], [-5, 0, 0]] as const) {
      act(() => view.result.current.setVolume(input));
      expect(view.result.current.volume).toBe(volume);
      expect(gain0.gain.value).toBe(gain);
    }

    act(() => view.result.current.toggle());
    expect(view.result.current.isPlaying).toBe(false);
    expect(ctx.bufferSources[0]!.stoppedAt).toHaveLength(1);
    expect(ctx.bufferSources[0]!.disconnected).toBe(true);
    expect(gain0.disconnected).toBe(true);
    await waitFor(() => expect(ctx.state).toBe('suspended'));
    expect(ctx.suspendCalls).toBe(1);

    act(() => view.result.current.setVolume(40));
    expect(view.result.current.volume).toBe(40);
    await act(async () => { view.result.current.toggle(); await flush(); });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.gains[1]!.gain.value).toBe(0.4);
    expect(ctx.bufferSources[1]!.startedAt).toHaveLength(1);
    expect(stub.readWhiteNoiseAudio).toHaveBeenCalledTimes(1);
    expect(ctx.decodedInputs).toHaveLength(1);

    act(() => view.result.current.pause());
    expect(view.result.current.isPlaying).toBe(false);
    await waitFor(() => expect(ctx.state).toBe('suspended'));
    expect(view.result.current.selectedId).toBe('t1');
  });

  it('删除当前播放曲目会立即停止播放、更新列表并 fallback 到相邻曲目', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1, t2, t3] });
    const view = await mountReady(stub.api);
    await playAndWait(view);
    const ctx = FakeAudioContext.instances[0]!;
    const source = ctx.bufferSources[0]!;
    const gain = ctx.gains[0]!;
    stub.deleteWhiteNoiseTrack.mockResolvedValueOnce({ tracks: [t2, t3] });
    await act(async () => { view.result.current.deleteTrack('t1'); await flush(); });

    expect(source.stoppedAt).toHaveLength(1);
    expect(source.disconnected).toBe(true);
    expect(gain.disconnected).toBe(true);
    expect(view.result.current).toMatchObject({ isPlaying: false, starting: false, error: null });
    await waitFor(() => expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t2', 't3']));
    expect(view.result.current).toMatchObject({ selectedId: 't2', selectedTrack: { id: 't2' }, busy: false });
    expect(stub.deleteWhiteNoiseTrack).toHaveBeenCalledWith({ id: 't1' });
    expect(stub.readWhiteNoiseAudio).toHaveBeenCalledTimes(1);
    expect(ctx.bufferSources).toHaveLength(1);
  });

  it('删除当前播放曲目失败保留列表并记 errorKind=delete，retry 再次删除同一曲且不触发播放', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1, t2] });
    const view = await mountReady(stub.api);
    await playAndWait(view);
    const ctx = FakeAudioContext.instances[0]!;
    stub.deleteWhiteNoiseTrack
      .mockRejectedValueOnce(new Error('被占用'))
      .mockResolvedValueOnce({ tracks: [t2] });
    await act(async () => { view.result.current.deleteTrack('t1'); await flush(); });
    await waitFor(() => expect(view.result.current.error).not.toBeNull());
    expect(view.result.current.error).toContain('删除白噪音失败');
    expect(view.result.current.error).toContain('被占用');
    expect(view.result.current).toMatchObject({
      errorKind: 'delete', selectedId: 't1', isPlaying: false, starting: false, busy: false
    });
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1', 't2']);
    expect(ctx.bufferSources[0]!.stoppedAt).toHaveLength(1);

    await act(async () => { view.result.current.retry(); await flush(); });
    await waitFor(() => expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t2']));
    expect(view.result.current).toMatchObject({
      selectedId: 't2', isPlaying: false, starting: false, error: null, errorKind: null, busy: false
    });
    expect(stub.deleteWhiteNoiseTrack).toHaveBeenCalledTimes(2);
    expect(stub.deleteWhiteNoiseTrack).toHaveBeenNthCalledWith(1, { id: 't1' });
    expect(stub.deleteWhiteNoiseTrack).toHaveBeenNthCalledWith(2, { id: 't1' });
    expect(stub.readWhiteNoiseAudio).toHaveBeenCalledTimes(1);
    expect(ctx.bufferSources).toHaveLength(1);
    expect(FakeAudioContext.instances).toHaveLength(1);
  });

  it('删除非当前曲目失败或成功都不影响当前播放', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1, t2] });
    const view = await mountReady(stub.api);
    await playAndWait(view);
    const ctx = FakeAudioContext.instances[0]!;
    const source = ctx.bufferSources[0]!;

    stub.deleteWhiteNoiseTrack.mockRejectedValueOnce(new Error('暂时失败'));
    await act(async () => { view.result.current.deleteTrack('t2'); await flush(); });
    await waitFor(() => expect(view.result.current.error).not.toBeNull());
    expect(view.result.current.error).toContain('删除白噪音失败');
    expect(view.result.current).toMatchObject({ errorKind: 'delete', isPlaying: true });
    expect(source.stoppedAt).toHaveLength(0);
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1', 't2']);

    stub.deleteWhiteNoiseTrack.mockResolvedValueOnce({ tracks: [t1] });
    await act(async () => { view.result.current.deleteTrack('t2'); await flush(); });
    await waitFor(() => expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1']));
    expect(view.result.current).toMatchObject({
      selectedId: 't1', isPlaying: true, error: null, errorKind: null
    });
    expect(source.stoppedAt).toHaveLength(0);
    expect(source.disconnected).toBe(false);
    expect(ctx.suspendCalls).toBe(0);
    expect(stub.deleteWhiteNoiseTrack).toHaveBeenCalledTimes(2);
  });

  it('删除启动中的当前曲目会取消在途启动，随后到达的读取结果不产生假播放', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1, t2] });
    const view = await mountReady(stub.api);
    const readDeferred = deferred<WhiteNoiseAudioContent>();
    stub.readWhiteNoiseAudio.mockReturnValueOnce(readDeferred.promise);
    await act(async () => { view.result.current.play(); await flush(); });
    expect(view.result.current.starting).toBe(true);

    stub.deleteWhiteNoiseTrack.mockResolvedValueOnce({ tracks: [t2] });
    await act(async () => { view.result.current.deleteTrack('t1'); await flush(); });
    await waitFor(() => expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t2']));
    expect(view.result.current).toMatchObject({
      selectedId: 't2', isPlaying: false, starting: false, busy: false
    });
    await act(async () => { readDeferred.resolve(audioContent('t1')); await flush(); });
    expect(view.result.current).toMatchObject({
      isPlaying: false, starting: false, error: null, errorKind: null, selectedId: 't2'
    });
    expect(sourceCount()).toBe(0);
  });

  it('系统中断播放时 isPlaying=false、errorKind=play 并可 retry 重新播放（命中解码缓存）', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    await playAndWait(view);
    const ctx = FakeAudioContext.instances[0]!;
    const source = ctx.bufferSources[0]!;
    audioOptions.resumeImpl = () => Promise.reject(new Error('device lost'));
    act(() => { ctx.dispatchStateChange('suspended'); });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(false));
    expect(view.result.current).toMatchObject({
      starting: false, errorKind: 'play', selectedId: 't1',
      error: '音频输出被系统中断，请检查音频设备后重试'
    });
    expect(source.stoppedAt).toHaveLength(1);
    expect(source.disconnected).toBe(true);
    expect(ctx.gains[0]!.disconnected).toBe(true);

    audioOptions.resumeImpl = undefined;
    await act(async () => { view.result.current.retry(); await flush(); });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    expect(view.result.current).toMatchObject({ error: null, errorKind: null });
    expect(ctx.bufferSources).toHaveLength(2);
    expect(ctx.bufferSources[1]!.startedAt).toHaveLength(1);
    expect(ctx.resumeCalls).toBe(2);
    expect(stub.readWhiteNoiseAudio).toHaveBeenCalledTimes(1);
    expect(ctx.decodedInputs).toHaveLength(1);
  });

  it('播放中切曲先进入 starting 且 busy=false，starting 期间 toggle/pause 可取消在途启动', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1, t2] });
    const view = await mountReady(stub.api);
    await playAndWait(view);
    const ctx = FakeAudioContext.instances[0]!;
    const source0 = ctx.bufferSources[0]!;

    const firstT2 = deferred<WhiteNoiseAudioContent>();
    stub.readWhiteNoiseAudio.mockReturnValueOnce(firstT2.promise);
    act(() => view.result.current.selectTrack('t2'));
    expect(view.result.current).toMatchObject({
      selectedId: 't2', isPlaying: false, starting: true, busy: false
    });
    expect(source0.stoppedAt).toHaveLength(1);
    expect(source0.disconnected).toBe(true);
    act(() => view.result.current.toggle());
    expect(view.result.current).toMatchObject({ starting: false, isPlaying: false, selectedId: 't2' });
    await act(async () => { firstT2.resolve(audioContent('t2')); await flush(); });
    expect(view.result.current).toMatchObject({ isPlaying: false, starting: false, error: null });
    expect(ctx.bufferSources).toHaveLength(1);

    const secondT2 = deferred<WhiteNoiseAudioContent>();
    stub.readWhiteNoiseAudio.mockReturnValueOnce(secondT2.promise);
    act(() => view.result.current.play());
    expect(view.result.current).toMatchObject({ starting: true, busy: false });
    act(() => view.result.current.pause());
    expect(view.result.current).toMatchObject({ starting: false, isPlaying: false });
    await act(async () => { secondT2.resolve(audioContent('t2')); await flush(); });
    expect(view.result.current).toMatchObject({
      isPlaying: false, starting: false, error: null, errorKind: null
    });
    expect(ctx.bufferSources).toHaveLength(1);
    expect(stub.readWhiteNoiseAudio).toHaveBeenCalledTimes(3);
  });

  it('播放中切曲若新曲读取失败则停止旧源且不假播放，retry 播放新曲', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1, t2] });
    const view = await mountReady(stub.api);
    await playAndWait(view);
    const ctx = FakeAudioContext.instances[0]!;
    const source0 = ctx.bufferSources[0]!;
    stub.readWhiteNoiseAudio.mockRejectedValueOnce(new Error('新曲损坏'));
    await act(async () => { view.result.current.selectTrack('t2'); await flush(); });
    await waitFor(() => expect(view.result.current.error).not.toBeNull());
    expect(view.result.current.error).toContain('读取音频失败');
    expect(view.result.current.error).toContain('新曲损坏');
    expect(view.result.current).toMatchObject({
      selectedId: 't2', isPlaying: false, starting: false, busy: false, errorKind: 'play'
    });
    expect(source0.stoppedAt).toHaveLength(1);
    expect(source0.disconnected).toBe(true);
    expect(ctx.bufferSources).toHaveLength(1);

    await act(async () => { view.result.current.retry(); await flush(); });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    expect(view.result.current).toMatchObject({
      selectedId: 't2', error: null, errorKind: null
    });
    expect(ctx.bufferSources).toHaveLength(2);
    expect(ctx.bufferSources[1]!.startedAt).toHaveLength(1);
    expect(stub.readWhiteNoiseAudio).toHaveBeenCalledTimes(3);
  });

  it('卸载时释放播放器（关闭上下文、移除监听）', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    await playAndWait(view);
    const ctx = FakeAudioContext.instances[0]!;
    const source = ctx.bufferSources[0]!;
    expect(ctx.listenerCount('statechange')).toBe(1);
    view.unmount();
    expect(ctx.closeCalls).toBe(1);
    expect(ctx.listenerCount('statechange')).toBe(0);
    expect(source.stoppedAt).toHaveLength(1);
    expect(source.disconnected).toBe(true);
    expect(ctx.gains[0]!.disconnected).toBe(true);
  });

  it('控制器 dispose 后清空订阅，未决加载不再通知或更新快照', async () => {
    const stub = createApiStub();
    const snapshotDeferred = deferred<WhiteNoiseSnapshot>();
    stub.getWhiteNoiseSnapshot.mockReturnValueOnce(snapshotDeferred.promise);
    const controller = createWhiteNoiseController(stub.api);
    const listener = vi.fn();
    const unsubscribe = controller.subscribe(listener);
    const before = controller.getSnapshot();
    controller.dispose();
    snapshotDeferred.resolve({ tracks: [t1] });
    await flush();
    expect(listener).not.toHaveBeenCalled();
    expect(controller.getSnapshot()).toBe(before);
    expect(controller.getSnapshot().tracks).toEqual([]);
    unsubscribe();
  });

  it('卸载后未决的播放读取完成不会启动播放或抛错', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    const readDeferred = deferred<WhiteNoiseAudioContent>();
    stub.readWhiteNoiseAudio.mockReturnValueOnce(readDeferred.promise);
    await act(async () => { view.result.current.play(); await flush(); });
    expect(view.result.current.starting).toBe(true);
    view.unmount();
    await act(async () => { readDeferred.resolve(audioContent('t1')); await flush(); });
    expect(sourceCount()).toBe(0);
    expect(FakeAudioContext.instances.every((ctx) => ctx.closed)).toBe(true);
    expect(FakeAudioContext.instances.every((ctx) => ctx.listenerCount('statechange') === 0)).toBe(true);
  });

  it('StrictMode 下双挂载不泄漏上下文/监听，卸载后彻底释放', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValue({ tracks: [t1] });
    const view = await mountReady(stub.api, true);
    expect(view.result.current).toMatchObject({ selectedId: 't1' });
    await playAndWait(view);
    expect(FakeAudioContext.instances).toHaveLength(1);
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.listenerCount('statechange')).toBe(1);
    view.unmount();
    expect(ctx.closeCalls).toBe(1);
    expect(ctx.listenerCount('statechange')).toBe(0);
    expect(ctx.bufferSources[0]!.stoppedAt).toHaveLength(1);
  });
});
