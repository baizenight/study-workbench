// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentRuntime,
  AgentRuntimeRequest
} from '../../src/main/backend/agent-runtime';
import { App } from '../../src/renderer/App';
import type { ChatScope } from '../../src/shared/chat';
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
    releaseNextChunk: () => {
      const next = waiters.shift();
      if (next) {
        next();
      } else {
        credits += 1;
      }
    },
    releaseAllChunks: () => {
      autoRelease = true;
      credits = 0;
      while (waiters.length > 0) {
        waiters.shift()?.();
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

async function openWorkspaceAndCreateThread(user: User): Promise<HTMLElement> {
  render(<App />);
  expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
  await user.click(within(getSidebar()).getByRole('button', { name: '默认工作区' }));
  expect(
    await screen.findByRole('heading', { level: 1, name: '默认工作区' })
  ).toBeInTheDocument();
  await user.click(within(getSidebar()).getByRole('button', { name: '新建对话' }));
  await waitFor(() => {
    expect(within(getMain()).getByRole('heading', { level: 2, name: '新对话' })).toBeInTheDocument();
  });
  return getMain();
}

async function examScope(harness: WorkbenchHarness): Promise<ChatScope> {
  const snapshot = await harness.api.getSnapshot();
  const workspace = snapshot.workspaces.find((item) => item.mode === 'exam');
  expect(workspace).toBeDefined();
  return { mode: 'exam', workspaceId: workspace?.id ?? '' };
}

describe('assistant-ui 对话原语集成', () => {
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

  it('由 assistant-ui 原语承载线程消息与 Composer，并驱动发送、停止与重试', async () => {
    const gated = createGatedRuntime((attempt) =>
      attempt === 1
        ? ['第1次开头，', '停止后不应出现的内容。']
        : ['第2次回答：', '重试完成。']
    );
    const currentHarness = await startHarness({ runtime: gated.runtime });
    const user = userEvent.setup();
    const main = await openWorkspaceAndCreateThread(user);

    const threadRoot = main.querySelector('[data-aui-thread-root]');
    expect(threadRoot).not.toBeNull();
    expect(threadRoot).toHaveClass('chat-panel');
    const log = within(main).getByRole('log', { name: '对话消息' });
    expect(threadRoot).toContainElement(log);

    const composer = within(main).getByRole('form', { name: '发送消息' });
    expect(composer).toHaveAttribute('data-aui-composer-type', 'thread');
    expect(threadRoot).toContainElement(composer);
    const input = within(composer).getByRole('textbox', { name: '输入消息' });
    await waitFor(() => expect(input).toBeEnabled());

    await user.type(input, '请解释 assistant-ui 原语{Enter}');

    await waitFor(() => {
      const userMessages = within(log).getAllByRole('article', { name: '用户消息' });
      expect(userMessages).toHaveLength(1);
      expect(userMessages[0]).toHaveTextContent('请解释 assistant-ui 原语');
    });
    await waitFor(() =>
      expect(within(log).getAllByRole('article', { name: '助手消息' })).toHaveLength(1)
    );
    const firstAssistant = within(log).getByRole('article', { name: '助手消息' });
    await waitFor(() => expect(firstAssistant).toHaveTextContent('第1次开头，'));
    expect(firstAssistant).toHaveAttribute('data-message-id');
    expect(firstAssistant.querySelector('.chat-message-content.chat-markdown')).not.toBeNull();
    expect(within(firstAssistant).getByRole('status')).toHaveTextContent('正在生成…');
    expect(input).toBeDisabled();

    const scope = await examScope(currentHarness);
    const snapshotWhileStreaming = await currentHarness.api.getChatSnapshot(scope);
    expect(
      within(log)
        .getAllByRole('article')
        .map((article) => article.getAttribute('data-message-id'))
    ).toEqual(snapshotWhileStreaming.threads[0]?.messages.map((message) => message.id));

    await user.click(within(main).getByRole('button', { name: '停止生成' }));
    await waitFor(() => {
      expect(within(firstAssistant).getByText('已停止生成')).toBeInTheDocument();
    });
    expect(firstAssistant).toHaveTextContent('第1次开头，');
    expect(firstAssistant).not.toHaveTextContent('停止后不应出现的内容。');
    expect(within(main).queryByRole('button', { name: '停止生成' })).not.toBeInTheDocument();
    expect(input).toBeEnabled();

    gated.releaseAllChunks();
    await user.click(within(firstAssistant).getByRole('button', { name: '重试' }));

    await waitFor(() =>
      expect(within(log).getAllByRole('article', { name: '助手消息' })).toHaveLength(2)
    );
    const assistants = within(log).getAllByRole('article', { name: '助手消息' });
    const secondAssistant = assistants[1]!;
    await waitFor(() => {
      expect(secondAssistant).toHaveTextContent('第2次回答：重试完成。');
      expect(within(secondAssistant).queryByRole('status')).not.toBeInTheDocument();
    });
    expect(assistants[0]).toBe(firstAssistant);
    expect(secondAssistant).toHaveAttribute('data-message-id');
    expect(secondAssistant.getAttribute('data-message-id')).not.toBe(
      firstAssistant.getAttribute('data-message-id')
    );
    expect(within(firstAssistant).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(within(secondAssistant).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
  });

  it('Composer 保留 Enter 发送、Shift+Enter 换行与输入法组合态保护', async () => {
    const requests: AgentRuntimeRequest[] = [];
    const runtime: AgentRuntime = {
      async *stream(request: AgentRuntimeRequest): AsyncGenerator<string, void, undefined> {
        requests.push(request);
        yield '已收到。';
      }
    };
    await startHarness({ runtime });
    const user = userEvent.setup();
    const main = await openWorkspaceAndCreateThread(user);
    const input = within(main).getByRole('textbox', { name: '输入消息' });
    await waitFor(() => expect(input).toBeEnabled());

    await user.type(input, '第一行{Shift>}{Enter}{/Shift}第二行');
    expect(input).toHaveValue('第一行\n第二行');
    expect(requests).toHaveLength(0);

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    await act(async () => {
      await Promise.resolve();
    });
    expect(requests).toHaveLength(0);

    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]?.messages.at(-1)).toEqual({
      role: 'user',
      content: '第一行\n第二行'
    });
    expect(input).toHaveValue('');
  });

  it('发送失败时展示可读错误并保留草稿，不产生空消息', async () => {
    const currentHarness = await startHarness();
    const sendChatMessage = vi
      .fn(currentHarness.api.sendChatMessage)
      .mockRejectedValueOnce(new Error('发送通道失败'));
    window.workbench = { ...currentHarness.api, sendChatMessage };
    const user = userEvent.setup();
    const main = await openWorkspaceAndCreateThread(user);
    const input = within(main).getByRole('textbox', { name: '输入消息' });
    await waitFor(() => expect(input).toBeEnabled());

    await user.type(input, '保留这段草稿');
    await user.click(within(main).getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(within(main).getByRole('alert')).toHaveTextContent('发送通道失败');
    });
    expect(sendChatMessage).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(input).toHaveValue('保留这段草稿'));
    expect(input).toBeEnabled();
    expect(within(main).queryByRole('article')).not.toBeInTheDocument();
  });
});
