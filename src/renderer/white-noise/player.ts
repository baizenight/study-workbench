import type { WhiteNoiseTrack } from '../../shared/white-noise';
import {
  WHITE_NOISE_DEFAULT_VOLUME,
  clampWhiteNoiseVolume,
  whiteNoiseGainValue
} from '../../shared/white-noise';
import { getUserFacingErrorMessage } from '../error-message';
import {
  disconnectQuietly,
  resolveAudioContextCtor,
  safeClose,
  safeResume,
  safeSuspend
} from '../audio/web-audio';

export type WhiteNoisePlayResult = { ok: true } | { ok: false; error: string };

export interface WhiteNoisePlayerOptions {
  onInterrupted?: (error: string) => void;
}

export interface WhiteNoisePlayer {
  play(
    track: Pick<WhiteNoiseTrack, 'id'>,
    loadBytes: () => Promise<Uint8Array>,
    volume: number
  ): Promise<WhiteNoisePlayResult>;
  pause(): void;
  stop(): void;
  setVolume(volume: number): void;
  removeTrack(trackId: string): void;
  dispose(): void;
}

const UNSUPPORTED_ERROR = '当前环境不支持音频播放';
const CANCELLED_ERROR = '播放已被取消';
const READ_ERROR = '无法读取音频文件，请重试';
const DECODE_ERROR = '无法解码音频文件，请确认格式受支持且文件未损坏';
const RESUME_ERROR = '无法启动音频播放，请检查系统音频输出后重试';
const DISPOSED_ERROR = '音频播放器已释放';
const INTERRUPTED_ERROR = '音频输出被系统中断，请检查音频设备后重试';
const CLOSED_ERROR = '音频输出已关闭，请重新播放';
const MAX_DECODED_TRACKS = 3;
const MAX_PLAY_ATTEMPTS = 2;

type ByteLoadResult = { ok: true; bytes: Uint8Array } | { ok: false; error: string };

async function loadTrackBytes(loadBytes: () => Promise<Uint8Array>): Promise<ByteLoadResult> {
  let value: unknown;
  try {
    value = await loadBytes();
  } catch (error) {
    const detail = getUserFacingErrorMessage(error, '');
    return {
      ok: false,
      error: detail.length > 0 ? `无法读取音频文件：${detail}` : READ_ERROR
    };
  }
  if (!(value instanceof Uint8Array) || value.byteLength === 0) {
    return { ok: false, error: READ_ERROR };
  }
  return { ok: true, bytes: value };
}

function isContextClosed(context: AudioContext): boolean {
  return (context.state as string) === 'closed';
}

function stopSourceQuietly(source: AudioBufferSourceNode | null): void {
  try {
    source?.stop();
  } catch {
    // 已停止或上下文关闭时忽略
  }
}

interface ActivePlayback {
  trackId: string;
  source: AudioBufferSourceNode;
  gain: GainNode;
  stopped: boolean;
}

interface PendingPlayback {
  epoch: number;
  trackId: string;
}

/**
 * 用户导入音频的白噪音播放器。
 * - AudioContext 与解码缓存都懒创建，首次 play 才触碰 Web Audio；
 * - play 传入惰性 loadBytes，缓存命中（含暂停/恢复）时不重新读取字节或解码；
 * - 解码缓存按 LRU 限制数量，删除曲目或释放时清理；
 * - 所有异步步骤（加载/解码/恢复上下文）都受 epoch 保护，过期的播放不会启动 source；
 * - 上下文在等待期间被关闭会丢弃并按最多一次重试重建，避免进入永久失败状态；
 * - 暂停/切换/删除/释放都同步停止并断开旧节点，避免假播放与节点泄漏。
 */
export function createWhiteNoisePlayer(options: WhiteNoisePlayerOptions = {}): WhiteNoisePlayer {
  let disposed = false;
  let context: AudioContext | null = null;
  let active: ActivePlayback | null = null;
  let pending: PendingPlayback | null = null;
  let epoch = 0;
  let volume = WHITE_NOISE_DEFAULT_VOLUME;
  let intentionalSuspend = false;
  let recovering = false;
  let suspendInFlight: Promise<void> | null = null;
  const decodedByTrackId = new Map<string, AudioBuffer>();

  function releasePlayback(playback: ActivePlayback): void {
    if (!playback.stopped) {
      playback.stopped = true;
      stopSourceQuietly(playback.source);
    }
    disconnectQuietly(playback.source);
    disconnectQuietly(playback.gain);
  }

  function stopActive(): void {
    const playback = active;
    if (playback === null) return;
    active = null;
    releasePlayback(playback);
  }

  function notifyInterrupted(message: string): void {
    if (disposed) return;
    try {
      options.onInterrupted?.(message);
    } catch {
      // 回调异常不应破坏播放器状态
    }
  }

  /** 移除并丢弃一个上下文；关闭/替换后其挂起状态不再有参考意义。 */
  function detachContext(ctx: AudioContext): void {
    try {
      ctx.removeEventListener('statechange', handleStateChange);
    } catch {
      // 忽略监听器移除失败
    }
    if (context !== ctx) return;
    context = null;
    suspendInFlight = null;
    intentionalSuspend = false;
    recovering = false;
  }

  /** 上下文已关闭时移除监听并丢弃引用；返回是否发生了丢弃。 */
  function dropClosedContext(ctx: AudioContext): boolean {
    if (!isContextClosed(ctx)) return false;
    detachContext(ctx);
    return true;
  }

  function handleStateChange(): void {
    const ctx = context;
    if (ctx === null || disposed) return;
    const state = ctx.state as string;

    if (state === 'closed') {
      const playback = active;
      detachContext(ctx);
      if (playback !== null) {
        active = null;
        epoch += 1;
        pending = null;
        releasePlayback(playback);
        notifyInterrupted(CLOSED_ERROR);
      }
      return;
    }

    const playback = active;
    if (playback === null || intentionalSuspend) return;
    if (state !== 'suspended' && state !== 'interrupted') return;
    if (recovering) return;

    recovering = true;
    const settle = (resumed: boolean): void => {
      recovering = false;
      if (disposed || context !== ctx) return;
      if (active !== playback) {
        // 恢复期间被暂停/删除：若没有新的播放，避免恢复后的上下文空转。
        if (active === null && pending === null && intentionalSuspend) {
          suspendIfRunning();
        }
        return;
      }
      if (resumed && (ctx.state as string) === 'running') return;
      active = null;
      epoch += 1;
      pending = null;
      releasePlayback(playback);
      notifyInterrupted(INTERRUPTED_ERROR);
    };
    void safeResume(ctx).then(settle, () => settle(false));
  }

  function ensureContext(): AudioContext | null {
    if (disposed) return null;
    if (context !== null) {
      if (!isContextClosed(context)) return context;
      detachContext(context);
    }
    const Ctor = resolveAudioContextCtor();
    if (Ctor === null) return null;
    try {
      const created = new Ctor();
      created.addEventListener('statechange', handleStateChange);
      context = created;
      intentionalSuspend = false;
      recovering = false;
      suspendInFlight = null;
      return created;
    } catch {
      context = null;
      return null;
    }
  }

  function suspendIfRunning(): void {
    const ctx = context;
    if (ctx === null || disposed) return;
    intentionalSuspend = true;
    if ((ctx.state as string) !== 'running' || suspendInFlight !== null) return;
    const pendingSuspend = safeSuspend(ctx);
    suspendInFlight = pendingSuspend;
    void pendingSuspend.then(() => {
      if (suspendInFlight === pendingSuspend) suspendInFlight = null;
    });
  }

  /** 过期请求退出后，若没有更新的播放或活跃链路，避免 AudioContext 空转。 */
  function settleIdleIfStale(ctx: AudioContext, myEpoch: number): void {
    if (disposed || context !== ctx || myEpoch === epoch) return;
    if (active === null && pending === null) suspendIfRunning();
  }

  function stopAndReleaseActive(): void {
    epoch += 1;
    pending = null;
    stopActive();
    suspendIfRunning();
  }

  function failPending(myEpoch: number): void {
    if (myEpoch !== epoch) return;
    pending = null;
    suspendIfRunning();
  }

  function cancelStale(ctx: AudioContext, myEpoch: number): WhiteNoisePlayResult {
    settleIdleIfStale(ctx, myEpoch);
    return { ok: false, error: CANCELLED_ERROR };
  }

  function getCachedBuffer(trackId: string): AudioBuffer | undefined {
    const cached = decodedByTrackId.get(trackId);
    if (cached === undefined) return undefined;
    decodedByTrackId.delete(trackId);
    decodedByTrackId.set(trackId, cached);
    return cached;
  }

  function rememberBuffer(trackId: string, buffer: AudioBuffer): void {
    decodedByTrackId.delete(trackId);
    decodedByTrackId.set(trackId, buffer);
    while (decodedByTrackId.size > MAX_DECODED_TRACKS) {
      const oldest = decodedByTrackId.keys().next().value;
      if (oldest === undefined) break;
      decodedByTrackId.delete(oldest);
    }
  }

  async function play(
    track: Pick<WhiteNoiseTrack, 'id'>,
    loadBytes: () => Promise<Uint8Array>,
    nextVolume: number
  ): Promise<WhiteNoisePlayResult> {
    if (disposed) return { ok: false, error: DISPOSED_ERROR };
    volume = clampWhiteNoiseVolume(nextVolume);
    const myEpoch = ++epoch;
    pending = { epoch: myEpoch, trackId: track.id };
    // 保留 running 上下文，只停止并释放旧链路；切换不经过 suspend/resume。
    if (active !== null) stopActive();

    let bytes: Uint8Array | null = null;

    for (let attempt = 0; attempt < MAX_PLAY_ATTEMPTS; attempt += 1) {
      const ctx = ensureContext();
      if (ctx === null) {
        if (myEpoch === epoch) pending = null;
        return { ok: false, error: UNSUPPORTED_ERROR };
      }

      // 若上一轮暂停触发的 suspend 尚未落地，先等它结束，避免随后启动的声源被静默挂起。
      if (suspendInFlight !== null) {
        await suspendInFlight;
        if (disposed || myEpoch !== epoch) return cancelStale(ctx, myEpoch);
        if (dropClosedContext(ctx)) continue;
      }

      let buffer = getCachedBuffer(track.id);
      if (buffer === undefined) {
        if (bytes === null) {
          const loaded = await loadTrackBytes(loadBytes);
          if (disposed || myEpoch !== epoch) return cancelStale(ctx, myEpoch);
          if (!loaded.ok) {
            dropClosedContext(ctx);
            failPending(myEpoch);
            return { ok: false, error: loaded.error };
          }
          bytes = loaded.bytes;
          if (dropClosedContext(ctx)) continue;
        }

        const trackBytes = bytes;
        let decoded: AudioBuffer;
        try {
          const copy = trackBytes.buffer.slice(
            trackBytes.byteOffset,
            trackBytes.byteOffset + trackBytes.byteLength
          ) as ArrayBuffer;
          decoded = await ctx.decodeAudioData(copy);
        } catch {
          if (disposed || myEpoch !== epoch) return cancelStale(ctx, myEpoch);
          if (dropClosedContext(ctx)) continue;
          failPending(myEpoch);
          return { ok: false, error: DECODE_ERROR };
        }
        if (disposed || myEpoch !== epoch) return cancelStale(ctx, myEpoch);
        if (dropClosedContext(ctx)) continue;
        rememberBuffer(track.id, decoded);
        buffer = decoded;
      }

      if (disposed || myEpoch !== epoch) return cancelStale(ctx, myEpoch);
      if (dropClosedContext(ctx)) continue;

      if ((ctx.state as string) !== 'running') {
        const resumed = await safeResume(ctx);
        if (disposed || myEpoch !== epoch) return cancelStale(ctx, myEpoch);
        if (dropClosedContext(ctx)) continue;
        if (!resumed || (ctx.state as string) !== 'running') {
          failPending(myEpoch);
          return { ok: false, error: RESUME_ERROR };
        }
      }

      if (disposed || myEpoch !== epoch) return cancelStale(ctx, myEpoch);
      if (dropClosedContext(ctx)) continue;

      let gain: GainNode | null = null;
      let source: AudioBufferSourceNode | null = null;
      try {
        gain = ctx.createGain();
        gain.gain.value = whiteNoiseGainValue(volume);
        gain.connect(ctx.destination);
        source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        source.connect(gain);
        source.start();
      } catch {
        stopSourceQuietly(source);
        disconnectQuietly(source);
        disconnectQuietly(gain);
        if (disposed || myEpoch !== epoch) return cancelStale(ctx, myEpoch);
        if (dropClosedContext(ctx)) continue;
        failPending(myEpoch);
        return { ok: false, error: RESUME_ERROR };
      }

      if (disposed || myEpoch !== epoch) {
        stopSourceQuietly(source);
        disconnectQuietly(source);
        disconnectQuietly(gain);
        return cancelStale(ctx, myEpoch);
      }

      active = { trackId: track.id, source, gain, stopped: false };
      pending = null;
      intentionalSuspend = false;
      recovering = false;
      suspendInFlight = null;
      return { ok: true };
    }

    failPending(myEpoch);
    return { ok: false, error: RESUME_ERROR };
  }

  function pause(): void {
    if (disposed) return;
    stopAndReleaseActive();
  }

  function setVolume(nextVolume: number): void {
    if (disposed) return;
    volume = clampWhiteNoiseVolume(nextVolume);
    if (active !== null) {
      active.gain.gain.value = whiteNoiseGainValue(volume);
    }
  }

  function removeTrack(trackId: string): void {
    if (disposed) return;
    decodedByTrackId.delete(trackId);
    const pendingMatches = pending !== null && pending.trackId === trackId;
    const activeMatches = active !== null && active.trackId === trackId;
    if (!pendingMatches && !activeMatches) return;
    epoch += 1;
    if (pendingMatches) pending = null;
    if (activeMatches) stopActive();
    suspendIfRunning();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    epoch += 1;
    pending = null;
    recovering = false;
    intentionalSuspend = false;
    suspendInFlight = null;
    stopActive();
    const ctx = context;
    if (ctx !== null) {
      detachContext(ctx);
      safeClose(ctx);
    }
    decodedByTrackId.clear();
  }

  return {
    play,
    pause,
    stop: pause,
    setVolume,
    removeTrack,
    dispose
  };
}
