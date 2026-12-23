// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

const MARKDOWN_MATH_FIXTURE = [
  '## 牛顿第二定律',
  '',
  '物体加速度与合外力成正比，公式为 $F = ma$。',
  '',
  '$$',
  'a = \\frac{F}{m}',
  '$$',
  '',
  '- 合外力与加速度方向相同',
  '- 质量是惯性大小的量度',
  '',
  '1. 确定研究对象',
  '2. 列出受力方程',
  '',
  '| 物理量 | 符号 | 单位 |',
  '| --- | --- | --- |',
  '| 力 | F | N |',
  '',
  '```ts',
  'const force = (m: number, a: number) => m * a;',
  '```',
  '',
  '> 公式适用于惯性参考系。',
  '',
  '<script>window.__xss = true</script>',
  '',
  '<img src="x" onerror="window.__xss = true">'
].join('\n');

const DANGEROUS_SELECTOR =
  'script, img, iframe, svg, object, embed, a, link, style, [onerror], [onload], [onclick], [src], [href]';

/** KaTeX 会在自身排版节点上写入纯数值的间距/高度内联样式；其他元素不允许携带内联样式。 */
function expectOnlyKatexInlineStyles(root: HTMLElement): void {
  const styled = Array.from(root.querySelectorAll<HTMLElement>('[style]'));
  for (const element of styled) {
    expect(element.closest('.katex')).not.toBeNull();
    const style = element.getAttribute('style') ?? '';
    expect(style).not.toMatch(/url\s*\(|expression\s*\(|javascript:|@import/i);
  }
}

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

function getAssistantMessages(): HTMLElement[] {
  return within(getMain()).queryAllByRole('article', { name: '助手消息' });
}

async function openDefaultWorkspace(user: User): Promise<void> {
  render(<App />);
  expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
  await user.click(within(getSidebar()).getByRole('button', { name: '默认工作区' }));
  expect(
    await screen.findByRole('heading', { level: 1, name: '默认工作区' })
  ).toBeInTheDocument();
}

async function createThread(user: User): Promise<void> {
  await user.click(within(getSidebar()).getByRole('button', { name: '新建对话' }));
  await waitFor(() => {
    expect(within(getMain()).getByRole('heading', { level: 2, name: '新对话' })).toBeInTheDocument();
  });
  await within(getMain()).findByRole('log', { name: '对话消息' });
}

async function sendMessage(user: User, content: string): Promise<void> {
  const main = getMain();
  const input = within(main).getByRole('textbox', { name: '输入消息' });
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: content } });
  const sendButton = within(main).getByRole('button', { name: '发送' });
  expect(sendButton).toBeEnabled();
  await user.click(sendButton);
}

describe('对话消息 Markdown 与数学公式渲染', () => {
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

  it('将 Markdown 标题、列表、表格、代码块、引用与行内/块级公式渲染为安全结构，原始 HTML 不执行', async () => {
    await startHarness({
      runtime: createMockAgentRuntime({
        chunkDelayMs: 0,
        chunks: () => [MARKDOWN_MATH_FIXTURE]
      })
    });
    const user = userEvent.setup();
    await openDefaultWorkspace(user);
    await createThread(user);

    await sendMessage(user, '请按 Markdown 和公式讲解牛顿第二定律');
    await waitFor(() => expect(getAssistantMessages()).toHaveLength(1));
    const assistant = getAssistantMessages()[0]!;
    await waitFor(() => expect(within(assistant).queryByRole('status')).not.toBeInTheDocument());
    expect(assistant).toHaveTextContent('牛顿第二定律');

    expect(
      within(assistant).getByRole('heading', { level: 2, name: '牛顿第二定律' })
    ).toBeInTheDocument();
    expect(within(assistant).getAllByRole('list')).toHaveLength(2);
    expect(within(assistant).getAllByRole('listitem')).toHaveLength(4);
    expect(within(assistant).getByRole('table')).toBeInTheDocument();
    expect(within(assistant).getAllByRole('columnheader')).toHaveLength(3);
    expect(within(assistant).getAllByRole('cell')).toHaveLength(3);
    expect(within(assistant).getByRole('cell', { name: '力' })).toBeInTheDocument();
    expect(assistant.querySelector('pre.library-md-code code')).toHaveTextContent(
      'const force = (m: number, a: number) => m * a;'
    );
    expect(assistant.querySelector('blockquote.library-md-blockquote')).toHaveTextContent(
      '公式适用于惯性参考系。'
    );

    const mathNodes = within(assistant).getAllByRole('math');
    expect(mathNodes).toHaveLength(2);
    const inlineMath = mathNodes[0]!;
    const blockMath = mathNodes[1]!;
    expect(inlineMath).toHaveAttribute('aria-label', '行内公式：F = ma');
    expect(inlineMath.querySelector('.katex .katex-html')).not.toBeNull();
    expect(inlineMath.querySelector('.katex-display')).toBeNull();
    expect(inlineMath.textContent?.replace(/\s+/g, '')).toBe('F=ma');
    expect(blockMath).toHaveAttribute('aria-label', '块级公式：a = \\frac{F}{m}');
    expect(blockMath.querySelector('.katex-display .katex .katex-html')).not.toBeNull();
    expect(blockMath.querySelector('.katex .mfrac')).not.toBeNull();
    expect(blockMath.textContent).not.toContain('\\frac');
    expect(assistant).not.toHaveTextContent('$');
    expectOnlyKatexInlineStyles(assistant);

    expect(assistant.querySelectorAll(DANGEROUS_SELECTOR)).toHaveLength(0);
    expect(assistant).toHaveTextContent('<script>window.__xss = true</script>');
    expect(assistant).toHaveTextContent('<img src="x" onerror="window.__xss = true">');
    expect((window as unknown as { __xss?: boolean }).__xss).toBeUndefined();
  });

  it('流式输出过程中逐步渲染 Markdown 与公式，停止后保留已生成片段并可重试', async () => {
    const gated = createGatedRuntime((attempt) =>
      attempt === 1
        ? [
            '## 推导过程\n\n',
            '行内公式 $a^2 + b^2 = c^2$。\n\n',
            '$$\na = \\frac{F}{m}\n$$',
            '\n\n停止后不应出现的结尾'
          ]
        : ['## 重新推导\n\n', '结论 $F = ma$。']
    );
    await startHarness({ runtime: gated.runtime });
    const user = userEvent.setup();
    await openDefaultWorkspace(user);
    await createThread(user);
    await sendMessage(user, '请推导能量公式');

    await waitFor(() => expect(getAssistantMessages()).toHaveLength(1));
    const firstAssistant = getAssistantMessages()[0]!;
    await waitFor(() => {
      expect(
        within(firstAssistant).getByRole('heading', { level: 2, name: '推导过程' })
      ).toBeInTheDocument();
    });
    expect(within(firstAssistant).getByRole('status')).toHaveTextContent('正在生成…');
    expect(within(getMain()).getByRole('button', { name: '停止生成' })).toBeInTheDocument();

    await act(async () => {
      gated.releaseNextChunk();
      await Promise.resolve();
    });
    await waitFor(() => {
      const inlineMath = within(firstAssistant).getByRole('math');
      expect(inlineMath.querySelector('.katex .katex-html')).not.toBeNull();
      expect(inlineMath.textContent?.replace(/\s+/g, '')).toBe('a2+b2=c2');
    });
    expect(within(firstAssistant).getAllByRole('math')).toHaveLength(1);
    expect(firstAssistant).not.toHaveTextContent('$');
    expectOnlyKatexInlineStyles(firstAssistant);

    await act(async () => {
      gated.releaseNextChunk();
      await Promise.resolve();
    });
    await waitFor(() => {
      const blockMath = firstAssistant.querySelector('.library-md-math-block');
      expect(blockMath).not.toBeNull();
      expect(blockMath?.querySelector('.katex-display .katex .katex-html')).not.toBeNull();
      expect(blockMath?.querySelector('.mfrac')).not.toBeNull();
    });
    expect(within(firstAssistant).getAllByRole('math')).toHaveLength(2);
    expect(within(firstAssistant).getByRole('status')).toHaveTextContent('正在生成…');
    expect(firstAssistant).not.toHaveTextContent('$');
    expect(firstAssistant).not.toHaveTextContent('\\frac');
    expectOnlyKatexInlineStyles(firstAssistant);

    await user.click(within(getMain()).getByRole('button', { name: '停止生成' }));
    await waitFor(() => {
      expect(within(firstAssistant).getByText('已停止生成')).toBeInTheDocument();
    });
    expect(within(firstAssistant).queryByRole('status')).not.toBeInTheDocument();
    expect(
      within(firstAssistant).getByRole('heading', { level: 2, name: '推导过程' })
    ).toBeInTheDocument();
    const stoppedMathNodes = within(firstAssistant).getAllByRole('math');
    expect(stoppedMathNodes).toHaveLength(2);
    const stoppedInlineMath = stoppedMathNodes[0]!;
    expect(stoppedInlineMath.querySelector('.katex .katex-html')).not.toBeNull();
    expect(stoppedInlineMath.textContent?.replace(/\s+/g, '')).toBe('a2+b2=c2');
    const stoppedBlockMath = firstAssistant.querySelector('.library-md-math-block');
    expect(stoppedBlockMath?.querySelector('.katex-display .katex .katex-html')).not.toBeNull();
    expect(stoppedBlockMath?.querySelector('.mfrac')).not.toBeNull();
    expect(stoppedBlockMath).not.toHaveTextContent('\\frac');
    expect(firstAssistant).not.toHaveTextContent('停止后不应出现的结尾');
    expect(within(getMain()).queryByRole('button', { name: '停止生成' })).not.toBeInTheDocument();

    gated.releaseAllChunks();
    await user.click(within(firstAssistant).getByRole('button', { name: '重试' }));

    await waitFor(() => expect(getAssistantMessages()).toHaveLength(2));
    const secondAssistant = getAssistantMessages()[1]!;
    await waitFor(() => {
      expect(
        within(secondAssistant).getByRole('heading', { level: 2, name: '重新推导' })
      ).toBeInTheDocument();
      const retryMath = within(secondAssistant).getByRole('math');
      expect(retryMath.querySelector('.katex .katex-html')).not.toBeNull();
      expect(retryMath.textContent?.replace(/\s+/g, '')).toBe('F=ma');
      expect(within(secondAssistant).queryByRole('status')).not.toBeInTheDocument();
    });
    expect(secondAssistant).not.toHaveTextContent('$');
    expectOnlyKatexInlineStyles(secondAssistant);
    expect(within(firstAssistant).getByText('已停止生成')).toBeInTheDocument();
    expect(within(firstAssistant).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(within(secondAssistant).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
  });
});
