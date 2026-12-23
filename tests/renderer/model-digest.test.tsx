// @vitest-environment jsdom
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { createLocalDigestProcessors } from '../../src/main/backend/digest/local-processors';
import { createMockDigestModelClient } from '../../src/main/backend/digest/model-client';
import type { LibraryScopeRequest } from '../../src/shared/contract';
import {
  createWorkbenchHarness,
  type WorkbenchHarness,
  type WorkbenchHarnessOptions
} from '../helpers/workbench-harness';

const FIXTURE_DIR = path.resolve(__dirname, '../fixtures/digest');
const PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeFile(name: string, type: string, content: Uint8Array): File {
  return new File([content as unknown as BlobPart], name, { type });
}

function pngBytes(): Uint8Array {
  return new Uint8Array(Buffer.from(PIXEL_PNG_BASE64, 'base64'));
}

async function scanPdfBytes(): Promise<Uint8Array> {
  return new Uint8Array(await fs.readFile(path.join(FIXTURE_DIR, 'scan-no-text.pdf')));
}

async function examScope(harness: WorkbenchHarness): Promise<LibraryScopeRequest> {
  const snapshot = await harness.api.getSnapshot();
  const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
  return { mode: 'exam', workspaceId: workspace.id };
}

async function seedModel(
  harness: WorkbenchHarness,
  capabilities: Array<'vision' | 'audio'> = ['vision', 'audio']
): Promise<string> {
  const snapshot = await harness.api.createModelConfig({
    name: '测试视觉音频模型',
    providerTemplateId: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: 'test-key-renderer',
    capabilities
  });
  return snapshot.modelConfigs[0]!.id;
}

let current: { harness: WorkbenchHarness } | null = null;

async function openApp(options: WorkbenchHarnessOptions = {}): Promise<{
  harness: WorkbenchHarness;
  user: ReturnType<typeof userEvent.setup>;
}> {
  const harness = await createWorkbenchHarness(undefined, options);
  current = { harness };
  window.workbench = harness.api;
  window.location.hash = '';
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole('heading', { level: 1, name: '主页' });
  return { harness, user };
}

async function openLibrary(
  options: WorkbenchHarnessOptions = {}
): Promise<{ harness: WorkbenchHarness; user: ReturnType<typeof userEvent.setup> }> {
  const handle = await openApp(options);
  const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
  await handle.user.click(within(sidebar).getByRole('link', { name: '资料库' }));
  await screen.findByRole('heading', { level: 1, name: '资料库' });
  return handle;
}

afterEach(async () => {
  cleanup();
  Reflect.deleteProperty(navigator, 'clipboard');
  window.location.hash = '';
  Reflect.deleteProperty(window, 'workbench');
  if (current) {
    await current.harness.dispose();
    current = null;
  }
});

describe('ticket 14 模型驱动消化界面集成', () => {
  it('模型配置表单可勾选并展示视觉理解与音频转写能力', async () => {
    const { harness, user } = await openApp();
    await user.click(screen.getByRole('link', { name: '个人' }));
    await screen.findByRole('heading', { level: 1, name: '个人' });
    const modelSection = screen.getByRole('region', { name: '模型设置' });

    await user.click(within(modelSection).getByRole('button', { name: '添加模型配置' }));
    const visionCheckbox = screen.getByRole('checkbox', { name: /视觉理解/ });
    expect(visionCheckbox).not.toBeChecked();
    await user.type(screen.getByLabelText('配置名称'), '视觉音频模型');
    await user.type(screen.getByLabelText('API Key'), 'test-key-capability');
    await user.click(screen.getByRole('checkbox', { name: /视觉理解/ }));
    await user.click(screen.getByRole('checkbox', { name: /音频转写/ }));
    await user.click(screen.getByRole('button', { name: '保存配置' }));

    expect(await within(modelSection).findByRole('article', { name: '视觉音频模型' })).toHaveTextContent(
      '视觉理解、音频转写'
    );
    const snapshot = await harness.api.getSnapshot();
    expect(snapshot.modelConfigs[0]!.capabilities).toEqual(['vision', 'audio']);

    await user.click(within(modelSection).getByRole('button', { name: '编辑' }));
    expect(screen.getByRole('checkbox', { name: /视觉理解/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /音频转写/ })).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: /音频转写/ }));
    await user.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(async () => {
      const updated = await harness.api.getSnapshot();
      expect(updated.modelConfigs[0]!.capabilities).toEqual(['vision']);
    });
    expect(await screen.findByRole('article', { name: '视觉音频模型' })).toHaveTextContent('视觉理解');
  });

  it('扫描 PDF、图片、音频、视频产物进入详情渲染、复制与索引并保留定位', async () => {
    const { harness, user } = await openLibrary({
      digestProcessors: createLocalDigestProcessors()
    });
    await seedModel(harness);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('扫描讲义.pdf', 'application/pdf', await scanPdfBytes()),
      makeFile('几何图示.png', 'image/png', pngBytes()),
      makeFile('英语听力.mp3', 'audio/mpeg', new Uint8Array([1, 2, 3])),
      makeFile('实验演示.mp4', 'video/mp4', new Uint8Array([4, 5, 6]))
    ]);
    expect(await screen.findByText('已导入 4 份资料')).toBeInTheDocument();

    const pdfButton = await screen.findByRole(
      'button',
      { name: '扫描讲义（PDF，已完成）' },
      { timeout: 5000 }
    );
    expect(
      await screen.findByRole('button', { name: '几何图示（图片，已完成）' })
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: '英语听力（音频，已完成）' })
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: '实验演示（视频，已完成）' })
    ).toBeInTheDocument();

    await user.click(pdfButton);
    const pdfRaw = await screen.findByLabelText('消化产物 Markdown');
    await waitFor(() => expect(pdfRaw).toHaveTextContent('> 第 1 页'));
    expect(pdfRaw).toHaveTextContent('图片位置：第 1 页');
    const pdfRendered = screen.getByLabelText('消化产物渲染视图');
    expect(pdfRendered).toHaveTextContent('第 1 页');
    await user.click(screen.getByRole('button', { name: '复制 Markdown 原文' }));
    expect(await screen.findByText('已复制')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('> 第 1 页'));

    await user.click(screen.getByRole('button', { name: '几何图示（图片，已完成）' }));
    const imageRaw = await screen.findByLabelText('消化产物 Markdown');
    await waitFor(() => expect(imageRaw).toHaveTextContent('> 图片位置：几何图示.png'));
    writeText.mockClear();
    await user.click(screen.getByRole('button', { name: '复制 Markdown 原文' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('> 图片位置：几何图示.png'))
    );

    await user.click(screen.getByRole('button', { name: '英语听力（音频，已完成）' }));
    const audioRaw = await screen.findByLabelText('消化产物 Markdown');
    await waitFor(() => expect(audioRaw).toHaveTextContent('> 时间戳：00:00 - 00:02'));
    expect(audioRaw).toHaveTextContent('> 来源：英语听力.mp3');
    expect(screen.getByLabelText('消化产物渲染视图')).toHaveTextContent('时间戳：00:00 - 00:02');

    await user.click(screen.getByRole('button', { name: '实验演示（视频，已完成）' }));
    const videoRaw = await screen.findByLabelText('消化产物 Markdown');
    await waitFor(() => expect(videoRaw).toHaveTextContent('> 时间戳：00:00 - 00:02'));
    expect(videoRaw).toHaveTextContent('> 来源：实验演示.mp4（视频）');

    const scope = await examScope(harness);
    const library = await harness.api.getLibrary(scope);
    for (const entry of library.entries) {
      expect(entry.digest.status).toBe('done');
    }
    await user.click(screen.getByRole('button', { name: '索引文件' }));
    const dialog = await screen.findByRole('dialog', { name: '索引文件 INDEX.md' });
    const indexContent = within(dialog).getByLabelText('索引文件内容');
    for (const entry of library.entries) {
      expect(indexContent).toHaveTextContent(entry.title);
      expect(indexContent.textContent).toContain(`digested/${entry.id}.md`);
    }
    expect(indexContent.textContent).not.toContain('未生成');
  });

  it('能力不足时显示清晰中文原因并阻止错误调用，启用能力后重试成功并更新索引', async () => {
    const transcribe = vi.fn(createMockDigestModelClient().transcribe);
    const { harness, user } = await openLibrary({
      digestProcessors: createLocalDigestProcessors(),
      digestModelClient: createMockDigestModelClient({ transcribe })
    });
    const configId = await seedModel(harness, ['vision']);

    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('讲座录音.mp3', 'audio/mpeg', new Uint8Array([1, 2, 3]))
    ]);
    expect(await screen.findByText('已导入 1 份资料')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: '讲座录音（音频，失败）' }, { timeout: 4000 })
    ).toBeInTheDocument();
    expect(await screen.findByText(/消化失败：.*音频.*能力/)).toBeInTheDocument();
    expect(screen.getByText(/可点击上方「重新消化」重试/)).toBeInTheDocument();
    expect(transcribe).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '索引文件' }));
    let dialog = await screen.findByRole('dialog', { name: '索引文件 INDEX.md' });
    expect(within(dialog).getByLabelText('索引文件内容')).toHaveTextContent('讲座录音');
    expect(within(dialog).getByLabelText('索引文件内容')).toHaveTextContent('未生成');
    expect(within(dialog).getByLabelText('索引文件内容')).toHaveTextContent('音频');
    await user.click(within(dialog).getByRole('button', { name: '关闭' }));

    await harness.api.updateModelConfig({
      id: configId,
      name: '测试视觉音频模型',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      capabilities: ['vision', 'audio']
    });
    await user.click(screen.getByRole('button', { name: '重新消化' }));
    expect(await screen.findByText('已重新开始消化「讲座录音」')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: '讲座录音（音频，已完成）' }, { timeout: 4000 })
    ).toBeInTheDocument();
    const raw = await screen.findByLabelText('消化产物 Markdown');
    await waitFor(() => expect(raw).toHaveTextContent('> 时间戳：00:00 - 00:02'));
    expect(transcribe).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '索引文件' }));
    dialog = await screen.findByRole('dialog', { name: '索引文件 INDEX.md' });
    const scope = await examScope(harness);
    const library = await harness.api.getLibrary(scope);
    expect(within(dialog).getByLabelText('索引文件内容').textContent).toContain(
      `digested/${library.entries[0]!.id}.md`
    );
    expect(within(dialog).getByLabelText('索引文件内容').textContent).not.toContain('未生成');
  });

  it('模型调用失败时展示可读原因，重试成功后详情与索引恢复', async () => {
    let failOnce = true;
    const baseClient = createMockDigestModelClient();
    const { harness, user } = await openLibrary({
      digestProcessors: createLocalDigestProcessors(),
      digestModelClient: {
        vision: baseClient.vision,
        transcribe: async (request) => {
          if (failOnce) {
            failOnce = false;
            throw new Error('模型服务暂时不可用，请稍后重试');
          }
          return baseClient.transcribe(request);
        }
      }
    });
    await seedModel(harness);
    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('演示视频.mp4', 'video/mp4', new Uint8Array([4, 5, 6]))
    ]);
    expect(await screen.findByText('已导入 1 份资料')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: '演示视频（视频，失败）' }, { timeout: 4000 })
    ).toBeInTheDocument();
    expect(await screen.findByText('消化失败：模型服务暂时不可用，请稍后重试')).toBeInTheDocument();

    const scope = await examScope(harness);
    let index = await harness.api.readLibraryIndex(scope);
    expect(index.markdown).toContain('未生成');
    expect(index.markdown).toContain('模型服务暂时不可用');

    await user.click(screen.getByRole('button', { name: '重新消化' }));
    expect(
      await screen.findByRole('button', { name: '演示视频（视频，已完成）' }, { timeout: 4000 })
    ).toBeInTheDocument();
    const raw = await screen.findByLabelText('消化产物 Markdown');
    await waitFor(() => expect(raw).toHaveTextContent('> 时间戳：00:00 - 00:02'));
    index = await harness.api.readLibraryIndex(scope);
    expect(index.markdown).toContain('消化产物');
    expect(index.markdown).not.toContain('模型服务暂时不可用');
  });
});
