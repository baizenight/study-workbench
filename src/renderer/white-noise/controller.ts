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
import { getUserFacingErrorMessage } from '../error-message';
import { readFileBytes } from '../file-bytes';
import { createWhiteNoisePlayer, type WhiteNoisePlayer } from './player';

export interface WhiteNoiseControllerValue {
  tracks: readonly WhiteNoiseTrack[];
  selectedId: string | null;
  selectedTrack: WhiteNoiseTrack | null;
  isPlaying: boolean;
  volume: number;
  loading: boolean;
  busy: boolean;
  error: string | null;
  importNotice: string | null;
  dismissError(): void;
  dismissImportNotice(): void;
  reload(): void;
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
  error: string | null;
  importNotice: string | null;
}

const MAX_LISTED_SKIPPED = 3;

function withPrefix(prefix: string, error: unknown, fallback: string): string {
  const detail = getUserFacingErrorMessage(error, '').trim();
  return detail.length > 0 ? `${prefix}：${detail}` : fallback;
}

function formatImportNotice(
  importedCount: number,
  skipped: readonly WhiteNoiseImportSkipped[]
): string {
  if (skipped.length === 0) {
    return `已导入 ${importedCount} 首音频`;
  }
  const listed = skipped
    .slice(0, MAX_LISTED_SKIPPED)
    .map((item) => `${item.name}（${item.reason}）`)
    .join('、');
  const overflow = skipped.length > MAX_LISTED_SKIPPED ? ' 等' : '';
  const suffix = `跳过 ${skipped.length} 个：${listed}${overflow}`;
  return importedCount > 0 ? `已导入 ${importedCount} 首；${suffix}` : `未导入任何音频；${suffix}`;
}

/**
 * 白噪音控制器（框架无关的单一状态源）：
 * - 所有状态只写入 internal/snapshot 一份，React 经 useSyncExternalStore 订阅；
 * - 播放器懒创建，只有真正开始时才触碰 Web Audio；
 * - 异步结果按请求序号丢弃过期响应，只有 player.play 成功才标记 isPlaying，避免假播放。
 */
export function createWhiteNoiseController(api: WorkbenchApi): WhiteNoiseControllerStore {
  let internal: InternalState = {
    tracks: [],
    selectedId: null,
    isPlaying: false,
    volume: WHITE_NOISE_DEFAULT_VOLUME,
    loading: true,
    error: null,
    importNotice: null
  };
  let disposed = false;
  let busyOps = 0;
  let starting = false;
  let loadFailed = false;
  let loadRequestId = 0;
  let playRequestId = 0;
  let player: WhiteNoisePlayer | null = null;
  const listeners = new Set<() => void>();

  const actions = {
    dismissError,
    dismissImportNotice,
    reload,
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
      volume: internal.volume,
      loading: internal.loading,
      busy: busyOps > 0 || starting,
      error: internal.error,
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

  function getPlayer(): WhiteNoisePlayer {
    if (player === null) {
      player = createWhiteNoisePlayer({
        onInterrupted: (message) => {
          if (disposed) return;
          playRequestId += 1;
          starting = false;
          commit({ isPlaying: false, error: message });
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
      loadFailed = false;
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
      loadFailed = true;
      commit({
        error: withPrefix('读取白噪音列表失败', loadError, '读取白噪音列表失败，请重试'),
        loading: false
      });
    }
  }

  function reload(): void {
    if (disposed) return;
    commit({ error: null });
    void loadSnapshot();
  }

  async function startPlayback(track: WhiteNoiseTrack): Promise<void> {
    if (disposed) return;
    const requestId = ++playRequestId;
    starting = true;
    commit({ error: null });

    let bytes: Uint8Array;
    try {
      const content = await api.readWhiteNoiseAudio({ id: track.id });
      bytes = content.bytes;
    } catch (readError) {
      if (disposed || requestId !== playRequestId) return;
      player?.pause();
      starting = false;
      commit({
        isPlaying: false,
        error: withPrefix('读取音频失败', readError, '读取音频失败，请重试')
      });
      return;
    }
    if (disposed || requestId !== playRequestId) return;

    const result = await getPlayer().play(track, bytes, internal.volume);
    if (disposed || requestId !== playRequestId) return;
    starting = false;
    commit({ isPlaying: result.ok, error: result.ok ? null : result.error });
  }

  function play(): void {
    if (disposed || internal.isPlaying || starting) return;
    const id = internal.selectedId;
    if (id === null) return;
    const track = findTrack(id);
    if (track !== null) void startPlayback(track);
  }

  function pause(): void {
    if (disposed) return;
    playRequestId += 1;
    starting = false;
    player?.pause();
    commit({ isPlaying: false });
  }

  function toggle(): void {
    if (internal.isPlaying) {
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
    const wasActive = internal.isPlaying || starting;
    commit({ selectedId: id });
    if (wasActive) void startPlayback(track);
  }

  async function importFiles(files: readonly File[]): Promise<void> {
    if (disposed || files.length === 0) return;
    busyOps += 1;
    commit({ error: null, importNotice: null });
    try {
      const { accepted, skipped: localSkipped } = precheckWhiteNoiseImportFiles(files);
      const skipped: WhiteNoiseImportSkipped[] = [...localSkipped];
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
        const allUnreadable =
          skipped.length > 0 &&
          skipped.every((item) => item.reason === WHITE_NOISE_IMPORT_MESSAGES.unreadableFile);
        if (allUnreadable) {
          commit({
            error: `读取音频文件失败：${skipped
              .map((item) => `${item.name}（${item.reason}）`)
              .join('、')}`
          });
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
        commit({
          error: withPrefix('导入白噪音失败', importError, '导入白噪音失败，请重试'),
          ...(skipped.length > 0 ? { importNotice: formatImportNotice(0, skipped) } : {})
        });
        return;
      }
      if (disposed) return;

      const nextTracks = result.snapshot.tracks;
      const current = internal.selectedId;
      const keepCurrent =
        current !== null && nextTracks.some((track) => track.id === current);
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
      let nextSelected = internal.selectedId;
      if (nextSelected === id) {
        const previousNeighbor =
          previousTracks[previousIndex + 1] ?? previousTracks[previousIndex - 1] ?? null;
        if (
          previousNeighbor !== null &&
          nextTracks.some((track) => track.id === previousNeighbor.id)
        ) {
          nextSelected = previousNeighbor.id;
        } else {
          nextSelected = nextTracks[0]?.id ?? null;
        }
      } else if (
        nextSelected === null ||
        !nextTracks.some((track) => track.id === nextSelected)
      ) {
        nextSelected = nextTracks[0]?.id ?? null;
      }
      commit({ tracks: nextTracks, selectedId: nextSelected });
    } catch (deleteError) {
      if (disposed) return;
      commit({
        error: withPrefix('删除白噪音失败', deleteError, '删除白噪音失败，请重试')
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
    if (wasActive) player?.stop();
    player?.removeTrack(id);
    const previousTracks = internal.tracks;
    const previousIndex = previousTracks.findIndex((track) => track.id === id);
    busyOps += 1;
    commit({ ...(wasActive ? { isPlaying: false } : {}), error: null });
    void performDelete(id, previousTracks, previousIndex);
  }

  function retry(): void {
    if (disposed) return;
    commit({ error: null });
    if (loadFailed) {
      void loadSnapshot();
      return;
    }
    play();
  }

  function dismissError(): void {
    if (disposed) return;
    commit({ error: null });
  }

  function dismissImportNotice(): void {
    if (disposed) return;
    commit({ importNotice: null });
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    loadRequestId += 1;
    playRequestId += 1;
    starting = false;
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
