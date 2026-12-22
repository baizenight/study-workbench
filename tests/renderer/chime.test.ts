// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { playChime } from '../../src/renderer/timer/chime';

class FakeAudioParam {
  value = 0;
  calls: Array<{ method: string; value: number; time: number }> = [];

  setValueAtTime(value: number, time: number): this {
    this.calls.push({ method: 'setValueAtTime', value, time });
    return this;
  }

  exponentialRampToValueAtTime(value: number, time: number): this {
    this.calls.push({ method: 'exponentialRampToValueAtTime', value, time });
    return this;
  }
}

class FakeNode {
  connections: unknown[] = [];
  disconnected = false;

  connect(target: unknown): void {
    this.connections.push(target);
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

class FakeGainNode extends FakeNode {
  gain = new FakeAudioParam();
}

class FakeOscillatorNode extends FakeNode {
  type = 'sine';
  frequency = new FakeAudioParam();
  startedAt: number[] = [];
  stoppedAt: number[] = [];

  start(when: number): void {
    this.startedAt.push(when);
  }

  stop(when: number): void {
    this.stoppedAt.push(when);
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];

  currentTime = 12;
  state = 'running';
  destination = { kind: 'destination' };
  oscillators: FakeOscillatorNode[] = [];
  gains: FakeGainNode[] = [];
  resumeCalls = 0;
  closed = false;

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  createGain(): FakeGainNode {
    const gain = new FakeGainNode();
    this.gains.push(gain);
    return gain;
  }

  createOscillator(): FakeOscillatorNode {
    const oscillator = new FakeOscillatorNode();
    this.oscillators.push(oscillator);
    return oscillator;
  }

  resume(): Promise<void> {
    this.resumeCalls += 1;
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}

function installAudioContext(ctor: unknown): void {
  Object.defineProperty(window, 'AudioContext', {
    value: ctor,
    configurable: true,
    writable: true
  });
}

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(window, 'AudioContext');
  Reflect.deleteProperty(window, 'webkitAudioContext');
  FakeAudioContext.instances.length = 0;
});

describe('计时提示音 playChime', () => {
  it('没有任何 AudioContext 实现（jsdom 默认）时静默跳过且不抛错', () => {
    expect(() => playChime()).not.toThrow();
  });

  it('AudioContext 构造抛错时被吞掉，不向调用方抛错', () => {
    installAudioContext(
      class {
        constructor() {
          throw new Error('no audio device');
        }
      }
    );
    expect(() => playChime()).not.toThrow();
  });

  it('存在 AudioContext 时合成三音上行提示，播放结束后关闭上下文', () => {
    vi.useFakeTimers();
    installAudioContext(FakeAudioContext);

    expect(FakeAudioContext.instances).toHaveLength(0);
    playChime();

    expect(FakeAudioContext.instances).toHaveLength(1);
    const context = FakeAudioContext.instances[0]!;
    expect(context.oscillators).toHaveLength(3);
    // 1 个主增益 + 3 个单音包络增益
    expect(context.gains).toHaveLength(4);
    expect(context.gains[0]!.connections).toContain(context.destination);

    for (const oscillator of context.oscillators) {
      expect(oscillator.type).toBe('sine');
      expect(oscillator.startedAt).toHaveLength(1);
      expect(oscillator.stoppedAt).toHaveLength(1);
      expect(oscillator.stoppedAt[0]!).toBeGreaterThan(oscillator.startedAt[0]!);
      expect(oscillator.frequency.calls[0]?.method).toBe('setValueAtTime');
    }

    // 三个音高依次升高
    const frequencies = context.oscillators.map((oscillator) => oscillator.frequency.calls[0]?.value ?? 0);
    expect(frequencies[0]!).toBeLessThan(frequencies[1]!);
    expect(frequencies[1]!).toBeLessThan(frequencies[2]!);

    // 每个音都有起音/衰减包络
    for (const gain of context.gains.slice(1)) {
      expect(gain.gain.calls.map((call) => call.method)).toEqual([
        'setValueAtTime',
        'exponentialRampToValueAtTime',
        'exponentialRampToValueAtTime'
      ]);
    }

    expect(context.closed).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(context.closed).toBe(true);
  });

  it('没有 AudioContext 但存在 webkitAudioContext 时使用回退构造器', () => {
    vi.useFakeTimers();
    Object.defineProperty(window, 'webkitAudioContext', {
      value: FakeAudioContext,
      configurable: true,
      writable: true
    });

    playChime();
    expect(FakeAudioContext.instances).toHaveLength(1);
    vi.advanceTimersByTime(2_000);
    expect(FakeAudioContext.instances[0]!.closed).toBe(true);
  });

  it('suspended 状态下尝试恢复；中途出错也会关闭上下文且不抛错', () => {
    vi.useFakeTimers();
    class SuspendedFlakyAudioContext extends FakeAudioContext {
      constructor() {
        super();
        this.state = 'suspended';
      }

      override createOscillator(): FakeOscillatorNode {
        if (this.oscillators.length >= 1) {
          throw new Error('audio graph failed');
        }
        return super.createOscillator();
      }
    }
    installAudioContext(SuspendedFlakyAudioContext);

    expect(() => playChime()).not.toThrow();
    const context = FakeAudioContext.instances[0]!;
    expect(context.resumeCalls).toBe(1);
    expect(context.oscillators).toHaveLength(1);
    expect(context.closed).toBe(true);
  });
});
