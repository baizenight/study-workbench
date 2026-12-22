// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_WHITE_NOISE_ID,
  DEFAULT_WHITE_NOISE_VOLUME,
  WHITE_NOISE_PRESETS,
  clampWhiteNoiseVolume,
  findWhiteNoisePreset,
  type WhiteNoiseId
} from '../../src/renderer/white-noise/catalog';
import { createWhiteNoiseEngine } from '../../src/renderer/white-noise/engine';

class FakeAudioParam {
  value = 0;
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

class FakeBiquadFilterNode extends FakeNode {
  type: BiquadFilterType = 'lowpass';
  frequency = new FakeAudioParam();
  Q = new FakeAudioParam();
}

class FakeAudioBuffer {
  readonly duration: number;
  readonly channels: Float32Array[];

  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number
  ) {
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  getChannelData(channel: number): Float32Array {
    const data = this.channels[channel];
    if (!data) throw new Error(`channel ${channel} out of range`);
    return data;
  }
}

class FakeBufferSourceNode extends FakeNode {
  buffer: FakeAudioBuffer | null = null;
  loop = false;
  startedAt: number[] = [];
  stoppedAt: number[] = [];

  start(when?: number): void {
    this.startedAt.push(when ?? 0);
  }

  stop(when?: number): void {
    this.stoppedAt.push(when ?? 0);
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];

  sampleRate = 8_000;
  currentTime = 1;
  state: 'running' | 'suspended' | 'closed' = 'running';
  destination = { kind: 'destination' };
  gains: FakeGainNode[] = [];
  filters: FakeBiquadFilterNode[] = [];
  sources: FakeBufferSourceNode[] = [];
  buffers: FakeAudioBuffer[] = [];
  createBufferCalls: Array<{ numberOfChannels: number; length: number; sampleRate: number }> = [];
  resumeCalls = 0;
  closeCalls = 0;

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  createGain(): FakeGainNode {
    const node = new FakeGainNode();
    this.gains.push(node);
    return node;
  }

  createBiquadFilter(): FakeBiquadFilterNode {
    const node = new FakeBiquadFilterNode();
    this.filters.push(node);
    return node;
  }

  createBuffer(numberOfChannels: number, length: number, sampleRate: number): FakeAudioBuffer {
    const buffer = new FakeAudioBuffer(numberOfChannels, length, sampleRate);
    this.createBufferCalls.push({ numberOfChannels, length, sampleRate });
    this.buffers.push(buffer);
    return buffer;
  }

  createBufferSource(): FakeBufferSourceNode {
    const node = new FakeBufferSourceNode();
    this.sources.push(node);
    return node;
  }

  resume(): Promise<void> {
    this.resumeCalls += 1;
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    this.state = 'closed';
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

function removeAudioContexts(): void {
  Reflect.deleteProperty(window, 'AudioContext');
  Reflect.deleteProperty(window, 'webkitAudioContext');
}

function getContext(index = 0): FakeAudioContext {
  const context = FakeAudioContext.instances[index];
  if (!context) throw new Error(`missing FakeAudioContext instance ${index}`);
  return context;
}

function checksum(data: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) {
    sum += data[i] ?? 0;
  }
  return sum;
}

const ALL_IDS: readonly WhiteNoiseId[] = ['rain', 'ocean', 'forest', 'campfire', 'cafe', 'white'];

afterEach(() => {
  removeAudioContexts();
  FakeAudioContext.instances.length = 0;
});

describe('白噪音目录 catalog', () => {
  it('包含 6 个唯一 preset，顺序为雨声、海浪、森林、篝火、咖啡馆、白噪音', () => {
    expect(WHITE_NOISE_PRESETS.map((preset) => preset.id)).toEqual([...ALL_IDS]);
    expect(WHITE_NOISE_PRESETS.map((preset) => preset.name)).toEqual([
      '雨声',
      '海浪',
      '森林',
      '篝火',
      '咖啡馆',
      '白噪音'
    ]);
    expect(new Set(WHITE_NOISE_PRESETS.map((preset) => preset.id)).size).toBe(6);
    expect(new Set(WHITE_NOISE_PRESETS.map((preset) => preset.name)).size).toBe(6);
    for (const preset of WHITE_NOISE_PRESETS) {
      expect(preset.name.trim().length).toBeGreaterThan(0);
      expect(preset.description.trim().length).toBeGreaterThan(0);
    }
    expect(DEFAULT_WHITE_NOISE_ID).toBe('rain');
    expect(DEFAULT_WHITE_NOISE_VOLUME).toBe(60);
  });

  it('findWhiteNoisePreset 返回对应预设，未知 id 兜底为默认预设', () => {
    for (const preset of WHITE_NOISE_PRESETS) {
      expect(findWhiteNoisePreset(preset.id)).toBe(preset);
    }
    expect(findWhiteNoisePreset('unknown' as WhiteNoiseId)).toBe(findWhiteNoisePreset('rain'));
  });

  it('clampWhiteNoiseVolume 对有限数四舍五入并限制在 0..100，非有限数返回 0', () => {
    expect(clampWhiteNoiseVolume(0)).toBe(0);
    expect(clampWhiteNoiseVolume(100)).toBe(100);
    expect(clampWhiteNoiseVolume(-10)).toBe(0);
    expect(clampWhiteNoiseVolume(150)).toBe(100);
    expect(clampWhiteNoiseVolume(12.4)).toBe(12);
    expect(clampWhiteNoiseVolume(12.5)).toBe(13);
    expect(clampWhiteNoiseVolume(Number.NaN)).toBe(0);
    expect(clampWhiteNoiseVolume(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampWhiteNoiseVolume(Number.NEGATIVE_INFINITY)).toBe(0);
  });
});

describe('离线程序化白噪音引擎', () => {
  it('导入与创建引擎不创建 AudioContext，首次 play 才懒加载', () => {
    installAudioContext(FakeAudioContext);
    const engine = createWhiteNoiseEngine();
    expect(FakeAudioContext.instances).toHaveLength(0);

    engine.play('rain', 60);
    expect(FakeAudioContext.instances).toHaveLength(1);
  });

  it('没有任何 AudioContext 时所有方法静默不抛错', () => {
    removeAudioContexts();
    const engine = createWhiteNoiseEngine();
    expect(() => {
      engine.setVolume(40);
      engine.play('rain', 60);
      engine.setVolume(0);
      engine.stop();
      engine.dispose();
      engine.dispose();
    }).not.toThrow();
    expect(FakeAudioContext.instances).toHaveLength(0);
  });

  it('AudioContext 构造抛错时静默吞掉且不向调用方抛错', () => {
    installAudioContext(
      class {
        constructor() {
          throw new Error('no audio device');
        }
      }
    );
    const engine = createWhiteNoiseEngine();
    expect(() => {
      engine.play('rain', 60);
      engine.setVolume(30);
      engine.stop();
      engine.dispose();
    }).not.toThrow();
  });

  it('没有 AudioContext 但存在 webkitAudioContext 时使用回退构造器', () => {
    removeAudioContexts();
    Object.defineProperty(window, 'webkitAudioContext', {
      value: FakeAudioContext,
      configurable: true,
      writable: true
    });
    const engine = createWhiteNoiseEngine();
    engine.play('ocean', 60);
    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(getContext().sources).toHaveLength(1);
    expect(getContext().sources[0]!.startedAt).toHaveLength(1);
  });

  it('play 创建循环 source、filter、层增益与主增益并完整连接，start 只调用一次', () => {
    installAudioContext(FakeAudioContext);
    const engine = createWhiteNoiseEngine();
    engine.play('rain', 60);

    const context = getContext();
    expect(context.sources).toHaveLength(1);
    expect(context.filters).toHaveLength(1);
    expect(context.gains).toHaveLength(2);

    const source = context.sources[0]!;
    const filter = context.filters[0]!;
    const master = context.gains[0]!;
    const layer = context.gains[1]!;

    expect(source.buffer).toBeInstanceOf(FakeAudioBuffer);
    expect(source.buffer!.sampleRate).toBe(context.sampleRate);
    expect(source.buffer!.length).toBeGreaterThan(0);
    expect(source.buffer!.numberOfChannels).toBeGreaterThanOrEqual(1);
    expect(source.buffer!.getChannelData(0).some((value) => value !== 0)).toBe(true);
    expect(source.loop).toBe(true);
    expect(source.startedAt).toHaveLength(1);
    expect(source.stoppedAt).toHaveLength(0);

    expect(filter.type).not.toBe('');
    expect(filter.frequency.value).toBeGreaterThan(0);
    expect(filter.Q.value).toBeGreaterThanOrEqual(0);

    expect(layer.gain.value).toBeGreaterThan(0);
    expect(layer.gain.value).toBeLessThanOrEqual(1);

    expect(master.gain.value).toBe(0.6);
    expect(master.connections).toContain(context.destination);
    expect(source.connections).toContain(filter);
    expect(filter.connections).toContain(layer);
    expect(layer.connections).toContain(master);
    expect(context.buffers).toHaveLength(1);
  });

  it('切换 preset 时停止并断开旧 source/filter/layer，复用 context 与 master 并缓存 buffer', () => {
    installAudioContext(FakeAudioContext);
    const engine = createWhiteNoiseEngine();
    engine.play('rain', 60);

    const context = getContext();
    const oldSource = context.sources[0]!;
    const oldFilter = context.filters[0]!;
    const oldLayer = context.gains[1]!;
    const master = context.gains[0]!;
    const firstRainBuffer = oldSource.buffer;

    engine.play('ocean', 50);

    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(context.sources).toHaveLength(2);
    expect(context.buffers).toHaveLength(2);
    expect(context.gains).toHaveLength(3);

    expect(oldSource.stoppedAt).toHaveLength(1);
    expect(oldSource.disconnected).toBe(true);
    expect(oldFilter.disconnected).toBe(true);
    expect(oldLayer.disconnected).toBe(true);
    expect(master.disconnected).toBe(false);
    expect(context.gains[0]).toBe(master);
    expect(master.gain.value).toBe(0.5);

    const newSource = context.sources[1]!;
    const newFilter = context.filters[1]!;
    const newLayer = context.gains[2]!;
    expect(newSource.startedAt).toHaveLength(1);
    expect(newSource.stoppedAt).toHaveLength(0);
    expect(newSource.loop).toBe(true);
    expect(newSource.connections).toContain(newFilter);
    expect(newFilter.connections).toContain(newLayer);
    expect(newLayer.connections).toContain(master);

    // 切回同一 preset 时复用已缓存的 AudioBuffer，不重复生成
    engine.play('rain', 60);
    expect(context.createBufferCalls).toHaveLength(2);
    expect(context.buffers).toHaveLength(2);
    expect(context.sources).toHaveLength(3);
    expect(context.sources[2]!.buffer).toBe(firstRainBuffer);
    expect(context.sources[2]!.startedAt).toHaveLength(1);
  });

  it('stop 停止并断开当前播放节点但不关闭 context，之后可复用 context 再次播放', () => {
    installAudioContext(FakeAudioContext);
    const engine = createWhiteNoiseEngine();
    engine.play('forest', 60);

    const context = getContext();
    const source = context.sources[0]!;
    const filter = context.filters[0]!;
    const layer = context.gains[1]!;
    const master = context.gains[0]!;

    engine.stop();
    expect(source.stoppedAt).toHaveLength(1);
    expect(source.disconnected).toBe(true);
    expect(filter.disconnected).toBe(true);
    expect(layer.disconnected).toBe(true);
    expect(context.closeCalls).toBe(0);
    expect(context.state).toBe('running');
    expect(master.disconnected).toBe(false);

    // 空闲时重复 stop 不抛错
    expect(() => engine.stop()).not.toThrow();

    // master 保留，停止后 setVolume 仍立即生效
    engine.setVolume(0);
    expect(master.gain.value).toBe(0);
    engine.setVolume(100);
    expect(master.gain.value).toBe(1);

    engine.play('cafe', 60);
    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(context.sources).toHaveLength(2);
    expect(context.sources[1]!.startedAt).toHaveLength(1);
    expect(context.sources[1]!.loop).toBe(true);
    expect(context.gains[0]).toBe(master);
    expect(master.gain.value).toBe(0.6);
  });

  it('dispose 停止播放、断开节点并关闭 context，幂等且可重新懒加载', () => {
    installAudioContext(FakeAudioContext);
    const engine = createWhiteNoiseEngine();
    engine.play('rain', 60);

    const context = getContext();
    const source = context.sources[0]!;
    const filter = context.filters[0]!;
    const layer = context.gains[1]!;
    const master = context.gains[0]!;

    expect(() => engine.dispose()).not.toThrow();
    expect(source.stoppedAt).toHaveLength(1);
    expect(source.disconnected).toBe(true);
    expect(filter.disconnected).toBe(true);
    expect(layer.disconnected).toBe(true);
    expect(master.disconnected).toBe(true);
    expect(context.closeCalls).toBe(1);
    expect(context.state).toBe('closed');

    expect(() => engine.dispose()).not.toThrow();
    expect(context.closeCalls).toBe(1);
    expect(() => {
      engine.stop();
      engine.setVolume(20);
    }).not.toThrow();

    // dispose 重置内部引用后，再次 play 会按需创建全新上下文
    engine.play('white', 60);
    expect(FakeAudioContext.instances).toHaveLength(2);
    expect(getContext(1).sources).toHaveLength(1);
    expect(getContext(1).sources[0]!.startedAt).toHaveLength(1);
  });

  it('setVolume 即时更新 master.gain，0 严格静音、100 为 1，非法值按 clamp 处理并在播放前记住', () => {
    installAudioContext(FakeAudioContext);
    const engine = createWhiteNoiseEngine();

    // 播放前设置：尚未创建 context/master，不抛错并记住音量
    expect(() => engine.setVolume(0)).not.toThrow();
    expect(FakeAudioContext.instances).toHaveLength(0);

    // 未传有效数字时沿用记住的音量（运行时兜底）
    engine.play('rain', undefined as unknown as number);
    const context = getContext();
    const master = context.gains[0]!;
    expect(master.gain.value).toBe(0);

    engine.setVolume(100);
    expect(master.gain.value).toBe(1);
    engine.setVolume(0);
    expect(master.gain.value).toBe(0);
    engine.setVolume(55.4);
    expect(master.gain.value).toBe(0.55);
    engine.setVolume(-30);
    expect(master.gain.value).toBe(0);
    engine.setVolume(250);
    expect(master.gain.value).toBe(1);
    engine.setVolume(Number.NaN);
    expect(master.gain.value).toBe(0);
    engine.setVolume(Number.POSITIVE_INFINITY);
    expect(master.gain.value).toBe(0);

    // play 传入的 volume 同样立即生效且为 0 时严格等于 0
    engine.play('ocean', 0);
    expect(context.gains[0]!.gain.value).toBe(0);
    engine.play('forest', 60);
    expect(context.gains[0]!.gain.value).toBe(0.6);
    engine.play('campfire', 100);
    expect(context.gains[0]!.gain.value).toBe(1);
  });

  it('context 处于 suspended 时尝试 resume 并吞掉 Promise rejection', async () => {
    class SuspendedContext extends FakeAudioContext {
      constructor() {
        super();
        this.state = 'suspended';
      }

      override resume(): Promise<void> {
        this.resumeCalls += 1;
        return Promise.reject(new Error('autoplay blocked'));
      }
    }
    installAudioContext(SuspendedContext);
    const engine = createWhiteNoiseEngine();

    expect(() => engine.play('rain', 60)).not.toThrow();
    const context = getContext();
    expect(context.resumeCalls).toBe(1);
    expect(context.sources[0]!.startedAt).toHaveLength(1);

    await Promise.resolve();
  });

  it('滤波器创建失败时清理已建 source 且不抛错，后续可重试成功', () => {
    class FlakyFilterContext extends FakeAudioContext {
      failNextFilter = true;

      override createBiquadFilter(): FakeBiquadFilterNode {
        if (this.failNextFilter) {
          this.failNextFilter = false;
          throw new Error('filter failed');
        }
        return super.createBiquadFilter();
      }
    }
    installAudioContext(FlakyFilterContext);
    const engine = createWhiteNoiseEngine();

    expect(() => engine.play('rain', 60)).not.toThrow();
    const context = getContext();
    expect(context.sources).toHaveLength(1);
    expect(context.sources[0]!.startedAt).toHaveLength(0);
    expect(context.sources[0]!.disconnected).toBe(true);
    expect(context.filters).toHaveLength(0);
    // 仅保留已创建的主增益，未遗留层增益
    expect(context.gains).toHaveLength(1);
    expect(context.gains[0]!.disconnected).toBe(false);

    engine.play('rain', 60);
    expect(context.filters).toHaveLength(1);
    expect(context.gains).toHaveLength(2);
    expect(context.sources).toHaveLength(2);
    expect(context.sources[1]!.startedAt).toHaveLength(1);
  });

  it('source.start 抛错时清理 source/filter/layer 且不抛错', () => {
    class FailingSource extends FakeBufferSourceNode {
      override start(when?: number): void {
        void when;
        throw new Error('start failed');
      }
    }
    class FlakyStartContext extends FakeAudioContext {
      failNextStart = true;

      override createBufferSource(): FakeBufferSourceNode {
        if (this.failNextStart) {
          this.failNextStart = false;
          const failing = new FailingSource();
          this.sources.push(failing);
          return failing;
        }
        return super.createBufferSource();
      }
    }
    installAudioContext(FlakyStartContext);
    const engine = createWhiteNoiseEngine();

    expect(() => engine.play('campfire', 60)).not.toThrow();
    const context = getContext();
    const source = context.sources[0]!;
    expect(source.disconnected).toBe(true);
    expect(context.filters[0]!.disconnected).toBe(true);
    expect(context.gains[1]!.disconnected).toBe(true);
    expect(context.gains[0]!.disconnected).toBe(false);

    engine.play('campfire', 60);
    expect(context.sources).toHaveLength(2);
    expect(context.sources[1]!.startedAt).toHaveLength(1);
    expect(context.sources[1]!.disconnected).toBe(false);
    expect(context.filters[1]!.disconnected).toBe(false);
    expect(context.gains[2]!.disconnected).toBe(false);
  });

  it('主增益创建失败时清理干净且不抛错，后续可重试', () => {
    class FlakyGainContext extends FakeAudioContext {
      failNextGain = true;

      override createGain(): FakeGainNode {
        if (this.failNextGain) {
          this.failNextGain = false;
          throw new Error('gain failed');
        }
        return super.createGain();
      }
    }
    installAudioContext(FlakyGainContext);
    const engine = createWhiteNoiseEngine();

    expect(() => engine.play('white', 60)).not.toThrow();
    const context = getContext();
    expect(context.gains).toHaveLength(0);
    expect(context.sources).toHaveLength(0);
    expect(context.createBufferCalls).toHaveLength(0);

    engine.play('white', 60);
    expect(context.gains).toHaveLength(2);
    expect(context.sources).toHaveLength(1);
    expect(context.sources[0]!.startedAt).toHaveLength(1);
    expect(context.gains[0]!.gain.value).toBe(0.6);
  });

  it('噪声样本确定性非零，6 个 preset 的滤波器与层增益配置各不相同', () => {
    installAudioContext(FakeAudioContext);

    const engineA = createWhiteNoiseEngine();
    engineA.play('rain', 60);
    const bufferA = getContext(0).sources[0]!.buffer!;
    const dataA = bufferA.getChannelData(0);
    expect(checksum(dataA)).not.toBe(0);
    for (let i = 0; i < dataA.length; i += 1) {
      const value = dataA[i]!;
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(-1);
      expect(value).toBeLessThanOrEqual(1);
    }

    const engineB = createWhiteNoiseEngine();
    engineB.play('rain', 60);
    const bufferB = getContext(1).sources[0]!.buffer!;
    const dataB = bufferB.getChannelData(0);
    expect(dataB.length).toBe(dataA.length);
    expect(Array.from(dataB.subarray(0, 512))).toEqual(Array.from(dataA.subarray(0, 512)));
    expect(checksum(dataB)).toBe(checksum(dataA));

    // 单引擎依次播放 6 个 preset：滤波类型/频率/Q 与层增益组合唯一，样本能量非零且互不相同
    FakeAudioContext.instances.length = 0;
    const engine = createWhiteNoiseEngine();
    for (const id of ALL_IDS) {
      engine.play(id, 60);
    }
    const context = getContext();
    expect(context.buffers).toHaveLength(6);
    expect(context.filters).toHaveLength(6);
    expect(context.gains).toHaveLength(7);

    const signatures = new Set<string>();
    const sampleChecksums = new Set<number>();
    const layerGains = context.gains.slice(1).map((gain) => gain.gain.value);
    const filterSignatures = context.filters.map(
      (filter) => `${filter.type}:${filter.frequency.value}:${filter.Q.value}`
    );
    for (let index = 0; index < ALL_IDS.length; index += 1) {
      signatures.add(`${filterSignatures[index]}-${layerGains[index]}`);
      const data = context.buffers[index]!.getChannelData(0);
      expect(checksum(data)).not.toBe(0);
      sampleChecksums.add(checksum(data));
      expect(context.sources[index]!.startedAt).toHaveLength(1);
      expect(context.filters[index]!.disconnected).toBe(index < ALL_IDS.length - 1);
    }
    expect(signatures.size).toBe(6);
    expect(sampleChecksums.size).toBe(6);
  });

  it('源码不含网络请求、外部音频资源、非确定性随机源或颜色字面量', () => {
    const dir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../src/renderer/white-noise'
    );
    const sources = ['catalog.ts', 'engine.ts'].map((file) =>
      fs.readFileSync(path.join(dir, file), 'utf8')
    );
    for (const source of sources) {
      expect(source).not.toMatch(/\bfetch\s*\(/);
      expect(source).not.toMatch(/XMLHttpRequest/);
      expect(source).not.toMatch(/\bnew\s+Audio\s*\(/);
      expect(source).not.toMatch(/https?:\/\//);
      expect(source).not.toMatch(/Math\.random/);
      expect(source).not.toMatch(
        /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])/
      );
      expect(source).not.toMatch(/\b(?:rgba?|hsla?|hwb|oklab|oklch|color-mix|color)\s*\(/i);
    }
  });
});
