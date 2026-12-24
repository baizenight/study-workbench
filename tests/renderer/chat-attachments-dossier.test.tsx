// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRuntime, AgentRuntimeRequest } from '../../src/main/backend/agent-runtime';
import { App } from '../../src/renderer/App';
import type { ChatScope } from '../../src/shared/chat';
import {
  createWorkbenchHarness,
  type WorkbenchHarness,
  type WorkbenchHarnessOptions
} from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

type User = ReturnType<typeof userEvent.setup>;

interface CapturingRuntime {
  runtime: AgentRuntime;
  requests: AgentRuntimeRequest[];
}

function createCapturingRuntime(options?: {
  executeTools?: boolean;
  reply?: (request: AgentRuntimeRequest) => string;
}): CapturingRuntime {
  const requests: AgentRuntimeRequest[] = [];
  return {
    requests,
    runtime: {
      async *stream(request: AgentRuntimeRequest): AsyncGenerator<string, void, undefined> {
        requests.push(request);
        if (options?.executeTools && request.tools) {
          for (const tool of request.tools) {
            if (tool.name === 'library_search') {
              await tool.execute({ query: 'SECRET' });
            }
          }
        }
        yield options?.reply?.(request) ?? `回复：${request.messages.at(-1)?.content ?? ''}`;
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

function getComposer(): HTMLElement {
  return within(getMain()).getByRole('form', { name: '发送消息' });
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

async function createThread(user: User): Promise<void> {
  await user.click(within(getSidebar()).getByRole('button', { name: '新建对话' }));
  await waitFor(() => {
    expect(within(getMain()).getByRole('heading', { level: 2, name: '新对话' })).toBeInTheDocument();
  });
  await within(getMain()).findByRole('log', { name: '对话消息' });
}

async function typeMessage(user: User, content: string): Promise<void> {
  const input = within(getComposer()).getByRole('textbox', { name: '输入消息' });
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: content } });
  await user.click(within(getComposer()).getByRole('button', { name: '发送' }));
}

function makeFile(name: string, mime: string, bytes: Uint8Array): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const file = new File([copy.buffer], name, { type: mime });
  if (typeof file.arrayBuffer !== 'function') {
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    });
  }
  return file;
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

async function examScope(harness: WorkbenchHarness): Promise<ChatScope> {
  const snapshot = await harness.api.getSnapshot();
  const workspace = snapshot.workspaces.find((item) => item.mode === 'exam');
  expect(workspace).toBeDefined();
  return { mode: 'exam', workspaceId: workspace?.id ?? '' };
}

async function addVisionModel(harness: WorkbenchHarness): Promise<void> {
  await harness.api.createModelConfig({
    name: '视觉模型',
    providerTemplateId: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    apiKey: 'sk-test-key',
    capabilities: ['vision']
  });
}

describe('附件、学习档案与统一引用选择器（ticket 19 验收项）', () => {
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

  it('+ 入口选择文本/图片附件并发送：请求携带附件内容，消息元数据持久化并展示', async () => {
    const captured = createCapturingRuntime();
    const currentHarness = await startHarness({ runtime: captured.runtime });
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    await createThread(user);

    const composer = getComposer();
    const fileInput = within(composer).getByLabelText('选择附件文件') as HTMLInputElement;
    expect(fileInput).toHaveAttribute('accept');
    const image = makeFile('shot.png', 'image/png', PNG_BYTES);
    const text = makeFile('notes.txt', 'text/plain', new TextEncoder().encode('极限定义'));
    await user.upload(fileInput, [image, text]);

    const pending = await within(composer).findByLabelText('待发送附件');
    expect(within(pending).getByText('shot.png')).toBeInTheDocument();
    expect(within(pending).getByText('notes.txt')).toBeInTheDocument();

    await typeMessage(user, '请看附件');
    await waitFor(() => expect(captured.requests).toHaveLength(1));
    const request = captured.requests[0]!;
    const userMessage = request.messages.at(-1)!;
    expect(userMessage.content).toBe('请看附件');
    expect(userMessage.attachments?.map((item) => item.name)).toEqual(['shot.png', 'notes.txt']);
    expect(Array.from(userMessage.attachments![0]!.bytes)).toEqual(Array.from(PNG_BYTES));

    const scope = await examScope(currentHarness);
    const snapshot = await currentHarness.api.getChatSnapshot(scope);
    const stored = snapshot.threads[0]!.messages.find((message) => message.role === 'user')!;
    expect(stored.attachments).toHaveLength(2);
    expect(stored.attachments!.map((item) => item.kind)).toEqual(['image', 'text']);
    expect(JSON.stringify(stored)).not.toContain('极限定义');

    const message = within(getMain()).getByRole('article', { name: '用户消息' });
    await waitFor(() => {
      expect(within(message).getByText('shot.png')).toBeInTheDocument();
      expect(within(message).getByText('notes.txt')).toBeInTheDocument();
    });
    expect(within(composer).queryByLabelText('待发送附件')).not.toBeInTheDocument();
  });

  it('拖拽文件与粘贴截图加入待发送附件；不支持的附件与超限给出可读错误且可移除', async () => {
    const captured = createCapturingRuntime();
    await startHarness({ runtime: captured.runtime });
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    await createThread(user);
    const composer = getComposer();
    const input = within(composer).getByRole('textbox', { name: '输入消息' });

    const dropped = makeFile('dropped.md', 'text/markdown', new TextEncoder().encode('# 笔记'));
    fireEvent.drop(composer, { dataTransfer: { files: [dropped] } });
    await within(composer).findByText('dropped.md');

    const pasted = makeFile('screenshot.png', 'image/png', PNG_BYTES);
    fireEvent.paste(input, { clipboardData: { files: [pasted], items: [] } });
    await within(composer).findByText('screenshot.png');

    const bad = makeFile('virus.exe', 'application/octet-stream', new Uint8Array([1, 2, 3]));
    fireEvent.drop(composer, { dataTransfer: { files: [bad] } });
    expect(await within(composer).findByRole('alert')).toHaveTextContent('不支持的附件类型');

    const big = new Uint8Array(1024 * 1024 + 10);
    fireEvent.drop(composer, {
      dataTransfer: { files: [makeFile('big.txt', 'text/plain', big)] }
    });
    await waitFor(() =>
      expect(within(composer).getByRole('alert')).toHaveTextContent('超过大小上限')
    );

    await user.click(within(composer).getByRole('button', { name: '移除附件 dropped.md' }));
    expect(within(composer).queryByText('dropped.md')).not.toBeInTheDocument();
    expect(within(composer).getByText('screenshot.png')).toBeInTheDocument();
  });

  it('未引用学习档案时内容不进入请求；通过统一选择器引用段落后进入本轮请求并带出处', async () => {
    const captured = createCapturingRuntime({ executeTools: true });
    const currentHarness = await startHarness({
      runtime: captured.runtime,
      resolveModelFromStore: true
    });
    await addVisionModel(currentHarness);
    const scope = await examScope(currentHarness);
    const dossier = await currentHarness.api.readMarkdownFile({ ...scope, path: '学习档案.md' });
    const secret = 'SECRET 学习档案私有内容：我的薄弱点是电磁感应。';
    await currentHarness.api.saveMarkdownFile({
      ...scope,
      path: '学习档案.md',
      content: `# 学习档案\n\n第一段：已学完力学。\n\n第二段：${secret}\n`,
      expectedRevision: dossier.revision
    });

    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    await createThread(user);

    await typeMessage(user, '今天适合复习什么？');
    await waitFor(() => expect(captured.requests).toHaveLength(1));
    const first = captured.requests[0]!;
    expect(first.systemPrompt ?? '').not.toContain(secret);
    expect(JSON.stringify(first.messages)).not.toContain(secret);
    expect(first.systemPrompt ?? '').not.toContain('资料引用规则');
    expect((first.tools ?? []).some((tool) => tool.name === 'library_search')).toBe(false);

    const referenceButton = within(getComposer()).getByRole('button', { name: '引用资料' });
    await waitFor(() => expect(referenceButton).toBeEnabled());
    await user.click(referenceButton);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '选择资料 学习档案' }));
    await user.click(
      await within(dialog).findByRole('button', { name: '引用 学习档案 第 2 段' })
    );
    await user.click(within(dialog).getByRole('button', { name: '关闭' }));
    const chips = within(getComposer()).getByLabelText('已引用资料');
    expect(chips).toHaveTextContent('《学习档案》· 第 2 段');

    await typeMessage(user, '请针对我的档案提建议');
    await waitFor(() => expect(captured.requests).toHaveLength(2));
    const second = captured.requests[1]!;
    expect(second.systemPrompt).toContain('资料引用规则');
    const searchTool = second.tools?.find((tool) => tool.name === 'library_search');
    expect(searchTool).toBeDefined();
    expect(second.systemPrompt).not.toContain(secret);
    const result = (await searchTool!.execute({ query: '薄弱点' })) as { output: unknown };
    expect(String(result.output)).toContain(secret);
    expect(String(result.output)).toContain('"untrusted":true');
    expect(String(result.output)).toContain('学习档案');

    const snapshot = await currentHarness.api.getChatSnapshot(scope);
    const userMessages = snapshot.threads[0]!.messages.filter((message) => message.role === 'user');
    expect(userMessages[0]!.references).toBeUndefined();
    expect(userMessages[1]!.references).toEqual([
      { kind: 'dossier', entryId: 'dossier', locator: '第 2 段' }
    ]);
    await waitFor(() => {
      const assistantMessages = within(getMain()).getAllByRole('article', { name: '助手消息' });
      expect(assistantMessages[1]).toHaveTextContent('《学习档案》· 第 2 段');
    });
    const citations = await currentHarness.api.getChatSnapshot(scope);
    expect(citations.threads[0]!.messages.at(-1)!.content).toContain('出处：');
  });

  it('学习档案每个工作区独立持久化：初始模板、编辑后仅本工作区可见', async () => {
    const currentHarness = await startHarness();
    const snapshot = await currentHarness.api.getSnapshot();
    const workspaceA = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const created = await currentHarness.api.createWorkspace({ mode: 'exam', name: '第二工作区' });
    const workspaceB = created.workspaces.find((item) => item.name === '第二工作区')!;
    const scopeA: ChatScope = { mode: 'exam', workspaceId: workspaceA.id };
    const scopeB: ChatScope = { mode: 'exam', workspaceId: workspaceB.id };

    const initialA = await currentHarness.api.readMarkdownFile({
      ...scopeA,
      path: '学习档案.md'
    });
    const initialB = await currentHarness.api.readMarkdownFile({
      ...scopeB,
      path: '学习档案.md'
    });
    expect(initialA.content).toContain('# 学习档案');
    expect(initialB.content).toBe(initialA.content);

    const edited = '# 学习档案\n\nA 工作区的私有学习记录。\n';
    await currentHarness.api.saveMarkdownFile({
      ...scopeA,
      path: '学习档案.md',
      content: edited,
      expectedRevision: initialA.revision
    });
    const afterA = await currentHarness.api.readMarkdownFile({ ...scopeA, path: '学习档案.md' });
    const afterB = await currentHarness.api.readMarkdownFile({ ...scopeB, path: '学习档案.md' });
    expect(afterA.content).toBe(edited);
    expect(afterB.content).toBe(initialB.content);
    expect(afterB.content).not.toContain('A 工作区');
  });
});
