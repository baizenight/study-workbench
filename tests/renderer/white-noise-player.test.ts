// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhiteNoiseTrack } from '../../src/shared/white-noise';
import { createWhiteNoisePlayer } from '../../src/renderer/white-noise/player';
import {
  FakeAudioBuffer,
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

const AUDIO_BYTES = new Uint8Array([1, 2, 3, 4]);

function fixedBytes(bytes: Uint8Array = AUDIO_BYTES): () => Promise<Uint8Array> {
  return () => Promise.resolve(bytes);
}

function makeTrack(id: string): WhiteNoiseTrack {
  return {
    id,
    name: `${id}.mp3`,
    extension: '.mp3',
    mimeType: 'audio/mpeg',
    size: AUDIO_BYTES.length,
    importedAt: '2026-12-22T00:00:00.000Z'
  };
}

function latestContext(): FakeAudioContext {
  const list = FakeAudioContext.instances;
  const ctx = list[list.length - 1];
  if (!ctx) throw new Error('尚未创建音频上下文');
  return ctx;
}

describe('白噪音播放器', () => {
  it('创建 player 不创建 AudioContext；无 AudioContext 或构造抛错时返回可读错误', async () => {
    const idle = createWhiteNoisePlayer();
    expect(FakeAudioContext.instances).toHaveLength(0);
    idle.dispose();

    resetFakeAudioContext();
    const noAudio = createWhiteNoisePlayer();
    const loadNoAudio = vi.fn(fixedBytes());
    expect(await noAudio.play(makeTrack('a'), loadNoAudio, 60)).toEqual({
      ok: false,
      error: '当前环境不支持音频播放'
    });
    expect(loadNoAudio).not.toHaveBeenCalled();
    expect(FakeAudioContext.instances).toHaveLength(0);
    noAudio.dispose();

    class BrokenAudioContext {
      constructor() {
        throw new Error('construct failed');
      }
    }
    installFakeAudioContext(BrokenAudioContext as unknown as typeof FakeAudioContext);
    const broken = createWhiteNoisePlayer();
    const loadBroken = vi.fn(fixedBytes());
    expect(await broken.play(makeTrack('a'), loadBroken, 60)).toEqual({
      ok: false,
      error: '当前环境不支持音频播放'
    });
    expect(loadBroken).not.toHaveBeenCalled();
    broken.dispose();
  });

  it('首次 play 才懒创建 context，懒加载并解码独立 ArrayBuffer，正确连接节点链与增益', async () => {
    const player = createWhiteNoisePlayer();
    const backing = new Uint8Array([9, 9, 1, 2, 3, 4, 9]);
    const view = backing.subarray(2, 6);
    const load = vi.fn(fixedBytes(view));

    expect(FakeAudioContext.instances).toHaveLength(0);
    expect(await player.play(makeTrack('a'), load, 60)).toEqual({ ok: true });
    expect(load).toHaveBeenCalledTimes(1);
    expect(FakeAudioContext.instances).toHaveLength(1);
    const ctx = latestContext();

    expect(ctx.decodedInputs).toHaveLength(1);
    const input = ctx.decodedInputs[0]!;
    expect(input).not.toBe(backing.buffer);
    expect(input.byteLength).toBe(4);
    expect(Array.from(new Uint8Array(input))).toEqual([1, 2, 3, 4]);

    expect(ctx.gains).toHaveLength(1);
    const gain = ctx.gains[0]!;
    expect(gain.gain.value).toBe(0.6);
    expect(gain.connections).toContain(ctx.destination);

    expect(ctx.bufferSources).toHaveLength(1);
    const source = ctx.bufferSources[0]!;
    expect(source.loop).toBe(true);
    expect(source.startedAt).toHaveLength(1);
    expect(source.connections).toContain(gain);
    expect(source.buffer).toBe(ctx.buffers[0]);

    player.setVolume(35);
    expect(gain.gain.value).toBe(0.35);
    player.setVolume(0);
    expect(gain.gain.value).toBe(0);
    expect(Object.is(gain.gain.value, 0)).toBe(true);
    player.setVolume(100);
    expect(gain.gain.value).toBe(1);
    player.setVolume(180);
    expect(gain.gain.value).toBe(1);
    player.setVolume(-5);
    expect(gain.gain.value).toBe(0);
    player.setVolume(Number.NaN);
    expect(gain.gain.value).toBe(0);
    player.dispose();
  });

  it('play 记录并 clamp 音量：0 严格静音，新播放使用传入音量且缓存命中不重复加载', async () => {
    const player = createWhiteNoisePlayer();
    player.setVolume(0);
    player.setVolume(35);
    expect(FakeAudioContext.instances).toHaveLength(0);

    const track = makeTrack('a');
    const load = vi.fn(fixedBytes());
    expect(await player.play(track, load, 0)).toEqual({ ok: true });
    const ctx = latestContext();
    expect(ctx.gains[0]!.gain.value).toBe(0);
    expect(Object.is(ctx.gains[0]!.gain.value, 0)).toBe(true);

    player.pause();
    await flush();
    expect(await player.play(track, load, 35)).toEqual({ ok: true });
    expect(ctx.gains[1]!.gain.value).toBe(0.35);

    player.pause();
    await flush();
    expect(await player.play(track, load, 200)).toEqual({ ok: true });
    expect(ctx.gains[2]!.gain.value).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(ctx.decodedInputs).toHaveLength(1);
    player.dispose();
  });

  it('同一曲目复用解码缓存且完全不调用 loadBytes；切换曲目重新加载解码并释放旧节点，切换不触发 suspend/resume', async () => {
    const player = createWhiteNoisePlayer();
    const a = makeTrack('a');
    const b = makeTrack('b');
    const loadA = vi.fn(async () => new Uint8Array([1]));
    const loadB = vi.fn(async () => new Uint8Array([2]));

    expect(await player.play(a, loadA, 60)).toEqual({ ok: true });
    const ctx = latestContext();
    expect(loadA).toHaveBeenCalledTimes(1);
    expect(ctx.decodedInputs).toHaveLength(1);
    const firstSource = ctx.bufferSources[0]!;
    const firstGain = ctx.gains[0]!;

    const failLoad = vi.fn(async () => {
      throw new Error('缓存命中不应读取字节');
    });
    expect(await player.play(a, failLoad, 60)).toEqual({ ok: true });
    expect(failLoad).not.toHaveBeenCalled();
    expect(loadA).toHaveBeenCalledTimes(1);
    expect(ctx.decodedInputs).toHaveLength(1);
    expect(firstSource.stoppedAt).toHaveLength(1);
    expect(firstSource.disconnected).toBe(true);
    expect(firstGain.disconnected).toBe(true);
    const secondSource = ctx.bufferSources[1]!;
    const secondGain = ctx.gains[1]!;

    expect(await player.play(b, loadB, 60)).toEqual({ ok: true });
    expect(loadB).toHaveBeenCalledTimes(1);
    expect(ctx.decodedInputs).toHaveLength(2);
    expect(secondSource.stoppedAt).toHaveLength(1);
    expect(secondSource.disconnected).toBe(true);
    expect(secondGain.disconnected).toBe(true);
    expect(ctx.suspendCalls).toBe(0);
    expect(ctx.resumeCalls).toBe(0);
    expect(ctx.state).toBe('running');
    expect(ctx.bufferSources).toHaveLength(3);
    const thirdSource = ctx.bufferSources[2]!;
    expect(thirdSource.startedAt).toHaveLength(1);
    expect(thirdSource.buffer).toBe(ctx.buffers[1]);
    expect(ctx.gains[2]!.gain.value).toBe(0.6);
    player.dispose();
  });

  it('pause/stop 停止并释放节点、挂起一次且幂等；恢复播放不会重新加载字节，只 resume 并启动新 source', async () => {
    const player = createWhiteNoisePlayer();
    const track = makeTrack('a');
    const load = vi.fn(fixedBytes());
    await player.play(track, load, 60);
    const ctx = latestContext();
    const firstSource = ctx.bufferSources[0]!;
    const firstGain = ctx.gains[0]!;

    player.pause();
    expect(firstSource.stoppedAt).toHaveLength(1);
    expect(firstSource.disconnected).toBe(true);
    expect(firstGain.disconnected).toBe(true);
    player.pause();
    expect(firstSource.stoppedAt).toHaveLength(1);
    await flush();
    expect(ctx.suspendCalls).toBe(1);
    expect(ctx.state).toBe('suspended');

    const resumeLoad = vi.fn(async () => {
      throw new Error('暂停恢复不应重新读取字节');
    });
    expect(await player.play(track, resumeLoad, 35)).toEqual({ ok: true });
    expect(resumeLoad).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(1);
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.state).toBe('running');
    expect(ctx.decodedInputs).toHaveLength(1);
    expect(ctx.bufferSources).toHaveLength(2);
    const secondSource = ctx.bufferSources[1]!;
    expect(secondSource.startedAt).toHaveLength(1);
    expect(ctx.gains[1]!.gain.value).toBe(0.35);

    player.stop();
    expect(secondSource.stoppedAt).toHaveLength(1);
    expect(secondSource.disconnected).toBe(true);
    expect(ctx.gains[1]!.disconnected).toBe(true);
    player.stop();
    expect(secondSource.stoppedAt).toHaveLength(1);
    await flush();
    expect(ctx.suspendCalls).toBe(2);
    expect(ctx.state).toBe('suspended');
    player.dispose();
  });

  it('暂停触发的 suspend 尚未完成时立即播放，会等待挂起结束后再恢复并启动声源', async () => {
    const suspend = deferred<void>();
    audioOptions = { suspendImpl: () => suspend.promise };
    const player = createWhiteNoisePlayer();
    const track = makeTrack('a');
    const load = vi.fn(fixedBytes());
    expect(await player.play(track, load, 60)).toEqual({ ok: true });
    const ctx = latestContext();
    const firstSource = ctx.bufferSources[0]!;

    player.pause();
    const pendingPlay = player.play(track, load, 60);
    await flush();
    expect(ctx.suspendCalls).toBe(1);
    expect(ctx.resumeCalls).toBe(0);
    expect(ctx.bufferSources).toHaveLength(1);
    expect(firstSource.stoppedAt).toHaveLength(1);

    suspend.resolve();
    expect(await pendingPlay).toEqual({ ok: true });
    expect(load).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe('running');
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.bufferSources).toHaveLength(2);
    expect(ctx.bufferSources[1]!.startedAt).toHaveLength(1);
    expect(ctx.gains[1]!.gain.value).toBe(0.6);
    player.dispose();
  });

  it('resume 失败或恢复后仍非 running 时返回可读错误且不创建节点', async () => {
    audioOptions = {
      state: 'suspended',
      resumeImpl: () => Promise.reject(new Error('no output'))
    };
    const player = createWhiteNoisePlayer();
    const failure = await player.play(makeTrack('a'), fixedBytes(), 60);
    expect(failure).toEqual({
      ok: false,
      error: '无法启动音频播放，请检查系统音频输出后重试'
    });
    const ctx = latestContext();
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.bufferSources).toHaveLength(0);

    ctx.resume = () => {
      ctx.resumeCalls += 1;
      return Promise.resolve();
    };
    ctx.state = 'suspended';
    expect(await player.play(makeTrack('b'), fixedBytes(), 60)).toEqual({
      ok: false,
      error: '无法启动音频播放，请检查系统音频输出后重试'
    });
    expect(ctx.resumeCalls).toBe(2);
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.bufferSources).toHaveLength(0);
    player.dispose();
  });

  it('解码失败（reject 或同步抛错）转为可读错误、不残留节点且可重试重新解码', async () => {
    audioOptions.decodeImpl = () => Promise.reject(new Error('bad codec'));
    const player = createWhiteNoisePlayer();
    const track = makeTrack('a');
    const load = vi.fn(fixedBytes());

    expect(await player.play(track, load, 60)).toEqual({
      ok: false,
      error: '无法解码音频文件，请确认格式受支持且文件未损坏'
    });
    const ctx = latestContext();
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.bufferSources).toHaveLength(0);
    expect(ctx.decodedInputs).toHaveLength(1);

    audioOptions.decodeImpl = () => {
      throw 'not an error object';
    };
    expect(await player.play(track, load, 60)).toEqual({
      ok: false,
      error: '无法解码音频文件，请确认格式受支持且文件未损坏'
    });
    expect(ctx.decodedInputs).toHaveLength(2);
    expect(ctx.gains).toHaveLength(0);

    ctx.decodeAudioData = () => {
      throw new Error('sync decode failure');
    };
    expect(await player.play(track, load, 60)).toEqual({
      ok: false,
      error: '无法解码音频文件，请确认格式受支持且文件未损坏'
    });
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.bufferSources).toHaveLength(0);

    audioOptions.decodeImpl = undefined;
    ctx.decodeAudioData = FakeAudioContext.prototype.decodeAudioData;
    expect(await player.play(track, load, 60)).toEqual({ ok: true });
    expect(load).toHaveBeenCalledTimes(4);
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.gains[0]!.gain.value).toBe(0.6);
    player.dispose();
  });

  it('loadBytes 抛错、返回非法字节或同步抛错时返回可读失败、不启动播放且可重试', async () => {
    const player = createWhiteNoisePlayer();
    const track = makeTrack('a');

    const throwing = vi.fn(async () => {
      throw new Error('文件丢失');
    });
    expect(await player.play(track, throwing, 60)).toEqual({
      ok: false,
      error: '无法读取音频文件：文件丢失'
    });
    const ctx = latestContext();
    expect(throwing).toHaveBeenCalledTimes(1);
    expect(ctx.decodedInputs).toHaveLength(0);
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.bufferSources).toHaveLength(0);

    const emptyMessage = vi.fn(async () => {
      throw new Error('   ');
    });
    expect(await player.play(track, emptyMessage, 60)).toEqual({
      ok: false,
      error: '无法读取音频文件，请重试'
    });

    const invalidValue = vi.fn(async () => null as unknown as Uint8Array);
    expect(await player.play(track, invalidValue, 60)).toEqual({
      ok: false,
      error: '无法读取音频文件，请重试'
    });

    const emptyBytes = vi.fn(async () => new Uint8Array(0));
    expect(await player.play(track, emptyBytes, 60)).toEqual({
      ok: false,
      error: '无法读取音频文件，请重试'
    });

    const syncThrow = vi.fn(() => {
      throw new Error('同步失败');
    });
    expect(await player.play(track, syncThrow, 60)).toEqual({
      ok: false,
      error: '无法读取音频文件：同步失败'
    });
    expect(ctx.decodedInputs).toHaveLength(0);
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.bufferSources).toHaveLength(0);

    const retryLoad = vi.fn(async () => AUDIO_BYTES);
    expect(await player.play(track, retryLoad, 60)).toEqual({ ok: true });
    expect(retryLoad).toHaveBeenCalledTimes(1);
    expect(ctx.decodedInputs).toHaveLength(1);
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.gains).toHaveLength(1);
    player.dispose();
  });

  it('解码未决时 pause 或 dispose 使旧 play 取消且绝不启动 source', async () => {
    const decodeA = deferred<FakeAudioBuffer>();
    audioOptions.decodeImpl = () => decodeA.promise;
    const player = createWhiteNoisePlayer();
    const pending = player.play(makeTrack('a'), fixedBytes(), 60);
    await flush();
    const ctx = latestContext();
    expect(ctx.decodedInputs).toHaveLength(1);

    player.pause();
    decodeA.resolve(new FakeAudioBuffer());
    expect(await pending).toEqual({ ok: false, error: '播放已被取消' });
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.bufferSources).toHaveLength(0);
    player.dispose();

    const decodeB = deferred<FakeAudioBuffer>();
    audioOptions.decodeImpl = () => decodeB.promise;
    const player2 = createWhiteNoisePlayer();
    const pending2 = player2.play(makeTrack('b'), fixedBytes(), 60);
    await flush();
    const ctx2 = latestContext();
    player2.dispose();
    decodeB.resolve(new FakeAudioBuffer());
    expect(await pending2).toEqual({ ok: false, error: '播放已被取消' });
    expect(ctx2.gains).toHaveLength(0);
    expect(ctx2.bufferSources).toHaveLength(0);
    expect(ctx2.closeCalls).toBe(1);
    expect(ctx2.listenerCount('statechange')).toBe(0);
  });

  it('解码未决时切换曲目：旧 play 取消不启动，只保留最新曲目的 source', async () => {
    const decodes: Deferred<FakeAudioBuffer>[] = [];
    audioOptions.decodeImpl = () => {
      const next = deferred<FakeAudioBuffer>();
      decodes.push(next);
      return next.promise;
    };
    const player = createWhiteNoisePlayer();
    const pA = player.play(makeTrack('a'), fixedBytes(new Uint8Array([1])), 60);
    await flush();
    expect(decodes).toHaveLength(1);
    const pB = player.play(makeTrack('b'), fixedBytes(new Uint8Array([2])), 60);
    await flush();
    const ctx = latestContext();
    expect(ctx.decodedInputs).toHaveLength(2);

    decodes[0]!.resolve(new FakeAudioBuffer());
    expect(await pA).toEqual({ ok: false, error: '播放已被取消' });
    expect(ctx.bufferSources).toHaveLength(0);
    expect(ctx.gains).toHaveLength(0);

    decodes[1]!.resolve(new FakeAudioBuffer());
    expect(await pB).toEqual({ ok: true });
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.bufferSources[0]!.startedAt).toHaveLength(1);
    expect(ctx.bufferSources[0]!.buffer).toBe(ctx.buffers[1]);
    expect(ctx.gains).toHaveLength(1);
    player.dispose();
  });

  it('快速连续切换曲目时只有最新曲目会启动 source', async () => {
    const player = createWhiteNoisePlayer();
    const pA = player.play(makeTrack('a'), fixedBytes(new Uint8Array([1])), 60);
    const pB = player.play(makeTrack('b'), fixedBytes(new Uint8Array([2])), 60);
    const pC = player.play(makeTrack('c'), fixedBytes(new Uint8Array([3])), 60);
    const [rA, rB, rC] = await Promise.all([pA, pB, pC]);
    expect(rA).toEqual({ ok: false, error: '播放已被取消' });
    expect(rB).toEqual({ ok: false, error: '播放已被取消' });
    expect(rC).toEqual({ ok: true });
    const ctx = latestContext();
    expect(ctx.decodedInputs).toHaveLength(1);
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.bufferSources[0]!.startedAt).toHaveLength(1);
    expect(ctx.gains).toHaveLength(1);
    expect(ctx.bufferSources[0]!.buffer).toBe(ctx.buffers[0]);
    player.dispose();
  });

  it('resume 未决时切换或暂停也不会启动陈旧 source', async () => {
    audioOptions = { state: 'suspended' };
    const resumeA = deferred<void>();
    let resumeCount = 0;
    audioOptions.resumeImpl = () => {
      resumeCount += 1;
      if (resumeCount === 1) return resumeA.promise;
      return Promise.resolve();
    };
    const player = createWhiteNoisePlayer();
    const pA = player.play(makeTrack('a'), fixedBytes(), 60);
    await flush();
    const pB = player.play(makeTrack('b'), fixedBytes(), 60);
    await flush();
    expect(await pB).toEqual({ ok: true });
    const ctx = latestContext();
    expect(ctx.resumeCalls).toBe(2);

    resumeA.resolve();
    expect(await pA).toEqual({ ok: false, error: '播放已被取消' });
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.bufferSources[0]!.startedAt).toHaveLength(1);
    expect(ctx.gains).toHaveLength(1);
    player.dispose();

    const resumePause = deferred<void>();
    audioOptions = { state: 'suspended', resumeImpl: () => resumePause.promise };
    const player2 = createWhiteNoisePlayer();
    const pending = player2.play(makeTrack('c'), fixedBytes(), 60);
    await flush();
    const ctx2 = latestContext();
    player2.pause();
    resumePause.resolve();
    expect(await pending).toEqual({ ok: false, error: '播放已被取消' });
    expect(ctx2.resumeCalls).toBe(1);
    expect(ctx2.gains).toHaveLength(0);
    expect(ctx2.bufferSources).toHaveLength(0);
    player2.dispose();
  });

  it('播放中系统挂起后自动恢复 running 时不中断播放也不报错', async () => {
    const onInterrupted = vi.fn();
    const player = createWhiteNoisePlayer({ onInterrupted });
    await player.play(makeTrack('a'), fixedBytes(), 60);
    const ctx = latestContext();
    const source = ctx.bufferSources[0]!;
    expect(ctx.listenerCount('statechange')).toBe(1);

    ctx.dispatchStateChange('suspended');
    await flush();
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.state).toBe('running');
    expect(onInterrupted).not.toHaveBeenCalled();
    expect(source.stoppedAt).toHaveLength(0);
    expect(source.disconnected).toBe(false);
    expect(ctx.gains[0]!.disconnected).toBe(false);
    player.setVolume(30);
    expect(ctx.gains[0]!.gain.value).toBe(0.3);
    player.dispose();
  });

  it('系统挂起后恢复失败会停止节点并只回调一次可读错误', async () => {
    const onInterrupted = vi.fn();
    audioOptions.resumeImpl = () => Promise.reject(new Error('device lost'));
    const player = createWhiteNoisePlayer({ onInterrupted });
    await player.play(makeTrack('a'), fixedBytes(), 60);
    const ctx = latestContext();
    const source = ctx.bufferSources[0]!;
    const gain = ctx.gains[0]!;

    ctx.dispatchStateChange('suspended');
    await flush();
    expect(ctx.resumeCalls).toBe(1);
    expect(onInterrupted).toHaveBeenCalledTimes(1);
    expect(onInterrupted).toHaveBeenCalledWith('音频输出被系统中断，请检查音频设备后重试');
    expect(source.stoppedAt).toHaveLength(1);
    expect(source.disconnected).toBe(true);
    expect(gain.disconnected).toBe(true);

    ctx.dispatchStateChange('suspended');
    await flush();
    player.pause();
    await flush();
    expect(onInterrupted).toHaveBeenCalledTimes(1);
    expect(ctx.resumeCalls).toBe(1);
    expect(source.stoppedAt).toHaveLength(1);
    player.dispose();
  });

  it('系统挂起后 resume 完成但上下文仍非 running 时按中断处理', async () => {
    const onInterrupted = vi.fn();
    const player = createWhiteNoisePlayer({ onInterrupted });
    await player.play(makeTrack('a'), fixedBytes(), 60);
    const ctx = latestContext();
    const source = ctx.bufferSources[0]!;
    ctx.resume = () => {
      ctx.resumeCalls += 1;
      return Promise.resolve();
    };

    ctx.dispatchStateChange('suspended');
    await flush();
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.state).toBe('suspended');
    expect(onInterrupted).toHaveBeenCalledTimes(1);
    expect(onInterrupted).toHaveBeenCalledWith('音频输出被系统中断，请检查音频设备后重试');
    expect(source.stoppedAt).toHaveLength(1);
    expect(source.disconnected).toBe(true);
    expect(ctx.gains[0]!.disconnected).toBe(true);
    player.dispose();
  });

  it('系统挂起自动恢复尚未完成时暂停，恢复完成后会再次挂起而不是空转', async () => {
    const resume = deferred<void>();
    const player = createWhiteNoisePlayer();
    await player.play(makeTrack('a'), fixedBytes(), 60);
    const ctx = latestContext();
    audioOptions.resumeImpl = () => resume.promise;

    ctx.dispatchStateChange('suspended');
    await flush();
    expect(ctx.resumeCalls).toBe(1);
    player.pause();
    resume.resolve();
    await flush();
    expect(ctx.state).toBe('suspended');
    expect(ctx.suspendCalls).toBe(1);
    player.dispose();
  });

  it('正常 pause 引起的挂起不触发中断回调与自动恢复', async () => {
    const onInterrupted = vi.fn();
    const player = createWhiteNoisePlayer({ onInterrupted });
    await player.play(makeTrack('a'), fixedBytes(), 60);
    const ctx = latestContext();

    player.pause();
    await flush();
    expect(ctx.suspendCalls).toBe(1);
    expect(ctx.state).toBe('suspended');
    ctx.dispatchStateChange('suspended');
    await flush();
    expect(ctx.resumeCalls).toBe(0);
    expect(onInterrupted).not.toHaveBeenCalled();
    expect(ctx.bufferSources[0]!.stoppedAt).toHaveLength(1);

    expect(await player.play(makeTrack('a'), fixedBytes(), 60)).toEqual({ ok: true });
    expect(ctx.resumeCalls).toBe(1);
    expect(onInterrupted).not.toHaveBeenCalled();
    player.dispose();
  });

  it('上下文变为 closed 时清理 active 并回调可读错误，之后再次 play 会重建上下文成功', async () => {
    const onInterrupted = vi.fn();
    const player = createWhiteNoisePlayer({ onInterrupted });
    await player.play(makeTrack('a'), fixedBytes(), 60);
    const ctx = latestContext();
    const source = ctx.bufferSources[0]!;
    const gain = ctx.gains[0]!;

    ctx.dispatchStateChange('closed');
    await flush();
    expect(onInterrupted).toHaveBeenCalledTimes(1);
    expect(onInterrupted.mock.calls[0]![0]).toContain('音频');
    expect(source.stoppedAt).toHaveLength(1);
    expect(source.disconnected).toBe(true);
    expect(gain.disconnected).toBe(true);
    expect(ctx.listenerCount('statechange')).toBe(0);

    ctx.dispatchStateChange('closed');
    player.pause();
    expect(onInterrupted).toHaveBeenCalledTimes(1);
    expect(source.stoppedAt).toHaveLength(1);

    const loadB = vi.fn(async () => AUDIO_BYTES);
    expect(await player.play(makeTrack('b'), loadB, 60)).toEqual({ ok: true });
    expect(loadB).toHaveBeenCalledTimes(1);
    expect(FakeAudioContext.instances).toHaveLength(2);
    const nextCtx = latestContext();
    expect(nextCtx).not.toBe(ctx);
    expect(nextCtx.bufferSources).toHaveLength(1);
    expect(nextCtx.bufferSources[0]!.startedAt).toHaveLength(1);
    expect(ctx.bufferSources).toHaveLength(1);
    expect(onInterrupted).toHaveBeenCalledTimes(1);
    player.dispose();
    expect(nextCtx.closeCalls).toBe(1);
    expect(nextCtx.listenerCount('statechange')).toBe(0);
  });

  it('现有上下文已 closed（未触发 statechange）时 ensureContext 移除监听并重建成功', async () => {
    const player = createWhiteNoisePlayer();
    await player.play(makeTrack('a'), fixedBytes(), 60);
    const ctx1 = latestContext();
    const source1 = ctx1.bufferSources[0]!;
    ctx1.state = 'closed';

    const loadB = vi.fn(async () => AUDIO_BYTES);
    expect(await player.play(makeTrack('b'), loadB, 60)).toEqual({ ok: true });
    const ctx2 = latestContext();
    expect(FakeAudioContext.instances).toHaveLength(2);
    expect(ctx2).not.toBe(ctx1);
    expect(ctx1.listenerCount('statechange')).toBe(0);
    expect(source1.stoppedAt).toHaveLength(1);
    expect(source1.disconnected).toBe(true);
    expect(ctx1.gains[0]!.disconnected).toBe(true);
    expect(loadB).toHaveBeenCalledTimes(1);
    expect(ctx2.bufferSources).toHaveLength(1);
    expect(ctx2.bufferSources[0]!.startedAt).toHaveLength(1);
    player.dispose();
  });

  it('解码等待期间上下文被关闭会丢弃旧上下文、重建并继续本次播放', async () => {
    const decodes: Deferred<FakeAudioBuffer>[] = [];
    audioOptions.decodeImpl = () => {
      const next = deferred<FakeAudioBuffer>();
      decodes.push(next);
      return next.promise;
    };
    const player = createWhiteNoisePlayer();
    const load = vi.fn(async () => AUDIO_BYTES);
    const pending = player.play(makeTrack('a'), load, 60);
    await flush();
    const ctx1 = latestContext();
    expect(decodes).toHaveLength(1);
    expect(ctx1.decodedInputs).toHaveLength(1);

    ctx1.dispatchStateChange('closed');
    expect(ctx1.listenerCount('statechange')).toBe(0);
    decodes[0]!.resolve(new FakeAudioBuffer());
    await flush();
    const ctx2 = latestContext();
    expect(FakeAudioContext.instances).toHaveLength(2);
    expect(ctx2).not.toBe(ctx1);
    expect(decodes).toHaveLength(2);
    expect(ctx2.decodedInputs).toHaveLength(1);

    decodes[1]!.resolve(new FakeAudioBuffer());
    expect(await pending).toEqual({ ok: true });
    expect(load).toHaveBeenCalledTimes(1);
    expect(ctx1.gains).toHaveLength(0);
    expect(ctx1.bufferSources).toHaveLength(0);
    expect(ctx2.bufferSources).toHaveLength(1);
    expect(ctx2.bufferSources[0]!.startedAt).toHaveLength(1);
    expect(ctx2.bufferSources[0]!.buffer).toBe(ctx2.buffers[0]);
    player.dispose();
  });

  it('resume 等待期间上下文被关闭会重建并继续本次播放', async () => {
    const resume = deferred<void>();
    audioOptions = { state: 'suspended', resumeImpl: () => resume.promise };
    const player = createWhiteNoisePlayer();
    const load = vi.fn(async () => AUDIO_BYTES);
    const pending = player.play(makeTrack('a'), load, 60);
    await flush();
    const ctx1 = latestContext();
    expect(ctx1.resumeCalls).toBe(1);
    expect(ctx1.decodedInputs).toHaveLength(1);

    ctx1.dispatchStateChange('closed');
    resume.resolve();
    await flush();
    const ctx2 = latestContext();
    expect(FakeAudioContext.instances).toHaveLength(2);
    expect(ctx2).not.toBe(ctx1);
    expect(ctx2.resumeCalls).toBe(1);
    expect(await pending).toEqual({ ok: true });
    expect(load).toHaveBeenCalledTimes(1);
    expect(ctx1.bufferSources).toHaveLength(0);
    expect(ctx2.bufferSources).toHaveLength(1);
    expect(ctx2.bufferSources[0]!.startedAt).toHaveLength(1);
    expect(ctx2.bufferSources[0]!.buffer).toBe(ctx1.buffers[0]);
    expect(ctx2.state).toBe('running');
    player.dispose();
  });

  it('等待暂停挂起完成期间上下文被关闭会重建并继续本次播放', async () => {
    const suspend = deferred<void>();
    audioOptions = { suspendImpl: () => suspend.promise };
    const player = createWhiteNoisePlayer();
    await player.play(makeTrack('a'), fixedBytes(), 60);
    const ctx1 = latestContext();

    player.pause();
    expect(ctx1.suspendCalls).toBe(1);
    const loadB = vi.fn(async () => new Uint8Array([2]));
    const pending = player.play(makeTrack('b'), loadB, 60);
    await flush();
    expect(loadB).not.toHaveBeenCalled();

    ctx1.dispatchStateChange('closed');
    suspend.resolve();
    expect(await pending).toEqual({ ok: true });
    const ctx2 = latestContext();
    expect(FakeAudioContext.instances).toHaveLength(2);
    expect(ctx2).not.toBe(ctx1);
    expect(loadB).toHaveBeenCalledTimes(1);
    expect(ctx2.decodedInputs).toHaveLength(1);
    expect(ctx2.bufferSources).toHaveLength(1);
    expect(ctx2.bufferSources[0]!.startedAt).toHaveLength(1);
    expect(ctx1.listenerCount('statechange')).toBe(0);
    player.dispose();
  });

  it('解码缓存按 LRU 最多保留 3 首，命中刷新最近使用并淘汰最旧曲目', async () => {
    const player = createWhiteNoisePlayer();
    const a = makeTrack('a');
    const b = makeTrack('b');
    const c = makeTrack('c');
    const d = makeTrack('d');
    const loadA = vi.fn(async () => new Uint8Array([1]));
    const loadB = vi.fn(async () => new Uint8Array([2]));
    const loadC = vi.fn(async () => new Uint8Array([3]));
    const loadD = vi.fn(async () => new Uint8Array([4]));

    expect(await player.play(a, loadA, 60)).toEqual({ ok: true });
    expect(await player.play(b, loadB, 60)).toEqual({ ok: true });
    expect(await player.play(c, loadC, 60)).toEqual({ ok: true });
    const ctx = latestContext();
    expect(ctx.decodedInputs).toHaveLength(3);

    expect(await player.play(a, loadA, 60)).toEqual({ ok: true });
    expect(loadA).toHaveBeenCalledTimes(1);
    expect(ctx.decodedInputs).toHaveLength(3);

    expect(await player.play(d, loadD, 60)).toEqual({ ok: true });
    expect(loadD).toHaveBeenCalledTimes(1);
    expect(ctx.decodedInputs).toHaveLength(4);

    expect(await player.play(a, loadA, 60)).toEqual({ ok: true });
    expect(await player.play(c, loadC, 60)).toEqual({ ok: true });
    expect(loadA).toHaveBeenCalledTimes(1);
    expect(loadC).toHaveBeenCalledTimes(1);
    expect(ctx.decodedInputs).toHaveLength(4);

    expect(await player.play(b, loadB, 60)).toEqual({ ok: true });
    expect(loadB).toHaveBeenCalledTimes(2);
    expect(ctx.decodedInputs).toHaveLength(5);
    player.dispose();
  });

  it('removeTrack 当前曲目会停止并清缓存，其他曲目缓存保留', async () => {
    const player = createWhiteNoisePlayer();
    const a = makeTrack('a');
    const b = makeTrack('b');
    const loadA = vi.fn(async () => AUDIO_BYTES);
    const loadB = vi.fn(async () => AUDIO_BYTES);
    await player.play(a, loadA, 60);
    await player.play(b, loadB, 60);
    const ctx = latestContext();
    const sourceB = ctx.bufferSources[1]!;
    expect(ctx.decodedInputs).toHaveLength(2);
    expect(loadA).toHaveBeenCalledTimes(1);
    expect(loadB).toHaveBeenCalledTimes(1);

    player.removeTrack('a');
    expect(sourceB.stoppedAt).toHaveLength(0);
    expect(ctx.decodedInputs).toHaveLength(2);

    expect(await player.play(a, loadA, 60)).toEqual({ ok: true });
    expect(loadA).toHaveBeenCalledTimes(2);
    expect(ctx.decodedInputs).toHaveLength(3);
    expect(await player.play(b, loadB, 60)).toEqual({ ok: true });
    expect(loadB).toHaveBeenCalledTimes(1);
    expect(ctx.decodedInputs).toHaveLength(3);

    const activeSource = ctx.bufferSources[3]!;
    const activeGain = ctx.gains[3]!;
    expect(activeSource.startedAt).toHaveLength(1);
    const suspendBefore = ctx.suspendCalls;
    player.removeTrack('b');
    expect(activeSource.stoppedAt).toHaveLength(1);
    expect(activeSource.disconnected).toBe(true);
    expect(activeGain.disconnected).toBe(true);
    expect(ctx.suspendCalls).toBe(suspendBefore + 1);
    await flush();
    expect(ctx.state).toBe('suspended');

    expect(await player.play(b, loadB, 60)).toEqual({ ok: true });
    expect(loadB).toHaveBeenCalledTimes(2);
    expect(ctx.decodedInputs).toHaveLength(4);
    player.dispose();
  });

  it('removeTrack 匹配尚未完成的 pending 时取消播放且不缓存解码结果', async () => {
    const load = deferred<Uint8Array>();
    const player = createWhiteNoisePlayer();
    const pending = player.play(makeTrack('a'), () => load.promise, 60);
    await flush();
    const ctx = latestContext();

    player.removeTrack('a');
    load.resolve(AUDIO_BYTES);
    expect(await pending).toEqual({ ok: false, error: '播放已被取消' });
    expect(ctx.decodedInputs).toHaveLength(0);
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.bufferSources).toHaveLength(0);
    player.dispose();
  });

  it('dispose 幂等、停止节点、移除 statechange 监听、关闭上下文并拒绝后续播放', async () => {
    const onInterrupted = vi.fn();
    const player = createWhiteNoisePlayer({ onInterrupted });
    const loadA = vi.fn(async () => AUDIO_BYTES);
    await player.play(makeTrack('a'), loadA, 60);
    const ctx = latestContext();
    const source = ctx.bufferSources[0]!;
    const gain = ctx.gains[0]!;
    expect(ctx.listenerCount('statechange')).toBe(1);

    player.dispose();
    expect(source.stoppedAt).toHaveLength(1);
    expect(source.disconnected).toBe(true);
    expect(gain.disconnected).toBe(true);
    expect(ctx.listenerCount('statechange')).toBe(0);
    expect(ctx.closeCalls).toBe(1);
    expect(ctx.closed).toBe(true);

    player.dispose();
    expect(ctx.closeCalls).toBe(1);
    expect(source.stoppedAt).toHaveLength(1);
    ctx.dispatchStateChange('suspended');
    expect(onInterrupted).not.toHaveBeenCalled();

    const blockedLoad = vi.fn(async () => AUDIO_BYTES);
    expect(await player.play(makeTrack('b'), blockedLoad, 60)).toEqual({
      ok: false,
      error: '音频播放器已释放'
    });
    expect(blockedLoad).not.toHaveBeenCalled();
    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.gains).toHaveLength(1);
    expect(ctx.listenerCount('statechange')).toBe(0);
  });
});
