// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WhiteNoiseTrack } from '../../src/shared/white-noise';
import type { WhiteNoiseControllerValue } from '../../src/renderer/white-noise/WhiteNoiseContext';
import { WhiteNoisePanel } from '../../src/renderer/components/timer/WhiteNoisePanel';

const mockState = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('../../src/renderer/white-noise/WhiteNoiseContext', () => ({
  useWhiteNoiseController: () => mockState.current
}));

const TRACK_A: WhiteNoiseTrack = {
  id: 'track-1',
  name: '雨声.mp3',
  extension: '.mp3',
  mimeType: 'audio/mpeg',
  size: 2 * 1024 * 1024,
  importedAt: '2026-12-22T10:00:00.000Z'
};

const TRACK_B: WhiteNoiseTrack = {
  id: 'track-2',
  name: '海浪.wav',
  extension: '.wav',
  mimeType: 'audio/wav',
  size: 1536,
  importedAt: '2026-12-22T10:05:00.000Z'
};

function createController(
  overrides: Partial<WhiteNoiseControllerValue> = {}
): WhiteNoiseControllerValue {
  return {
    tracks: [],
    selectedId: null,
    selectedTrack: null,
    isPlaying: false,
    starting: false,
    volume: 60,
    loading: false,
    busy: false,
    error: null,
    errorKind: null,
    importNotice: null,
    dismissError: vi.fn(),
    dismissImportNotice: vi.fn(),
    retry: vi.fn(),
    importFiles: vi.fn(async () => undefined),
    selectTrack: vi.fn(),
    toggle: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    setVolume: vi.fn(),
    deleteTrack: vi.fn(),
    ...overrides
  };
}

function setController(
  overrides: Partial<WhiteNoiseControllerValue> = {}
): WhiteNoiseControllerValue {
  const controller = createController(overrides);
  mockState.current = controller;
  return controller;
}

function renderPanel(): ReturnType<typeof render> {
  return render(<WhiteNoisePanel />);
}

afterEach(() => {
  cleanup();
});

describe('WhiteNoisePanel 界面行为', () => {
  it('空态显示引导文案、导入入口与拖拽提示，不渲染列表', () => {
    setController({ tracks: [], loading: false });
    renderPanel();

    expect(screen.getByRole('heading', { name: '白噪音' })).toBeInTheDocument();
    expect(screen.getByText('导入本地音频 · 切页或最小化不中断')).toBeInTheDocument();
    expect(screen.getByText('还没有导入白噪音')).toBeInTheDocument();
    expect(
      screen.getByText('导入本地音频后即可播放，支持 MP3、WAV、OGG、M4A、FLAC、AAC')
    ).toBeInTheDocument();
    expect(screen.getByText('将本地音频拖拽到此处，或点击导入')).toBeInTheDocument();
    expect(screen.getByLabelText('导入白噪音音频')).toBeInTheDocument();
    expect(screen.getByText('导入音频')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: '白噪音列表' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
  });

  it('loading 时显示 aria-live 读取文本且不显示空态', () => {
    setController({ tracks: [], loading: true });
    renderPanel();

    const loading = screen.getByText('正在读取白噪音列表…');
    expect(loading).toHaveAttribute('aria-live', 'polite');
    expect(loading).not.toHaveAttribute('role');
    expect(screen.queryByText('还没有导入白噪音')).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: '白噪音列表' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('导入白噪音音频')).toBeInTheDocument();
  });

  it('error 以 alert 角色显示可读错误与重试/关闭按钮，并保留导入入口', () => {
    const controller = setController({
      error: '读取音频失败，请重试',
      errorKind: 'load',
      tracks: [],
      loading: false
    });
    renderPanel();

    const errorBox = screen.getByRole('alert');
    expect(errorBox).toHaveClass('timer-noise-error');
    expect(errorBox).toHaveTextContent('读取音频失败，请重试');
    // 列表加载失败不能被误读为“还没有导入音频”的空态。
    expect(screen.queryByText('还没有导入白噪音')).not.toBeInTheDocument();
    expect(screen.getByLabelText('导入白噪音音频')).toBeInTheDocument();

    fireEvent.click(within(errorBox).getByRole('button', { name: '重试' }));
    expect(controller.retry).toHaveBeenCalledTimes(1);

    fireEvent.click(within(errorBox).getByRole('button', { name: '关闭' }));
    expect(controller.dismissError).toHaveBeenCalledTimes(1);
  });

  it.each(['load', 'import', 'play', 'delete'] as const)(
    'errorKind=%s 时显示重试按钮，点击仅调用 retry，不直接调用 play/pause/import/delete',
    (errorKind) => {
      const controller = setController({ error: '操作失败，请重试', errorKind });
      renderPanel();

      const alert = screen.getByRole('alert');
      const retryButton = within(alert).getByRole('button', { name: '重试' });
      fireEvent.click(retryButton);

      expect(controller.retry).toHaveBeenCalledTimes(1);
      expect(controller.play).not.toHaveBeenCalled();
      expect(controller.pause).not.toHaveBeenCalled();
      expect(controller.toggle).not.toHaveBeenCalled();
      expect(controller.importFiles).not.toHaveBeenCalled();
      expect(controller.deleteTrack).not.toHaveBeenCalled();
    }
  );

  it('有错误但 errorKind 为空时不显示无效重试按钮，关闭仍可调用 dismissError', () => {
    const controller = setController({ error: '未知错误', errorKind: null });
    renderPanel();

    const alert = screen.getByRole('alert');
    expect(within(alert).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole('button', { name: '关闭' }));
    expect(controller.dismissError).toHaveBeenCalledTimes(1);
    expect(controller.retry).not.toHaveBeenCalled();
  });

  it('importNotice 以 status 角色显示导入结果提示并可关闭', () => {
    const controller = setController({
      importNotice: '已导入 2 首；跳过 1 个：坏文件.txt（不支持的音频格式）'
    });
    renderPanel();

    const notice = screen.getByRole('status');
    expect(notice).toHaveClass('timer-noise-notice');
    expect(notice).toHaveTextContent('已导入 2 首；跳过 1 个：坏文件.txt（不支持的音频格式）');

    fireEvent.click(within(notice).getByRole('button', { name: '关闭' }));
    expect(controller.dismissImportNotice).toHaveBeenCalledTimes(1);
  });

  it('错误与导入提示可同时存在且分别带 alert/status 角色', () => {
    setController({
      error: '导入白噪音失败，请重试',
      errorKind: 'import',
      importNotice: '未导入任何音频；跳过 1 个：坏文件.txt（不支持的音频格式）'
    });
    renderPanel();

    expect(screen.getByRole('alert')).toHaveTextContent('导入白噪音失败，请重试');
    expect(screen.getByRole('status')).toHaveTextContent('未导入任何音频');
  });

  it('文件输入支持多选与格式过滤；选择后传入 File 列表并清空 value，busy 时禁用导入', () => {
    const controller = setController();
    const view = renderPanel();
    const input = screen.getByLabelText('导入白噪音音频') as HTMLInputElement;

    expect(input).toHaveAttribute('type', 'file');
    expect(input).toHaveAttribute('multiple');
    const accept = input.getAttribute('accept') ?? '';
    for (const extension of ['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac']) {
      expect(accept).toContain(extension);
    }

    const files = [
      new File(['a'], '雨声.mp3', { type: 'audio/mpeg' }),
      new File(['b'], '海浪.wav', { type: 'audio/wav' })
    ];
    fireEvent.change(input, { target: { files } });
    expect(controller.importFiles).toHaveBeenCalledTimes(1);
    expect(controller.importFiles).toHaveBeenCalledWith(files);
    expect(input.value).toBe('');

    const busyController = setController({ busy: true });
    mockState.current = busyController;
    view.rerender(<WhiteNoisePanel />);
    const busyInput = screen.getByLabelText('导入白噪音音频') as HTMLInputElement;
    expect(busyInput).toBeDisabled();
    const importLabel = screen.getByText('导入音频').closest('label');
    expect(importLabel).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(busyInput, { target: { files: [files[0]] } });
    expect(controller.importFiles).toHaveBeenCalledTimes(1);
  });

  it('拖拽经过时高亮面板，drop 时调用 importFiles；busy 时不导入', () => {
    const controller = setController({ tracks: [TRACK_A], selectedId: TRACK_A.id, selectedTrack: TRACK_A });
    const view = renderPanel();
    let section = screen.getByRole('region', { name: '白噪音' });
    const file = new File(['x'], '森林.ogg', { type: 'audio/ogg' });
    const dataTransfer = { files: [file], dropEffect: '' };

    fireEvent.dragOver(section, { dataTransfer });
    expect(section).toHaveClass('timer-noise-dragging');
    fireEvent.drop(section, { dataTransfer });
    expect(section).not.toHaveClass('timer-noise-dragging');
    expect(controller.importFiles).toHaveBeenCalledTimes(1);
    expect(controller.importFiles).toHaveBeenCalledWith([file]);

    const busyController = setController({ busy: true });
    mockState.current = busyController;
    view.rerender(<WhiteNoisePanel />);
    section = screen.getByRole('region', { name: '白噪音' });
    fireEvent.dragOver(section, { dataTransfer });
    expect(section).not.toHaveClass('timer-noise-dragging');
    fireEvent.drop(section, { dataTransfer });
    expect(busyController.importFiles).not.toHaveBeenCalled();
  });

  it('有音频时渲染名称、格式与大小；点击选择与删除调用控制器，aria-pressed 与选中样式正确', () => {
    const controller = setController({
      tracks: [TRACK_A, TRACK_B],
      selectedId: TRACK_A.id,
      selectedTrack: TRACK_A
    });
    renderPanel();

    const list = screen.getByRole('list', { name: '白噪音列表' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0] as HTMLElement).getByText('雨声.mp3')).toBeInTheDocument();
    expect(within(items[0] as HTMLElement).getByText('MP3')).toBeInTheDocument();
    expect(within(items[0] as HTMLElement).getByText('2.0 MB')).toBeInTheDocument();
    expect(within(items[1] as HTMLElement).getByText('海浪.wav')).toBeInTheDocument();
    expect(within(items[1] as HTMLElement).getByText('WAV')).toBeInTheDocument();
    expect(within(items[1] as HTMLElement).getByText('1.5 KB')).toBeInTheDocument();

    const selectA = screen.getByRole('button', { name: '选择白噪音 雨声.mp3' });
    const selectB = screen.getByRole('button', { name: '选择白噪音 海浪.wav' });
    expect(selectA).toHaveAttribute('aria-pressed', 'true');
    expect(selectB).toHaveAttribute('aria-pressed', 'false');
    expect(items[0]).toHaveClass('timer-noise-track-active');
    expect(items[1]).not.toHaveClass('timer-noise-track-active');
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();

    fireEvent.click(selectB);
    expect(controller.selectTrack).toHaveBeenCalledWith(TRACK_B.id);

    fireEvent.click(screen.getByRole('button', { name: '删除白噪音 海浪.wav' }));
    expect(controller.deleteTrack).toHaveBeenCalledWith(TRACK_B.id);
  });

  it('播放中仅选中且 isPlaying 的曲目显示「播放中」胶囊；busy 禁用删除、选择、播放与导入但保留列表', () => {
    setController({
      tracks: [TRACK_A, TRACK_B],
      selectedId: TRACK_A.id,
      selectedTrack: TRACK_A,
      isPlaying: true,
      busy: true
    });
    renderPanel();

    const list = screen.getByRole('list', { name: '白噪音列表' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0] as HTMLElement).getByText('播放中')).toBeInTheDocument();
    expect(within(items[1] as HTMLElement).queryByText('播放中')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '选择白噪音 雨声.mp3' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '选择白噪音 海浪.wav' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '删除白噪音 雨声.mp3' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '删除白噪音 海浪.wav' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '暂停白噪音' })).toBeDisabled();
    expect(screen.getByLabelText('导入白噪音音频')).toBeDisabled();
  });

  it('starting 时播放按钮可点击取消且 aria-label 为暂停白噪音，当前曲不显示播放中', () => {
    const controller = setController({
      tracks: [TRACK_A, TRACK_B],
      selectedId: TRACK_A.id,
      selectedTrack: TRACK_A,
      isPlaying: false,
      starting: true,
      busy: false
    });
    renderPanel();

    const toggleButton = screen.getByRole('button', { name: '暂停白噪音' });
    expect(toggleButton).toBeEnabled();
    expect(toggleButton).toHaveTextContent('暂停');
    expect(toggleButton.querySelector('svg[data-icon="pause"]')).not.toBeNull();
    fireEvent.click(toggleButton);
    expect(controller.pause).toHaveBeenCalledTimes(1);
    expect(controller.toggle).not.toHaveBeenCalled();
    expect(controller.play).not.toHaveBeenCalled();

    const list = screen.getByRole('list', { name: '白噪音列表' });
    const items = within(list).getAllByRole('listitem');
    expect(screen.queryByText('播放中')).not.toBeInTheDocument();
    expect(within(items[0] as HTMLElement).getByText('加载中…')).toBeInTheDocument();
    expect(within(items[1] as HTMLElement).queryByText('加载中…')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '选择白噪音 雨声.mp3' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '选择白噪音 海浪.wav' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '删除白噪音 雨声.mp3' })).toBeEnabled();
    expect(screen.getByLabelText('导入白噪音音频')).toBeEnabled();
  });

  it('无选中音频时禁用播放；有选中时按播放态切换文案与图标并调用 toggle', () => {
    let controller = setController({ tracks: [TRACK_A], selectedId: null, selectedTrack: null });
    const view = renderPanel();

    const disabledPlay = screen.getByRole('button', { name: '播放白噪音' });
    expect(disabledPlay).toBeDisabled();
    expect(disabledPlay).toHaveTextContent('播放');
    expect(disabledPlay.querySelector('svg[data-icon="play"]')).not.toBeNull();

    controller = setController({
      tracks: [TRACK_A],
      selectedId: TRACK_A.id,
      selectedTrack: TRACK_A
    });
    mockState.current = controller;
    view.rerender(<WhiteNoisePanel />);
    const readyPlay = screen.getByRole('button', { name: '播放白噪音' });
    expect(readyPlay).toBeEnabled();
    fireEvent.click(readyPlay);
    expect(controller.toggle).toHaveBeenCalledTimes(1);

    controller = setController({
      tracks: [TRACK_A],
      selectedId: TRACK_A.id,
      selectedTrack: TRACK_A,
      isPlaying: true
    });
    mockState.current = controller;
    view.rerender(<WhiteNoisePanel />);
    const pauseButton = screen.getByRole('button', { name: '暂停白噪音' });
    expect(pauseButton).toBeEnabled();
    expect(pauseButton).toHaveTextContent('暂停');
    expect(pauseButton.querySelector('svg[data-icon="pause"]')).not.toBeNull();
    fireEvent.click(pauseButton);
    expect(controller.toggle).toHaveBeenCalledTimes(1);
  });

  it.each([
    [0, '已静音'],
    [60, '60%'],
    [100, '100%']
  ])('音量 %s 时滑块 aria-valuetext 与显示文案均为「%s」', (volume, label) => {
    setController({ volume });
    renderPanel();

    const slider = screen.getByLabelText('白噪音音量') as HTMLInputElement;
    expect(slider).toHaveAttribute('type', 'range');
    expect(slider).toHaveAttribute('min', '0');
    expect(slider).toHaveAttribute('max', '100');
    expect(slider).toHaveAttribute('step', '1');
    expect(slider.value).toBe(String(volume));
    expect(slider).toHaveAttribute('aria-valuetext', label);
    expect(document.querySelector('.timer-noise-volume-value')).toHaveTextContent(label);
  });

  it('调整音量滑块以数值调用 setVolume', () => {
    const controller = setController({ volume: 60 });
    renderPanel();

    const slider = screen.getByLabelText('白噪音音量');
    fireEvent.change(slider, { target: { value: '35' } });
    expect(controller.setVolume).toHaveBeenCalledWith(35);
    fireEvent.change(slider, { target: { value: '0' } });
    expect(controller.setVolume).toHaveBeenLastCalledWith(0);
  });
});
