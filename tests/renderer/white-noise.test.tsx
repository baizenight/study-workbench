// @vitest-environment jsdom
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import {
  DEFAULT_WHITE_NOISE_ID,
  DEFAULT_WHITE_NOISE_VOLUME,
  WHITE_NOISE_PRESETS,
  clampWhiteNoiseVolume,
  findWhiteNoisePreset,
  type WhiteNoiseId
} from '../../src/renderer/white-noise/catalog';
import { createWhiteNoiseEngine } from '../../src/renderer/white-noise/engine';
import {
  WhiteNoiseProvider,
  useWhiteNoiseController
} from '../../src/renderer/white-noise/WhiteNoiseContext';
import { createWindowControlsStub } from '../helpers/window-controls-stub';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

// 在安装假时钟前捕获真实计时器，用于等待 IPC/React 更新与恢复假时钟后的清理。
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realDateNow = Date.now.bind(Date);

class FakeAudioParam {
  value = 0;
  calls: Array<{ method: string; args: number[] }> = [];

  private record(method: string, args: number[], nextValue?: number): this {
    this.calls.push({ method, args });
    if (nextValue !== undefined) {
      this.value = nextValue;
    }
    return this;
  }

  setValueAtTime(value: number, startTime: number): this {
    return this.record('setValueAtTime', [value, startTime], value);
  }

  linearRampToValueAtTime(value: number, endTime: number): this {
    return this.record('linearRampToValueAtTime', [value, endTime], value);
  }

  exponentialRampToValueAtTime(value: number, endTime: number): this {
    return this.record('exponentialRampToValueAtTime', [value, endTime], value);
  }

  setTargetAtTime(target: number, startTime: number, timeConstant: number): this {
    return this.record('setTargetAtTime', [target, startTime, timeConstant], target);
  }

  setValueCurveAtTime(values: Float32Array, startTime: number, duration: number): this {
    const last = values.length > 0 ? values[values.length - 1] ?? 0 : undefined;
    this.calls.push({
      method: 'setValueCurveAtTime',
      args: [values.length, startTime, duration]
    });
    if (last !== undefined) {
      this.value = last;
    }
    return this;
  }

  cancelScheduledValues(startTime: number): this {
    return this.record('cancelScheduledValues', [startTime]);
  }

  cancelAndHoldAtTime(cancelTime: number): this {
    return this.record('cancelAndHoldAtTime', [cancelTime]);
  }
}

class FakeNode {
  connections: unknown[] = [];
  disconnected = false;

  connect(target: unknown): unknown {
    this.connections.push(target);
    return target;
  }

  disconnect(): void {
    this.disconnected = true;
  }

  addEventListener(): void {
    // 测试只观察音频图连接与启停，不派发节点事件。
  }

  removeEventListener(): void {
    // 同上。
  }
}

class FakeGainNode extends FakeNode {
  gain = new FakeAudioParam();

  constructor() {
    super();
    this.gain.value = 1;
  }
}

class FakeBiquadFilterNode extends FakeNode {
  type = 'lowpass';
  frequency = new FakeAudioParam();
  Q = new FakeAudioParam();
  gain = new FakeAudioParam();
  detune = new FakeAudioParam();
}

class FakeBufferSource extends FakeNode {
  buffer: FakeAudioBuffer | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  playbackRate = new FakeAudioParam();
  detune = new FakeAudioParam();
  startedAt: number[] = [];
  stoppedAt: number[] = [];
  onended: (() => void) | null = null;

  start(when = 0, _offset?: number, _duration?: number): void {
    this.startedAt.push(when);
  }

  stop(when = 0): void {
    this.stoppedAt.push(when);
  }

  get startCount(): number {
    return this.startedAt.length;
  }

  get stopCount(): number {
    return this.stoppedAt.length;
  }
}

class FakeOscillatorNode extends FakeNode {
  type = 'sine';
  frequency = new FakeAudioParam();
  detune = new FakeAudioParam();
  startedAt: number[] = [];
  stoppedAt: number[] = [];
  onended: (() => void) | null = null;

  start(when = 0): void {
    this.startedAt.push(when);
  }

  stop(when = 0): void {
    this.stoppedAt.push(when);
  }
}

class FakeAudioBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly duration: number;
  readonly channels: Float32Array[];
  fillCount = 0;

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = sampleRate > 0 ? length / sampleRate : 0;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  getChannelData(channel: number): Float32Array {
    this.fillCount += 1;
    const data = this.channels[channel];
    if (!data) {
      throw new RangeError(`声道越界：${channel}`);
    }
    return data;
  }

  copyToChannel(source: ArrayLike<number>, channel: number, startInChannel = 0): void {
    this.fillCount += 1;
    const target = this.channels[channel];
    if (!target) {
      throw new RangeError(`声道越界：${channel}`);
    }
    target.set(Array.from(source), startInChannel);
  }

  copyFromChannel(destination: Float32Array, channel: number, startInChannel = 0): void {
    const source = this.channels[channel];
    if (!source) {
      throw new RangeError(`声道越界：${channel}`);
    }
    destination.set(source.subarray(startInChannel, startInChannel + destination.length));
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];

  currentTime = 12;
  state = 'running';
  sampleRate = 48_000;
  destination = { kind: 'destination' };
  gains: FakeGainNode[] = [];
  bufferSources: FakeBufferSource[] = [];
  filters: FakeBiquadFilterNode[] = [];
  oscillators: FakeOscillatorNode[] = [];
  buffers: FakeAudioBuffer[] = [];
  resumeCalls = 0;
  suspendCalls = 0;
  closeCalls = 0;
  closed = false;

  constructor(_options?: unknown) {
    FakeAudioContext.instances.push(this);
  }

  createGain(): FakeGainNode {
    const gain = new FakeGainNode();
    this.gains.push(gain);
    return gain;
  }

  createBufferSource(): FakeBufferSource {
    const source = new FakeBufferSource();
    this.bufferSources.push(source);
    return source;
  }

  createBuffer(numberOfChannels: number, length: number, sampleRate: number): FakeAudioBuffer {
    const buffer = new FakeAudioBuffer(numberOfChannels, length, sampleRate);
    this.buffers.push(buffer);
    return buffer;
  }

  createBiquadFilter(): FakeBiquadFilterNode {
    const filter = new FakeBiquadFilterNode();
    this.filters.push(filter);
    return filter;
  }

  createOscillator(): FakeOscillatorNode {
    const oscillator = new FakeOscillatorNode();
    this.oscillators.push(oscillator);
    return oscillator;
  }

  createStereoPanner(): FakeNode & { pan: FakeAudioParam } {
    return Object.assign(new FakeNode(), { pan: new FakeAudioParam() });
  }

  createDynamicsCompressor(): FakeNode & {
    threshold: FakeAudioParam;
    knee: FakeAudioParam;
    ratio: FakeAudioParam;
    attack: FakeAudioParam;
    release: FakeAudioParam;
  } {
    return Object.assign(new FakeNode(), {
      threshold: new FakeAudioParam(),
      knee: new FakeAudioParam(),
      ratio: new FakeAudioParam(),
      attack: new FakeAudioParam(),
      release: new FakeAudioParam()
    });
  }

  createConvolver(): FakeNode & { buffer: FakeAudioBuffer | null; normalize: boolean } {
    return Object.assign(new FakeNode(), {
      buffer: null as FakeAudioBuffer | null,
      normalize: true
    });
  }

  createWaveShaper(): FakeNode & { curve: Float32Array | null; oversample: string } {
    return Object.assign(new FakeNode(), {
      curve: null as Float32Array | null,
      oversample: 'none'
    });
  }

  createDelay(): FakeNode & { delayTime: FakeAudioParam } {
    return Object.assign(new FakeNode(), { delayTime: new FakeAudioParam() });
  }

  createAnalyser(): FakeNode & {
    fftSize: number;
    frequencyBinCount: number;
    smoothingTimeConstant: number;
  } {
    return Object.assign(new FakeNode(), {
      fftSize: 2048,
      frequencyBinCount: 1024,
      smoothingTimeConstant: 0.8
    });
  }

  createChannelSplitter(): FakeNode {
    return new FakeNode();
  }

  createChannelMerger(): FakeNode {
    return new FakeNode();
  }

  createConstantSource(): FakeNode & {
    offset: FakeAudioParam;
    startedAt: number[];
    stoppedAt: number[];
    start(when?: number): void;
    stop(when?: number): void;
  } {
    const startedAt: number[] = [];
    const stoppedAt: number[] = [];
    return Object.assign(new FakeNode(), {
      offset: new FakeAudioParam(),
      startedAt,
      stoppedAt,
      start(when = 0): void {
        startedAt.push(when);
      },
      stop(when = 0): void {
        stoppedAt.push(when);
      }
    });
  }

  resume(): Promise<void> {
    this.resumeCalls += 1;
    this.state = 'running';
    return Promise.resolve();
  }

  suspend(): Promise<void> {
    this.suspendCalls += 1;
    this.state = 'suspended';
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    this.closed = true;
    this.state = 'closed';
    return Promise.resolve();
  }
}

function installFakeAudioContext(): void {
  Object.defineProperty(window, 'AudioContext', {
    value: FakeAudioContext,
    configurable: true,
    writable: true
  });
  if ((globalThis as unknown) !== (window as unknown)) {
    Object.defineProperty(globalThis, 'AudioContext', {
      value: FakeAudioContext,
      configurable: true,
      writable: true
    });
  }
}

function uninstallFakeAudioContext(): void {
  Reflect.deleteProperty(window, 'AudioContext');
  Reflect.deleteProperty(window, 'webkitAudioContext');
  if ((globalThis as unknown) !== (window as unknown)) {
    Reflect.deleteProperty(globalThis, 'AudioContext');
  }
}

function latestAudioContext(): FakeAudioContext {
  const context = FakeAudioContext.instances[FakeAudioContext.instances.length - 1];
  if (!context) {
    throw new Error('尚未创建任何 FakeAudioContext 实例');
  }
  return context;
}

function mainGainOf(context: FakeAudioContext): FakeGainNode {
  const candidates = context.gains.filter((gain) => gain.connections.includes(context.destination));
  const gain = candidates[candidates.length - 1];
  if (!gain) {
    throw new Error('未找到直接连接到 destination 的主增益节点');
  }
  return gain;
}

function activeSourcesOf(context: FakeAudioContext): FakeBufferSource[] {
  return context.bufferSources.filter((source) => source.startCount > 0 && source.stopCount === 0);
}

function allActiveSources(): FakeBufferSource[] {
  return FakeAudioContext.instances.flatMap((context) => activeSourcesOf(context));
}

function allBufferSources(): FakeBufferSource[] {
  return FakeAudioContext.instances.flatMap((context) => context.bufferSources);
}

/** 让真实事件循环推进一小段时间，并冲刷期间的 React 状态更新。 */
async function flushReal(ms = 12): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      realSetTimeout(resolve, ms);
    });
  });
}

async function waitUntil(predicate: () => boolean, message = '等待界面更新超时'): Promise<void> {
  const started = realDateNow();
  for (;;) {
    if (predicate()) return;
    if (realDateNow() - started > 4000) {
      throw new Error(message);
    }
    await flushReal(10);
  }
}

/** 推进假时钟（触发控制器 tick 与 App 内定时器），再等待真实后端写入完成。 */
async function advanceFake(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
  await flushReal(15);
}

interface PresetRecord {
  id: WhiteNoiseId;
  name: string;
}

function toPresetRecord(value: unknown): PresetRecord {
  if (value === null || typeof value !== 'object') {
    return { id: DEFAULT_WHITE_NOISE_ID, name: '' };
  }
  const record = value as Record<string, unknown>;
  const id = (typeof record.id === 'string' ? record.id : DEFAULT_WHITE_NOISE_ID) as WhiteNoiseId;
  const rawName = record.name ?? record.label ?? record.title;
  const name = typeof rawName === 'string' ? rawName : '';
  return { id, name };
}

function catalogPresets(): PresetRecord[] {
  const value: unknown = WHITE_NOISE_PRESETS;
  return Array.isArray(value) ? value.map(toPresetRecord) : [];
}

const SCENE_KEYWORDS = ['雨声', '海浪', '森林', '篝火', '咖啡馆', '白噪音'] as const;

async function waitHomeReady(): Promise<void> {
  await waitUntil(
    () => screen.queryByRole('heading', { level: 1, name: '主页' }) !== null,
    '主页未能进入就绪状态'
  );
}

function sidebarLink(name: string): HTMLElement {
  const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
  const nav = within(sidebar).getByRole('navigation', { name: '主导航' });
  return within(nav).getByRole('link', { name });
}

async function openTimerPage(): Promise<void> {
  fireEvent.click(sidebarLink('计时'));
  await waitUntil(
    () => screen.queryByRole('tablist', { name: '计时模式' }) !== null,
    '计时页未能进入就绪状态'
  );
}

function getWhiteNoisePanel(): HTMLElement {
  const heading = screen.getByRole('heading', { name: '白噪音' });
  const section = heading.closest('section');
  if (!(section instanceof HTMLElement)) {
    throw new Error('白噪音标题未位于 <section> 内');
  }
  return section;
}

function getSceneGroup(panel: HTMLElement): HTMLElement {
  return within(panel).getByRole('group', { name: '白噪音场景' });
}

function sceneButton(panel: HTMLElement, keyword: string): HTMLElement {
  return within(getSceneGroup(panel)).getByRole('button', { name: new RegExp(keyword) });
}

function playButton(panel: HTMLElement): HTMLElement {
  return within(panel).getByRole('button', { name: '播放白噪音' });
}

function pauseButton(panel: HTMLElement): HTMLElement {
  return within(panel).getByRole('button', { name: '暂停白噪音' });
}

function volumeSlider(panel: HTMLElement): HTMLElement {
  return within(panel).getByRole('slider', { name: '白噪音音量' });
}

function readSliderValue(slider: HTMLElement): number {
  if (slider instanceof HTMLInputElement) {
    return Number(slider.value);
  }
  const ariaValue = slider.getAttribute('aria-valuenow');
  return ariaValue === null ? Number.NaN : Number(ariaValue);
}

function setVolume(panel: HTMLElement, value: number): void {
  fireEvent.change(volumeSlider(panel), { target: { value: String(value) } });
}

/** 模拟窗口最小化/页面隐藏：返回恢复函数。 */
function hideDocument(): () => void {
  const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  Object.defineProperty(document, 'hidden', { value: true, configurable: true });
  return () => {
    if (originalVisibility) {
      Object.defineProperty(document, 'visibilityState', originalVisibility);
    } else {
      Reflect.deleteProperty(document, 'visibilityState');
    }
    if (originalHidden) {
      Object.defineProperty(document, 'hidden', originalHidden);
    } else {
      Reflect.deleteProperty(document, 'hidden');
    }
  };
}

function listSourceFiles(directory: string): string[] {
  const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
    left.name.localeCompare(right.name)
  );
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSourceFiles(fullPath));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

function installGlobalStub(key: 'fetch' | 'XMLHttpRequest', replacement: unknown): () => void {
  const restores: Array<() => void> = [];
  const targets: Array<Record<string, unknown>> = [window as unknown as Record<string, unknown>];
  if ((globalThis as unknown) !== (window as unknown)) {
    targets.push(globalThis as unknown as Record<string, unknown>);
  }
  for (const target of targets) {
    const hadOwn = Object.prototype.hasOwnProperty.call(target, key);
    const original = hadOwn ? Object.getOwnPropertyDescriptor(target, key) : undefined;
    let defined = false;
    try {
      Object.defineProperty(target, key, {
        value: replacement,
        configurable: true,
        writable: true
      });
      defined = true;
    } catch {
      defined = false;
    }
    if (!defined) {
      target[key] = replacement;
    }
    restores.push(() => {
      if (original) {
        Object.defineProperty(target, key, original);
      } else {
        Reflect.deleteProperty(target, key);
      }
    });
  }
  return () => {
    for (const restore of restores) {
      restore();
    }
  };
}

describe('白噪音：离线场景、真实 Web Audio 引擎与跨页/计时并存', () => {
  let harness: WorkbenchHarness;

  beforeEach(async () => {
    FakeAudioContext.instances.length = 0;
    installFakeAudioContext();
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
  });

  afterEach(async () => {
    cleanup();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    Reflect.deleteProperty(document, 'visibilityState');
    Reflect.deleteProperty(document, 'hidden');
    uninstallFakeAudioContext();
    FakeAudioContext.instances.length = 0;
    vi.useRealTimers();
    vi.restoreAllMocks();
    await harness.dispose();
  });

  it('1. 目录提供 6 种唯一场景与默认值/边界函数，离线引擎首次 play 前不创建 AudioContext', () => {
    const presets = catalogPresets();
    expect(presets).toHaveLength(6);
    const ids = presets.map((preset) => preset.id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    for (const id of ids) {
      expect(id.length).toBeGreaterThan(0);
    }
    const names = presets.map((preset) => preset.name);
    for (const keyword of SCENE_KEYWORDS) {
      expect(names.some((name) => name.includes(keyword)), `缺少场景「${keyword}」`).toBe(true);
    }

    expect(DEFAULT_WHITE_NOISE_ID).toBe('rain');
    expect(DEFAULT_WHITE_NOISE_VOLUME).toBe(60);
    const defaultPreset = toPresetRecord(findWhiteNoisePreset(DEFAULT_WHITE_NOISE_ID));
    expect(defaultPreset.id).toBe(DEFAULT_WHITE_NOISE_ID);
    expect(defaultPreset.name).toContain('雨声');
    for (const preset of presets) {
      expect(toPresetRecord(findWhiteNoisePreset(preset.id)).id).toBe(preset.id);
    }
    expect(clampWhiteNoiseVolume(-10)).toBe(0);
    expect(clampWhiteNoiseVolume(0)).toBe(0);
    expect(clampWhiteNoiseVolume(60)).toBe(60);
    expect(clampWhiteNoiseVolume(100)).toBe(100);
    expect(clampWhiteNoiseVolume(150)).toBe(100);

    const engine = createWhiteNoiseEngine();
    expect(FakeAudioContext.instances).toHaveLength(0);
    engine.setVolume(30);
    expect(FakeAudioContext.instances).toHaveLength(0);
    engine.stop();
    expect(FakeAudioContext.instances).toHaveLength(0);

    engine.play(DEFAULT_WHITE_NOISE_ID, DEFAULT_WHITE_NOISE_VOLUME);
    expect(FakeAudioContext.instances).toHaveLength(1);
    const context = latestAudioContext();
    const active = activeSourcesOf(context);
    expect(active.length).toBeGreaterThanOrEqual(1);
    const source = active[0]!;
    expect(source.loop).toBe(true);
    expect(source.startCount).toBeGreaterThanOrEqual(1);
    expect(source.stopCount).toBe(0);
    expect(source.buffer).not.toBeNull();
    expect(source.buffer!.length).toBeGreaterThan(0);
    expect(source.buffer!.numberOfChannels).toBeGreaterThanOrEqual(1);
    expect(context.buffers.length).toBeGreaterThanOrEqual(1);
    expect(context.buffers.some((buffer) => buffer.fillCount > 0)).toBe(true);
    expect(mainGainOf(context).gain.value).toBeCloseTo(0.6, 6);

    engine.dispose();
    expect(context.closed).toBe(true);
    expect(context.closeCalls).toBeGreaterThanOrEqual(1);
  });

  it('2. 应用级集成：计时页白噪音面板默认雨声，播放/暂停驱动真实音频源且可恢复', async () => {
    render(<App />);
    await waitHomeReady();
    await openTimerPage();
    const panel = getWhiteNoisePanel();

    const group = getSceneGroup(panel);
    const presetButtons = within(group).getAllByRole('button');
    expect(presetButtons).toHaveLength(6);
    for (const keyword of SCENE_KEYWORDS) {
      expect(within(group).getByRole('button', { name: new RegExp(keyword) })).toBeInTheDocument();
    }

    const rain = sceneButton(panel, '雨声');
    expect(rain).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(rain);
    expect(sceneButton(panel, '雨声')).toHaveAttribute('aria-pressed', 'true');
    expect(
      within(group)
        .getAllByRole('button')
        .filter((button) => button.getAttribute('aria-pressed') === 'true')
    ).toHaveLength(1);

    const slider = volumeSlider(panel);
    expect(slider).toHaveAttribute('min', '0');
    expect(slider).toHaveAttribute('max', '100');
    expect(readSliderValue(slider)).toBe(60);
    expect(within(panel).getByText(/60%/)).toBeInTheDocument();
    expect(within(panel).queryByText(/已静音/)).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    expect(playButton(panel)).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: '暂停白噪音' })).not.toBeInTheDocument();
    expect(FakeAudioContext.instances).toHaveLength(0);

    fireEvent.click(playButton(panel));
    expect(FakeAudioContext.instances).toHaveLength(1);
    const context = latestAudioContext();
    const playingSources = activeSourcesOf(context);
    expect(playingSources.length).toBeGreaterThanOrEqual(1);
    for (const source of playingSources) {
      expect(source.loop).toBe(true);
      expect(source.startCount).toBeGreaterThanOrEqual(1);
      expect(source.stopCount).toBe(0);
      expect(source.buffer).not.toBeNull();
    }
    expect(mainGainOf(context).gain.value).toBeCloseTo(0.6, 6);
    expect(pauseButton(panel)).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: '播放白噪音' })).not.toBeInTheDocument();

    fireEvent.click(pauseButton(panel));
    for (const source of playingSources) {
      expect(source.stopCount).toBeGreaterThanOrEqual(1);
    }
    expect(activeSourcesOf(context)).toHaveLength(0);
    expect(playButton(panel)).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: '暂停白噪音' })).not.toBeInTheDocument();

    fireEvent.click(playButton(panel));
    const resumedActive = allActiveSources();
    expect(resumedActive.length).toBeGreaterThanOrEqual(1);
    expect(resumedActive.some((source) => !playingSources.includes(source))).toBe(true);
    for (const source of resumedActive) {
      expect(source.loop).toBe(true);
      expect(source.stopCount).toBe(0);
    }
    const resumedContext = latestAudioContext();
    expect(mainGainOf(resumedContext).gain.value).toBeCloseTo(0.6, 6);
    expect(pauseButton(panel)).toBeInTheDocument();
  });

  it('3. 切换场景：播放中停旧源并起新源且保持音量，未播放时只改选中不创建或启动音频源', async () => {
    render(<App />);
    await waitHomeReady();
    await openTimerPage();
    const panel = getWhiteNoisePanel();

    const rain = sceneButton(panel, '雨声');
    const waves = sceneButton(panel, '海浪');
    expect(rain).toHaveAttribute('aria-pressed', 'true');
    expect(waves).toHaveAttribute('aria-pressed', 'false');

    // 未播放时切换场景：只改变选中态，不创建 AudioContext / 音频源。
    fireEvent.click(waves);
    expect(sceneButton(panel, '海浪')).toHaveAttribute('aria-pressed', 'true');
    expect(sceneButton(panel, '雨声')).toHaveAttribute('aria-pressed', 'false');
    expect(FakeAudioContext.instances).toHaveLength(0);
    expect(allBufferSources()).toHaveLength(0);
    expect(playButton(panel)).toBeInTheDocument();

    // 播放海浪并调到 35%。
    fireEvent.click(playButton(panel));
    expect(FakeAudioContext.instances).toHaveLength(1);
    const playingContext = latestAudioContext();
    const beforeSwitch = activeSourcesOf(playingContext);
    expect(beforeSwitch.length).toBeGreaterThanOrEqual(1);
    setVolume(panel, 35);
    expect(mainGainOf(playingContext).gain.value).toBeCloseTo(0.35, 6);

    // 播放中切到森林：旧 source 全部 stop，新 source start，音量保持 35%。
    fireEvent.click(sceneButton(panel, '森林'));
    expect(sceneButton(panel, '森林')).toHaveAttribute('aria-pressed', 'true');
    expect(sceneButton(panel, '海浪')).toHaveAttribute('aria-pressed', 'false');
    expect(pauseButton(panel)).toBeInTheDocument();
    for (const source of beforeSwitch) {
      expect(source.stopCount).toBeGreaterThanOrEqual(1);
    }
    const afterSwitch = allActiveSources();
    expect(afterSwitch.length).toBeGreaterThanOrEqual(1);
    expect(afterSwitch.some((source) => !beforeSwitch.includes(source))).toBe(true);
    for (const source of afterSwitch) {
      expect(source.loop).toBe(true);
      expect(source.startCount).toBeGreaterThanOrEqual(1);
      expect(source.stopCount).toBe(0);
    }
    const activeContext = latestAudioContext();
    expect(mainGainOf(activeContext).gain.value).toBeCloseTo(0.35, 6);
    expect(readSliderValue(volumeSlider(panel))).toBe(35);

    // 暂停后切换场景：不新建 AudioContext，也不新增/启动 source。
    fireEvent.click(pauseButton(panel));
    expect(allActiveSources()).toHaveLength(0);
    const contextCountAfterPause = FakeAudioContext.instances.length;
    const sourceCountAfterPause = allBufferSources().length;
    fireEvent.click(sceneButton(panel, '雨声'));
    expect(sceneButton(panel, '雨声')).toHaveAttribute('aria-pressed', 'true');
    expect(sceneButton(panel, '森林')).toHaveAttribute('aria-pressed', 'false');
    expect(FakeAudioContext.instances).toHaveLength(contextCountAfterPause);
    expect(allBufferSources()).toHaveLength(sourceCountAfterPause);
    expect(allActiveSources()).toHaveLength(0);
    expect(playButton(panel)).toBeInTheDocument();
  });

  it('4. 音量调节：0 严格静音并显示已静音，35 对应 0.35 与 35%，可反复切换', async () => {
    render(<App />);
    await waitHomeReady();
    await openTimerPage();
    const panel = getWhiteNoisePanel();

    fireEvent.click(playButton(panel));
    const context = latestAudioContext();
    const gain = mainGainOf(context);
    expect(gain.gain.value).toBeCloseTo(0.6, 6);
    expect(within(panel).getByText(/60%/)).toBeInTheDocument();

    const slider = volumeSlider(panel);
    fireEvent.change(slider, { target: { value: '0' } });
    expect(gain.gain.value).toBe(0);
    expect(readSliderValue(slider)).toBe(0);
    expect(within(panel).getByText(/已静音/)).toBeInTheDocument();
    expect(within(panel).queryByText(/60%/)).not.toBeInTheDocument();

    fireEvent.change(slider, { target: { value: '35' } });
    expect(gain.gain.value).toBeCloseTo(0.35, 6);
    expect(readSliderValue(slider)).toBe(35);
    expect(within(panel).getByText(/35%/)).toBeInTheDocument();
    expect(within(panel).queryByText(/已静音/)).not.toBeInTheDocument();

    fireEvent.change(slider, { target: { value: '0' } });
    expect(gain.gain.value).toBe(0);
    expect(within(panel).getByText(/已静音/)).toBeInTheDocument();

    fireEvent.change(slider, { target: { value: '80' } });
    expect(gain.gain.value).toBeCloseTo(0.8, 6);
    expect(readSliderValue(slider)).toBe(80);
    expect(within(panel).getByText(/80%/)).toBeInTheDocument();
    expect(within(panel).queryByText(/已静音/)).not.toBeInTheDocument();
  });

  it('5. 切换页面与模拟隐藏/失焦不中断播放：同一上下文与音频源保持存活，返回计时页状态不丢', async () => {
    render(<App />);
    await waitHomeReady();
    await openTimerPage();
    let panel = getWhiteNoisePanel();

    fireEvent.click(sceneButton(panel, '海浪'));
    fireEvent.click(playButton(panel));
    setVolume(panel, 35);

    expect(FakeAudioContext.instances).toHaveLength(1);
    const context = latestAudioContext();
    const sources = activeSourcesOf(context);
    expect(sources.length).toBeGreaterThanOrEqual(1);
    const source = sources[0]!;
    expect(mainGainOf(context).gain.value).toBeCloseTo(0.35, 6);

    fireEvent.click(sidebarLink('主页'));
    await waitUntil(
      () => screen.queryByRole('heading', { level: 1, name: '主页' }) !== null,
      '未切换到主页'
    );
    expect(source.stopCount).toBe(0);
    expect(activeSourcesOf(context)).toContain(source);
    expect(context.closed).toBe(false);
    expect(context.closeCalls).toBe(0);
    expect(FakeAudioContext.instances).toHaveLength(1);

    fireEvent.click(sidebarLink('待办'));
    await waitUntil(
      () => screen.queryByRole('heading', { level: 1, name: '待办' }) !== null,
      '未切换到待办页'
    );
    expect(source.stopCount).toBe(0);
    expect(activeSourcesOf(context)).toContain(source);
    expect(context.closed).toBe(false);
    expect(context.closeCalls).toBe(0);
    expect(FakeAudioContext.instances).toHaveLength(1);

    const restoreVisibility = hideDocument();
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('blur'));
    try {
      await flushReal(40);
      expect(source.stopCount).toBe(0);
      expect(activeSourcesOf(context)).toContain(source);
      expect(context.closed).toBe(false);
      expect(context.closeCalls).toBe(0);
      expect(FakeAudioContext.instances).toHaveLength(1);
    } finally {
      restoreVisibility();
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    }

    await openTimerPage();
    panel = getWhiteNoisePanel();
    expect(pauseButton(panel)).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: '播放白噪音' })).not.toBeInTheDocument();
    expect(sceneButton(panel, '海浪')).toHaveAttribute('aria-pressed', 'true');
    expect(sceneButton(panel, '雨声')).toHaveAttribute('aria-pressed', 'false');
    expect(readSliderValue(volumeSlider(panel))).toBe(35);
    expect(within(panel).getByText(/35%/)).toBeInTheDocument();
    expect(mainGainOf(context).gain.value).toBeCloseTo(0.35, 6);
    expect(source.stopCount).toBe(0);
    expect(activeSourcesOf(context)).toContain(source);
    expect(context.closed).toBe(false);
    expect(context.closeCalls).toBe(0);
    expect(FakeAudioContext.instances).toHaveLength(1);
  });

  it('6. 白噪音与计时器同时运行：计时继续推进，切页与最小化后音频源和主增益保持正常', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 22, 14, 5, 0));

    render(<App />);
    await waitHomeReady();
    await openTimerPage();

    fireEvent.change(screen.getByLabelText('新科目名称'), { target: { value: '高等数学' } });
    fireEvent.click(screen.getByRole('button', { name: '新增科目' }));
    await waitUntil(
      () => screen.queryByRole('option', { name: '高等数学' }) !== null,
      '新增科目「高等数学」未出现在下拉选项中'
    );
    const subjectSelect = screen.getByLabelText('学习科目') as HTMLSelectElement;
    await waitUntil(() => subjectSelect.value !== '', '新增科目后未自动选中');

    fireEvent.click(screen.getByRole('button', { name: '开始' }));
    await waitUntil(
      () => screen.queryByRole('button', { name: '暂停' }) !== null,
      '计时器未进入运行状态'
    );
    expect(screen.getByRole('timer')).toHaveTextContent('00:00');

    const panel = getWhiteNoisePanel();
    fireEvent.click(sceneButton(panel, '森林'));
    expect(FakeAudioContext.instances).toHaveLength(0);
    fireEvent.click(playButton(panel));
    expect(FakeAudioContext.instances).toHaveLength(1);
    const context = latestAudioContext();
    const sources = activeSourcesOf(context);
    expect(sources.length).toBeGreaterThanOrEqual(1);
    const source = sources[0]!;
    expect(source.loop).toBe(true);
    expect(source.startCount).toBeGreaterThanOrEqual(1);
    expect(source.stopCount).toBe(0);
    expect(mainGainOf(context).gain.value).toBeCloseTo(0.6, 6);
    expect(pauseButton(panel)).toBeInTheDocument();

    await advanceFake(5_000);
    expect(screen.getByRole('timer')).toHaveTextContent('00:05');
    expect(source.stopCount).toBe(0);
    expect(activeSourcesOf(context)).toContain(source);
    expect(mainGainOf(context).gain.value).toBeCloseTo(0.6, 6);
    expect(pauseButton(panel)).toBeInTheDocument();

    fireEvent.click(sidebarLink('主页'));
    await waitUntil(
      () => screen.queryByRole('heading', { level: 1, name: '主页' }) !== null,
      '未切换到主页'
    );
    const restoreVisibility = hideDocument();
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('blur'));
    try {
      await advanceFake(3_000);
      expect(source.stopCount).toBe(0);
      expect(activeSourcesOf(context)).toContain(source);
      expect(context.closed).toBe(false);
      expect(context.closeCalls).toBe(0);
      expect(mainGainOf(context).gain.value).toBeCloseTo(0.6, 6);
    } finally {
      restoreVisibility();
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    }

    await openTimerPage();
    const resumedPanel = getWhiteNoisePanel();
    expect(screen.getByRole('timer')).toHaveTextContent('00:08');
    expect(pauseButton(resumedPanel)).toBeInTheDocument();
    expect(sceneButton(resumedPanel, '森林')).toHaveAttribute('aria-pressed', 'true');
    expect(source.stopCount).toBe(0);
    expect(activeSourcesOf(context)).toContain(source);
    expect(context.closed).toBe(false);
    expect(context.closeCalls).toBe(0);
    expect(mainGainOf(context).gain.value).toBeCloseTo(0.6, 6);
  });

  it('7. 完全离线：播放/切场景/暂停不触发 fetch 或 XHR，源码无远程引用且本地导入均为相对路径', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('测试环境禁止网络')));
    const xhrSpy = vi.fn();
    const restoreFetch = installGlobalStub('fetch', fetchSpy);
    const restoreXhr = installGlobalStub('XMLHttpRequest', xhrSpy);
    try {
      render(<App />);
      await waitHomeReady();
      await openTimerPage();
      const panel = getWhiteNoisePanel();

      fireEvent.click(sceneButton(panel, '海浪'));
      fireEvent.click(playButton(panel));
      fireEvent.click(sceneButton(panel, '森林'));
      fireEvent.click(pauseButton(panel));
      await flushReal(20);

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(xhrSpy).not.toHaveBeenCalled();
    } finally {
      restoreFetch();
      restoreXhr();
    }

    const sourceDirectory = resolve(process.cwd(), 'src', 'renderer', 'white-noise');
    expect(existsSync(sourceDirectory), '缺少 src/renderer/white-noise 目录').toBe(true);
    const files = listSourceFiles(sourceDirectory);
    expect(files.length).toBeGreaterThan(0);

    const forbiddenTokens = [
      'fetch(',
      'XMLHttpRequest',
      'new Audio(',
      '.mp3',
      '.wav',
      '.ogg',
      '.m4a',
      'http://',
      'https://'
    ];
    const allowedBareImports = new Set(['react', 'react-dom']);
    const collectImportSpecifiers = (source: string): string[] => {
      const specs: string[] = [];
      const patterns = [
        /\bfrom\s*['"]([^'"]+)['"]/g,
        /\bimport\s*['"]([^'"]+)['"]/g,
        /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g
      ];
      for (const pattern of patterns) {
        for (const match of source.matchAll(pattern)) {
          const specifier = match[1];
          if (specifier) {
            specs.push(specifier);
          }
        }
      }
      return specs;
    };

    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const token of forbiddenTokens) {
        expect(source, `${file} 不应包含「${token}」`).not.toContain(token);
      }
      for (const specifier of collectImportSpecifiers(source)) {
        const isRelative = specifier.startsWith('./') || specifier.startsWith('../');
        const isAllowedBare =
          allowedBareImports.has(specifier) ||
          specifier.startsWith('react/') ||
          specifier.startsWith('react-dom/');
        expect(
          isRelative || isAllowedBare,
          `${file} 的导入「${specifier}」必须是相对路径且不得指向远程资源`
        ).toBe(true);
        expect(specifier).not.toMatch(/^(?:https?:)?\/\//);
      }
    }
  });

  it('8. 卸载清理：Provider 与 App 卸载时释放真实 AudioContext（close 被调用）', async () => {
    const wave = catalogPresets().find((preset) => preset.name.includes('海浪'));
    expect(wave).toBeDefined();
    const waveId: WhiteNoiseId = wave?.id ?? DEFAULT_WHITE_NOISE_ID;
    expect(wave).not.toBeUndefined();

    const providerView = render(
      <WhiteNoiseProvider>
        <WhiteNoiseProbe presetId={waveId} />
      </WhiteNoiseProvider>
    );
    const probeState = (): HTMLElement => screen.getByTestId('white-noise-probe-state');
    expect(probeState()).toHaveTextContent(
      `6|${DEFAULT_WHITE_NOISE_ID}|${DEFAULT_WHITE_NOISE_ID}|60|paused`
    );
    expect(FakeAudioContext.instances).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '选择场景' }));
    expect(probeState()).toHaveTextContent(`6|${waveId}|${waveId}|60|paused`);
    expect(FakeAudioContext.instances).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '开始播放' }));
    expect(probeState()).toHaveTextContent(`6|${waveId}|${waveId}|60|playing`);
    const providerContext = latestAudioContext();
    expect(activeSourcesOf(providerContext).length).toBeGreaterThanOrEqual(1);
    expect(mainGainOf(providerContext).gain.value).toBeCloseTo(0.6, 6);

    fireEvent.click(screen.getByRole('button', { name: '调到 35' }));
    expect(mainGainOf(providerContext).gain.value).toBeCloseTo(0.35, 6);
    expect(probeState()).toHaveTextContent(`6|${waveId}|${waveId}|35|playing`);

    fireEvent.click(screen.getByRole('button', { name: '暂停播放' }));
    expect(probeState()).toHaveTextContent(`6|${waveId}|${waveId}|35|paused`);
    expect(activeSourcesOf(providerContext)).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '切换播放' }));
    expect(probeState().textContent ?? '').toContain('|playing');
    expect(allActiveSources().length).toBeGreaterThanOrEqual(1);
    expect(FakeAudioContext.instances.some((context) => !context.closed)).toBe(true);

    providerView.unmount();
    await Promise.resolve();
    expect(FakeAudioContext.instances.length).toBeGreaterThanOrEqual(1);
    for (const context of FakeAudioContext.instances) {
      expect(context.closeCalls).toBeGreaterThanOrEqual(1);
      expect(context.closed).toBe(true);
    }

    FakeAudioContext.instances.length = 0;
    const appView = render(<App />);
    await waitHomeReady();
    await openTimerPage();
    const panel = getWhiteNoisePanel();
    fireEvent.click(sceneButton(panel, '篝火'));
    fireEvent.click(playButton(panel));
    const appContext = latestAudioContext();
    expect(activeSourcesOf(appContext).length).toBeGreaterThanOrEqual(1);
    expect(appContext.closed).toBe(false);
    expect(appContext.closeCalls).toBe(0);

    appView.unmount();
    await Promise.resolve();
    expect(appContext.closeCalls).toBeGreaterThanOrEqual(1);
    expect(appContext.closed).toBe(true);
  });
});

interface WhiteNoiseProbeProps {
  presetId: WhiteNoiseId;
}

function WhiteNoiseProbe({ presetId }: WhiteNoiseProbeProps): React.JSX.Element {
  const controller = useWhiteNoiseController();
  const state = [
    controller.presets.length,
    controller.selectedId,
    controller.selectedPreset?.id ?? '',
    controller.volume,
    controller.isPlaying ? 'playing' : 'paused'
  ].join('|');
  return (
    <div>
      <span data-testid="white-noise-probe-state">{state}</span>
      <button
        type="button"
        onClick={() => {
          controller.selectPreset(presetId);
        }}
      >
        选择场景
      </button>
      <button
        type="button"
        onClick={() => {
          controller.play();
        }}
      >
        开始播放
      </button>
      <button
        type="button"
        onClick={() => {
          controller.setVolume(35);
        }}
      >
        调到 35
      </button>
      <button
        type="button"
        onClick={() => {
          controller.pause();
        }}
      >
        暂停播放
      </button>
      <button
        type="button"
        onClick={() => {
          controller.toggle();
        }}
      >
        切换播放
      </button>
    </div>
  );
}
