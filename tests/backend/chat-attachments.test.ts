import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_CHAT_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENT_BYTES,
  MAX_TEXT_ATTACHMENT_BYTES,
  type ChatAttachmentInput
} from '../../src/shared/attachments';
import type { ChatScope } from '../../src/shared/chat';
import { AgentRuntimeError } from '../../src/main/backend/agent-runtime';
import { collectMessageAttachments } from '../../src/main/backend/chat-domain';
import { ReferenceRetrievalError } from '../../src/main/backend/reference-errors';
import { EXAM_SCOPE, MemoryThreadRepository } from '../helpers/chat-harness';
import { createTicket19Harness } from '../helpers/ticket19-chat-harness';
import { pathExists } from '../helpers/temp-dir';
import {
  PNG_BYTES,
  PNG_BASE64,
  makeTempDir,
  trackHarness,
  cleanupTicket19,
  createCounter,
  presetResolver,
  createStore,
  finishCall,
  failCall,
  createThread,
  findLibraryTool,
  captureRejection,
  openAiModelConfig
} from '../helpers/ticket19-fixtures';

afterEach(cleanupTicket19);

/* ================================================================== */
/* 1. 附件校验、持久化、工作区隔离与失败清理                           */
/* ================================================================== */

describe('附件存储与发送（ticket 19）', () => {
  it('FileChatAttachmentStore 保存/读取/删除附件，并按工作区隔离', async () => {
    const rootA = await makeTempDir();
    const rootB = await makeTempDir();
    const workspaceA: ChatScope = { mode: 'exam', workspaceId: 'ws-a' };
    const workspaceB: ChatScope = { mode: 'exam', workspaceId: 'ws-b' };
    const store = createStore(
      async (scope) => (scope.workspaceId === 'ws-a' ? rootA : rootB),
      createCounter('att')
    );
    const textBytes = new TextEncoder().encode('动量守恒定律');
    const inputs: ChatAttachmentInput[] = [
      { name: 'pic.png', mimeType: 'image/png', bytes: PNG_BYTES },
      { name: 'notes.txt', mimeType: 'text/plain', bytes: textBytes }
    ];

    const saved = await store.save(workspaceA, inputs);

    expect(saved).toEqual([
      {
        id: 'att_1',
        name: 'pic.png',
        mimeType: 'image/png',
        size: PNG_BYTES.byteLength,
        kind: 'image'
      },
      {
        id: 'att_2',
        name: 'notes.txt',
        mimeType: 'text/plain',
        size: textBytes.byteLength,
        kind: 'text'
      }
    ]);
    const imagePath = path.join(rootA, 'attachments', 'att_1');
    const textPath = path.join(rootA, 'attachments', 'att_2');
    expect(await pathExists(imagePath)).toBe(true);
    expect(await pathExists(textPath)).toBe(true);
    expect(new Uint8Array(await fs.readFile(imagePath))).toEqual(PNG_BYTES);
    expect(new Uint8Array(await fs.readFile(textPath))).toEqual(textBytes);

    expect(await store.read(workspaceA, saved[0]!)).toEqual(PNG_BYTES);
    expect(await store.read(workspaceA, saved[1]!)).toEqual(textBytes);

    // 跨工作区不可读取：附件只存在于 ws-a 的 attachments 目录。
    await expect(store.read(workspaceB, saved[0]!)).rejects.toThrow('读取附件失败');
    await expect(store.read(workspaceB, saved[0]!)).rejects.toThrow('文件缺失');

    // 无效标识拒绝读取/清理。
    await expect(
      store.read(workspaceA, { ...saved[0]!, id: '../escape' })
    ).rejects.toThrow('读取附件失败：附件标识无效');

    await store.remove(workspaceA, [saved[0]!]);
    expect(await pathExists(imagePath)).toBe(false);
    expect(await pathExists(textPath)).toBe(true);
    await store.remove(workspaceA, saved);
    expect(await pathExists(textPath)).toBe(false);
  });

  it('FileChatAttachmentStore 支持票13文档类型并拒绝超限、空内容与非法名称', async () => {
    const root = await makeTempDir();
    const workspace: ChatScope = { mode: 'exam', workspaceId: 'ws-a' };
    const store = createStore(async () => root, createCounter('att'));

    const documents = await store.save(workspace, [
      { name: 'report.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([1, 2, 255]) },
      {
        name: 'slides.pptx',
        mimeType: '',
        bytes: new Uint8Array([4, 5, 254])
      }
    ]);
    expect(documents.map(({ name, mimeType }) => [name, mimeType])).toEqual([
      ['report.pdf', 'application/pdf'],
      ['slides.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation']
    ]);
    expect(await store.read(workspace, documents[0]!)).toEqual(new Uint8Array([1, 2, 255]));
    expect(await store.read(workspace, documents[1]!)).toEqual(new Uint8Array([4, 5, 254]));
    await store.remove(workspace, documents);

    await expect(
      store.save(workspace, [{ name: 'unsupported.zip', mimeType: 'application/zip', bytes: PNG_BYTES }])
    ).rejects.toThrow('不支持的附件类型');

    await expect(
      store.save(workspace, [
        {
          name: 'big.png',
          mimeType: 'image/png',
          bytes: new Uint8Array(MAX_IMAGE_ATTACHMENT_BYTES + 1)
        }
      ])
    ).rejects.toThrow('超过大小上限');

    await expect(
      store.save(workspace, [
        {
          name: 'big.txt',
          mimeType: 'text/plain',
          bytes: new Uint8Array(MAX_TEXT_ATTACHMENT_BYTES + 1)
        }
      ])
    ).rejects.toThrow('超过大小上限');

    await expect(
      store.save(workspace, [
        { name: 'empty.png', mimeType: 'image/png', bytes: new Uint8Array(0) }
      ])
    ).rejects.toThrow('附件内容为空');

    for (const badName of ['', '   ', '../evil.png', 'dir/a.txt', 'a:b.png', 'a\u0000b.txt']) {
      await expect(
        store.save(workspace, [{ name: badName, mimeType: 'image/png', bytes: PNG_BYTES }])
      ).rejects.toThrow('附件');
    }

    await expect(
      store.save(
        workspace,
        Array.from({ length: MAX_CHAT_ATTACHMENTS + 1 }, (_, index) => ({
          name: `pic-${index}.png`,
          mimeType: 'image/png',
          bytes: PNG_BYTES
        }))
      )
    ).rejects.toThrow('附件数量不能超过');

    await expect(
      store.save(workspace, [
        {
          name: 'bad.txt',
          mimeType: 'text/plain',
          bytes: new Uint8Array([0xff, 0xfe, 0xfd])
        }
      ])
    ).rejects.toThrow('不是有效的 UTF-8 文本');

    // 非法 ID 生成器：写入前拒绝，不创建任何文件。
    const badIdStore = createStore(async () => root, () => '../bad');
    await expect(
      badIdStore.save(workspace, [
        { name: 'pic.png', mimeType: 'image/png', bytes: PNG_BYTES }
      ])
    ).rejects.toThrow('附件标识无效');

    const attachmentsDir = path.join(root, 'attachments');
    const entries = await fs.readdir(attachmentsDir).catch(() => [] as string[]);
    expect(entries).toEqual([]);
  });

  it('显式引用 PDF/PPTX 附件时通过消化产物返回页码/幻灯片定位和出处', async () => {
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
    const pdfBytes = new Uint8Array(
      await fs.readFile(path.resolve(__dirname, '../fixtures/digest/sample-text.pdf'))
    );
    const pptxBytes = new Uint8Array(
      await fs.readFile(path.resolve(__dirname, '../fixtures/digest/sample-slides.pptx'))
    );

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请根据这两个附件回答',
      attachments: [
        { name: '讲义.pdf', mimeType: 'application/pdf', bytes: pdfBytes },
        {
          name: '课件.pptx',
          mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          bytes: pptxBytes
        }
      ],
      references: [
        { kind: 'attachment', entryId: 'att_1', locator: '第 2 页' },
        { kind: 'attachment', entryId: 'att_2', locator: '第 2 页幻灯片' }
      ]
    });

    const call = await h.runtime.waitForCall(0);
    const tool = call.request.tools?.find((item) => item.name === 'library_search');
    expect(tool).toBeDefined();
    const pdfToolResult = (await tool!.execute({
      query: '线性代数',
      entryId: 'att_1',
      locator: '第 2 页'
    })) as { output: string };
    const pptxToolResult = (await tool!.execute({
      query: 'E = mc^2',
      entryId: 'att_2',
      locator: '第 2 页幻灯片'
    })) as { output: string };
    const pdfResult = JSON.parse(pdfToolResult.output) as {
      sources: Array<{ title: string; locator: string }>;
    };
    const pptxResult = JSON.parse(pptxToolResult.output) as {
      sources: Array<{ title: string; locator: string }>;
    };
    expect(pdfResult.sources).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: '讲义.pdf', locator: '第 2 页' })])
    );
    expect(pptxResult.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: '课件.pptx', locator: '第 2 页幻灯片' })
      ])
    );

    const assistant = await finishCall(
      h,
      0,
      '资料显示相关内容。'
    );
    expect(assistant.content).toContain('《讲义.pdf》· 第 2 页');
    expect(assistant.content).toContain('《课件.pptx》· 第 2 页幻灯片');
  });

  it('sendMessage 校验后落盘附件并在 ChatMessage 上持久化元数据（快照不含二进制）', async () => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const h = trackHarness(
      createTicket19Harness({
        attachmentStore: store,
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);
    const textBytes = new TextEncoder().encode('第一段：动量守恒。');

    const snapshot = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请看看这两个附件',
      attachments: [
        { name: 'pic.png', mimeType: 'image/png', bytes: PNG_BYTES },
        { name: 'notes.txt', mimeType: 'text/plain', bytes: textBytes }
      ]
    });

    const userMessage = snapshot.threads[0]!.messages[0]!;
    expect(userMessage.role).toBe('user');
    expect(userMessage.content).toBe('请看看这两个附件');
    expect(userMessage.attachments).toEqual([
      {
        id: 'att_1',
        name: 'pic.png',
        mimeType: 'image/png',
        size: PNG_BYTES.byteLength,
        kind: 'image'
      },
      {
        id: 'att_2',
        name: 'notes.txt',
        mimeType: 'text/plain',
        size: textBytes.byteLength,
        kind: 'text'
      }
    ]);
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain(PNG_BASE64);
    expect(serialized).not.toContain('第一段：动量守恒');
    expect(new Uint8Array(await fs.readFile(path.join(workspaceRoot, 'attachments', 'att_1')))).toEqual(
      PNG_BYTES
    );
    expect(new Uint8Array(await fs.readFile(path.join(workspaceRoot, 'attachments', 'att_2')))).toEqual(
      textBytes
    );
    await finishCall(h, 0, '已收到附件。');
  });

  it('仅附件无正文可发送；无附件且正文为空则拒绝', async () => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const h = trackHarness(createTicket19Harness({ attachmentStore: store }));
    const threadId = await createThread(h);

    const snapshot = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '   ',
      attachments: [{ name: 'pic.png', mimeType: 'image/png', bytes: PNG_BYTES }]
    });
    expect(snapshot.threads[0]!.messages[0]!.content).toBe('   ');
    expect(snapshot.threads[0]!.messages[0]!.attachments).toHaveLength(1);
    await finishCall(h, 0, '收到。');

    await expect(
      h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '   ' })
    ).rejects.toThrow('消息不能为空');
    expect((await h.getSnapshot()).threads[0]!.messages).toHaveLength(2);
  });

  it('保存成功但读取失败时不写入任何消息，并清理已保存附件', async () => {
    const workspaceRoot = await makeTempDir();
    const fileStore = createStore(async () => workspaceRoot, createCounter('att'));
    vi.spyOn(fileStore, 'read').mockRejectedValueOnce(new Error('读取附件失败：模拟磁盘损坏'));
    const remove = vi.spyOn(fileStore, 'remove');
    const h = trackHarness(
      createTicket19Harness({ attachmentStore: fileStore, makeId: createCounter('msg') })
    );
    const threadId = await createThread(h);
    const savedPath = path.join(workspaceRoot, 'attachments', 'att_1');

    await expect(
      h.service.sendMessage({
        ...EXAM_SCOPE,
        threadId,
        content: '请解释',
        attachments: [{ name: 'pic.png', mimeType: 'image/png', bytes: PNG_BYTES }]
      })
    ).rejects.toThrow('读取附件失败：模拟磁盘损坏');

    expect(remove).toHaveBeenCalledTimes(1);
    expect(await pathExists(savedPath)).toBe(false);
    expect((await h.getSnapshot()).threads[0]!.messages).toHaveLength(0);
    expect(h.runtime.requests).toHaveLength(0);
  });

  it('线程写入失败只清理当前发送的附件一次，不影响已提交的消息与附件', async () => {
    const root = await makeTempDir();
    const repository = new MemoryThreadRepository();
    const store = createStore(async () => root, createCounter('att'));
    const remove = vi.spyOn(store, 'remove');
    const h = trackHarness(createTicket19Harness({ repository, attachmentStore: store }));
    const threadId = await createThread(h);
    const request = {
      ...EXAM_SCOPE,
      threadId,
      content: '附图',
      attachments: [{ name: 'pic.png', mimeType: 'image/png', bytes: PNG_BYTES }]
    };
    await h.service.sendMessage(request);
    await finishCall(h, 0, '已收到');
    const committed = await h.storedState();
    repository.failNextWrite = true;
    await expect(h.service.sendMessage(request)).rejects.toThrow(repository.failureMessage);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(await fs.readdir(path.join(root, 'attachments'))).toEqual(['att_1']);
    expect(await h.storedState()).toEqual(committed);
    expect(h.runtime.requests).toHaveLength(1);
  });

  it('deleteThread 删除线程后清理该线程附件文件', async () => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const h = trackHarness(createTicket19Harness({ attachmentStore: store }));
    const threadId = await createThread(h);
    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '带附件',
      attachments: [
        { name: 'notes.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode('材料') },
        { name: 'pic.png', mimeType: 'image/png', bytes: PNG_BYTES }
      ]
    });
    await finishCall(h, 0, '完成');
    const directory = path.join(workspaceRoot, 'attachments');
    expect((await fs.readdir(directory)).sort()).toEqual(['att_1', 'att_2']);

    await h.service.deleteThread({ ...EXAM_SCOPE, threadId });

    expect(await fs.readdir(directory)).toEqual([]);
  });

  it('删除线程后无法清理附件时记录警告，保留已提交的删除结果', async () => {
    const root = await makeTempDir();
    const resolveRoot = vi.fn(async () => root);
    const store = createStore(resolveRoot, createCounter('att'));
    const h = trackHarness(createTicket19Harness({ attachmentStore: store }));
    const threadId = await createThread(h);
    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '附图',
      attachments: [{ name: 'pic.png', mimeType: 'image/png', bytes: PNG_BYTES }]
    });
    await finishCall(h, 0, '收到');
    resolveRoot.mockRejectedValueOnce(new Error('工作区只读'));
    const result = await h.service.deleteThread({ ...EXAM_SCOPE, threadId });
    expect(result.threads).toEqual([]);
    expect((await h.storedState()).threads).toEqual([]);
    expect(h.warnings).toEqual([expect.stringMatching(/清理附件失败.*工作区只读/)]);
  });

  it('prepareTurn 失败（引用的附件不存在）时清理已保存附件且不落盘消息', async () => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const remove = vi.spyOn(store, 'remove');
    const h = trackHarness(
      createTicket19Harness({
        attachmentStore: store,
        resolvePreset: presetResolver(),
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);
    const savedPath = path.join(workspaceRoot, 'attachments', 'att_1');

    const caught = await captureRejection(
      h.service.sendMessage({
        ...EXAM_SCOPE,
        threadId,
        content: '请解释',
        attachments: [{ name: 'notes.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode('资料') }],
        references: [{ kind: 'attachment', entryId: 'missing-attachment' }]
      })
    );

    expect(caught).toBeInstanceOf(ReferenceRetrievalError);
    expect(caught).toMatchObject({ code: 'attachment-not-found' });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(await pathExists(savedPath)).toBe(false);
    expect((await h.getSnapshot()).threads[0]!.messages).toHaveLength(0);
    expect(h.runtime.requests).toHaveLength(0);
  });
});


/* ================================================================== */
/* 5. 重试保留附件                                                     */
/* ================================================================== */

describe('重试保留附件（ticket 19）', () => {
  it('下一轮发送和重试都不读取或重放历史图片', async () => {
    const root = await makeTempDir();
    const store = createStore(async () => root, createCounter('att'));
    const read = vi.spyOn(store, 'read');
    const h = trackHarness(createTicket19Harness({ attachmentStore: store }));
    const threadId = await createThread(h);
    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '附图',
      attachments: [{ name: 'pic.png', mimeType: 'image/png', bytes: PNG_BYTES }]
    });
    await finishCall(h, 0, '收到');
    read.mockClear();
    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '新问题' });
    const failed = await failCall(h, 1, new AgentRuntimeError('network'));
    await h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: failed.id });
    await finishCall(h, 2, '收到');
    expect(read).not.toHaveBeenCalled();
    for (const request of h.runtime.requests.slice(1)) {
      expect(request.messages.flatMap((message) => message.attachments ?? [])).toEqual([]);
    }
  });

  it('首发与重试只附本轮图片，保留文本附件检索工具和两份持久化元数据', async () => {
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const textBytes = new TextEncoder().encode('第一段：动量守恒定律。');
    const h = trackHarness(
      createTicket19Harness({
        attachmentStore: store,
        resolvePreset: presetResolver(),
        resolveModel: async () =>
          openAiModelConfig('http://127.0.0.1:1', {
            name: '视觉模型',
            capabilities: ['vision']
          }),
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请结合图片和文本回答',
      attachments: [
        { name: 'pic.png', mimeType: 'image/png', bytes: PNG_BYTES },
        { name: 'notes.txt', mimeType: 'text/plain', bytes: textBytes }
      ],
      references: [{ kind: 'attachment', entryId: 'att_2' }]
    });

    const firstCall = await h.runtime.waitForCall(0);
    const firstUserMessage = firstCall.request.messages.at(-1)!;
    expect(firstUserMessage.role).toBe('user');
    expect(firstUserMessage.attachments).toHaveLength(1);
    expect(firstUserMessage.attachments![0]).toMatchObject({
      id: 'att_1',
      name: 'pic.png',
      mimeType: 'image/png',
      kind: 'image'
    });
    expect(firstUserMessage.attachments![0]!.bytes).toEqual(PNG_BYTES);
    expect(findLibraryTool(firstCall.request)).toBeDefined();
    expect(firstCall.request.systemPrompt).toContain('资料引用规则');

    const failed = await failCall(h, 0, new AgentRuntimeError('network'));
    expect(failed.errorCode).toBe('network');

    await h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: failed.id });

    const secondCall = await h.runtime.waitForCall(1);
    expect(secondCall.request.attempt).toBe(2);
    const secondUserMessage = secondCall.request.messages.at(-1)!;
    expect(secondUserMessage.role).toBe('user');
    expect(secondUserMessage.content).toBe('请结合图片和文本回答');
    expect(secondUserMessage.attachments).toHaveLength(1);
    expect(secondUserMessage.attachments![0]).toMatchObject({
      id: 'att_1',
      name: 'pic.png',
      mimeType: 'image/png',
      kind: 'image'
    });
    expect(secondUserMessage.attachments![0]!.bytes).toEqual(PNG_BYTES);
    expect(secondCall.request.systemPrompt).toContain('资料引用规则');
    expect(findLibraryTool(secondCall.request)).toBeDefined();

    const snapshotAfterRetry = await h.getSnapshot();
    const userMessage = snapshotAfterRetry.threads[0]!.messages.find(
      (message) => message.role === 'user'
    );
    expect(userMessage?.attachments).toEqual([
      {
        id: 'att_1',
        name: 'pic.png',
        mimeType: 'image/png',
        size: PNG_BYTES.byteLength,
        kind: 'image'
      },
      {
        id: 'att_2',
        name: 'notes.txt',
        mimeType: 'text/plain',
        size: textBytes.byteLength,
        kind: 'text'
      }
    ]);
    expect(userMessage?.references).toEqual([{ kind: 'attachment', entryId: 'att_2' }]);
    expect(collectMessageAttachments(snapshotAfterRetry.threads[0]!.messages)).toHaveLength(2);

    const assistant = await finishCall(h, 1, '综合图片与文本的回答。');
    expect(assistant.status).toBe('complete');
    expect(h.runtime.requests).toHaveLength(2);
  });
});


