import {
  DEFAULT_WHITE_NOISE_VOLUME,
  clampWhiteNoiseVolume,
  type WhiteNoiseId
} from './catalog';

/**
 * 白噪音引擎（完全离线、程序化合成）。
 *
 * 所有声音均由 Web Audio API 在本地实时合成，不使用任何外部音频文件、网络请求或第三方素材：
 * 噪声样本由固定种子的 mulberry32 伪随机数生成器确定性生成，再经 BiquadFilter 与增益节点塑形。
 * 声音设计、生成算法与代码均为项目内原创、自制素材，无需任何第三方授权（可视为项目内原创 / CC0）。
 *
 * 稳定性约束：
 * - 懒加载：只在首次 play 时才解析并创建 AudioContext，模块导入不产生任何音频副作用；
 * - 运行环境没有 Web Audio（如 jsdom）或任意环节异常时静默降级，绝不向调用方抛错；
 * - stop 与切换场景复用同一个 AudioContext 和主增益节点，dispose 才关闭上下文；
 * - 主增益节点严格跟随 clampWhiteNoiseVolume(volume) / 100，音量为 0 时严格静音。
 */

export interface WhiteNoiseEngine {
  play(presetId: WhiteNoiseId, volume: number): void;
  setVolume(volume: number): void;
  stop(): void;
  dispose(): void;
}

type AudioContextCtor = new () => AudioContext;

type NoiseKind = 'rain' | 'ocean' | 'forest' | 'campfire' | 'cafe' | 'white';

interface SynthConfig {
  kind: NoiseKind;
  seed: number;
  durationSeconds: number;
  filterType: BiquadFilterType;
  filterFrequency: number;
  filterQ: number;
  layerGain: number;
}

interface ActiveGraph {
  presetId: WhiteNoiseId;
  source: AudioBufferSourceNode;
  filter: BiquadFilterNode;
  layer: GainNode;
}

const FALLBACK_SAMPLE_RATE = 44_100;
const NOISE_CHANNELS = 2;

/** 每个预设拥有独立的确定性种子、噪声合成方式、滤波器与层增益参数。 */
const SYNTH_CONFIG: Record<WhiteNoiseId, SynthConfig> = {
  rain: {
    kind: 'rain',
    seed: 1103,
    durationSeconds: 4,
    filterType: 'bandpass',
    filterFrequency: 2200,
    filterQ: 0.7,
    layerGain: 0.55
  },
  ocean: {
    kind: 'ocean',
    seed: 2207,
    durationSeconds: 6,
    filterType: 'lowpass',
    filterFrequency: 520,
    filterQ: 0.6,
    layerGain: 0.8
  },
  forest: {
    kind: 'forest',
    seed: 3301,
    durationSeconds: 5,
    filterType: 'bandpass',
    filterFrequency: 1200,
    filterQ: 0.5,
    layerGain: 0.45
  },
  campfire: {
    kind: 'campfire',
    seed: 4409,
    durationSeconds: 4,
    filterType: 'lowpass',
    filterFrequency: 1400,
    filterQ: 0.8,
    layerGain: 0.72
  },
  cafe: {
    kind: 'cafe',
    seed: 5501,
    durationSeconds: 6,
    filterType: 'lowpass',
    filterFrequency: 950,
    filterQ: 0.4,
    layerGain: 0.5
  },
  white: {
    kind: 'white',
    seed: 6607,
    durationSeconds: 3,
    filterType: 'lowpass',
    filterFrequency: 7000,
    filterQ: 0.7,
    layerGain: 0.32
  }
};

function resolveAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const scope = window as unknown as { AudioContext?: unknown; webkitAudioContext?: unknown };
  const candidate = scope.AudioContext ?? scope.webkitAudioContext;
  return typeof candidate === 'function' ? (candidate as AudioContextCtor) : null;
}

function swallow(promise: unknown): void {
  if (promise && typeof (promise as Promise<unknown>).catch === 'function') {
    void (promise as Promise<unknown>).catch(() => undefined);
  }
}

function disconnectQuietly(node: { disconnect(): void } | null | undefined): void {
  if (!node) {
    return;
  }
  try {
    node.disconnect();
  } catch {
    // 忽略断开失败
  }
}

function resumeIfSuspended(ctx: AudioContext): void {
  try {
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      swallow(ctx.resume());
    }
  } catch {
    // 忽略恢复失败
  }
}

function toMasterGainValue(clampedVolume: number): number {
  return clampedVolume <= 0 ? 0 : Math.min(1, clampedVolume / 100);
}

/** 确定性 PRNG（mulberry32）：相同种子始终生成相同序列。 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 粉噪声近似发生器（Paul Kellet 滤波结构，仅依赖传入的确定性随机源）。 */
function createPinkGenerator(rng: () => number): () => number {
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  return () => {
    const white = rng() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    const output = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;
    return output * 0.11;
  };
}

/** 棕噪声（积分白噪声，带直流泄漏抑制）。 */
function createBrownGenerator(rng: () => number): () => number {
  let last = 0;
  return () => {
    const white = rng() * 2 - 1;
    last = (last + 0.02 * white) / 1.02;
    return last * 3.5;
  };
}

function clampSample(value: number): number {
  return Math.max(-1, Math.min(1, value));
}

function decayPerSample(milliseconds: number, sampleRate: number): number {
  const samples = Math.max(1, (milliseconds / 1000) * sampleRate);
  return Math.exp(-1 / samples);
}

/**
 * 按预设特性填充单声道噪声样本。
 * 包络与脉冲均使用循环整数周期或确定性随机序列，保证循环播放自然且结果可复现。
 */
function fillNoiseChannel(
  data: Float32Array,
  sampleRate: number,
  config: SynthConfig,
  channel: number
): void {
  const length = data.length;
  if (length <= 0) {
    return;
  }
  const rng = mulberry32((config.seed + channel * 7919) >>> 0);
  const twoPi = Math.PI * 2;

  switch (config.kind) {
    case 'rain': {
      // 连续高频雨幕 + 稀疏雨滴脉冲
      const dropChance = 18 / sampleRate;
      const dropDecay = decayPerSample(6, sampleRate);
      let dropLevel = 0;
      let dropPhase = 0;
      let dropFrequency = 0;
      for (let i = 0; i < length; i += 1) {
        let sample = (rng() * 2 - 1) * 0.42;
        if (dropLevel <= 0.0001 && rng() < dropChance) {
          dropLevel = 0.25 + rng() * 0.45;
          dropFrequency = Math.min(900 + rng() * 2400, sampleRate * 0.4);
          dropPhase = 0;
        }
        if (dropLevel > 0.0001) {
          dropPhase += (twoPi * dropFrequency) / sampleRate;
          sample += Math.sin(dropPhase) * dropLevel * 0.35;
          dropLevel *= dropDecay;
        }
        data[i] = clampSample(sample);
      }
      break;
    }
    case 'ocean': {
      // 棕噪声基底 + 缓慢潮汐起伏（整数周期保证循环包络无缝）
      const brown = createBrownGenerator(rng);
      const cycles = 2;
      for (let i = 0; i < length; i += 1) {
        const phase = (i / length) * cycles * twoPi;
        const swell = 0.22 + 0.78 * Math.pow(0.5 - 0.5 * Math.cos(phase), 1.4);
        const wash = (rng() * 2 - 1) * 0.12;
        data[i] = clampSample((brown() * 0.85 + wash) * swell);
      }
      break;
    }
    case 'forest': {
      // 粉噪声林间微风 + 稀疏鸟鸣啁啾
      const pink = createPinkGenerator(rng);
      const chirpChance = 0.35 / sampleRate;
      const channelPhase = channel === 0 ? 0 : 0.9;
      let chirpLeft = 0;
      let chirpTotal = 1;
      let chirpFrequency = 0;
      let chirpPhase = 0;
      for (let i = 0; i < length; i += 1) {
        const t = i / length;
        const breeze = 0.72 + 0.28 * Math.sin(twoPi * 3 * t + channelPhase);
        let sample = pink() * 0.85 * breeze;
        if (chirpLeft <= 0 && rng() < chirpChance) {
          chirpTotal = Math.max(1, Math.floor(sampleRate * (0.07 + rng() * 0.12)));
          chirpLeft = chirpTotal;
          chirpFrequency = Math.min(1500 + rng() * 1500, sampleRate * 0.4);
          chirpPhase = 0;
        }
        if (chirpLeft > 0) {
          const progress = 1 - chirpLeft / chirpTotal;
          const envelope = Math.sin(Math.PI * progress);
          const frequency = chirpFrequency * (1 + 0.18 * Math.sin(progress * Math.PI * 4));
          chirpPhase += (twoPi * frequency) / sampleRate;
          sample += Math.sin(chirpPhase) * envelope * 0.14;
          chirpLeft -= 1;
        }
        data[i] = clampSample(sample);
      }
      break;
    }
    case 'campfire': {
      // 棕噪声柴火底噪 + 稀疏噼啪爆裂脉冲
      const brown = createBrownGenerator(rng);
      const popChance = 14 / sampleRate;
      const crackleDecay = decayPerSample(4, sampleRate);
      let crackle = 0;
      for (let i = 0; i < length; i += 1) {
        let sample = brown() * 0.62;
        if (rng() < popChance) {
          crackle = 0.35 + rng() * 0.65;
        }
        if (crackle > 0.0005) {
          sample += (rng() * 2 - 1) * crackle * 0.55;
          crackle *= crackleDecay;
        }
        data[i] = clampSample(sample);
      }
      break;
    }
    case 'cafe': {
      // 粉噪声低声交谈底噪 + 缓慢起伏 + 稀疏杯碟轻响
      const pink = createPinkGenerator(rng);
      const clinkChance = 0.35 / sampleRate;
      const channelPhase = channel === 0 ? 0 : 0.8;
      let clinkLeft = 0;
      let clinkTotal = 1;
      let clinkFrequency = 0;
      let clinkPhase = 0;
      for (let i = 0; i < length; i += 1) {
        const t = i / length;
        const murmur = 0.62 + 0.38 * Math.sin(twoPi * 2 * t + channelPhase);
        let sample = pink() * 1.1 * murmur;
        if (clinkLeft <= 0 && rng() < clinkChance) {
          clinkTotal = Math.max(1, Math.floor(sampleRate * 0.16));
          clinkLeft = clinkTotal;
          clinkFrequency = Math.min(1300 + rng() * 1600, sampleRate * 0.4);
          clinkPhase = 0;
        }
        if (clinkLeft > 0) {
          const progress = 1 - clinkLeft / clinkTotal;
          const envelope = Math.sin(Math.PI * progress) * Math.exp(-2.2 * progress);
          clinkPhase += (twoPi * clinkFrequency) / sampleRate;
          sample += Math.sin(clinkPhase) * envelope * 0.1;
          clinkLeft -= 1;
        }
        data[i] = clampSample(sample);
      }
      break;
    }
    case 'white': {
      // 纯净白噪声
      for (let i = 0; i < length; i += 1) {
        data[i] = clampSample((rng() * 2 - 1) * 0.8);
      }
      break;
    }
  }
}

export function createWhiteNoiseEngine(): WhiteNoiseEngine {
  let context: AudioContext | null = null;
  let master: GainNode | null = null;
  let active: ActiveGraph | null = null;
  let bufferCache = new Map<WhiteNoiseId, AudioBuffer>();
  let currentVolume = clampWhiteNoiseVolume(DEFAULT_WHITE_NOISE_VOLUME);

  function ensureContext(): AudioContext | null {
    if (context) {
      return context;
    }
    const Ctor = resolveAudioContextCtor();
    if (!Ctor) {
      return null;
    }
    const created = new Ctor();
    context = created;
    master = null;
    active = null;
    bufferCache = new Map<WhiteNoiseId, AudioBuffer>();
    return created;
  }

  function stopActive(): void {
    const graph = active;
    active = null;
    if (!graph) {
      return;
    }
    try {
      graph.source.stop();
    } catch {
      // 忽略停止失败（例如尚未启动）
    }
    disconnectQuietly(graph.source);
    disconnectQuietly(graph.filter);
    disconnectQuietly(graph.layer);
  }

  function getOrCreateBuffer(ctx: AudioContext, presetId: WhiteNoiseId): AudioBuffer {
    const cached = bufferCache.get(presetId);
    if (cached) {
      return cached;
    }
    const config = SYNTH_CONFIG[presetId] ?? SYNTH_CONFIG.rain;
    const sampleRate =
      typeof ctx.sampleRate === 'number' && Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0
        ? ctx.sampleRate
        : FALLBACK_SAMPLE_RATE;
    const length = Math.max(1, Math.floor(sampleRate * config.durationSeconds));
    const buffer = ctx.createBuffer(NOISE_CHANNELS, length, sampleRate);
    const channelCount =
      typeof buffer.numberOfChannels === 'number' && buffer.numberOfChannels > 0
        ? Math.min(NOISE_CHANNELS, buffer.numberOfChannels)
        : 1;
    for (let channel = 0; channel < channelCount; channel += 1) {
      const data = buffer.getChannelData(channel);
      fillNoiseChannel(data, sampleRate, config, channel);
    }
    bufferCache.set(presetId, buffer);
    return buffer;
  }

  function play(presetId: WhiteNoiseId, volume: number): void {
    try {
      // 运行时若未传有效数字则沿用已记住的音量；正常调用始终以传入音量为准。
      if (typeof volume === 'number') {
        currentVolume = clampWhiteNoiseVolume(volume);
      }

      // 切换场景：先停止并断开旧 source / filter / layer，再启动新预设。
      stopActive();

      let ctx: AudioContext | null = null;
      try {
        ctx = ensureContext();
      } catch {
        ctx = null;
      }
      if (!ctx) {
        return;
      }

      resumeIfSuspended(ctx);

      let masterNode = master;
      if (!masterNode) {
        let createdMaster: GainNode | null = null;
        try {
          const node = ctx.createGain();
          createdMaster = node;
          node.gain.value = toMasterGainValue(currentVolume);
          node.connect(ctx.destination);
          masterNode = node;
          master = node;
        } catch {
          disconnectQuietly(createdMaster);
          master = null;
          return;
        }
      }

      try {
        masterNode.gain.value = toMasterGainValue(currentVolume);
      } catch {
        // 音量更新异常不应阻断播放
      }

      const config = SYNTH_CONFIG[presetId] ?? SYNTH_CONFIG.rain;
      let source: AudioBufferSourceNode | null = null;
      let filter: BiquadFilterNode | null = null;
      let layer: GainNode | null = null;
      let started = false;

      try {
        const buffer = getOrCreateBuffer(ctx, presetId);

        source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = true;

        filter = ctx.createBiquadFilter();
        filter.type = config.filterType;
        filter.frequency.value = config.filterFrequency;
        filter.Q.value = config.filterQ;

        layer = ctx.createGain();
        layer.gain.value = config.layerGain;

        source.connect(filter);
        filter.connect(layer);
        layer.connect(masterNode);

        source.start();
        started = true;
        active = { presetId, source, filter, layer };
      } catch {
        // 任一节点创建/连接/启动失败：停止并断开本次已创建的节点，保持静默。
        if (source) {
          if (started) {
            try {
              source.stop();
            } catch {
              // 忽略停止失败
            }
          }
          disconnectQuietly(source);
        }
        disconnectQuietly(filter);
        disconnectQuietly(layer);
      }
    } catch {
      // 静默降级：任何音频异常都不影响调用方
    }
  }

  function setVolume(volume: number): void {
    try {
      currentVolume = clampWhiteNoiseVolume(volume);
      if (master) {
        try {
          master.gain.value = toMasterGainValue(currentVolume);
        } catch {
          // 忽略音量写入失败
        }
      }
    } catch {
      // 忽略
    }
  }

  function stop(): void {
    try {
      stopActive();
    } catch {
      // 忽略
    }
  }

  function dispose(): void {
    try {
      stopActive();
    } catch {
      // 忽略
    }
    const ctx = context;
    const masterNode = master;
    active = null;
    master = null;
    context = null;
    bufferCache = new Map<WhiteNoiseId, AudioBuffer>();
    disconnectQuietly(masterNode);
    if (ctx) {
      try {
        if (typeof ctx.close === 'function') {
          swallow(ctx.close());
        }
      } catch {
        // 忽略关闭失败
      }
    }
  }

  return {
    play,
    setVolume,
    stop,
    dispose
  };
}
