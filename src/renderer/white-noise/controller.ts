import type { WorkbenchApi } from '../../shared/contract';
import {
  WHITE_NOISE_DEFAULT_VOLUME,
  WHITE_NOISE_IMPORT_MESSAGES,
  clampWhiteNoiseVolume,
  normalizeWhiteNoiseFileName,
  precheckWhiteNoiseImportFiles,
  type WhiteNoiseImportFile,
  type WhiteNoiseImportResult,
  type WhiteNoiseImportSkipped,
  type WhiteNoiseTrack
} from '../../shared/white-noise';
import { readFileBytes } from '../file-bytes';
import { createWhiteNoisePlayer, type WhiteNoisePlayer } from './player';
import {
  PLAY_FALLBACK_ERROR,
  formatImportNotice,
  formatReadFailure,
  normalizePlayError,
  resolveSelectedAfterDelete,
  withPrefix
} from './controller-helpers';

export type WhiteNoiseErrorKind = 'load' | 'import' | 'play' | 'delete';

export interface WhiteNoiseControllerValue {
  tracks: readonly WhiteNoiseTrack[];
  selectedId: string | null;
  selectedTrack: WhiteNoiseTrack | null;
  isPlaying: boolean;
  starting: boolean;
  volume: number;
  loading: boolean;
  busy: boolean;
  error: string | null;
  errorKind: WhiteNoiseErrorKind | null;
  importNotice: string | null;
  dismissError(): void;
  dismissImportNotice(): void;
  retry(): void;
  importFiles(files: readonly File[]): Promise<void>;
  selectTrack(id: string): void;
  toggle(): void;
  play(): void;
  pause(): void;
  setVolume(volume: number): void;
  deleteTrack(id: string): void;
}

export interface WhiteNoiseControllerStore {
  getSnapshot(): WhiteNoiseControllerValue;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

interface InternalState {
  tracks: WhiteNoiseTrack[];
  selectedId: string | null;
  isPlaying: boolean;
  volume: number;
  loading: boolean;
  importNotice: string | null;
}

type Failure =
  | { kind: 'load'; message: string }
  | { kind: 'play'; message: string }
  | { kind: 'import'; message: string; files: File[] }
  | { kind: 'delete'; message: string; trackId: string };

/**
 * 白噪音控制器（框架无关的单一状态源）：
 * - 所有状态只写入 internal/snapshot 一份，React 经 useSyncExternalStore 订阅；
 * - 播放器懒创建，只有真正开始时才触碰 Web Audio；
 * - 音频字节由播放器按需拉取，解码缓存命中时不再走 IPC；
 * - 失败记录明确的 errorKind 与待重试动作，retry 只重放对应动作，绝不混淆；
 * - 异步结果按请求序号丢弃过期响应，只有 player.play 成功才标记 isPlaying。
 */
export function createWhiteNoiseController(api: WorkbenchApi): WhiteNoiseControllerStore {
  let internal: InternalState = {
    tracks: [],
    selectedId: null,
    isPlaying: false,
    volume: WHITE_NOISE_DEFAULT_VOLUME,
    loading: true,
    importNotice: null
  };
  let disposed = false;
  let failure: Failure | null = null;
  let busyOps = 0;
  let starting = false;
  let loadRequestId = 0;
  let playRequestId = 0;
  let player: WhiteNoisePlayer | null = null;
  const listeners = new Set<() => void>();

  const actions = {
    dismissError,
    dismissImportNotice,
    retry,
    importFiles,
    selectTrack,
    toggle,
    play,
    pause,
    setVolume,
    deleteTrack
  };
  let snapshot: WhiteNoiseControllerValue = buildSnapshot();

  function buildSnapshot(): WhiteNoiseControllerValue {
    const selectedTrack =
      internal.selectedId === null
        ? null
        : internal.tracks.find((track) => track.id === internal.selectedId) ?? null;
    return {
      tracks: internal.tracks,
      selectedId: internal.selectedId,
      selectedTrack,
      isPlaying: internal.isPlaying,
      starting,
      volume: internal.volume,
      loading: internal.loading,
      busy: busyOps > 0,
      error: failure?.message ?? null,
      errorKind: failure?.kind ?? null,
      importNotice: internal.importNotice,
      ...actions
    };
  }

  function commit(patch: Partial<InternalState> = {}): void {
    if (disposed) return;
    internal = { ...internal, ...patch };
    snapshot = buildSnapshot();
    for (const listener of [...listeners]) {
      listener();
    }
  }

  function clearFailure(kind?: WhiteNoiseErrorKind): void {
    if (failure === null) return;
    if (kind === undefined || failure.kind === kind) failure = null;
  }

  function fail(next: Failure, patch: Partial<InternalState> = {}): void {
    failure = next;
    commit(patch);
  }

  function getPlayer(): WhiteNoisePlayer {
    if (player === null) {
      player = createWhiteNoisePlayer({
        onInterrupted: (message) => {
          if (disposed) return;
          playRequestId += 1;
          starting = false;
          fail({ kind: 'play', message: normalizePlayError(message) }, { isPlaying: false });
        }
      });
    }
    return player;
  }

  function findTrack(id: string): WhiteNoiseTrack | null {
    return internal.tracks.find((track) => track.id === id) ?? null;
  }

  async function loadSnapshot(): Promise<void> {
    if (disposed) return;
    const requestId = ++loadRequestId;
    commit({ loading: true });
    try {
      const result = await api.getWhiteNoiseSnapshot();
      if (disposed || requestId !== loadRequestId) return;
      const nextTracks = result.tracks;
      clearFailure('load');
      const current = internal.selectedId;
      const keepCurrent =
        current !== null && nextTracks.some((track) => track.id === current);
      commit({
        tracks: nextTracks,
        selectedId: keepCurrent ? current : nextTracks[0]?.id ?? null,
        loading: false
      });
    } catch (loadError) {
      if (disposed || requestId !== loadRequestId) return;
      fail(
        {
          kind: 'load',
          message: withPrefix('读取白噪音列表失败', loadError, '读取白噪音列表失败，请重试')
        },
        { loading: false }
      );
    }
  }

  function startPlayback(track: WhiteNoiseTrack, patch: Partial<InternalState> = {}): void {
    if (disposed) return;
    const requestId = ++playRequestId;
    starting = true;
    clearFailure('play');
    commit({ ...patch, isPlaying: false });
    void runPlayback(track, requestId);
  }

  async function runPlayback(track: WhiteNoiseTrack, requestId: number): Promise<void> {
    let loadFailure: string | null = null;
    const loadBytes = async (): Promise<Uint8Array> => {
      try {
        const content = await api.readWhiteNoiseAudio({ id: track.id });
        return content.bytes;
      } catch (readError) {
        loadFailure = withPrefix('读取音频失败', readError, '读取音频失败，请重试');
        throw new Error(loadFailure);
      }
    };

    let result: { ok: true } | { ok: false; error: string };
    try {
      result = await getPlayer().play(track, loadBytes, internal.volume);
    } catch (playError) {
      if (disposed || requestId !== playRequestId) return;
      starting = false;
      fail(
        {
          kind: 'play',
          message: loadFailure ?? withPrefix('播放白噪音失败', playError, PLAY_FALLBACK_ERROR)
        },
        { isPlaying: false }
      );
      return;
    }

    if (disposed || requestId !== playRequestId) return;
    starting = false;
    if (result.ok) {
      clearFailure('play');
      commit({ isPlaying: true });
      return;
    }
    fail(
      { kind: 'play', message: loadFailure ?? normalizePlayError(result.error) },
      { isPlaying: false }
    );
  }

  function play(): void {
    if (disposed || internal.isPlaying || starting) return;
    const id = internal.selectedId;
    if (id === null) return;
    const track = findTrack(id);
    if (track !== null) startPlayback(track);
  }

  function pause(): void {
    if (disposed) return;
    const hadPlayback = internal.isPlaying || starting;
    playRequestId += 1;
    starting = false;
    player?.pause();
    if (hadPlayback) commit({ isPlaying: false });
  }

  function toggle(): void {
    if (internal.isPlaying || starting) {
      pause();
    } else {
      play();
    }
  }

  function setVolume(nextVolume: number): void {
    if (disposed) return;
    const clamped = clampWhiteNoiseVolume(nextVolume);
    commit({ volume: clamped });
    player?.setVolume(clamped);
  }

  function selectTrack(id: string): void {
    if (disposed || id === internal.selectedId) return;
    const track = findTrack(id);
    if (track === null) return;
    if (!internal.isPlaying && !starting) {
      commit({ selectedId: id });
      return;
    }
    startPlayback(track, { selectedId: id });
  }

  async function importFiles(files: readonly File[]): Promise<void> {
    if (disposed || files.length === 0) return;
    const batch = Array.from(files);
    busyOps += 1;
    clearFailure('import');
    commit({ importNotice: null });
    try {
      const { accepted, skipped: precheckSkipped } = precheckWhiteNoiseImportFiles(batch);
      const skipped: WhiteNoiseImportSkipped[] = [...precheckSkipped];
      const payload: WhiteNoiseImportFile[] = [];
      for (const file of accepted) {
        if (disposed) return;
        try {
          const bytes = await readFileBytes(file);
          payload.push({ name: file.name, bytes });
        } catch {
          skipped.push({
            name: normalizeWhiteNoiseFileName(file.name) || '未命名文件',
            reason: WHITE_NOISE_IMPORT_MESSAGES.unreadableFile
          });
        }
      }
      if (disposed) return;
      if (payload.length === 0) {
        if (accepted.length > 0) {
          fail({ kind: 'import', message: formatReadFailure(skipped), files: batch });
        } else {
          commit({ importNotice: formatImportNotice(0, skipped) });
        }
        return;
      }

      let result: WhiteNoiseImportResult;
      try {
        result = await api.importWhiteNoiseFiles({ files: payload });
      } catch (importError) {
        if (disposed) return;
        failure = {
          kind: 'import',
          message: withPrefix('导入白噪音失败', importError, '导入白噪音失败，请重试'),
          files: batch
        };
        commit(skipped.length > 0 ? { importNotice: formatImportNotice(0, skipped) } : {});
        return;
      }
      if (disposed) return;

      const nextTracks = result.snapshot.tracks;
      const current = internal.selectedId;
      const keepCurrent =
        current !== null && nextTracks.some((track) => track.id === current);
      clearFailure('import');
      commit({
        tracks: nextTracks,
        selectedId: keepCurrent ? current : nextTracks[0]?.id ?? null,
        importNotice: formatImportNotice(result.importedIds.length, [
          ...skipped,
          ...result.skipped
        ])
      });
    } finally {
      busyOps = Math.max(0, busyOps - 1);
      commit();
    }
  }

  async function performDelete(
    id: string,
    previousTracks: readonly WhiteNoiseTrack[],
    previousIndex: number
  ): Promise<void> {
    try {
      const result = await api.deleteWhiteNoiseTrack({ id });
      if (disposed) return;
      const nextTracks = result.tracks;
      const nextSelected = resolveSelectedAfterDelete(
        nextTracks,
        id,
        previousTracks,
        previousIndex,
        internal.selectedId
      );
      clearFailure('delete');
      commit({ tracks: nextTracks, selectedId: nextSelected });
    } catch (deleteError) {
      if (disposed) return;
      fail({
        kind: 'delete',
        message: withPrefix('删除白噪音失败', deleteError, '删除白噪音失败，请重试'),
        trackId: id
      });
    } finally {
      busyOps = Math.max(0, busyOps - 1);
      commit();
    }
  }

  function deleteTrack(id: string): void {
    if (disposed) return;
    const isCurrent = internal.selectedId === id;
    const wasActive = isCurrent && (internal.isPlaying || starting);
    if (wasActive) {
      playRequestId += 1;
      starting = false;
    }
    player?.removeTrack(id);
    const previousTracks = internal.tracks;
    const previousIndex = previousTracks.findIndex((track) => track.id === id);
    busyOps += 1;
    clearFailure('delete');
    commit(wasActive ? { isPlaying: false } : {});
    void performDelete(id, previousTracks, previousIndex);
  }

  function retry(): void {
    if (disposed || failure === null) return;
    const pending = failure;
    failure = null;
    commit();
    switch (pending.kind) {
      case 'load':
        void loadSnapshot();
        break;
      case 'play':
        play();
        break;
      case 'import':
        void importFiles(pending.files);
        break;
      case 'delete':
        deleteTrack(pending.trackId);
        break;
    }
  }

  function dismissError(): void {
    if (disposed || failure === null) return;
    failure = null;
    commit();
  }

  function dismissImportNotice(): void {
    if (disposed || internal.importNotice === null) return;
    commit({ importNotice: null });
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    loadRequestId += 1;
    playRequestId += 1;
    starting = false;
    failure = null;
    listeners.clear();
    const activePlayer = player;
    player = null;
    activePlayer?.dispose();
  }

  function getSnapshot(): WhiteNoiseControllerValue {
    return snapshot;
  }

  function subscribe(listener: () => void): () => void {
    if (disposed) return () => undefined;
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  void loadSnapshot();
  return { getSnapshot, subscribe, dispose };
}
