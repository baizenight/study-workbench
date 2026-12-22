import type { WhiteNoiseTrack } from '../../shared/white-noise';
import {
  WHITE_NOISE_DEFAULT_VOLUME,
  clampWhiteNoiseVolume,
  whiteNoiseGainValue
} from '../../shared/white-noise';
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
  play(track: WhiteNoiseTrack, bytes: Uint8Array, volume: number): Promise<WhiteNoisePlayResult>;
  pause(): void;
  stop(): void;
  setVolume(volume: number): void;
  removeTrack(trackId: string): void;
  dispose(): void;
}

const UNSUPPORTED_ERROR = '当前环境不支持音频播放';
const CANCELLED_ERROR = '播放已被取消';
const DECODE_ERROR = '无法解码音频文件，请确认格式受支持且文件未损坏';
const RESUME_ERROR = '无法启动音频播放，请检查系统音频输出后重试';
const DISPOSED_ERROR = '音频播放器已释放';
const INTERRUPTED_ERROR = '音频输出被系统中断，请检查音频设备后重试';
const CLOSED_ERROR = '音频输出已关闭，请重新播放';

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
 * - 所有异步步骤（解码/恢复上下文）都受 epoch 保护，过期的播放不会启动 source；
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
      try {
        playback.source.stop();
      } catch {
        // 已停止或上下文关闭时忽略
      }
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

  function handleStateChange(): void {
    const ctx = context;
    if (ctx === null || disposed) return;
    const playback = active;
    if (playback === null || intentionalSuspend) return;
    const state = ctx.state as string;

    if (state === 'closed') {
      active = null;
      epoch += 1;
      pending = null;
      releasePlayback(playback);
      notifyInterrupted(CLOSED_ERROR);
      return;
    }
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
    if (context !== null) return context;
    if (disposed) return null;
    const Ctor = resolveAudioContextCtor();
    if (Ctor === null) return null;
    try {
      const created = new Ctor();
      created.addEventListener('statechange', handleStateChange);
      context = created;
      intentionalSuspend = false;
      recovering = false;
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

  async function play(
    track: WhiteNoiseTrack,
    bytes: Uint8Array,
    nextVolume: number
  ): Promise<WhiteNoisePlayResult> {
    if (disposed) return { ok: false, error: DISPOSED_ERROR };
    volume = clampWhiteNoiseVolume(nextVolume);
    const myEpoch = ++epoch;
    pending = { epoch: myEpoch, trackId: track.id };

    const ctx = ensureContext();
    if (ctx === null) {
      if (myEpoch === epoch) pending = null;
      return { ok: false, error: UNSUPPORTED_ERROR };
    }

    // 保留 running 上下文，只停止并释放旧链路；切换不经过 suspend/resume。
    if (active !== null) {
      stopActive();
    }

    // 若上一轮暂停触发的 suspend 尚未落地，先等它结束，避免随后启动的声源被静默挂起。
    const pendingSuspend = suspendInFlight;
    if (pendingSuspend !== null) {
      await pendingSuspend;
      if (disposed || myEpoch !== epoch) {
        settleIdleIfStale(ctx, myEpoch);
        return { ok: false, error: CANCELLED_ERROR };
      }
    }

    if ((ctx.state as string) === 'closed') {
      if (myEpoch === epoch) pending = null;
      return { ok: false, error: RESUME_ERROR };
    }

    let buffer = decodedByTrackId.get(track.id);
    if (buffer === undefined) {
      try {
        const copy = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        ) as ArrayBuffer;
        buffer = await ctx.decodeAudioData(copy);
      } catch {
        if (myEpoch !== epoch) {
          settleIdleIfStale(ctx, myEpoch);
          return { ok: false, error: CANCELLED_ERROR };
        }
        decodedByTrackId.delete(track.id);
        pending = null;
        suspendIfRunning();
        return { ok: false, error: DECODE_ERROR };
      }
      if (myEpoch !== epoch || disposed) {
        settleIdleIfStale(ctx, myEpoch);
        return { ok: false, error: CANCELLED_ERROR };
      }
      decodedByTrackId.set(track.id, buffer);
    }
    if (myEpoch !== epoch || disposed) {
      settleIdleIfStale(ctx, myEpoch);
      return { ok: false, error: CANCELLED_ERROR };
    }

    if ((ctx.state as string) !== 'running') {
      const resumed = await safeResume(ctx);
      if (myEpoch !== epoch || disposed) {
        settleIdleIfStale(ctx, myEpoch);
        return { ok: false, error: CANCELLED_ERROR };
      }
      if (!resumed || (ctx.state as string) !== 'running') {
        pending = null;
        suspendIfRunning();
        return { ok: false, error: RESUME_ERROR };
      }
    }
    if (myEpoch !== epoch || disposed) {
      settleIdleIfStale(ctx, myEpoch);
      return { ok: false, error: CANCELLED_ERROR };
    }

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
      if (source !== null) {
        try {
          source.stop();
        } catch {
          // 忽略启动失败后的停止异常
        }
      }
      disconnectQuietly(source);
      disconnectQuietly(gain);
      if (myEpoch === epoch) {
        pending = null;
        suspendIfRunning();
      }
      return { ok: false, error: RESUME_ERROR };
    }

    if (myEpoch !== epoch || disposed) {
      try {
        source.stop();
      } catch {
        // 忽略过期启动的清理异常
      }
      disconnectQuietly(source);
      disconnectQuietly(gain);
      settleIdleIfStale(ctx, myEpoch);
      return { ok: false, error: CANCELLED_ERROR };
    }

    active = { trackId: track.id, source, gain, stopped: false };
    pending = null;
    intentionalSuspend = false;
    recovering = false;
    suspendInFlight = null;
    return { ok: true };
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
    const activeMatches = active !== null && active.trackId === trackId;
    const pendingMatches = pending !== null && pending.trackId === trackId;
    if (pendingMatches) {
      epoch += 1;
      pending = null;
    }
    if (activeMatches) {
      epoch += 1;
      stopActive();
      suspendIfRunning();
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    epoch += 1;
    pending = null;
    recovering = false;
    stopActive();
    const ctx = context;
    context = null;
    if (ctx !== null) {
      try {
        ctx.removeEventListener('statechange', handleStateChange);
      } catch {
        // 忽略监听器移除失败
      }
      safeClose(ctx);
    }
    decodedByTrackId.clear();
    intentionalSuspend = false;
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
