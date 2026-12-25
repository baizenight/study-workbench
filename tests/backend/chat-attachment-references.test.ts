import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AgentRuntimeError,
  type AgentRuntimeRequest
} from '../../src/main/backend/agent-runtime';
import { createAiSdkAgentRuntime } from '../../src/main/backend/ai-sdk-agent-runtime';
import { ReferenceRetrievalError } from '../../src/main/backend/reference-errors';
import { EXAM_SCOPE } from '../helpers/chat-harness';
import { createTicket19Harness } from '../helpers/ticket19-chat-harness';
import {
  PNG_BYTES,
  PNG_BASE64,
  makeTempDir,
  trackHarness,
  cleanupTicket19,
  createCounter,
  presetResolver,
  libraryEntry,
  libraryStub,
  createStore,
  finishCall,
  createThread,
  findLibraryTool,
  runLibrarySearch,
  captureRejection,
  startServer,
  openAiStream,
  openAiModelConfig,
  runtimeRequest,
  collectChunks
} from '../helpers/ticket19-fixtures';

afterEach(cleanupTicket19);

/* ================================================================== */
/* 2. 图片附件多模态请求体与视觉能力门控                               */
/* ================================================================== */

describe('图片附件多模态请求与视觉能力校验（ticket 19）', () => {
  it('支持视觉的模型发送 image_url 多模态内容（data:image/png;base64,...）', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(openAiStream(['看到', '图片']));
    });
    const runtime = createAiSdkAgentRuntime();
    const model = openAiModelConfig(server.baseUrl, { capabilities: ['vision'] });

    const chunks = await collectChunks(
      runtime.stream(
        runtimeRequest(model, [
          {
            role: 'user',
            content: '请描述图片',
            attachments: [
              {
                id: 'att_1',
                name: 'pic.png',
                mimeType: 'image/png',
                size: PNG_BYTES.byteLength,
                kind: 'image',
                bytes: PNG_BYTES
              }
            ]
          }
        ])
      )
    );

    expect(chunks.join('')).toBe('看到图片');
    expect(server.requests).toHaveLength(1);
    const body = JSON.parse(server.requests[0]!.body) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const userMessage = body.messages.find((message) => message.role === 'user');
    expect(userMessage).toBeDefined();
    expect(Array.isArray(userMessage!.content)).toBe(true);
    const parts = userMessage!.content as Array<Record<string, unknown>>;
    expect(parts.some((part) => part.type === 'text' && part.text === '请描述图片')).toBe(true);
    const imagePart = parts.find((part) => part.type === 'image_url');
    expect(imagePart).toBeDefined();
    expect(JSON.stringify(imagePart)).toContain(`data:image/png;base64,${PNG_BASE64}`);
  });

  it('未启用视觉能力的模型抛出 model-config 且错误信息包含「视觉理解」，不发起网络请求', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(openAiStream(['不应到达']));
    });
    const runtime = createAiSdkAgentRuntime();
    const messages: AgentRuntimeRequest['messages'] = [
      {
        role: 'user',
        content: '请描述图片',
        attachments: [
          {
            id: 'att_1',
            name: 'pic.png',
            mimeType: 'image/png',
            size: PNG_BYTES.byteLength,
            kind: 'image',
            bytes: PNG_BYTES
          }
        ]
      }
    ];

    for (const capabilities of [[], undefined] as const) {
      const model = openAiModelConfig(server.baseUrl, {
        name: '纯文本模型',
        ...(capabilities === undefined ? {} : { capabilities: [...capabilities] })
      });
      const caught = await captureRejection(
        collectChunks(runtime.stream(runtimeRequest(model, messages)))
      );
      expect(caught).toBeInstanceOf(AgentRuntimeError);
      const runtimeError = caught as AgentRuntimeError;
      expect(runtimeError.code).toBe('model-config');
      expect(runtimeError.message).toContain('视觉理解');
      expect(runtimeError.message).toContain('纯文本模型');
    }
    expect(server.requests).toHaveLength(0);
  });

  it('ChatRunManager 路径：resolveModel 缺少 vision 时不调用执行器，助手消息给出可诊断错误', async () => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const h = trackHarness(
      createTicket19Harness({
        attachmentStore: store,
        resolveModel: async () =>
          openAiModelConfig('http://127.0.0.1:1', {
            name: '纯文本模型',
            capabilities: []
          }),
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请描述图片',
      attachments: [{ name: 'pic.png', mimeType: 'image/png', bytes: PNG_BYTES }]
    });
    const assistantId = (await h.getSnapshot()).threads[0]!.messages.at(-1)!.id;
    const updated = await h.events.waitFor(
      (event) =>
        event.type === 'message-updated' &&
        event.message.id === assistantId &&
        event.message.status === 'error'
    );
    expect(updated.type).toBe('message-updated');
    if (updated.type === 'message-updated') {
      expect(updated.message.errorCode).toBe('model-config');
      expect(updated.message.errorMessage).toContain('视觉理解');
      expect(updated.message.errorMessage).toContain('纯文本模型');
    }
    expect(h.runtime.requests).toHaveLength(0);
    const snapshot = await h.getSnapshot();
    const userMessage = snapshot.threads[0]!.messages.find((message) => message.role === 'user');
    expect(userMessage?.attachments).toEqual([
      {
        id: 'att_1',
        name: 'pic.png',
        mimeType: 'image/png',
        size: PNG_BYTES.byteLength,
        kind: 'image'
      }
    ]);
  });
});


/* ================================================================== */
/* 3. 显式引用附件资料与出处（沿用 ticket 15 规则）                     */
/* ================================================================== */

describe('显式引用附件资料与出处（ticket 19）', () => {
  const TEXT_BYTES = new TextEncoder().encode(
    '动量守恒定律：孤立系统总动量保持不变。\n\n导数描述函数变化率，链式法则是求导工具。'
  );

  it('结构化引用文本附件：注入检索规则/工具，返回不可信来源并补齐出处', async () => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const h = trackHarness(
      createTicket19Harness({
        attachmentStore: store,
        resolvePreset: presetResolver(),
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请解释动量守恒定律',
      attachments: [{ name: 'notes.txt', mimeType: 'text/plain', bytes: TEXT_BYTES }],
      references: [{ kind: 'attachment', entryId: 'att_1' }]
    });

    const call = await h.runtime.waitForCall(0);
    expect(call.request.systemPrompt).toContain('资料引用规则');
    const tool = findLibraryTool(call.request);
    expect(tool).toBeDefined();

    const result = await runLibrarySearch(tool!, { query: '动量守恒定律' });
    expect(result.untrusted).toBe(true);
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]).toMatchObject({
      entryId: 'att_1',
      title: 'notes.txt',
      locator: '第 1 段'
    });
    expect(result.sources[0]!.text).toContain('动量守恒定律');

    const assistant = await finishCall(h, 0, '动量守恒定律指出孤立系统总动量保持不变。');
    expect(assistant.content).toContain('出处：\n- 《notes.txt》· 第 1 段');
  });

  it('正文 @文本附件名 触发检索；可用指定定位检索第二段', async () => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const h = trackHarness(
      createTicket19Harness({
        attachmentStore: store,
        resolvePreset: presetResolver(),
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请根据 @notes.txt 解释链式法则',
      attachments: [{ name: 'notes.txt', mimeType: 'text/plain', bytes: TEXT_BYTES }]
    });

    const call = await h.runtime.waitForCall(0);
    expect(call.request.systemPrompt).toContain('资料引用规则');
    const tool = findLibraryTool(call.request);
    expect(tool).toBeDefined();
    const result = await runLibrarySearch(tool!, {
      query: '链式法则',
      entryId: 'att_1',
      locator: '第 2 段'
    });
    expect(result.untrusted).toBe(true);
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]).toMatchObject({ entryId: 'att_1', locator: '第 2 段' });
    expect(result.sources[0]!.text).toContain('链式法则');

    const assistant = await finishCall(h, 0, '链式法则是求导工具。');
    expect(assistant.content).toContain('出处：\n- 《notes.txt》· 第 2 段');
  });

  it('正文 @图片附件名 触发检索，图片定位为「图片位置：附件图片」', async () => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const h = trackHarness(
      createTicket19Harness({
        attachmentStore: store,
        resolvePreset: presetResolver(),
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请描述 @pic.png 的内容',
      attachments: [{ name: 'pic.png', mimeType: 'image/png', bytes: PNG_BYTES }]
    });

    const call = await h.runtime.waitForCall(0);
    expect(call.request.systemPrompt).toContain('资料引用规则');
    const tool = findLibraryTool(call.request);
    expect(tool).toBeDefined();
    const result = await runLibrarySearch(tool!, { query: '附件图片', entryId: 'att_1' });
    expect(result.untrusted).toBe(true);
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]).toMatchObject({
      entryId: 'att_1',
      title: 'pic.png',
      locator: '图片位置：附件图片'
    });

    const assistant = await finishCall(h, 0, '图片中是一个透明像素。');
    expect(assistant.content).toContain('出处：\n- 《pic.png》· 图片位置：附件图片');
  });

  it.each([
    ['不要参考《学习档案》回答', 'notes.txt', false],
    ['别用 @notes.txt', 'notes.txt', false],
    ['请根据 @学习档案.md 回答', '学习档案.md', true],
    ['不要参考《学习档案.md》回答', '学习档案.md', false],
    ['请比较 @notes.txt.bak 与其他内容', 'notes.txt', false]
  ])('否定提及或完整文件名边界不会误触发学习档案：%s', async (content, name, attachmentMention) => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const resolveDossier = vi.fn(async () => '不应进入上下文的档案正文');
    const h = trackHarness(createTicket19Harness({
      attachmentStore: store,
      resolveDossier,
      resolvePreset: presetResolver(),
      makeId: createCounter('msg')
    }));
    const threadId = await createThread(h);
    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content,
      attachments: [{
        name,
        mimeType: 'text/plain',
        bytes: new TextEncoder().encode('附件正文')
      }]
    });
    const call = await h.runtime.waitForCall(0);
    expect(Boolean(findLibraryTool(call.request))).toBe(attachmentMention);
    expect(resolveDossier).not.toHaveBeenCalled();
    expect(call.request.systemPrompt?.includes('资料引用规则')).toBe(attachmentMention);
    await finishCall(h, 0, '普通回答。');
  });

  it.each([
    ['请参考@notes.txt回答', true],
    ['@notes.txt的薄弱点是什么？', true],
    ['a@notes.txt', false],
    ['不要用 @notes.txt\n@notes.txt 是什么？', true]
  ])('显式附件提及按边界和分句作用域解析：%s', async (content, attachmentMention) => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const resolveDossier = vi.fn(async () => '档案秘密');
    const h = trackHarness(createTicket19Harness({
      attachmentStore: store,
      resolveDossier,
      resolvePreset: presetResolver(),
      makeId: createCounter('msg')
    }));
    const threadId = await createThread(h);
    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content,
      attachments: [{ name: 'notes.txt', mimeType: 'text/plain', bytes: TEXT_BYTES }]
    });

    const call = await h.runtime.waitForCall(0);
    expect(Boolean(findLibraryTool(call.request))).toBe(attachmentMention);
    expect(resolveDossier).not.toHaveBeenCalled();
    if (attachmentMention) {
      const tool = findLibraryTool(call.request)!;
      const result = await runLibrarySearch(tool, { query: '薄弱点' });
      expect(result.sources.map((source) => source.entryId)).toEqual(['att_1']);
    }
    await finishCall(h, 0, '已检查。');
  });

  it('同名附件与学习档案按具体 token 独立聚焦', async () => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const resolveDossier = vi.fn(async () => '# 学习档案\n\n档案中的链式法则');
    const h = trackHarness(createTicket19Harness({
      attachmentStore: store,
      resolveDossier,
      resolvePreset: presetResolver(),
      makeId: createCounter('msg')
    }));
    const threadId = await createThread(h);
    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请比较@学习档案.md 与《学习档案》',
      attachments: [{
        name: '学习档案.md',
        mimeType: 'text/plain',
        bytes: new TextEncoder().encode('附件中的学习计划')
      }]
    });

    const call = await h.runtime.waitForCall(0);
    expect(resolveDossier).toHaveBeenCalledTimes(1);
    const tool = findLibraryTool(call.request);
    expect(tool).toBeDefined();
    const result = await runLibrarySearch(tool!, { query: '' });
    expect(result.sources.map((source) => source.entryId).sort()).toEqual(['att_1', 'dossier']);
    await finishCall(h, 0, '两处内容不同。');
  });

  it('无扩展名同名附件使用 @名称，档案仍可用《学习档案》单独引用', async () => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const resolveDossier = vi.fn(async () => '# 学习档案\n\n档案正文');
    const h = trackHarness(createTicket19Harness({
      attachmentStore: store,
      resolveDossier,
      resolvePreset: presetResolver(),
      makeId: createCounter('msg')
    }));
    const threadId = await createThread(h);
    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请读取@学习档案并比较《学习档案》',
      attachments: [{ name: '学习档案', mimeType: 'text/plain', bytes: TEXT_BYTES }]
    });
    const call = await h.runtime.waitForCall(0);
    expect(resolveDossier).toHaveBeenCalledTimes(1);
    const result = await runLibrarySearch(findLibraryTool(call.request)!, { query: '' });
    expect(result.sources.map((source) => source.entryId).sort()).toEqual(['att_1', 'dossier']);
    await finishCall(h, 0, '两份内容已比较。');
  });

  it('预设关闭 library-search 时：不列出资料库、不注册检索工具、不追加引用规则与出处', async () => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const library = libraryStub([libraryEntry('lib-physics', '物理讲义')]);
    const resolveDossier = vi.fn(async () => '学习档案秘密');
    const h = trackHarness(
      createTicket19Harness({
        attachmentStore: store,
        resolveLibrary: library,
        resolveDossier,
        resolvePreset: presetResolver(),
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);
    await h.service.selectPreset({ ...EXAM_SCOPE, threadId, presetId: 'preset-no-search' });

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请根据 @notes.txt 回答',
      attachments: [{ name: 'notes.txt', mimeType: 'text/plain', bytes: TEXT_BYTES }],
      references: [
        { kind: 'attachment', entryId: 'att_1' },
        { kind: 'dossier', entryId: 'dossier' }
      ]
    });

    const call = await h.runtime.waitForCall(0);
    expect(call.request.toolPermissions).toEqual(['drawing', 'artifact-write']);
    expect(findLibraryTool(call.request)).toBeUndefined();
    expect(call.request.systemPrompt).not.toContain('资料引用规则');
    expect(library.listCalls).toBe(0);
    expect(library.readCalls).toEqual([]);
    expect(resolveDossier).not.toHaveBeenCalled();

    const assistant = await finishCall(h, 0, '普通回答。');
    expect(assistant.content).not.toContain('出处：');
  });

  it('引用不存在的附件 ID 返回 attachment-not-found 领域错误', async () => {
    const h = trackHarness(
      createTicket19Harness({ resolvePreset: presetResolver(), makeId: createCounter('msg') })
    );
    const threadId = await createThread(h);

    const caught = await captureRejection(
      h.service.sendMessage({
        ...EXAM_SCOPE,
        threadId,
        content: '请解释一下',
        references: [{ kind: 'attachment', entryId: 'ghost-attachment' }]
      })
    );
    expect(caught).toBeInstanceOf(ReferenceRetrievalError);
    expect(caught).toMatchObject({
      code: 'attachment-not-found',
      message: '引用的附件不存在'
    });
    expect((await h.getSnapshot()).threads[0]!.messages).toHaveLength(0);
    expect(h.runtime.requests).toHaveLength(0);
  });

  it('未被显式引用的附件不会出现在允许的来源中', async () => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const h = trackHarness(
      createTicket19Harness({
        attachmentStore: store,
        resolvePreset: presetResolver(),
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请解释这份资料',
      attachments: [
        {
          name: 'target.txt',
          mimeType: 'text/plain',
          bytes: new TextEncoder().encode('公开内容：动量守恒定律。')
        },
        {
          name: 'secret.txt',
          mimeType: 'text/plain',
          bytes: new TextEncoder().encode('秘密口令：蓝色大门。')
        }
      ],
      references: [{ kind: 'attachment', entryId: 'att_1' }]
    });

    const call = await h.runtime.waitForCall(0);
    const tool = findLibraryTool(call.request);
    expect(tool).toBeDefined();

    const byQuery = await runLibrarySearch(tool!, { query: '秘密口令蓝色大门' });
    expect(byQuery.sources.length).toBeGreaterThan(0);
    expect(byQuery.sources.every((source) => source.entryId === 'att_1')).toBe(true);
    expect(JSON.stringify(byQuery)).not.toContain('蓝色大门');

    const byEntry = await runLibrarySearch(tool!, { query: '', entryId: 'att_2' });
    expect(byEntry.sources).toEqual([]);
    await finishCall(h, 0, '完成。');
  });
});

