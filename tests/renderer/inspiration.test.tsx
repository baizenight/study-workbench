// @vitest-environment jsdom
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import type { InspirationItem } from '../../src/shared/inspiration';
import { InspirationError } from '../../src/main/backend/inspiration-errors';
import type {
  InspirationModelClient,
  InspirationModelRequest
} from '../../src/main/backend/inspiration-model-client';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

function makeItems(prefix: string): InspirationItem[] {
  return Array.from({ length: 4 }, (_, index) => ({
    term: `${prefix}${index + 1}`,
    explanation: `${prefix} 的第 ${index + 1} 条一句话解释。`
  }));
}

const ITEMS_A = makeItems('甲');
const ITEMS_B = makeItems('乙');
const ITEMS_C = makeItems('丙');

const OLLAMA_CONFIG = {
  name: '本地模型',
  providerTemplateId: 'ollama' as const,
  baseUrl: 'http://localhost:11434/v1',
  model: 'qwen2.5:7b'
};

async function navigate(hash: string): Promise<void> {
  await act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

describe('每日灵感：主页卡片与每日灵感页', () => {
  let harness: WorkbenchHarness;

  beforeEach(() => {
    window.location.hash = '';
    window.windowControls = createWindowControlsStub().api;
  });

  afterEach(async () => {
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    delete document.documentElement.dataset.windowMaximized;
    if (harness) await harness.dispose();
  });

  function setupClient(
    handler: (request: InspirationModelRequest, call: number) => Promise<string> | string
  ) {
    let calls = 0;
    const generate = vi.fn((request: InspirationModelRequest) => {
      calls += 1;
      return Promise.resolve(handler(request, calls));
    });
    const client: InspirationModelClient = { generate };
    return { client, generate, getCalls: () => calls };
  }

  async function openHarness(
    client: InspirationModelClient,
    options: { withModel?: boolean } = {}
  ): Promise<WorkbenchHarness> {
    harness = await createWorkbenchHarness(undefined, {
      inspirationModelClient: client
    });
    window.workbench = harness.api;
    if (options.withModel) {
      await harness.api.createModelConfig(OLLAMA_CONFIG);
    }
    return harness;
  }

  it('主页首次打开生成并缓存，换一批更新缓存，再次进入不重复调用模型', async () => {
    const { client, generate } = setupClient((_request, call) =>
      JSON.stringify(call === 1 ? ITEMS_A : ITEMS_B)
    );
    await openHarness(client, { withModel: true });
    const view = render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });

    await screen.findByText('甲1', { selector: '.inspiration-title' });
    expect(screen.getByText('每日 4 条')).toBeInTheDocument();
    expect(screen.getByText('甲2')).toBeInTheDocument();
    expect(screen.queryByText('甲3')).not.toBeInTheDocument();
    expect(generate).toHaveBeenCalledTimes(1);
    const request = generate.mock.calls[0]?.[0];
    expect(request?.systemPrompt).toContain('JSON');
    expect(request?.userPrompt).toContain('最近使用的备考预设：通用');

    const cachePath = path.join(harness.dataRoot, 'inspiration.json');
    await waitFor(async () => expect(await fileExists(cachePath)).toBe(true));
    const firstCache = JSON.parse(await fs.readFile(cachePath, 'utf8')) as {
      dateKey: string;
      items: InspirationItem[];
      modelName: string;
    };
    expect(firstCache.items).toEqual(ITEMS_A);
    expect(firstCache.modelName).toBe('本地模型');
    expect(
      screen.getByText(/取自默认备考预设：通用 · 已缓存本地/)
    ).toBeInTheDocument();

    const user = userEvent.setup();
    const refreshButton = screen.getByRole('button', { name: /换一批/ });
    expect(refreshButton).toBeEnabled();
    await user.click(refreshButton);
    await screen.findByText('乙1', { selector: '.inspiration-title' });
    expect(generate).toHaveBeenCalledTimes(2);
    const secondCache = JSON.parse(await fs.readFile(cachePath, 'utf8')) as {
      items: InspirationItem[];
    };
    expect(secondCache.items).toEqual(ITEMS_B);

    await navigate('#/inspiration');
    await screen.findByRole('heading', { level: 1, name: '每日灵感' });
    expect(screen.getByText('乙4')).toBeInTheDocument();
    expect(generate).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/已缓存本地/)).toBeInTheDocument();

    await navigate('#/home');
    await screen.findByRole('heading', { level: 1, name: '主页' });
    await screen.findByText('乙1', { selector: '.inspiration-title' });
    expect(generate).toHaveBeenCalledTimes(2);

    view.unmount();
    await harness.restart();
    window.workbench = harness.api;
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });
    await screen.findByText('乙1', { selector: '.inspiration-title' });
    expect(screen.getByText('乙2')).toBeInTheDocument();
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('未配置模型时显示配置引导且不写缓存；配置后重新检查即可生成', async () => {
    const { client, generate } = setupClient(() => JSON.stringify(ITEMS_A));
    harness = await createWorkbenchHarness(undefined, { inspirationModelClient: client });
    window.workbench = harness.api;
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });

    await screen.findByText(/尚未配置默认模型/);
    const guidanceLink = screen.getByRole('link', { name: /去配置模型/ });
    expect(guidanceLink).toHaveAttribute('href', '#/profile');
    expect(screen.getByRole('button', { name: /换一批/ })).toBeDisabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(generate).not.toHaveBeenCalled();
    const cachePath = path.join(harness.dataRoot, 'inspiration.json');
    expect(await fileExists(cachePath)).toBe(false);

    await navigate('#/inspiration');
    await screen.findByRole('heading', { level: 1, name: '每日灵感' });
    expect(screen.getByRole('heading', { name: '尚未配置可用模型' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '去配置模型' })).toHaveAttribute('href', '#/profile');
    expect(screen.getAllByRole('button', { name: /换一批/ })[0]).toBeDisabled();
    expect(generate).not.toHaveBeenCalled();

    await harness.api.createModelConfig(OLLAMA_CONFIG);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '重新检查' }));
    await screen.findByText('甲1', { selector: '.inspiration-title' });
    expect(screen.getByText('甲4')).toBeInTheDocument();
    expect(generate).toHaveBeenCalledTimes(1);
    await waitFor(async () => expect(await fileExists(cachePath)).toBe(true));
  });

  it('不在后台自动生成：打开个人页不触发模型调用，进入主页才生成', async () => {
    const { client, generate } = setupClient(() => JSON.stringify(ITEMS_A));
    await openHarness(client, { withModel: true });
    window.location.hash = '#/profile';
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '个人' });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(generate).not.toHaveBeenCalled();
    expect(await fileExists(path.join(harness.dataRoot, 'inspiration.json'))).toBe(false);

    await navigate('#/home');
    await screen.findByText('甲1', { selector: '.inspiration-title' });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('生成失败显示可读原因并可重试成功', async () => {
    const { client, generate } = setupClient((_request, call) => {
      if (call === 1) throw new InspirationError('timeout', '模型调用超时，请稍后重试');
      return JSON.stringify(ITEMS_A);
    });
    await openHarness(client, { withModel: true });
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('模型调用超时，请稍后重试');
    expect(screen.getByRole('button', { name: /换一批/ })).toBeDisabled();
    const cachePath = path.join(harness.dataRoot, 'inspiration.json');
    expect(await fileExists(cachePath)).toBe(false);

    const user = userEvent.setup();
    await user.click(within(alert).getByRole('button', { name: '重试' }));
    await screen.findByText('甲1', { selector: '.inspiration-title' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(generate).toHaveBeenCalledTimes(2);
    await waitFor(async () => expect(await fileExists(cachePath)).toBe(true));
  });

  it('换一批失败时保留旧条目并显示错误与重试，重试成功后恢复', async () => {
    const { client, generate } = setupClient((_request, call) => {
      if (call === 1) return JSON.stringify(ITEMS_A);
      if (call === 2) throw new InspirationError('server-error', '模型服务暂时不可用，请稍后重试');
      return JSON.stringify(ITEMS_C);
    });
    await openHarness(client, { withModel: true });
    window.location.hash = '#/inspiration';
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '每日灵感' });
    await screen.findByText('甲1', { selector: '.inspiration-title' });

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /换一批/ }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('模型服务暂时不可用，请稍后重试');
    expect(screen.getByText('甲1', { selector: '.inspiration-title' })).toBeInTheDocument();
    expect(screen.getByText('甲4')).toBeInTheDocument();
    expect(screen.queryByText('丙1')).not.toBeInTheDocument();
    expect(generate).toHaveBeenCalledTimes(2);
    const cachedAfterFailure = JSON.parse(
      await fs.readFile(path.join(harness.dataRoot, 'inspiration.json'), 'utf8')
    ) as { items: InspirationItem[] };
    expect(cachedAfterFailure.items).toEqual(ITEMS_A);

    await user.click(within(alert).getByRole('button', { name: '重试' }));
    await screen.findByText('丙1', { selector: '.inspiration-title' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('丙4')).toBeInTheDocument();
    expect(generate).toHaveBeenCalledTimes(3);
    await waitFor(async () => {
      const cached = JSON.parse(
        await fs.readFile(path.join(harness.dataRoot, 'inspiration.json'), 'utf8')
      ) as { items: InspirationItem[] };
      expect(cached.items).toEqual(ITEMS_C);
    });
  });

  it('换一批进行中禁用重复点击，可取消生成并保留旧内容后重试', async () => {
    let secondAborted = false;
    let resolveSecond: ((value: string) => void) | null = null;
    const { client, generate } = setupClient((request, call) => {
      if (call === 1) return JSON.stringify(ITEMS_A);
      if (call === 2) {
        return new Promise<string>((resolve, reject) => {
          resolveSecond = resolve;
          request.signal?.addEventListener('abort', () => {
            secondAborted = true;
            reject(new InspirationError('cancelled', '生成已取消，请重试'));
          });
        });
      }
      return JSON.stringify(ITEMS_C);
    });
    await openHarness(client, { withModel: true });
    window.location.hash = '#/inspiration';
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '每日灵感' });
    await screen.findByText('甲1', { selector: '.inspiration-title' });
    expect(screen.getByText('甲4')).toBeInTheDocument();
    expect(generate).toHaveBeenCalledTimes(1);

    const user = userEvent.setup();
    const refresh = screen.getByRole('button', { name: /换一批/ });
    await user.click(refresh);
    await waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('button', { name: '取消生成' })).toBeVisible();
    expect(refresh).toBeDisabled();
    fireEvent.click(refresh);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(screen.getByText('甲1', { selector: '.inspiration-title' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '取消生成' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('生成已取消，请重试');
    expect(secondAborted).toBe(true);
    expect(screen.getByText('甲1', { selector: '.inspiration-title' })).toBeInTheDocument();
    expect(resolveSecond).not.toBeNull();
    const cached = JSON.parse(
      await fs.readFile(path.join(harness.dataRoot, 'inspiration.json'), 'utf8')
    ) as { items: InspirationItem[] };
    expect(cached.items).toEqual(ITEMS_A);

    await user.click(within(alert).getByRole('button', { name: '重试' }));
    await screen.findByText('丙1', { selector: '.inspiration-title' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(generate).toHaveBeenCalledTimes(3);
  });
});
