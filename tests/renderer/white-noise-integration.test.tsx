// @vitest-environment jsdom
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import type { TimerSnapshot } from '../../src/shared/timer';
import { WHITE_NOISE_IMPORT_MESSAGES, WHITE_NOISE_MAX_FILE_BYTES, type WhiteNoiseTrack } from '../../src/shared/white-noise';
import {
  FakeAudioContext, type FakeAudioBufferSourceNode, type FakeGainNode,
  installFakeAudioContext, resetFakeAudioContext
} from '../helpers/fake-web-audio';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
// 在安装假时钟前捕获真实计时器，保证假时钟下仍能等待真实文件 IPC 与 React 更新。
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realDateNow = Date.now.bind(Date);
type Spy = ReturnType<typeof vi.fn>;
let harness: WorkbenchHarness;
let visibilityOverridden = false;
let activeNetworkBlock: { fetchSpy: Spy; xhrSpy: Spy; restore(): void } | null = null;
const flushReal = async (ms = 12): Promise<void> => {
  await act(async () => { await new Promise<void>((resolve) => realSetTimeout(resolve, ms)); });
};
async function waitUntil(predicate: () => boolean, message = '等待界面更新超时'): Promise<void> {
  const started = realDateNow();
  for (;;) {
    if (predicate()) return;
    if (realDateNow() - started > 4000) throw new Error(message);
    await flushReal(10);
  }
}
const advanceFake = async (ms: number): Promise<void> => {
  await act(async () => { vi.advanceTimersByTime(ms); await Promise.resolve(); });
  await flushReal(15);
};
const asciiBytes = (text: string): Uint8Array => new TextEncoder().encode(text);
// 最小 RIFF/WAVE 头 + 少量 PCM 数据，满足主进程 magic 校验；Fake decode 不解析波形。
function wavBytes(payload = 'rain'): Uint8Array {
  const data = asciiBytes(payload);
  const bytes = new Uint8Array(12 + data.length);
  bytes.set(asciiBytes('RIFF'), 0);
  bytes.set([36, 0, 0, 0], 4);
  bytes.set(asciiBytes('WAVE'), 8);
  bytes.set(data, 12);
  return bytes;
}
const oggBytes = (payload = 'ocean'): Uint8Array => asciiBytes(`OggS${payload}`);
const flacBytes = (payload = 'wind'): Uint8Array => asciiBytes(`fLaC${payload}`);
const makeFile = (name: string, bytes: Uint8Array, type = ''): File => new File([new Uint8Array(bytes)], name, { type });
function panel(): HTMLElement {
  const section = screen.getByRole('heading', { level: 2, name: '白噪音' }).closest('section');
  if (!section) throw new Error('白噪音面板未渲染为 section');
  return section;
}
const panelButton = (name: string): HTMLElement => within(panel()).getByRole('button', { name });
const queryPanelButton = (name: string): HTMLElement | null => within(panel()).queryByRole('button', { name });
const panelText = (): string => panel().textContent ?? '';
const errorText = (): string => panel().querySelector('.timer-noise-error')?.textContent ?? '';
const trackList = (): HTMLElement => within(panel()).getByRole('list', { name: '白噪音列表' });
const selectButton = (name: string): HTMLElement => within(trackList()).getByRole('button', { name: `选择白噪音 ${name}` });
const selectButtons = (name: string): HTMLElement[] => within(trackList()).getAllByRole('button', { name: `选择白噪音 ${name}` });
const deleteButton = (name: string): HTMLElement => within(trackList()).getByRole('button', { name: `删除白噪音 ${name}` });
const playButton = (): HTMLElement => panelButton('播放白噪音');
const pauseButton = (): HTMLElement => panelButton('暂停白噪音');
const volumeSlider = (): HTMLInputElement => within(panel()).getByRole('slider', { name: '白噪音音量' }) as HTMLInputElement;
const importInput = (): HTMLInputElement => screen.getByLabelText('导入白噪音音频') as HTMLInputElement;
const liveContexts = (): FakeAudioContext[] => FakeAudioContext.instances.filter((context) => !context.closed);
const activeSources = (): FakeAudioBufferSourceNode[] =>
  FakeAudioContext.instances.flatMap((context) => context.bufferSources)
    .filter((source) => source.startedAt.length > source.stoppedAt.length);
function trackRow(name: string): HTMLElement {
  const row = selectButton(name).closest('li');
  if (!row) throw new Error(`未找到白噪音行：${name}`);
  return row;
}
function importFiles(...files: File[]): void {
  const input = importInput();
  Object.defineProperty(input, 'files', { value: files, configurable: true, writable: true });
  fireEvent.change(input);
}
const navLink = (name: string): HTMLElement =>
  within(screen.getByRole('navigation', { name: '主导航' })).getByRole('link', { name });
function currentMasterGain(): FakeGainNode {
  for (const context of [...liveContexts()].reverse()) {
    const connected = context.gains.filter((gain) => gain.connections.includes(context.destination));
    if (connected.length > 0) return connected[connected.length - 1]!;
  }
  throw new Error('未找到已连接 destination 的主增益节点');
}
async function waitForGain(predicate: (value: number) => boolean, message: string): Promise<void> {
  await waitUntil(() => {
    try { return predicate(currentMasterGain().gain.value); } catch { return false; }
  }, message);
}
async function waitForTrack(name: string): Promise<void> {
  await waitUntil(() => within(panel()).queryByRole('button', { name: `选择白噪音 ${name}` }) !== null, `白噪音「${name}」未出现在列表中`);
}
async function startPlayback(): Promise<void> {
  fireEvent.click(playButton());
  await waitUntil(
    () =>
      queryPanelButton('暂停白噪音') !== null &&
      activeSources().length > 0 &&
      !panelText().includes('加载中…'),
    '未进入播放状态'
  );
}
async function pausePlayback(): Promise<void> {
  fireEvent.click(pauseButton());
  await waitUntil(() => queryPanelButton('播放白噪音') !== null, '未进入暂停状态');
}
async function enterTimerPage(): Promise<void> {
  await waitUntil(() => screen.queryByRole('heading', { level: 1, name: '主页' }) !== null, '主页未就绪');
  fireEvent.click(navLink('计时'));
  await waitUntil(
    () => screen.queryByRole('tablist', { name: '计时模式' }) !== null &&
      screen.queryByRole('heading', { level: 2, name: '白噪音' }) !== null,
    '计时页或白噪音面板未就绪'
  );
}
async function renderApp(): Promise<void> {
  render(<App />);
  await enterTimerPage();
}
async function addSubject(name: string): Promise<void> {
  fireEvent.change(screen.getByLabelText('新科目名称'), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: '新增科目' }));
  await waitUntil(() => screen.queryByRole('option', { name }) !== null, `科目「${name}」未出现`);
  await waitUntil(() => (screen.getByLabelText('学习科目') as HTMLSelectElement).value !== '', '新增科目后未自动选中');
}
async function waitForTimerSnapshot(predicate: (snapshot: TimerSnapshot) => boolean, message: string): Promise<TimerSnapshot> {
  const started = realDateNow();
  for (;;) {
    const snapshot = await act(async () => harness.api.getTimerSnapshot());
    if (predicate(snapshot)) return snapshot;
    if (realDateNow() - started > 4000) throw new Error(message);
    await flushReal(10);
  }
}
async function readManifest(): Promise<{ version: number; tracks: WhiteNoiseTrack[] }> {
  return JSON.parse(await fs.readFile(path.join(harness.dataRoot, 'white-noise.json'), 'utf8')) as {
    version: number; tracks: WhiteNoiseTrack[];
  };
}
async function fileExists(filePath: string): Promise<boolean> {
  try { await fs.access(filePath); return true; } catch { return false; }
}
function setVisibility(state: 'hidden' | 'visible'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  visibilityOverridden = true;
  document.dispatchEvent(new Event('visibilitychange'));
}
function restoreVisibility(): void {
  if (!visibilityOverridden) return;
  visibilityOverridden = false;
  Reflect.deleteProperty(document, 'visibilityState');
  document.dispatchEvent(new Event('visibilitychange'));
}
function blockNetwork(): { fetchSpy: Spy; xhrSpy: Spy } {
  const fetchSpy = vi.fn(() => Promise.reject(new Error('测试禁止访问网络')));
  const xhrSpy = vi.fn();
  const targets: Array<[object, string, unknown]> = [
    [globalThis, 'fetch', fetchSpy], [window, 'fetch', fetchSpy],
    [globalThis, 'XMLHttpRequest', xhrSpy], [window, 'XMLHttpRequest', xhrSpy]
  ];
  const saved = targets.map(([target, key]) => [target, key, Object.getOwnPropertyDescriptor(target, key)] as const);
  for (const [target, key, value] of targets) {
    try { Object.defineProperty(target, key, { value, configurable: true, writable: true }); } catch { /* 忽略 */ }
  }
  const block = {
    fetchSpy, xhrSpy,
    restore: () => {
      for (const [target, key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(target, key, descriptor);
        else Reflect.deleteProperty(target, key);
      }
      if (activeNetworkBlock === block) activeNetworkBlock = null;
    }
  };
  activeNetworkBlock = block;
  return block;
}

describe('白噪音集成：用户导入、播放、失败恢复、持久化与并发', () => {
  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
    window.location.hash = '';
    resetFakeAudioContext();
    installFakeAudioContext();
  });
  afterEach(async () => {
    cleanup();
    restoreVisibility();
    activeNetworkBlock?.restore();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetFakeAudioContext();
    await harness.dispose();
  });

  it('空态引导导入且不预创建音频上下文', async () => {
    await renderApp();
    const region = panel();
    expect(within(region).getByText(/还没有导入白噪音/)).toBeInTheDocument();
    const input = importInput();
    expect(input.type).toBe('file');
    expect(input.multiple).toBe(true);
    const accept = (input.getAttribute('accept') ?? '').toLowerCase();
    for (const extension of ['mp3', 'wav', 'ogg', 'm4a', 'flac']) expect(accept).toContain(extension);
    expect(FakeAudioContext.instances).toHaveLength(0);
  });

  it('导入多首音频后默认选中首项，可播放/暂停/恢复并切换曲目', async () => {
    await renderApp();
    importFiles(makeFile('rain.wav', wavBytes()), makeFile('ocean.ogg', oggBytes()));
    await waitForTrack('rain.wav');
    await waitForTrack('ocean.ogg');
    expect(selectButton('rain.wav')).toHaveAttribute('aria-pressed', 'true');
    expect(selectButton('ocean.ogg')).toHaveAttribute('aria-pressed', 'false');
    expect(trackRow('rain.wav')).not.toHaveTextContent('播放中');
    expect(FakeAudioContext.instances).toHaveLength(0);
    await startPlayback();
    await waitUntil(() => activeSources().length > 0, '播放后未创建已启动的音源');
    const firstSource = activeSources()[0]!;
    expect(firstSource.loop).toBe(true); expect(firstSource.buffer).not.toBeNull();
    await waitForGain((value) => Math.abs(value - 0.6) < 1e-9, '初始主增益不是 0.6');
    expect(within(panel()).getByText('60%')).toBeInTheDocument();
    expect(trackRow('rain.wav')).toHaveTextContent('播放中');
    expect(trackRow('ocean.ogg')).not.toHaveTextContent('播放中');
    await pausePlayback();
    expect(firstSource.stoppedAt.length).toBeGreaterThan(0); expect(activeSources()).toHaveLength(0);
    expect(trackRow('rain.wav')).not.toHaveTextContent('播放中');
    await startPlayback();
    await waitUntil(() => activeSources().length > 0, '再次播放后没有活动音源');
    expect(trackRow('rain.wav')).toHaveTextContent('播放中');
    await pausePlayback();
    const sourceCount = FakeAudioContext.instances.flatMap((context) => context.bufferSources).length;
    fireEvent.click(selectButton('ocean.ogg'));
    await waitUntil(() => selectButton('ocean.ogg').getAttribute('aria-pressed') === 'true', '切换选择未生效');
    await flushReal(25);
    expect(selectButton('rain.wav')).toHaveAttribute('aria-pressed', 'false');
    expect(FakeAudioContext.instances.flatMap((context) => context.bufferSources)).toHaveLength(sourceCount);
    expect(activeSources()).toHaveLength(0); expect(trackRow('ocean.ogg')).not.toHaveTextContent('播放中');
    await startPlayback();
    await waitUntil(() => activeSources().length > 0, '播放 ocean.ogg 失败');
    const oceanSource = activeSources()[0]!;
    fireEvent.click(selectButton('rain.wav'));
    await waitUntil(() => oceanSource.stoppedAt.length > 0 && activeSources().length === 1 && activeSources()[0] !== oceanSource, '播放中切换曲目未停止旧音源并启动新音源');
    expect(selectButton('rain.wav')).toHaveAttribute('aria-pressed', 'true');
    expect(trackRow('rain.wav')).toHaveTextContent('播放中'); expect(trackRow('ocean.ogg')).not.toHaveTextContent('播放中');
    expect(pauseButton()).toBeInTheDocument();
  });

  it('音量 0 严格静音，35/100 正确映射增益，暂停后改音量再播放沿用最新值', async () => {
    await renderApp();
    importFiles(makeFile('rain.wav', wavBytes()));
    await waitForTrack('rain.wav');
    await startPlayback();
    await waitForGain((value) => Math.abs(value - 0.6) < 1e-9, '初始主增益不是 0.6');
    expect(volumeSlider().value).toBe('60');
    fireEvent.change(volumeSlider(), { target: { value: '0' } });
    await waitForGain((value) => value === 0, '音量 0 未严格静音');
    expect(within(panel()).getByText('已静音')).toBeInTheDocument();
    expect(volumeSlider().value).toBe('0');
    fireEvent.change(volumeSlider(), { target: { value: '35' } });
    await waitForGain((value) => Math.abs(value - 0.35) < 1e-9, '音量 35 未映射为 0.35');
    expect(within(panel()).getByText('35%')).toBeInTheDocument();
    fireEvent.change(volumeSlider(), { target: { value: '100' } });
    await waitForGain((value) => value === 1, '音量 100 未映射为 1');
    expect(within(panel()).getByText('100%')).toBeInTheDocument();
    await pausePlayback();
    fireEvent.change(volumeSlider(), { target: { value: '35' } });
    await waitUntil(() => within(panel()).queryByText('35%') !== null, '暂停时音量显示未更新');
    await startPlayback();
    await waitUntil(() => activeSources().length > 0, '暂停后再次播放失败');
    await waitForGain((value) => Math.abs(value - 0.35) < 1e-9, '再次播放未使用最新音量');
  });

  it('非法格式、解码失败与文件缺失均给出可读原因且不假播放，重试或重新导入后恢复', async () => {
    await renderApp();
    importFiles(makeFile('rain.wav', wavBytes()));
    await waitForTrack('rain.wav');
    importFiles(makeFile('notes.txt', asciiBytes('not audio')), makeFile('broken.wav', wavBytes('broken')));
    await waitForTrack('broken.wav');
    await waitUntil(() => panelText().includes('notes.txt') && panelText().includes(WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat), '未显示 notes.txt 的跳过原因');
    expect(selectButton('rain.wav')).toBeInTheDocument();
    fireEvent.click(panelButton('关闭'));
    await waitUntil(() => queryPanelButton('关闭') === null, '关闭导入提示失败');
    fireEvent.click(selectButton('broken.wav'));
    await waitUntil(() => selectButton('broken.wav').getAttribute('aria-pressed') === 'true', '选中 broken.wav 失败');
    const decodeSpy = vi.spyOn(FakeAudioContext.prototype, 'decodeAudioData').mockRejectedValue(new Error('decode failed'));
    fireEvent.click(playButton());
    await waitUntil(() => queryPanelButton('重试') !== null, '解码失败未显示重试入口');
    expect(errorText()).toContain('无法解码'); expect(queryPanelButton('暂停白噪音')).not.toBeInTheDocument();
    expect(playButton()).toBeInTheDocument(); expect(activeSources()).toHaveLength(0);
    expect(trackRow('broken.wav')).not.toHaveTextContent('播放中');
    decodeSpy.mockRestore();
    fireEvent.click(panelButton('重试'));
    await waitUntil(() => queryPanelButton('暂停白噪音') !== null && activeSources().length > 0, '重试后未恢复播放');
    expect(trackRow('broken.wav')).toHaveTextContent('播放中'); expect(queryPanelButton('重试')).not.toBeInTheDocument();
    await pausePlayback();
    fireEvent.click(selectButton('rain.wav'));
    await waitUntil(() => selectButton('rain.wav').getAttribute('aria-pressed') === 'true', '选中 rain.wav 失败');
    const track = (await readManifest()).tracks.find((item) => item.name === 'rain.wav');
    expect(track).toBeDefined();
    await fs.rm(path.join(harness.dataRoot, 'white-noise', `${track!.id}${track!.extension}`));
    fireEvent.click(playButton());
    await waitUntil(() => queryPanelButton('重试') !== null, '文件缺失未显示重试入口');
    expect(errorText()).toMatch(/读取音频失败|音频文件不存在/);
    expect(queryPanelButton('暂停白噪音')).not.toBeInTheDocument(); expect(activeSources()).toHaveLength(0);
    expect(trackRow('rain.wav')).not.toHaveTextContent('播放中');
    importFiles(makeFile('rain.wav', wavBytes()));
    await waitUntil(() => selectButtons('rain.wav').length >= 2, '重新导入同名文件后未新增曲目');
    const imported = selectButtons('rain.wav');
    fireEvent.click(imported[imported.length - 1]!);
    await waitUntil(() => imported[imported.length - 1]!.getAttribute('aria-pressed') === 'true', '新导入曲目未选中');
    await startPlayback();
    await waitUntil(() => activeSources().length > 0, '重新导入后播放失败');
    expect(queryPanelButton('重试')).not.toBeInTheDocument();
  });

  it('删除非当前与当前音频会更新列表、选中回退与磁盘清单，失败保留列表', async () => {
    await renderApp();
    importFiles(makeFile('rain.wav', wavBytes()), makeFile('ocean.ogg', oggBytes()), makeFile('wind.flac', flacBytes()));
    await waitForTrack('rain.wav'); await waitForTrack('ocean.ogg'); await waitForTrack('wind.flac');
    const initial = await readManifest();
    const byName = new Map(initial.tracks.map((item) => [item.name, item]));
    await startPlayback();
    await waitUntil(() => activeSources().length > 0);
    const rainSource = activeSources()[0]!;
    fireEvent.click(deleteButton('ocean.ogg'));
    await waitUntil(() => within(panel()).queryByRole('button', { name: '选择白噪音 ocean.ogg' }) === null, '删除非当前音频后列表未更新');
    expect(activeSources()).toContain(rainSource); expect(rainSource.stoppedAt).toHaveLength(0);
    expect(pauseButton()).toBeInTheDocument(); expect(trackRow('rain.wav')).toHaveTextContent('播放中');
    fireEvent.click(deleteButton('rain.wav'));
    await waitUntil(() => within(panel()).queryByRole('button', { name: '选择白噪音 rain.wav' }) === null, '删除当前音频后列表未更新');
    expect(rainSource.stoppedAt.length).toBeGreaterThan(0); expect(activeSources()).toHaveLength(0);
    expect(playButton()).toBeInTheDocument(); expect(selectButton('wind.flac')).toHaveAttribute('aria-pressed', 'true');
    expect(trackRow('wind.flac')).not.toHaveTextContent('播放中');
    expect((await readManifest()).tracks.map((item) => item.name)).toEqual(['wind.flac']);
    const audioDir = path.join(harness.dataRoot, 'white-noise');
    expect(await fileExists(path.join(audioDir, `${byName.get('ocean.ogg')!.id}.ogg`))).toBe(false);
    expect(await fileExists(path.join(audioDir, `${byName.get('rain.wav')!.id}.wav`))).toBe(false);
    expect(await fileExists(path.join(audioDir, `${byName.get('wind.flac')!.id}.flac`))).toBe(true);
    const deleteSpy = vi.spyOn(window.workbench, 'deleteWhiteNoiseTrack').mockRejectedValueOnce(new Error('磁盘写入失败'));
    fireEvent.click(deleteButton('wind.flac'));
    await waitUntil(() => /删除/.test(errorText()), '删除失败未显示可读错误');
    expect(within(panel()).queryByRole('button', { name: '选择白噪音 wind.flac' })).toBeInTheDocument();
    expect(activeSources()).toHaveLength(0); expect(playButton()).toBeInTheDocument();
    expect(queryPanelButton('暂停白噪音')).not.toBeInTheDocument();
    deleteSpy.mockRestore();
    const contextCountBeforeRetry = FakeAudioContext.instances.length;
    fireEvent.click(panelButton('重试'));
    await waitUntil(() => within(panel()).queryByText(/还没有导入白噪音/) !== null, '重试删除最后一首后未回到空态');
    expect(activeSources()).toHaveLength(0); expect(FakeAudioContext.instances).toHaveLength(contextCountBeforeRetry);
    expect(within(panel()).queryByRole('list', { name: '白噪音列表' })).not.toBeInTheDocument();
    expect(await fileExists(path.join(audioDir, `${byName.get('wind.flac')!.id}.flac`))).toBe(false);
    expect((await readManifest()).tracks).toEqual([]);
  });

  it('切页、失焦与隐藏不中断播放并保留音量、选中项与计时状态', async () => {
    await renderApp();
    importFiles(makeFile('rain.wav', wavBytes()));
    await waitForTrack('rain.wav');
    await startPlayback();
    await waitUntil(() => activeSources().length > 0);
    fireEvent.change(volumeSlider(), { target: { value: '35' } });
    await waitForGain((value) => Math.abs(value - 0.35) < 1e-9, '音量未调整到 0.35');
    await addSubject('数学');
    fireEvent.click(screen.getByRole('button', { name: '开始' }));
    await waitForTimerSnapshot((snapshot) => snapshot.activeSession?.status === 'running', '正计时未开始');
    const context = liveContexts()[0]!;
    const source = activeSources()[0]!;
    expect(source.stoppedAt).toHaveLength(0);
    fireEvent.click(navLink('主页'));
    await waitUntil(() => screen.queryByRole('heading', { level: 1, name: '主页' }) !== null);
    fireEvent.click(navLink('待办'));
    await waitUntil(() => screen.queryByRole('heading', { level: 1, name: '待办' }) !== null);
    await flushReal(30);
    expect(source.stoppedAt).toHaveLength(0); expect(activeSources()).toContain(source); expect(context.closed).toBe(false);
    setVisibility('hidden');
    window.dispatchEvent(new Event('blur'));
    await flushReal(30);
    expect(source.stoppedAt).toHaveLength(0); expect(activeSources()).toContain(source); expect(context.closed).toBe(false);
    setVisibility('visible');
    fireEvent.click(navLink('计时'));
    await waitUntil(() => screen.queryByRole('heading', { level: 2, name: '白噪音' }) !== null && screen.queryByRole('tablist', { name: '计时模式' }) !== null, '返回计时页失败');
    expect(panelButton('暂停白噪音')).toBeInTheDocument(); expect(volumeSlider().value).toBe('35');
    expect(within(panel()).getByText('35%')).toBeInTheDocument(); expect(trackRow('rain.wav')).toHaveTextContent('播放中');
    expect(liveContexts()).toEqual([context]); expect(context.closed).toBe(false); expect(activeSources()).toContain(source);
    expect(screen.getByRole('timer')).toBeInTheDocument(); expect(screen.getByRole('button', { name: '暂停' })).toBeInTheDocument();
    expect((await harness.api.getTimerSnapshot()).activeSession?.status).toBe('running');
  });

  it('播放期间卸载应用会停止音源、关闭音频上下文并移除 statechange 监听器', async () => {
    const view = render(<App />);
    await enterTimerPage();
    importFiles(makeFile('rain.wav', wavBytes()));
    await waitForTrack('rain.wav');
    await startPlayback();
    await waitUntil(() => activeSources().length > 0);
    const context = liveContexts()[0]!;
    const source = activeSources()[0]!;
    expect(context.listenerCount('statechange')).toBeGreaterThan(0);
    expect(() => view.unmount()).not.toThrow();
    await flushReal(20);
    expect(source.stoppedAt.length).toBeGreaterThan(0); expect(context.closed).toBe(true);
    expect(context.closeCalls).toBeGreaterThan(0); expect(context.listenerCount()).toBe(0);
  });

  it('白噪音播放与正计时同时运行，暂停白噪音不影响计时', async () => {
    await renderApp();
    importFiles(makeFile('rain.wav', wavBytes()));
    await waitForTrack('rain.wav');
    await startPlayback();
    await waitUntil(() => activeSources().length > 0);
    await addSubject('数学');
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 22, 14, 5, 0));
    fireEvent.click(screen.getByRole('button', { name: '开始' }));
    await waitForTimerSnapshot((snapshot) => snapshot.activeSession?.status === 'running', '正计时未开始');
    const source = activeSources()[0]!;
    await advanceFake(5_000);
    expect(screen.getByRole('timer')).toHaveTextContent('00:05'); expect(activeSources()).toContain(source);
    expect(currentMasterGain().gain.value).toBeCloseTo(0.6, 5);
    await pausePlayback(); expect(activeSources()).toHaveLength(0);
    await advanceFake(3_000);
    expect(screen.getByRole('timer')).toHaveTextContent('00:08'); expect(activeSources()).toHaveLength(0);
    await startPlayback(); await waitUntil(() => activeSources().length > 0, '暂停后恢复播放失败');
    await advanceFake(2_000);
    expect(screen.getByRole('timer')).toHaveTextContent('00:10'); expect(activeSources().length).toBeGreaterThan(0);
  });

  it('重启后导入列表保留且不自动播放，可重新播放', async () => {
    await renderApp();
    importFiles(makeFile('rain.wav', wavBytes()), makeFile('ocean.ogg', oggBytes()));
    await waitForTrack('rain.wav'); await waitForTrack('ocean.ogg');
    await startPlayback();
    await waitUntil(() => activeSources().length > 0);
    const oldContext = liveContexts()[0]!;
    cleanup();
    await flushReal(20);
    await harness.restart();
    window.workbench = harness.api;
    resetFakeAudioContext();
    installFakeAudioContext();
    window.location.hash = '';
    render(<App />);
    await enterTimerPage();
    await waitForTrack('rain.wav'); await waitForTrack('ocean.ogg');
    expect(panelButton('播放白噪音')).toBeInTheDocument();
    expect(trackRow('rain.wav')).not.toHaveTextContent('播放中'); expect(trackRow('ocean.ogg')).not.toHaveTextContent('播放中');
    expect(activeSources()).toHaveLength(0); expect(FakeAudioContext.instances).toHaveLength(0);
    fireEvent.click(selectButton('rain.wav'));
    await waitUntil(() => selectButton('rain.wav').getAttribute('aria-pressed') === 'true', '重启后选择曲目失败');
    await startPlayback(); await waitUntil(() => activeSources().length > 0, '重启后播放失败');
    const newContext = liveContexts()[0]!;
    expect(newContext).not.toBe(oldContext); expect(newContext.closed).toBe(false);
    expect(activeSources()[0]!.loop).toBe(true);
  });

  it('导入、播放、切页、暂停与删除全程不调用网络 API', async () => {
    const { fetchSpy, xhrSpy } = blockNetwork();
    await renderApp();
    importFiles(makeFile('rain.wav', wavBytes()));
    await waitForTrack('rain.wav');
    await startPlayback();
    await waitUntil(() => activeSources().length > 0);
    fireEvent.click(navLink('主页'));
    await waitUntil(() => screen.queryByRole('heading', { level: 1, name: '主页' }) !== null);
    fireEvent.click(navLink('计时'));
    await waitUntil(() => screen.queryByRole('heading', { level: 2, name: '白噪音' }) !== null);
    expect(panelButton('暂停白噪音')).toBeInTheDocument();
    await pausePlayback();
    fireEvent.click(deleteButton('rain.wav'));
    await waitUntil(() => within(panel()).queryByText(/还没有导入白噪音/) !== null, '删除后未回到空态');
    expect(fetchSpy).not.toHaveBeenCalled(); expect(xhrSpy).not.toHaveBeenCalled();
  });

  it('超大文件与不支持格式在本地预检跳过，不调用导入后端并保留已有列表', async () => {
    await renderApp();
    importFiles(makeFile('rain.wav', wavBytes()));
    await waitForTrack('rain.wav');
    const importSpy = vi.spyOn(window.workbench, 'importWhiteNoiseFiles');
    const huge = new File([new Uint8Array(8)], 'huge.wav', { type: 'audio/wav' });
    Object.defineProperty(huge, 'size', { value: WHITE_NOISE_MAX_FILE_BYTES + 1 });
    importFiles(huge, makeFile('notes.txt', asciiBytes('hello')));
    await waitUntil(() => panelText().includes('huge.wav') && panelText().includes(WHITE_NOISE_IMPORT_MESSAGES.fileTooLarge) && panelText().includes('notes.txt') && panelText().includes(WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat), '未显示超大文件与不支持格式的跳过原因');
    expect(importSpy).not.toHaveBeenCalled(); expect(selectButton('rain.wav')).toBeInTheDocument();
    expect(within(panel()).queryByRole('button', { name: '选择白噪音 huge.wav' })).not.toBeInTheDocument();
    fireEvent.click(panelButton('关闭')); await waitUntil(() => queryPanelButton('关闭') === null, '关闭导入提示失败');
  });
});
