// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WhiteNoiseProvider,
  useWhiteNoiseController
} from '../../src/renderer/white-noise/WhiteNoiseContext';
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
  constructor() {
    super(audioOptions);
  }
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

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTrack(id: string): WhiteNoiseTrack {
  return {
    id,
    name: `${id}.mp3`,
    extension: '.mp3',
    mimeType: 'audio/mpeg',
    size: 4,
    importedAt: '2026-12-22T00:00:00.000Z'
  };
}

function makeFile(name: string, bytes: number[] = [1, 2, 3, 4]): File {
  return new File([new Uint8Array(bytes)], name, { type: 'audio/mpeg' });
}

const t1 = makeTrack('t1');
const t2 = makeTrack('t2');
const t3 = makeTrack('t3');

function createApiStub() {
  const getWhiteNoiseSnapshot = vi.fn(
    async (): Promise<WhiteNoiseSnapshot> => ({ tracks: [] })
  );
  const importWhiteNoiseFiles = vi.fn(
    async (_input: ImportWhiteNoiseFilesRequest): Promise<WhiteNoiseImportResult> => ({
      snapshot: { tracks: [] },
      importedIds: [],
      skipped: []
    })
  );
  const deleteWhiteNoiseTrack = vi.fn(
    async (_input: DeleteWhiteNoiseTrackRequest): Promise<WhiteNoiseSnapshot> => ({ tracks: [] })
  );
  const readWhiteNoiseAudio = vi.fn(
    async (input: ReadWhiteNoiseAudioRequest): Promise<WhiteNoiseAudioContent> => ({
      id: input.id,
      name: `${input.id}.mp3`,
      mimeType: 'audio/mpeg',
      bytes: new Uint8Array([1, 2, 3, 4])
    })
  );
  const api = {
    getWhiteNoiseSnapshot,
    importWhiteNoiseFiles,
    deleteWhiteNoiseTrack,
    readWhiteNoiseAudio
  } as unknown as WorkbenchApi;
  return {
    api,
    getWhiteNoiseSnapshot,
    importWhiteNoiseFiles,
    deleteWhiteNoiseTrack,
    readWhiteNoiseAudio
  };
}

function mount(api: WorkbenchApi) {
  return renderHook(() => useWhiteNoiseController(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <WhiteNoiseProvider api={api}>{children}</WhiteNoiseProvider>
    )
  });
}

async function mountReady(api: WorkbenchApi) {
  const view = mount(api);
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  return view;
}

describe('WhiteNoiseContext', () => {
  it('在 WhiteNoiseProvider 外使用 useWhiteNoiseController 会抛出明确错误', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => renderHook(() => useWhiteNoiseController())).toThrow(
      'useWhiteNoiseController 必须在 WhiteNoiseProvider 内使用'
    );
    spy.mockRestore();
  });

  it('初始加载成功：loading 结束后载入曲目并自动选第一条，默认音量 60', async () => {
    const stub = createApiStub();
    const snapshotDeferred = deferred<WhiteNoiseSnapshot>();
    stub.getWhiteNoiseSnapshot.mockReturnValueOnce(snapshotDeferred.promise);
    const view = mount(stub.api);

    expect(view.result.current.loading).toBe(true);
    expect(view.result.current.tracks).toEqual([]);
    expect(view.result.current.selectedId).toBeNull();
    expect(view.result.current.selectedTrack).toBeNull();
    expect(view.result.current.volume).toBe(WHITE_NOISE_DEFAULT_VOLUME);
    expect(view.result.current.isPlaying).toBe(false);

    await act(async () => {
      snapshotDeferred.resolve({ tracks: [t1, t2] });
      await flush();
    });
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1', 't2']);
    expect(view.result.current.selectedId).toBe('t1');
    expect(view.result.current.selectedTrack?.id).toBe('t1');
    expect(view.result.current.error).toBeNull();
    expect(stub.getWhiteNoiseSnapshot).toHaveBeenCalledTimes(1);
  });

  it('初始加载失败设置可读错误，reload 后恢复并清除错误', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot
      .mockRejectedValueOnce(new Error('db locked'))
      .mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);

    expect(view.result.current.tracks).toEqual([]);
    expect(view.result.current.selectedId).toBeNull();
    expect(view.result.current.error).toContain('读取白噪音列表失败');
    expect(view.result.current.error).toContain('db locked');

    await act(async () => {
      view.result.current.reload();
      await flush();
    });
    await waitFor(() => expect(view.result.current.tracks).toHaveLength(1));
    expect(view.result.current.loading).toBe(false);
    expect(view.result.current.selectedId).toBe('t1');
    expect(view.result.current.error).toBeNull();
    expect(stub.getWhiteNoiseSnapshot).toHaveBeenCalledTimes(2);
  });

  it('初始加载失败后 retry 会重新加载并在无错误消息时使用可读兜底文案', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot
      .mockRejectedValueOnce(new Error(''))
      .mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    expect(view.result.current.error).toBe('读取白噪音列表失败，请重试');

    await act(async () => {
      view.result.current.retry();
      await flush();
    });
    await waitFor(() => expect(view.result.current.tracks).toHaveLength(1));
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.selectedId).toBe('t1');
    expect(stub.getWhiteNoiseSnapshot).toHaveBeenCalledTimes(2);
  });

  it('importFiles 多文件成功导入：更新列表、自动选中第一条并显示成功提示', async () => {
    const stub = createApiStub();
    const view = await mountReady(stub.api);
    stub.importWhiteNoiseFiles.mockResolvedValueOnce({
      snapshot: { tracks: [t1, t2] },
      importedIds: ['t1', 't2'],
      skipped: []
    });

    await act(async () => {
      await view.result.current.importFiles([
        makeFile('rain.mp3', [1, 2, 3]),
        makeFile('ocean.wav', [4, 5])
      ]);
    });

    expect(stub.importWhiteNoiseFiles).toHaveBeenCalledTimes(1);
    const request = stub.importWhiteNoiseFiles.mock.calls[0]![0];
    expect(request.files.map((file) => file.name)).toEqual(['rain.mp3', 'ocean.wav']);
    expect(request.files.every((file) => file.bytes instanceof Uint8Array)).toBe(true);
    expect(Array.from(request.files[0]!.bytes)).toEqual([1, 2, 3]);
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1', 't2']);
    expect(view.result.current.selectedId).toBe('t1');
    expect(view.result.current.selectedTrack?.id).toBe('t1');
    expect(view.result.current.importNotice).toBe('已导入 2 首音频');
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.busy).toBe(false);
  });

  it('全部预检拒绝时显示中文原因且不调用 API、已有列表不变', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    const unsupported = { name: 'notes.txt', size: 12 } as unknown as File;
    const oversized = { name: 'huge.mp3', size: WHITE_NOISE_MAX_FILE_BYTES + 1 } as unknown as File;

    await act(async () => {
      await view.result.current.importFiles([unsupported, oversized]);
    });

    expect(stub.importWhiteNoiseFiles).not.toHaveBeenCalled();
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1']);
    expect(view.result.current.selectedId).toBe('t1');
    expect(view.result.current.error).toBeNull();
    const notice = view.result.current.importNotice ?? '';
    expect(notice).toContain('未导入任何音频');
    expect(notice).toContain('notes.txt');
    expect(notice).toContain(WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat);
    expect(notice).toContain('huge.mp3');
    expect(notice).toContain(WHITE_NOISE_IMPORT_MESSAGES.fileTooLarge);
    expect(view.result.current.busy).toBe(false);
  });

  it('超过单次数量上限时跳过超出部分并显示可读原因', async () => {
    const stub = createApiStub();
    const view = await mountReady(stub.api);
    const files = Array.from({ length: 51 }, (_, index) => makeFile(`track-${index}.mp3`, [1]));
    const importedTracks = Array.from({ length: 50 }, (_, index) => makeTrack(`t${index}`));
    stub.importWhiteNoiseFiles.mockResolvedValueOnce({
      snapshot: { tracks: importedTracks },
      importedIds: importedTracks.map((track) => track.id),
      skipped: []
    });

    await act(async () => {
      await view.result.current.importFiles(files);
    });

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

  it('合并本地预检与 API 返回的 skipped 为可读提示（最多列 3 个）', async () => {
    const stub = createApiStub();
    const view = await mountReady(stub.api);
    stub.importWhiteNoiseFiles.mockResolvedValueOnce({
      snapshot: { tracks: [t1] },
      importedIds: ['t1'],
      skipped: [
        { name: 'b.mp3', reason: WHITE_NOISE_IMPORT_MESSAGES.invalidAudio },
        { name: 'c.mp3', reason: WHITE_NOISE_IMPORT_MESSAGES.emptyFile },
        { name: 'd.mp3', reason: WHITE_NOISE_IMPORT_MESSAGES.invalidAudio }
      ]
    });
    const bad1 = { name: 'bad1.txt', size: 1 } as unknown as File;
    const bad2 = { name: 'bad2.txt', size: 1 } as unknown as File;

    await act(async () => {
      await view.result.current.importFiles([
        makeFile('a.mp3', [1]),
        makeFile('b.mp3', [2]),
        bad1,
        bad2
      ]);
    });

    const notice = view.result.current.importNotice ?? '';
    expect(notice).toContain('已导入 1 首');
    expect(notice).toContain('跳过 5 个');
    expect(notice).toContain('bad1.txt');
    expect(notice).toContain('bad2.txt');
    expect(notice).toContain('b.mp3');
    expect(notice).toContain(WHITE_NOISE_IMPORT_MESSAGES.invalidAudio);
    expect(notice).not.toContain('c.mp3');
    expect(notice).not.toContain('d.mp3');
    expect(view.result.current.error).toBeNull();
  });

  it('导入 API 失败时设置可读错误且保留已有列表与选中', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1, t2] });
    const view = await mountReady(stub.api);
    stub.importWhiteNoiseFiles.mockRejectedValueOnce(new Error('磁盘已满'));

    await act(async () => {
      await view.result.current.importFiles([makeFile('rain.mp3', [1])]);
    });

    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1', 't2']);
    expect(view.result.current.selectedId).toBe('t1');
    expect(view.result.current.error).toContain('导入白噪音失败');
    expect(view.result.current.error).toContain('磁盘已满');
    expect(view.result.current.busy).toBe(false);

    stub.importWhiteNoiseFiles.mockRejectedValueOnce(new Error(''));
    await act(async () => {
      await view.result.current.importFiles([makeFile('rain.mp3', [1])]);
    });
    expect(view.result.current.error).toBe('导入白噪音失败，请重试');
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1', 't2']);
    expect(view.result.current.selectedId).toBe('t1');
  });

  it('读取本地文件失败时设置可读错误、不调用 API 且保留已有列表', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    const unreadable = makeFile('broken.mp3', [1, 2]);
    Object.defineProperty(unreadable, 'arrayBuffer', {
      value: () => Promise.reject(new Error('io error'))
    });

    await act(async () => {
      await view.result.current.importFiles([unreadable]);
    });

    expect(stub.importWhiteNoiseFiles).not.toHaveBeenCalled();
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1']);
    expect(view.result.current.selectedId).toBe('t1');
    expect(view.result.current.error).toContain('broken.mp3');
    expect(view.result.current.error).toContain(WHITE_NOISE_IMPORT_MESSAGES.unreadableFile);
    expect(view.result.current.busy).toBe(false);
  });

  it('未播放选择曲目不读取音频不创建 AudioContext；播放中切换会换源播放', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1, t2] });
    const view = await mountReady(stub.api);

    act(() => view.result.current.selectTrack('t2'));
    expect(view.result.current.selectedId).toBe('t2');
    expect(view.result.current.selectedTrack?.id).toBe('t2');
    expect(stub.readWhiteNoiseAudio).not.toHaveBeenCalled();
    expect(FakeAudioContext.instances).toHaveLength(0);
    act(() => view.result.current.selectTrack('missing'));
    expect(view.result.current.selectedId).toBe('t2');

    await act(async () => {
      view.result.current.play();
      await flush();
    });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    expect(stub.readWhiteNoiseAudio).toHaveBeenCalledWith({ id: 't2' });
    expect(FakeAudioContext.instances).toHaveLength(1);
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.gains[0]!.gain.value).toBe(0.6);

    await act(async () => {
      view.result.current.selectTrack('t1');
      await flush();
    });
    await waitFor(() => expect(stub.readWhiteNoiseAudio).toHaveBeenCalledWith({ id: 't1' }));
    await waitFor(() => expect(ctx.bufferSources).toHaveLength(2));
    expect(view.result.current.selectedId).toBe('t1');
    expect(view.result.current.isPlaying).toBe(true);
    expect(ctx.bufferSources[0]!.stoppedAt).toHaveLength(1);
    expect(ctx.bufferSources[0]!.disconnected).toBe(true);
    expect(ctx.gains[0]!.disconnected).toBe(true);
    expect(ctx.bufferSources[1]!.startedAt).toHaveLength(1);
    expect(ctx.gains[1]!.disconnected).toBe(false);
    expect(ctx.suspendCalls).toBe(0);
    expect(ctx.resumeCalls).toBe(0);
    expect(ctx.state).toBe('running');
  });

  it('play 仅在读取与播放成功后置 isPlaying=true，启动期间 busy 为 true', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    const readDeferred = deferred<WhiteNoiseAudioContent>();
    stub.readWhiteNoiseAudio.mockReturnValueOnce(readDeferred.promise);

    act(() => view.result.current.play());
    expect(view.result.current.isPlaying).toBe(false);
    expect(view.result.current.busy).toBe(true);
    expect(FakeAudioContext.instances).toHaveLength(0);

    await act(async () => {
      readDeferred.resolve({
        id: 't1',
        name: 't1.mp3',
        mimeType: 'audio/mpeg',
        bytes: new Uint8Array([1, 2])
      });
      await flush();
    });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    expect(view.result.current.busy).toBe(false);
    expect(view.result.current.error).toBeNull();
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.bufferSources[0]!.startedAt).toHaveLength(1);
    expect(ctx.gains[0]!.gain.value).toBe(0.6);
  });

  it('读取音频失败时 isPlaying 保持 false 并显示可读错误，retry 成功后真正播放', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    stub.readWhiteNoiseAudio.mockRejectedValueOnce(new Error('文件丢失'));

    await act(async () => {
      view.result.current.play();
      await flush();
    });
    await waitFor(() => expect(view.result.current.error).not.toBeNull());
    expect(view.result.current.isPlaying).toBe(false);
    expect(view.result.current.busy).toBe(false);
    expect(view.result.current.error).toContain('读取音频失败');
    expect(view.result.current.error).toContain('文件丢失');
    expect(view.result.current.selectedId).toBe('t1');
    expect(FakeAudioContext.instances).toHaveLength(0);

    await act(async () => {
      view.result.current.retry();
      await flush();
    });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    expect(view.result.current.error).toBeNull();
    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(FakeAudioContext.instances[0]!.bufferSources).toHaveLength(1);
    expect(FakeAudioContext.instances[0]!.bufferSources[0]!.startedAt).toHaveLength(1);
  });

  it('解码失败时不假播放（isPlaying=false + 可读错误），修复后 retry 可播放', async () => {
    audioOptions.decodeImpl = () => Promise.reject(new Error('unsupported codec'));
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);

    await act(async () => {
      view.result.current.play();
      await flush();
    });
    await waitFor(() => expect(view.result.current.error).not.toBeNull());
    expect(view.result.current.isPlaying).toBe(false);
    expect(view.result.current.busy).toBe(false);
    expect(view.result.current.error).toBe('无法解码音频文件，请确认格式受支持且文件未损坏');
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.bufferSources).toHaveLength(0);
    expect(ctx.decodedInputs).toHaveLength(1);

    audioOptions.decodeImpl = undefined;
    await act(async () => {
      view.result.current.retry();
      await flush();
    });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    expect(view.result.current.error).toBeNull();
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.bufferSources[0]!.startedAt).toHaveLength(1);
    expect(ctx.decodedInputs).toHaveLength(2);
  });

  it('pause/toggle 与 setVolume 同步到播放器增益（0 严格静音、中间值、100）', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    await act(async () => {
      view.result.current.play();
      await flush();
    });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    const ctx = FakeAudioContext.instances[0]!;
    const gain0 = ctx.gains[0]!;
    expect(gain0.gain.value).toBe(0.6);

    act(() => view.result.current.setVolume(35));
    expect(view.result.current.volume).toBe(35);
    expect(gain0.gain.value).toBe(0.35);
    act(() => view.result.current.setVolume(0));
    expect(view.result.current.volume).toBe(0);
    expect(gain0.gain.value).toBe(0);
    expect(Object.is(gain0.gain.value, 0)).toBe(true);
    act(() => view.result.current.setVolume(100));
    expect(view.result.current.volume).toBe(100);
    expect(gain0.gain.value).toBe(1);
    act(() => view.result.current.setVolume(150));
    expect(view.result.current.volume).toBe(100);
    expect(gain0.gain.value).toBe(1);
    act(() => view.result.current.setVolume(-5));
    expect(view.result.current.volume).toBe(0);
    expect(gain0.gain.value).toBe(0);

    act(() => view.result.current.toggle());
    expect(view.result.current.isPlaying).toBe(false);
    expect(ctx.bufferSources[0]!.stoppedAt).toHaveLength(1);
    expect(ctx.bufferSources[0]!.disconnected).toBe(true);
    expect(gain0.disconnected).toBe(true);
    await waitFor(() => expect(ctx.state).toBe('suspended'));
    expect(ctx.suspendCalls).toBe(1);

    act(() => view.result.current.setVolume(40));
    expect(view.result.current.volume).toBe(40);
    await act(async () => {
      view.result.current.toggle();
      await flush();
    });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.gains[1]!.gain.value).toBe(0.4);
    expect(ctx.bufferSources[1]!.startedAt).toHaveLength(1);

    act(() => view.result.current.pause());
    expect(view.result.current.isPlaying).toBe(false);
    await waitFor(() => expect(ctx.state).toBe('suspended'));
    expect(view.result.current.selectedId).toBe('t1');
  });

  it('删除当前播放曲目会立即停止播放、更新列表并 fallback 到相邻曲目', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1, t2, t3] });
    const view = await mountReady(stub.api);
    await act(async () => {
      view.result.current.play();
      await flush();
    });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    const ctx = FakeAudioContext.instances[0]!;
    const source = ctx.bufferSources[0]!;
    const gain = ctx.gains[0]!;
    stub.deleteWhiteNoiseTrack.mockResolvedValueOnce({ tracks: [t2, t3] });

    await act(async () => {
      view.result.current.deleteTrack('t1');
      await flush();
    });

    expect(source.stoppedAt).toHaveLength(1);
    expect(source.disconnected).toBe(true);
    expect(gain.disconnected).toBe(true);
    expect(view.result.current.isPlaying).toBe(false);
    await waitFor(() => expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t2', 't3']));
    expect(view.result.current.selectedId).toBe('t2');
    expect(view.result.current.selectedTrack?.id).toBe('t2');
    expect(view.result.current.busy).toBe(false);
    expect(stub.deleteWhiteNoiseTrack).toHaveBeenCalledWith({ id: 't1' });
  });

  it('删除当前播放曲目失败时保持列表并显示可读错误、停止假播放', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1, t2] });
    const view = await mountReady(stub.api);
    await act(async () => {
      view.result.current.play();
      await flush();
    });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    const ctx = FakeAudioContext.instances[0]!;
    stub.deleteWhiteNoiseTrack.mockRejectedValueOnce(new Error('被占用'));

    await act(async () => {
      view.result.current.deleteTrack('t1');
      await flush();
    });
    await waitFor(() => expect(view.result.current.error).not.toBeNull());
    expect(view.result.current.error).toContain('删除白噪音失败');
    expect(view.result.current.error).toContain('被占用');
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1', 't2']);
    expect(view.result.current.selectedId).toBe('t1');
    expect(view.result.current.isPlaying).toBe(false);
    expect(view.result.current.busy).toBe(false);
    expect(ctx.bufferSources[0]!.stoppedAt).toHaveLength(1);
  });

  it('删除非当前曲目失败或成功都不影响当前播放', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1, t2] });
    const view = await mountReady(stub.api);
    await act(async () => {
      view.result.current.play();
      await flush();
    });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    const ctx = FakeAudioContext.instances[0]!;
    const source = ctx.bufferSources[0]!;

    stub.deleteWhiteNoiseTrack.mockRejectedValueOnce(new Error('暂时失败'));
    await act(async () => {
      view.result.current.deleteTrack('t2');
      await flush();
    });
    await waitFor(() => expect(view.result.current.error).not.toBeNull());
    expect(view.result.current.error).toContain('删除白噪音失败');
    expect(view.result.current.isPlaying).toBe(true);
    expect(source.stoppedAt).toHaveLength(0);
    expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1', 't2']);

    stub.deleteWhiteNoiseTrack.mockResolvedValueOnce({ tracks: [t1] });
    await act(async () => {
      view.result.current.deleteTrack('t2');
      await flush();
    });
    await waitFor(() => expect(view.result.current.tracks.map((track) => track.id)).toEqual(['t1']));
    expect(view.result.current.selectedId).toBe('t1');
    expect(view.result.current.isPlaying).toBe(true);
    expect(source.stoppedAt).toHaveLength(0);
    expect(source.disconnected).toBe(false);
    expect(ctx.suspendCalls).toBe(0);
    expect(view.result.current.error).toBeNull();
  });

  it('系统中断播放时 isPlaying 置 false 并显示可读错误，retry 可重新播放', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    await act(async () => {
      view.result.current.play();
      await flush();
    });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    const ctx = FakeAudioContext.instances[0]!;
    const source = ctx.bufferSources[0]!;
    audioOptions.resumeImpl = () => Promise.reject(new Error('device lost'));

    act(() => {
      ctx.dispatchStateChange('suspended');
    });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(false));
    expect(view.result.current.error).toBe('音频输出被系统中断，请检查音频设备后重试');
    expect(source.stoppedAt).toHaveLength(1);
    expect(source.disconnected).toBe(true);
    expect(ctx.gains[0]!.disconnected).toBe(true);
    expect(view.result.current.selectedId).toBe('t1');

    audioOptions.resumeImpl = undefined;
    await act(async () => {
      view.result.current.retry();
      await flush();
    });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
    expect(view.result.current.error).toBeNull();
    expect(ctx.bufferSources).toHaveLength(2);
    expect(ctx.bufferSources[1]!.startedAt).toHaveLength(1);
    expect(ctx.resumeCalls).toBe(2);
  });

  it('卸载时释放播放器（关闭上下文、移除监听）且卸载后的异步结果不更新状态', async () => {
    const stub = createApiStub();
    stub.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view = await mountReady(stub.api);
    await act(async () => {
      view.result.current.play();
      await flush();
    });
    await waitFor(() => expect(view.result.current.isPlaying).toBe(true));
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

  it('卸载后未决的加载/播放结果不会更新状态或抛错', async () => {
    const stub = createApiStub();
    const snapshotDeferred = deferred<WhiteNoiseSnapshot>();
    stub.getWhiteNoiseSnapshot.mockReturnValueOnce(snapshotDeferred.promise);
    const view = mount(stub.api);
    view.unmount();
    await act(async () => {
      snapshotDeferred.resolve({ tracks: [t1] });
      await flush();
    });
    expect(FakeAudioContext.instances).toHaveLength(0);

    const stub2 = createApiStub();
    stub2.getWhiteNoiseSnapshot.mockResolvedValueOnce({ tracks: [t1] });
    const view2 = await mountReady(stub2.api);
    const readDeferred = deferred<WhiteNoiseAudioContent>();
    stub2.readWhiteNoiseAudio.mockReturnValueOnce(readDeferred.promise);
    act(() => view2.result.current.play());
    view2.unmount();
    await act(async () => {
      readDeferred.resolve({
        id: 't1',
        name: 't1.mp3',
        mimeType: 'audio/mpeg',
        bytes: new Uint8Array([1])
      });
      await flush();
    });
    expect(FakeAudioContext.instances).toHaveLength(0);
  });
});
