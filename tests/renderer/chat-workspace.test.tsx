// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentRuntime,
  AgentRuntimeRequest
} from '../../src/main/backend/agent-runtime';
import { createMockAgentRuntime } from '../../src/main/backend/mock-agent-runtime';
import { App } from '../../src/renderer/App';
import {
  createWorkbenchHarness,
  type WorkbenchHarness,
  type WorkbenchHarnessOptions
} from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

type User = ReturnType<typeof userEvent.setup>;

function createAbortError(): Error {
  const error = new Error('已取消生成');
  error.name = 'AbortError';
  return error;
}

interface GatedRuntimeController {
  runtime: AgentRuntime;
  releaseNextChunk(): void;
  releaseAllChunks(): void;
}

/**
 * 可控的确定性 AgentRuntime：第一块立即产出，后续分块必须由测试逐块或一次性放行。
 * 中止信号触发时抛出 AbortError，模拟真实运行时的取消语义。
 */
function createGatedRuntime(chunksForAttempt: (attempt: number) => string[]): GatedRuntimeController {
  const waiters: Array<() => void> = [];
  let credits = 0;
  let autoRelease = false;

  const waitForRelease = (signal: AbortSignal): Promise<void> => {
    if (signal.aborted) return Promise.reject(createAbortError());
    if (autoRelease) return Promise.resolve();
    if (credits > 0) {
      credits -= 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        reject(createAbortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      waiters.push(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      });
    });
  };

  const releaseOne = (): void => {
    const next = waiters.shift();
    if (next) {
      next();
    } else {
      credits += 1;
    }
  };

  return {
    runtime: {
      async *stream(request: AgentRuntimeRequest): AsyncGenerator<string, void, undefined> {
        const chunks = chunksForAttempt(request.attempt);
        for (let index = 0; index < chunks.length; index += 1) {
          if (index > 0) {
            await waitForRelease(request.signal);
          }
          if (request.signal.aborted) {
            throw createAbortError();
          }
          const chunk = chunks[index];
          if (chunk !== undefined) {
            yield chunk;
          }
        }
      }
    },
    releaseNextChunk: releaseOne,
    releaseAllChunks: () => {
      autoRelease = true;
      credits = 0;
      while (waiters.length > 0) {
        const next = waiters.shift();
        next?.();
      }
    }
  };
}

function getMain(): HTMLElement {
  return screen.getByRole('main');
}

function getSidebar(): HTMLElement {
  return screen.getByRole('complementary', { name: '侧边栏' });
}

function getChatLog(): HTMLElement {
  return within(getMain()).getByRole('log', { name: '对话消息' });
}

function getAssistantMessages(): HTMLElement[] {
  return within(getChatLog()).queryAllByRole('article', { name: '助手消息' });
}

async function renderHome(): Promise<ReturnType<typeof render>> {
  const view = render(<App />);
  expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
  return view;
}

async function openDefaultWorkspace(user: User): Promise<void> {
  await user.click(within(getSidebar()).getByRole('button', { name: '默认工作区' }));
  expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
}

async function createThreadFromSidebar(user: User): Promise<void> {
  expect(
    await within(getMain()).findByRole('heading', { level: 2, name: '开始新的备考对话' })
  ).toBeInTheDocument();
  await user.click(within(getSidebar()).getByRole('button', { name: '新建对话' }));
  await waitFor(() => {
    expect(within(getMain()).getByRole('heading', { level: 2, name: '新对话' })).toBeInTheDocument();
  });
  await within(getMain()).findByRole('log', { name: '对话消息' });
}

async function sendChatMessage(user: User, content: string): Promise<void> {
  const main = getMain();
  const input = within(main).getByRole('textbox', { name: '输入消息' });
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: content } });
  const sendButton = within(main).getByRole('button', { name: '发送' });
  expect(sendButton).toBeEnabled();
  await user.click(sendButton);
}

describe('备考对话工作区界面', () => {
  let harness: WorkbenchHarness | undefined;

  beforeEach(() => {
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
    document.documentElement.dataset.theme = 'dark';
  });

  afterEach(async () => {
    cleanup();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    delete document.documentElement.dataset.windowMaximized;
    if (harness !== undefined) {
      await harness.dispose();
      harness = undefined;
    }
  });

  async function startHarness(options?: WorkbenchHarnessOptions): Promise<WorkbenchHarness> {
    const created = await createWorkbenchHarness(undefined, options);
    harness = created;
    window.workbench = created.api;
    return created;
  }

  it('无对话线程时展示空态与底部输入框，页内不重复新建对话按钮，无需 API Key', async () => {
    const currentHarness = await startHarness();
    const user = userEvent.setup();
    await renderHome();

    const workspaceSnapshot = await currentHarness.api.getSnapshot();
    expect(workspaceSnapshot.modelConfigs.some((config) => config.hasApiKey)).toBe(false);
    expect(currentHarness.credentialStore.entries()).toEqual([]);

    await openDefaultWorkspace(user);
    const main = getMain();

    expect(
      await within(main).findByRole('heading', { level: 2, name: '开始新的备考对话' })
    ).toBeInTheDocument();
    expect(
      within(main).getByText('点击左侧「新建对话」创建对话线程，或选择已有线程继续。')
    ).toBeInTheDocument();

    const input = within(main).getByRole('textbox', { name: '输入消息' });
    expect(input).toHaveAttribute('placeholder', '输入你的学习问题…');
    expect(input).toBeEnabled();
    expect(within(main).getByRole('button', { name: '发送' })).toBeDisabled();
    expect(within(main).queryByRole('button', { name: '新建对话' })).not.toBeInTheDocument();
    expect(within(main).queryByRole('log', { name: '对话消息' })).not.toBeInTheDocument();
    expect(within(getSidebar()).getAllByRole('button', { name: '新建对话' })).toHaveLength(1);
  });

  it('对话载入中显示状态提示，载入失败展示可读错误并可重新载入', async () => {
    const currentHarness = await startHarness();
    const user = userEvent.setup();
    let rejectFirst: (reason?: unknown) => void = () => undefined;
    const firstLoad = new Promise<never>((_, reject) => {
      rejectFirst = reject;
    });
    const getChatSnapshot = vi.fn(currentHarness.api.getChatSnapshot);
    getChatSnapshot.mockImplementationOnce(() => firstLoad);
    window.workbench = { ...currentHarness.api, getChatSnapshot };
    window.location.hash = '#/workspace';
    render(<App />);

    expect(
      await screen.findByRole('heading', { level: 1, name: '默认工作区' })
    ).toBeInTheDocument();
    const main = getMain();
    await waitFor(() => {
      expect(within(main).getByRole('status')).toHaveTextContent('正在载入对话…');
    });

    await act(async () => {
      rejectFirst(new Error('读取对话线程失败'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(within(main).getByRole('alert')).toHaveTextContent('读取对话线程失败');
    });
    expect(within(main).queryByRole('textbox', { name: '输入消息' })).not.toBeInTheDocument();

    await user.click(within(main).getByRole('button', { name: '重新载入' }));
    expect(
      await within(main).findByRole('heading', { level: 2, name: '开始新的备考对话' })
    ).toBeInTheDocument();
    expect(within(main).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(main).getByRole('textbox', { name: '输入消息' })).toBeInTheDocument();
    expect(getChatSnapshot).toHaveBeenCalledTimes(2);
  });

  it('默认 mock 运行时无需 API Key 即可完成一次对话并持久化消息', async () => {
    const currentHarness = await startHarness();
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    await createThreadFromSidebar(user);

    await sendChatMessage(user, '请解释牛顿第二定律');

    await waitFor(() => expect(getAssistantMessages()).toHaveLength(1));
    const assistant = getAssistantMessages()[0]!;
    await waitFor(() => {
      expect(assistant).toHaveTextContent('第1次');
      expect(assistant).toHaveTextContent('请解释牛顿第二定律');
      expect(within(assistant).queryByRole('status')).not.toBeInTheDocument();
    });
    expect(currentHarness.credentialStore.entries()).toEqual([]);

    const workspaceSnapshot = await currentHarness.api.getSnapshot();
    const workspace = workspaceSnapshot.workspaces.find((item) => item.mode === 'exam');
    expect(workspace).toBeDefined();
    const snapshot = await currentHarness.api.getChatSnapshot({
      mode: 'exam',
      workspaceId: workspace?.id ?? ''
    });
    expect(snapshot.threads[0]?.messages).toHaveLength(2);
    expect(snapshot.threads[0]?.messages[1]?.status).toBe('complete');
  });

  it('发送消息后流式增量展示助手回答，生成完成后恢复输入', async () => {
    const gated = createGatedRuntime((attempt) => [
      `第${attempt}次回答：`,
      '先看导数的定义，',
      '再看它的几何意义。'
    ]);
    const currentHarness = await startHarness({ runtime: gated.runtime });
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    const main = getMain();
    await createThreadFromSidebar(user);
    await sendChatMessage(user, '请解释导数');

    await waitFor(() => {
      const userMessages = within(getChatLog()).getAllByRole('article', { name: '用户消息' });
      expect(userMessages).toHaveLength(1);
      expect(userMessages[0]).toHaveTextContent('请解释导数');
    });

    await waitFor(() => expect(getAssistantMessages()).toHaveLength(1));
    const assistant = getAssistantMessages()[0]!;
    await waitFor(() => expect(assistant).toHaveTextContent('第1次回答：'));
    expect(assistant).not.toHaveTextContent('再看它的几何意义。');
    expect(within(assistant).getByRole('status')).toHaveTextContent('正在生成…');
    expect(within(main).getByRole('button', { name: '停止生成' })).toBeInTheDocument();
    expect(within(main).getByRole('textbox', { name: '输入消息' })).toBeDisabled();
    expect(within(main).getByRole('button', { name: '发送' })).toBeDisabled();

    await act(async () => {
      gated.releaseNextChunk();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(assistant).toHaveTextContent('第1次回答：先看导数的定义，');
    });
    expect(assistant).not.toHaveTextContent('再看它的几何意义。');
    expect(assistant).toHaveTextContent('第1次回答：先看导数的定义，');

    await act(async () => {
      gated.releaseAllChunks();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(assistant).toHaveTextContent('第1次回答：先看导数的定义，再看它的几何意义。');
      expect(within(assistant).queryByRole('status')).not.toBeInTheDocument();
    });
    expect(within(main).queryByRole('button', { name: '停止生成' })).not.toBeInTheDocument();
    const input = within(main).getByRole('textbox', { name: '输入消息' });
    await waitFor(() => expect(input).toBeEnabled());
    expect(input).toHaveValue('');

    const workspaceSnapshot = await currentHarness.api.getSnapshot();
    const workspace = workspaceSnapshot.workspaces.find((item) => item.mode === 'exam');
    const snapshot = await currentHarness.api.getChatSnapshot({
      mode: 'exam',
      workspaceId: workspace?.id ?? ''
    });
    const storedAssistant = snapshot.threads[0]?.messages.find((message) => message.role === 'assistant');
    expect(storedAssistant?.status).toBe('complete');
    expect(storedAssistant?.content).toContain('第1次回答：先看导数的定义，再看它的几何意义。');
  });

  it('生成中停止保留已生成的部分内容，重试会追加一条新的助手回答', async () => {
    const gated = createGatedRuntime((attempt) =>
      attempt === 1
        ? ['已生成的开头，', '停止后不应继续出现的内容。']
        : ['第2次回答：', '重新生成完成。']
    );
    await startHarness({ runtime: gated.runtime });
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    const main = getMain();
    await createThreadFromSidebar(user);
    await sendChatMessage(user, '请讲解极限');

    await waitFor(() => expect(getAssistantMessages()).toHaveLength(1));
    const firstAssistant = getAssistantMessages()[0]!;
    await waitFor(() => expect(firstAssistant).toHaveTextContent('已生成的开头，'));
    expect(within(main).getByRole('button', { name: '停止生成' })).toBeInTheDocument();

    await user.click(within(main).getByRole('button', { name: '停止生成' }));

    await waitFor(() => {
      expect(within(firstAssistant).getByText('已停止生成')).toBeInTheDocument();
    });
    expect(firstAssistant).toHaveTextContent('已生成的开头，');
    expect(firstAssistant).not.toHaveTextContent('停止后不应继续出现的内容。');
    expect(within(firstAssistant).queryByRole('status')).not.toBeInTheDocument();
    expect(within(main).queryByRole('button', { name: '停止生成' })).not.toBeInTheDocument();
    const retryButton = within(firstAssistant).getByRole('button', { name: '重试' });
    expect(within(main).getByRole('textbox', { name: '输入消息' })).toBeEnabled();

    gated.releaseAllChunks();
    await user.click(retryButton);

    await waitFor(() => expect(getAssistantMessages()).toHaveLength(2));
    const assistants = getAssistantMessages();
    const secondAssistant = assistants[1]!;
    await waitFor(() => {
      expect(secondAssistant).toHaveTextContent('第2次回答：重新生成完成。');
      expect(within(secondAssistant).queryByRole('status')).not.toBeInTheDocument();
    });

    expect(assistants[0]).toBe(firstAssistant);
    expect(firstAssistant).toHaveTextContent('已生成的开头，');
    expect(within(firstAssistant).getByText('已停止生成')).toBeInTheDocument();
    expect(within(firstAssistant).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(within(secondAssistant).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(within(getChatLog()).queryAllByRole('button', { name: '重试' })).toHaveLength(0);
  });

  it('停止后再次重试并停止：仅最新一条停止消息显示一个重试按钮', async () => {
    const gated = createGatedRuntime((attempt) =>
      attempt === 1
        ? ['第1次开头，', '停止后不应出现。']
        : ['第2次开头，', '再次停止后不应出现。']
    );
    await startHarness({ runtime: gated.runtime });
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    const main = getMain();
    await createThreadFromSidebar(user);
    await sendChatMessage(user, '请讲解连续性');

    await waitFor(() => expect(getAssistantMessages()).toHaveLength(1));
    const firstAssistant = getAssistantMessages()[0]!;
    await waitFor(() => expect(firstAssistant).toHaveTextContent('第1次开头，'));
    await user.click(within(main).getByRole('button', { name: '停止生成' }));
    await waitFor(() => {
      expect(within(firstAssistant).getByText('已停止生成')).toBeInTheDocument();
    });

    await user.click(within(firstAssistant).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(getAssistantMessages()).toHaveLength(2));
    const secondAssistant = getAssistantMessages()[1]!;
    await waitFor(() => expect(secondAssistant).toHaveTextContent('第2次开头，'));
    expect(within(secondAssistant).getByRole('status')).toHaveTextContent('正在生成…');

    expect(within(firstAssistant).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(within(secondAssistant).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(within(getChatLog()).queryAllByRole('button', { name: '重试' })).toHaveLength(0);

    await user.click(within(main).getByRole('button', { name: '停止生成' }));
    await waitFor(() => {
      expect(within(secondAssistant).getByText('已停止生成')).toBeInTheDocument();
    });

    expect(firstAssistant).toHaveTextContent('第1次开头，');
    expect(within(firstAssistant).getByText('已停止生成')).toBeInTheDocument();
    expect(within(firstAssistant).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(within(secondAssistant).getAllByRole('button', { name: '重试' })).toHaveLength(1);
    expect(within(getChatLog()).getAllByRole('button', { name: '重试' })).toHaveLength(1);
  });

  it('网络、鉴权与模型不存在错误展示可读中文提示，仅最新错误可重试', async () => {
    await startHarness();
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    const main = getMain();
    await createThreadFromSidebar(user);

    const cases = [
      { trigger: '[network] 网络断开时怎么办', expected: '网络连接失败，请检查网络后重试' },
      { trigger: '[auth] 鉴权失败时怎么办', expected: '鉴权失败，请检查 API Key 或登录状态后重试' },
      {
        trigger: '[model-not-found] 模型不存在时怎么办',
        expected: '模型不存在或不可用，请检查模型配置后重试'
      }
    ];

    for (const [index, item] of cases.entries()) {
      await sendChatMessage(user, item.trigger);
      await waitFor(() => expect(getAssistantMessages()).toHaveLength(index + 1));
      const assistant = getAssistantMessages()[index]!;
      await waitFor(() => {
        expect(within(assistant).getByRole('alert')).toHaveTextContent(item.expected);
      });
      expect(within(assistant).getByRole('button', { name: '重试' })).toBeInTheDocument();
      expect(within(assistant).queryByRole('status')).not.toBeInTheDocument();
      expect(within(main).queryByRole('button', { name: '停止生成' })).not.toBeInTheDocument();
      if (index > 0) {
        const previous = getAssistantMessages()[index - 1]!;
        expect(within(previous).getByRole('alert')).toHaveTextContent(cases[index - 1]!.expected);
        expect(within(previous).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
      }
      expect(within(getChatLog()).getAllByRole('button', { name: '重试' })).toHaveLength(1);
      await waitFor(() =>
        expect(within(main).getByRole('textbox', { name: '输入消息' })).toBeEnabled()
      );
    }
  });

  it('错误后的重试产生新的成功回答，旧错误消息保留可读提示但不再提供重试', async () => {
    const runtime = createMockAgentRuntime({
      chunkDelayMs: 0,
      fail: (request) => (request.attempt === 1 ? 'auth' : null)
    });
    await startHarness({ runtime });
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    await createThreadFromSidebar(user);
    await sendChatMessage(user, '请总结定积分');

    await waitFor(() => expect(getAssistantMessages()).toHaveLength(1));
    const failedAssistant = getAssistantMessages()[0]!;
    await waitFor(() => {
      expect(within(failedAssistant).getByRole('alert')).toHaveTextContent(
        '鉴权失败，请检查 API Key 或登录状态后重试'
      );
    });
    const retryButton = within(failedAssistant).getByRole('button', { name: '重试' });

    await user.click(retryButton);

    await waitFor(() => expect(getAssistantMessages()).toHaveLength(2));
    const secondAssistant = getAssistantMessages()[1]!;
    await waitFor(() => {
      expect(secondAssistant).toHaveTextContent('第2次');
      expect(secondAssistant).toHaveTextContent('请总结定积分');
      expect(within(secondAssistant).queryByRole('status')).not.toBeInTheDocument();
    });
    expect(getAssistantMessages()).toHaveLength(2);
    expect(within(failedAssistant).getByRole('alert')).toHaveTextContent(
      '鉴权失败，请检查 API Key 或登录状态后重试'
    );
    expect(within(failedAssistant).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(within(secondAssistant).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(secondAssistant).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(within(getChatLog()).queryAllByRole('button', { name: '重试' })).toHaveLength(0);
  });

  it('连续两条错误消息仅最新一条显示重试按钮，旧错误仍保留可读提示', async () => {
    const runtime = createMockAgentRuntime({
      chunkDelayMs: 0,
      fail: (request) => (request.attempt <= 2 ? 'network' : null)
    });
    await startHarness({ runtime });
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    await createThreadFromSidebar(user);
    await sendChatMessage(user, '请解释中值定理');

    await waitFor(() => expect(getAssistantMessages()).toHaveLength(1));
    const firstAssistant = getAssistantMessages()[0]!;
    await waitFor(() => {
      expect(within(firstAssistant).getByRole('alert')).toHaveTextContent(
        '网络连接失败，请检查网络后重试'
      );
    });
    expect(within(firstAssistant).getByRole('button', { name: '重试' })).toBeInTheDocument();

    await user.click(within(firstAssistant).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(getAssistantMessages()).toHaveLength(2));
    const secondAssistant = getAssistantMessages()[1]!;
    await waitFor(() => {
      expect(within(secondAssistant).getByRole('alert')).toHaveTextContent(
        '网络连接失败，请检查网络后重试'
      );
    });

    expect(within(firstAssistant).getByRole('alert')).toHaveTextContent(
      '网络连接失败，请检查网络后重试'
    );
    expect(within(firstAssistant).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(within(secondAssistant).getAllByRole('button', { name: '重试' })).toHaveLength(1);
    expect(within(getChatLog()).getAllByRole('button', { name: '重试' })).toHaveLength(1);
  });

  it('可在工作区页面内联重命名与删除当前对话线程', async () => {
    const currentHarness = await startHarness();
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    const main = getMain();
    await createThreadFromSidebar(user);

    expect(within(main).getByRole('heading', { level: 2, name: '新对话' })).toBeInTheDocument();
    await user.click(within(main).getByRole('button', { name: '重命名对话线程 新对话' }));
    const renameInput = within(main).getByRole('textbox', { name: '重命名对话线程' });
    expect(renameInput).toHaveValue('新对话');

    await user.clear(renameInput);
    await user.type(renameInput, '   ');
    await user.click(within(main).getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(within(main).getByRole('alert')).toHaveTextContent('对话标题不能为空');
    });
    expect(within(main).getByRole('textbox', { name: '重命名对话线程' })).toBeInTheDocument();

    const retryRenameInput = within(main).getByRole('textbox', { name: '重命名对话线程' });
    await user.clear(retryRenameInput);
    await user.type(retryRenameInput, '高数错题');
    await user.click(within(main).getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(within(main).getByRole('heading', { level: 2, name: '高数错题' })).toBeInTheDocument();
    });
    expect(
      within(main).queryByRole('textbox', { name: '重命名对话线程' })
    ).not.toBeInTheDocument();
    expect(
      within(main).getByRole('button', { name: '重命名对话线程 高数错题' })
    ).toBeInTheDocument();

    const workspaceSnapshot = await currentHarness.api.getSnapshot();
    const workspace = workspaceSnapshot.workspaces.find((item) => item.mode === 'exam');
    expect(workspace).toBeDefined();
    const workspaceId = workspace?.id ?? '';
    const renamedSnapshot = await currentHarness.api.getChatSnapshot({
      mode: 'exam',
      workspaceId
    });
    expect(renamedSnapshot.threads[0]?.title).toBe('高数错题');

    await user.click(within(main).getByRole('button', { name: '删除对话线程 高数错题' }));

    expect(
      await within(main).findByRole('heading', { level: 2, name: '开始新的备考对话' })
    ).toBeInTheDocument();
    expect(
      within(main).queryByRole('heading', { level: 2, name: '高数错题' })
    ).not.toBeInTheDocument();
    const deletedSnapshot = await currentHarness.api.getChatSnapshot({
      mode: 'exam',
      workspaceId
    });
    expect(deletedSnapshot.threads).toHaveLength(0);
    expect(deletedSnapshot.activeThreadId).toBeNull();
  });

  it('探索模式仍展示占位面板，不渲染备考对话输入框', async () => {
    await startHarness();
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    const sidebar = getSidebar();
    const modeSelect = within(sidebar).getByRole('combobox', { name: '切换模式' });

    await user.selectOptions(modeSelect, 'exploration');
    await waitFor(() => expect(modeSelect).toHaveValue('exploration'));
    expect(await within(getMain()).findByText('探索模式暂无工作区')).toBeInTheDocument();
    expect(
      within(getMain()).queryByRole('textbox', { name: '输入消息' })
    ).not.toBeInTheDocument();
    const emptyMain = getMain();
    expect(within(emptyMain).getByRole('heading', { level: 1, name: '工作区' })).toBeInTheDocument();
    expect(within(emptyMain).getByText('探索模式 · 工作区')).toBeInTheDocument();
    const emptyToggle = within(emptyMain).getByRole('button', { name: '收起右侧栏' });
    expect(emptyToggle).toHaveAttribute('aria-expanded', 'true');
    expect(emptyToggle).toHaveAttribute('aria-controls', 'chat-right-panel');
    expect(within(emptyMain).getByRole('complementary', { name: '右侧栏' })).toHaveAttribute(
      'id',
      'chat-right-panel'
    );

    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    await user.type(within(sidebar).getByRole('textbox', { name: '新建工作区名称' }), '探索笔记');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));

    expect(await screen.findByRole('heading', { level: 1, name: '探索笔记' })).toBeInTheDocument();
    const main = getMain();
    expect(within(main).getByText('探索模式 · 即将上线')).toBeInTheDocument();
    expect(within(main).getByText('探索模式 · 工作区')).toBeInTheDocument();
    expect(within(main).getByRole('button', { name: '收起右侧栏' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    const rightPanel = within(main).getByRole('complementary', { name: '右侧栏' });
    expect(rightPanel).toHaveAttribute('id', 'chat-right-panel');
    expect(
      await within(rightPanel).findByRole('heading', { level: 2, name: '工作区文件' })
    ).toBeInTheDocument();
    expect(await within(rightPanel).findByRole('button', { name: '学习档案.md' })).toBeInTheDocument();
    expect(rightPanel).not.toHaveTextContent('右侧栏内容占位');

    await user.click(within(main).getByRole('button', { name: '收起右侧栏' }));
    expect(within(main).getByRole('button', { name: '展开右侧栏' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(within(main).queryByRole('complementary', { name: '右侧栏' })).not.toBeInTheDocument();
    await user.click(within(main).getByRole('button', { name: '展开右侧栏' }));
    expect(within(main).getByRole('complementary', { name: '右侧栏' })).toBeInTheDocument();

    expect(
      within(main).queryByRole('textbox', { name: '输入消息' })
    ).not.toBeInTheDocument();
    expect(
      within(main).queryByRole('form', { name: '发送消息' })
    ).not.toBeInTheDocument();
    expect(within(main).queryByRole('log', { name: '对话消息' })).not.toBeInTheDocument();
    expect(within(main).queryByRole('button', { name: '发送' })).not.toBeInTheDocument();
    expect(
      within(main).queryByRole('button', { name: '预设选择（即将上线）' })
    ).not.toBeInTheDocument();
    expect(within(main).queryByRole('combobox', { name: '模型选择' })).not.toBeInTheDocument();
  });
});
