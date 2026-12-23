import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { modelApiKeyAccount } from '../../src/main/backend/credentials';
import {
  createMockDigestModelClient,
  createProviderDigestModelClient
} from '../../src/main/backend/digest/model-client';
import { createLocalDigestProcessors } from '../../src/main/backend/digest/local-processors';
import { createModelDigestProcessors } from '../../src/main/backend/digest/model-processors';
import { buildDigestMetadata } from '../../src/main/backend/digest/metadata';
import type { LibraryScopeRequest } from '../../src/shared/contract';
import {
  createWorkbenchHarness,
  type WorkbenchHarness,
  type WorkbenchHarnessOptions
} from '../helpers/workbench-harness';

const FIXTURE_DIR = path.resolve(__dirname, '../fixtures/digest');
const PIXEL_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

const harnesses: WorkbenchHarness[] = [];

async function newHarness(options: WorkbenchHarnessOptions = {}): Promise<WorkbenchHarness> {
  const harness = await createWorkbenchHarness(undefined, options);
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()!.dispose().catch(() => undefined);
  }
});

async function readFixture(name: string): Promise<Uint8Array> {
  return new Uint8Array(await fs.readFile(path.join(FIXTURE_DIR, name)));
}

async function examScope(harness: WorkbenchHarness): Promise<LibraryScopeRequest> {
  const snapshot = await harness.api.getSnapshot();
  const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
  return { mode: 'exam', workspaceId: workspace.id };
}

async function waitForSettled(
  harness: WorkbenchHarness,
  scope: LibraryScopeRequest,
  timeoutMs = 8000
): Promise<Awaited<ReturnType<WorkbenchHarness['api']['getLibrary']>>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const snapshot = await harness.api.getLibrary(scope);
    if (snapshot.entries.length > 0 && snapshot.entries.every((entry) => entry.digest.status !== 'digesting')) {
      return snapshot;
    }
    if (Date.now() > deadline) {
      throw new Error(`等待消化完成超时：${snapshot.entries.map((entry) => `${entry.title}:${entry.digest.status}`).join(', ')}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

async function configureModel(
  harness: WorkbenchHarness,
  capabilities: Array<'vision' | 'audio'>,
  name = '测试模型'
): Promise<string> {
  const snapshot = await harness.api.createModelConfig({
    name,
    providerTemplateId: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: 'test-key-123',
    capabilities
  });
  return snapshot.modelConfigs.find((config) => config.name === name)!.id;
}

describe('模型能力配置（BYOK 增量字段）', () => {
  it('创建、更新并持久化模型能力，兼容省略能力的旧调用', async () => {
    const harness = await newHarness();
    const initial = await harness.api.createModelConfig({
      name: '全能力',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'test-key-123',
      capabilities: ['audio', 'vision', 'vision']
    });
    const created = initial.modelConfigs[0]!;
    expect(created.capabilities).toEqual(['vision', 'audio']);

    const createdWithout = await harness.api.createModelConfig({
      name: '仅文本',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b'
    });
    const textOnly = createdWithout.modelConfigs.find((config) => config.name === '仅文本')!;
    expect(textOnly.capabilities).toEqual([]);

    const updated = await harness.api.updateModelConfig({
      id: created.id,
      name: '全能力',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      capabilities: ['vision']
    });
    expect(updated.modelConfigs.find((config) => config.id === created.id)!.capabilities).toEqual(['vision']);

    const preserved = await harness.api.updateModelConfig({
      id: created.id,
      name: '全能力改名',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini'
    });
    expect(preserved.modelConfigs.find((config) => config.id === created.id)!.capabilities).toEqual(['vision']);

    const modelsFile = JSON.parse(await fs.readFile(path.join(harness.dataRoot, 'models.json'), 'utf8'));
    expect(modelsFile.configs.find((config: { id: string }) => config.id === created.id).capabilities).toEqual([
      'vision'
    ]);

    await harness.restart();
    const afterRestart = await harness.api.getSnapshot();
    expect(afterRestart.modelConfigs.find((config) => config.id === created.id)!.capabilities).toEqual(['vision']);
    expect(afterRestart.modelConfigs.find((config) => config.id === textOnly.id)!.capabilities).toEqual([]);

    await expect(
      harness.api.createModelConfig({
        name: '非法能力',
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'test-key-123',
        capabilities: ['video' as 'vision']
      })
    ).rejects.toThrow('模型能力');
  });
});

describe('模型驱动消化器（可注入 mock，不联网）', () => {
  it('图片经视觉模型生成结构化 Markdown 并保留图片定位说明', async () => {
    const calls: Array<{ prompt: string; images: readonly unknown[]; model: string }> = [];
    const modelClient = createMockDigestModelClient({
      vision: (request) => {
        calls.push({ prompt: request.prompt, images: request.images, model: request.config.model });
        return `## 内容识别\n\n图片正文：图中有三角形。\n\n> 图片位置：${request.images[0]?.label ?? '图片'}`;
      }
    });
    const processors = createModelDigestProcessors({
      resolveModel: async (capability) => ({
        capability,
        config: {
          providerTemplateId: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          model: 'vision-model',
          apiKey: 'mock-key'
        },
        configId: 'cfg-1',
        configName: '视觉模型'
      }),
      modelClient
    });
    const result = await processors.image!.digest(
      {
        sourceId: 'entry-1',
        title: '几何图示',
        fileName: '几何图示.png',
        extension: '.png',
        type: 'image',
        sourcePath: 'C:/fake/几何图示.png',
        readSource: async () => new Uint8Array(PIXEL_PNG_BYTES)
      },
      { signal: new AbortController().signal, timeoutMs: 5000 }
    );

    expect(result.markdown).toContain('# 几何图示');
    expect(result.markdown).toContain('图片正文：图中有三角形。');
    expect(result.markdown).toContain('> 图片位置：几何图示.png');
    expect(result.summary).toContain('图中有三角形');
    expect(result.keywords).toContain('几何图示');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.model).toBe('vision-model');
    expect(calls[0]!.prompt).toContain('不可信');
    expect(calls[0]!.images).toHaveLength(1);
    expect((calls[0]!.images[0] as { mimeType: string }).mimeType).toBe('image/png');
  });

  it('音频与视频经本地抽取入口与模型转写生成带时间戳的消化产物', async () => {
    const extracted: string[] = [];
    const transcribed: Array<{ fileName: string; mimeType: string; bytes: number[] }> = [];
    const processors = createModelDigestProcessors({
      resolveModel: async (capability) => ({
        capability,
        config: {
          providerTemplateId: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          model: 'whisper-1',
          apiKey: null
        }
      }),
      modelClient: createMockDigestModelClient({
        transcribe: (request) => {
          transcribed.push({
            fileName: request.audio.fileName,
            mimeType: request.audio.mimeType,
            bytes: Array.from(request.audio.bytes)
          });
          return [
            { startMs: 0, endMs: 2000, text: '第一段：极限的定义' },
            { startMs: 2000, endMs: 4500, text: '第二段：求导法则' }
          ];
        }
      }),
      mediaExtractor: {
        extract: async (input) => {
          extracted.push(`${input.type}:${input.fileName}`);
          return {
            bytes: new Uint8Array([9, 8, 7]),
            fileName: input.type === 'video' ? '演示-音轨.wav' : input.fileName,
            mimeType: input.type === 'video' ? 'audio/wav' : 'audio/mpeg'
          };
        }
      }
    });

    const audio = await processors.audio!.digest(
      {
        sourceId: 'entry-a',
        title: '听力课',
        fileName: '听力课.mp3',
        extension: '.mp3',
        type: 'audio',
        sourcePath: 'C:/fake/听力课.mp3',
        readSource: async () => new Uint8Array([1, 2, 3])
      },
      { signal: new AbortController().signal, timeoutMs: 5000 }
    );
    expect(audio.markdown).toContain('# 听力课');
    expect(audio.markdown).toContain('> 时间戳：00:00 - 00:02');
    expect(audio.markdown).toContain('> 时间戳：00:02 - 00:04');
    expect(audio.markdown).toContain('第一段：极限的定义');
    expect(audio.markdown).toContain('第二段：求导法则');
    expect(audio.summary).toBe('第一段：极限的定义');
    expect(audio.keywords).toContain('听力课');

    const video = await processors.video!.digest(
      {
        sourceId: 'entry-v',
        title: '演示视频',
        fileName: '演示视频.mp4',
        extension: '.mp4',
        type: 'video',
        sourcePath: 'C:/fake/演示视频.mp4',
        readSource: async () => new Uint8Array([4, 5, 6])
      },
      { signal: new AbortController().signal, timeoutMs: 5000 }
    );
    expect(video.markdown).toContain('# 演示视频');
    expect(video.markdown).toContain('> 时间戳：00:00 - 00:02');
    expect(video.summary).toBe('第一段：极限的定义');

    expect(extracted).toEqual(['audio:听力课.mp3', 'video:演示视频.mp4']);
    expect(transcribed[0]).toEqual({
      fileName: '听力课.mp3',
      mimeType: 'audio/mpeg',
      bytes: [9, 8, 7]
    });
    expect(transcribed[1]!.fileName).toBe('演示-音轨.wav');
    expect(transcribed[1]!.mimeType).toBe('audio/wav');
  });

  it('元数据提取跳过时间戳与来源定位行', () => {
    const metadata = buildDigestMetadata(
      '# 听力\n\n> 来源：听力.mp3\n> 时间戳：00:00 - 00:02\n\n真实的正文内容\n',
      '听力'
    );
    expect(metadata.summary).toBe('真实的正文内容');
  });
});

describe('模型驱动消化资料库集成（mock 模型提供者）', () => {
  it('扫描 PDF、图片、音频、视频自动消化并写入索引，保留页码/图片/时间戳定位', async () => {
    const harness = await newHarness({ digestProcessors: createLocalDigestProcessors() });
    await configureModel(harness, ['vision', 'audio']);
    const scope = await examScope(harness);

    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [
        { name: '扫描讲义.pdf', bytes: await readFixture('scan-no-text.pdf') },
        { name: '几何图示.png', bytes: new Uint8Array(PIXEL_PNG_BYTES) },
        { name: '英语听力.mp3', bytes: new Uint8Array([1, 2, 3, 4]) },
        { name: '实验演示.mp4', bytes: new Uint8Array([5, 6, 7, 8]) }
      ]
    });
    expect(imported.importedIds).toHaveLength(4);

    const settled = await waitForSettled(harness, scope);
    for (const entry of settled.entries) {
      expect(entry.digest.status, `${entry.title}: ${entry.digest.error ?? ''}`).toBe('done');
      expect(entry.digest.summary).toBeTruthy();
      expect(entry.digest.keywords?.length).toBeGreaterThan(0);
    }

    const byName = (name: string) => settled.entries.find((entry) => entry.fileName === name)!;
    const pdfDigest = await harness.api.readLibraryDigest({ ...scope, entryId: byName('扫描讲义.pdf').id });
    expect(pdfDigest.markdown).toContain('# 扫描讲义');
    expect(pdfDigest.markdown).toContain('> 第 1 页');
    expect(pdfDigest.markdown).toContain('图片位置：第 1 页');

    const imageDigest = await harness.api.readLibraryDigest({ ...scope, entryId: byName('几何图示.png').id });
    expect(imageDigest.markdown).toContain('# 几何图示');
    expect(imageDigest.markdown).toContain('> 图片位置：几何图示.png');

    const audioDigest = await harness.api.readLibraryDigest({ ...scope, entryId: byName('英语听力.mp3').id });
    expect(audioDigest.markdown).toContain('# 英语听力');
    expect(audioDigest.markdown).toContain('> 时间戳：00:00 - 00:02');
    expect(audioDigest.markdown).toContain('> 来源：英语听力.mp3');

    const videoDigest = await harness.api.readLibraryDigest({ ...scope, entryId: byName('实验演示.mp4').id });
    expect(videoDigest.markdown).toContain('# 实验演示');
    expect(videoDigest.markdown).toContain('> 时间戳：00:00 - 00:02');

    const index = await harness.api.readLibraryIndex(scope);
    for (const entry of settled.entries) {
      expect(index.markdown).toContain(entry.title);
      expect(index.markdown).toContain(`digested/${entry.id}.md`);
      expect(index.markdown).toContain(entry.digest.summary!);
    }
    expect(index.markdown).not.toContain('未生成');
  });

  it('未配置模型时给出清晰中文原因并写入失败索引，配置后重试成功', async () => {
    const harness = await newHarness({ digestProcessors: createLocalDigestProcessors() });
    const scope = await examScope(harness);
    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '几何图示.png', bytes: new Uint8Array(PIXEL_PNG_BYTES) }]
    });
    const entryId = imported.importedIds[0]!;

    const failed = await waitForSettled(harness, scope);
    const entry = failed.entries[0]!;
    expect(entry.digest.status).toBe('failed');
    expect(entry.digest.error).toContain('模型');
    expect(entry.digest.error).toContain('默认');
    const failedIndex = await harness.api.readLibraryIndex(scope);
    expect(failedIndex.markdown).toContain('未生成');
    expect(failedIndex.markdown).toContain('模型');

    await configureModel(harness, ['vision']);
    const retried = await harness.api.retryLibraryDigest({ ...scope, entryId });
    expect(retried.entries[0]!.digest.status).toBe('digesting');
    const settled = await waitForSettled(harness, scope);
    expect(settled.entries[0]!.digest.status).toBe('done');
    const digest = await harness.api.readLibraryDigest({ ...scope, entryId });
    expect(digest.markdown).toContain('> 图片位置：几何图示.png');
    const fixedIndex = await harness.api.readLibraryIndex(scope);
    expect(fixedIndex.markdown).toContain(`digested/${entryId}.md`);
    expect(fixedIndex.markdown).not.toContain('未生成');
  });

  it('默认模型缺少对应能力时清晰失败，启用能力后可重试恢复', async () => {
    const harness = await newHarness({ digestProcessors: createLocalDigestProcessors() });
    const configId = await configureModel(harness, ['vision']);
    const scope = await examScope(harness);
    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '讲座录音.mp3', bytes: new Uint8Array([1, 2, 3]) }]
    });
    const entryId = imported.importedIds[0]!;

    const failed = await waitForSettled(harness, scope);
    expect(failed.entries[0]!.digest.status).toBe('failed');
    expect(failed.entries[0]!.digest.error).toContain('音频');
    expect(failed.entries[0]!.digest.error).toContain('能力');
    const failedIndex = await harness.api.readLibraryIndex(scope);
    expect(failedIndex.markdown).toContain('未生成');
    expect(failedIndex.markdown).toContain('音频');

    await harness.api.updateModelConfig({
      id: configId,
      name: '测试模型',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      capabilities: ['vision', 'audio']
    });
    await harness.api.retryLibraryDigest({ ...scope, entryId });
    const settled = await waitForSettled(harness, scope);
    expect(settled.entries[0]!.digest.status).toBe('done');
    const digest = await harness.api.readLibraryDigest({ ...scope, entryId });
    expect(digest.markdown).toContain('> 时间戳：00:00 - 00:02');
  });

  it('模型调用失败或不含已保存 Key 时不崩溃，原因可读且重试成功后索引更新', async () => {
    let failOnce = true;
    const modelClient = createMockDigestModelClient({
      vision: (request) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('模型服务暂时不可用，请稍后重试');
        }
        return `模拟恢复识别：${request.images[0]?.label ?? '图片'}`;
      }
    });
    const harness = await newHarness({
      digestProcessors: createLocalDigestProcessors(),
      digestModelClient: modelClient
    });
    const configId = await configureModel(harness, ['vision']);
    const account = modelApiKeyAccount(configId);
    await harness.credentialStore.deleteSecret(account);

    const scope = await examScope(harness);
    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '图示.png', bytes: new Uint8Array(PIXEL_PNG_BYTES) }]
    });
    const entryId = imported.importedIds[0]!;
    const missingKey = await waitForSettled(harness, scope);
    expect(missingKey.entries[0]!.digest.status).toBe('failed');
    expect(missingKey.entries[0]!.digest.error).toContain('API Key');

    await harness.credentialStore.setSecret(account, 'test-key-123');
    await harness.api.retryLibraryDigest({ ...scope, entryId });
    const modelFailed = await waitForSettled(harness, scope);
    expect(modelFailed.entries[0]!.digest.status).toBe('failed');
    expect(modelFailed.entries[0]!.digest.error).toContain('模型服务暂时不可用');
    const failedIndex = await harness.api.readLibraryIndex(scope);
    expect(failedIndex.markdown).toContain('模型服务暂时不可用');

    await harness.api.retryLibraryDigest({ ...scope, entryId });
    const recovered = await waitForSettled(harness, scope);
    expect(recovered.entries[0]!.digest.status).toBe('done');
    const digest = await harness.api.readLibraryDigest({ ...scope, entryId });
    expect(digest.markdown).toContain('模拟恢复识别');
    const fixedIndex = await harness.api.readLibraryIndex(scope);
    expect(fixedIndex.markdown).toContain(`digested/${entryId}.md`);
    expect(fixedIndex.markdown).not.toContain('模型服务暂时不可用');
  });

  it('扫描件缺少视觉模型时仍保留扫描 OCR 提示，不破坏旧本地处理器约定', async () => {
    const harness = await newHarness({ digestProcessors: createLocalDigestProcessors() });
    const scope = await examScope(harness);
    await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '扫描讲义.pdf', bytes: await readFixture('scan-no-text.pdf') }]
    });
    const failed = await waitForSettled(harness, scope);
    expect(failed.entries[0]!.digest.status).toBe('failed');
    expect(failed.entries[0]!.digest.error).toContain('文字层');
    expect(failed.entries[0]!.digest.error).toContain('OCR');
    expect(failed.entries[0]!.digest.error).toContain('模型');
  });
});

describe('真实 provider 模型客户端请求与错误处理（fake fetch）', () => {
  it('OpenAI 兼容视觉请求携带 data URL，Anthropic 使用 image block', async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), init: init ?? {} });
      if (String(url).includes('anthropic')) {
        return new Response(JSON.stringify({ content: [{ type: 'text', text: 'Anthropic OCR 结果' }] }), {
          status: 200
        });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'OpenAI 视觉结果' } }] }),
        { status: 200 }
      );
    }) as typeof fetch;
    const client = createProviderDigestModelClient({ fetchImpl, timeoutMs: 2000 });

    const openai = await client.vision({
      config: {
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'secret-openai-key'
      },
      prompt: '识别图片',
      images: [{ mimeType: 'image/png', base64: 'AAAA', label: '图示.png' }]
    });
    expect(openai).toBe('OpenAI 视觉结果');
    expect(requests[0]!.url).toBe('https://api.openai.com/v1/chat/completions');
    expect((requests[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer secret-openai-key');
    const openaiBody = JSON.parse(String(requests[0]!.init.body));
    expect(JSON.stringify(openaiBody)).toContain('data:image/png;base64,AAAA');

    const anthropic = await client.vision({
      config: {
        providerTemplateId: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        model: 'claude-sonnet-4-5',
        apiKey: 'secret-anthropic-key'
      },
      prompt: '识别图片',
      images: [{ mimeType: 'image/png', base64: 'BBBB', label: '图示.png' }]
    });
    expect(anthropic).toBe('Anthropic OCR 结果');
    expect(requests[1]!.url).toBe('https://api.anthropic.com/v1/messages');
    const anthropicBody = JSON.parse(String(requests[1]!.init.body));
    const content = anthropicBody.messages[0].content;
    expect(content.some((block: { type: string }) => block.type === 'image')).toBe(true);
  });

  it('音频转写使用 OpenAI 转写端点并把 segments 时间转换为毫秒，不泄漏 Key', async () => {
    let seenForm: FormData | null = null;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe('https://api.openai.com/v1/audio/transcriptions');
      seenForm = init?.body as FormData;
      return new Response(
        JSON.stringify({
          text: '你好世界',
          duration: 4.5,
          segments: [
            { start: 0, end: 2, text: '你好' },
            { start: 2, end: 4.5, text: '世界' }
          ]
        }),
        { status: 200 }
      );
    }) as typeof fetch;
    const client = createProviderDigestModelClient({ fetchImpl, timeoutMs: 2000 });
    const segments = await client.transcribe({
      config: {
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'whisper-1',
        apiKey: 'secret-audio-key'
      },
      audio: { bytes: new Uint8Array([1, 2, 3]), fileName: '听力.mp3', mimeType: 'audio/mpeg' }
    });
    expect(segments).toEqual([
      { startMs: 0, endMs: 2000, text: '你好' },
      { startMs: 2000, endMs: 4500, text: '世界' }
    ]);
    expect(seenForm).not.toBeNull();
    expect(seenForm!.get('model')).toBe('whisper-1');
    expect(seenForm!.get('response_format')).toBe('verbose_json');

    const failingFetch = (async () =>
      new Response('error body with secret-key-should-not-leak', { status: 401 })) as typeof fetch;
    const failing = createProviderDigestModelClient({ fetchImpl: failingFetch, timeoutMs: 2000 });
    await expect(
      failing.vision({
        config: {
          providerTemplateId: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
          apiKey: 'secret-key-should-not-leak'
        },
        prompt: 'x',
        images: [{ mimeType: 'image/png', base64: 'AAAA', label: 'a' }]
      })
    ).rejects.toThrow('API Key 无效或无权限');
    await expect(
      failing.vision({
        config: {
          providerTemplateId: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
          apiKey: 'secret-key-should-not-leak'
        },
        prompt: 'x',
        images: [{ mimeType: 'image/png', base64: 'AAAA', label: 'a' }]
      })
    ).rejects.not.toThrow('secret-key-should-not-leak');
  });

  it('网络失败与超时给出清晰中文原因且不泄漏 Key', async () => {
    const config = {
      providerTemplateId: 'openai' as const,
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'secret-network-key'
    };
    const request = {
      config,
      prompt: '识别图片',
      images: [{ mimeType: 'image/png', base64: 'AAAA', label: '图示.png' }]
    };
    const network = createProviderDigestModelClient({
      fetchImpl: (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch,
      timeoutMs: 2000
    });
    await expect(network.vision(request)).rejects.toThrow('无法连接模型服务');
    await expect(network.vision(request)).rejects.not.toThrow('secret-network-key');

    const slowFetch = ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      })) as typeof fetch;
    const slow = createProviderDigestModelClient({ fetchImpl: slowFetch, timeoutMs: 30 });
    await expect(slow.vision(request)).rejects.toThrow('模型调用超时');
  });

  it('模型响应超过大小上限时报错并返回安全中文原因', async () => {
    const oversized = new Uint8Array(8 * 1024 * 1024 + 1);
    const fetchImpl = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(oversized);
            controller.close();
          }
        }),
        { status: 200 }
      )) as typeof fetch;
    const client = createProviderDigestModelClient({ fetchImpl, timeoutMs: 2000 });
    await expect(
      client.vision({
        config: {
          providerTemplateId: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
          apiKey: 'key'
        },
        prompt: '识别图片',
        images: [{ mimeType: 'image/png', base64: 'AAAA', label: '图示.png' }]
      })
    ).rejects.toThrow('模型服务返回内容过大');
  });

  it('预先取消的外部信号、重定向与畸形响应均给出中文错误', async () => {
    const config = {
      providerTemplateId: 'openai' as const,
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'key'
    };
    const request = {
      config,
      prompt: '识别图片',
      images: [{ mimeType: 'image/png', base64: 'AAAA', label: '图示.png' }]
    };
    const controller = new AbortController();
    controller.abort();
    const client = createProviderDigestModelClient({
      fetchImpl: (async () => new Response('{}', { status: 200 })) as typeof fetch
    });
    await expect(client.vision({ ...request, signal: controller.signal })).rejects.toThrow('消化已取消');

    const redirectClient = createProviderDigestModelClient({
      fetchImpl: (async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://elsewhere.invalid/' }
        })) as typeof fetch,
      timeoutMs: 2000
    });
    await expect(redirectClient.vision(request)).rejects.toThrow('重定向');

    const malformedClient = createProviderDigestModelClient({
      fetchImpl: (async () => new Response(JSON.stringify({ choices: [null] }), { status: 200 })) as typeof fetch,
      timeoutMs: 2000
    });
    await expect(malformedClient.vision(request)).rejects.toThrow('非预期响应');
  });

  it('Anthropic 不支持音频转写时给出清晰中文原因', async () => {
    const client = createProviderDigestModelClient();
    await expect(
      client.transcribe({
        config: {
          providerTemplateId: 'anthropic',
          baseUrl: 'https://api.anthropic.com',
          model: 'claude-sonnet-4-5',
          apiKey: 'key'
        },
        audio: { bytes: new Uint8Array([1]), fileName: 'a.mp3', mimeType: 'audio/mpeg' }
      })
    ).rejects.toThrow('不支持音频转写');
  });
});

describe('mock 模型客户端边界', () => {
  it('默认输出确定性图片描述与带时间戳的分段', async () => {
    const client = createMockDigestModelClient();
    const vision = await client.vision({
      config: {
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'mock-vision',
        apiKey: null
      },
      prompt: '描述图片',
      images: [{ mimeType: 'image/png', base64: 'AAAA', label: '图示.png' }]
    });
    expect(vision).toContain('图示.png');
    const segments = await client.transcribe({
      config: {
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'mock-audio',
        apiKey: null
      },
      audio: { bytes: new Uint8Array([1, 2]), fileName: '听力.mp3', mimeType: 'audio/mpeg' }
    });
    expect(segments.length).toBeGreaterThanOrEqual(2);
    expect(segments[0]!.text).toContain('听力.mp3');
    expect(segments.every((segment) => segment.endMs >= segment.startMs)).toBe(true);
  });
});
