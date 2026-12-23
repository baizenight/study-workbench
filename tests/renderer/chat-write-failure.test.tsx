// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockAgentRuntime } from '../../src/main/backend/mock-agent-runtime';
import { App } from '../../src/renderer/App';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

describe('备考对话终态写盘失败恢复', () => {
  let harness: WorkbenchHarness | null = null;

  beforeEach(() => {
    window.location.hash = '';
    document.documentElement.dataset.theme = 'dark';
  });

  afterEach(async () => {
    cleanup();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    document.documentElement.dataset.windowMaximized = '';
    await harness?.dispose();
    harness = null;
  });

  it('无需重启即显示可读错误与重试入口，输入解禁且重试得到新回答', async () => {
    let writeCalls = 0;
    let terminalWriteFailed = false;
    harness = await createWorkbenchHarness(undefined, {
      runtime: createMockAgentRuntime({ chunkDelayMs: 1 }),
      chatRepositoryHooks: {
        beforeWrite: () => {
          writeCalls += 1;
          if (writeCalls === 3 && !terminalWriteFailed) {
            terminalWriteFailed = true;
            throw new Error('磁盘写入失败');
          }
        }
      }
    });
    window.workbench = harness.api;
    window.windowControls = createWindowControlsStub().api;
    const user = userEvent.setup();

    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));

    const main = screen.getByRole('main');
    await within(main).findByRole('heading', { level: 2, name: '新对话' });
    const input = within(main).getByRole('textbox', { name: '输入消息' });
    await user.type(input, '终态写盘失败测试');
    await user.click(within(main).getByRole('button', { name: '发送' }));

    const alert = await within(main).findByRole('alert');
    expect(alert).toHaveTextContent('回答保存失败，请重试');
    expect(within(main).getByRole('textbox', { name: '输入消息' })).not.toBeDisabled();
    expect(within(main).getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '停止生成' })).not.toBeInTheDocument();

    await user.click(within(main).getByRole('button', { name: '重试' }));
    await waitFor(() => {
      const assistantMessages = within(main).getAllByRole('article', { name: '助手消息' });
      expect(assistantMessages).toHaveLength(2);
      expect(assistantMessages.at(-1)).toHaveTextContent('（第2次）。');
      expect(within(main).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
      expect(within(main).getByRole('textbox', { name: '输入消息' })).not.toBeDisabled();
    });
    expect(terminalWriteFailed).toBe(true);
    expect(writeCalls).toBeGreaterThanOrEqual(4);
  });
});
