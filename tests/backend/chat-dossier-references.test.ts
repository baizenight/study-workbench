import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_CHAT_ATTACHMENTS, type ChatAttachment } from '../../src/shared/attachments';
import type { ChatThreadState } from '../../src/shared/chat';
import { parseThreadState } from '../../src/main/backend/chat-domain';
import { FileThreadRepository } from '../../src/main/backend/thread-repository';
import { ReferenceRetrievalError } from '../../src/main/backend/reference-errors';
import { EXAM_SCOPE, createClock } from '../helpers/chat-harness';
import { createTicket19Harness } from '../helpers/ticket19-chat-harness';
import {
  NOW,
  PNG_BYTES,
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
  captureRejection
} from '../helpers/ticket19-fixtures';

afterEach(cleanupTicket19);

/* ================================================================== */
/* 4. 学习档案绝不自动注入，显式引用才进入上下文                       */
/* ================================================================== */

describe('学习档案显式引用与上下文隔离（ticket 19）', () => {
  const DOSSIER_SECRET = '档案秘密标记-DOSSIER-TOKEN-42';
  const DOSSIER_MARKDOWN = [
    '# 学习档案',
    '',
    '第一段：已经学完极限。',
    '',
    `第二段：正在复习导数，薄弱点是链式法则。${DOSSIER_SECRET}`
  ].join('\n');

  it('未提及学习档案时 resolveDossier 不被调用，上下文与请求不含档案内容且无检索工具', async () => {
    const library = libraryStub([libraryEntry('lib-physics', '物理讲义')]);
    const resolveDossier = vi.fn(async () => DOSSIER_MARKDOWN);
    const h = trackHarness(
      createTicket19Harness({
        resolveLibrary: library,
        resolveDossier,
        resolvePreset: presetResolver(),
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);

    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '帮我总结一下' });

    const call = await h.runtime.waitForCall(0);
    expect(resolveDossier).not.toHaveBeenCalled();
    expect(call.request.systemPrompt).not.toContain(DOSSIER_SECRET);
    expect(JSON.stringify(call.request.messages)).not.toContain(DOSSIER_SECRET);
    expect(call.request.systemPrompt).not.toContain('资料引用规则');
    expect(findLibraryTool(call.request)).toBeUndefined();
    await finishCall(h, 0, '好的，请先说明主题。');
  });

  it('结构化引用学习档案（指定定位）时进入检索并补齐《学习档案》出处', async () => {
    const library = libraryStub([libraryEntry('lib-physics', '物理讲义')]);
    const resolveDossier = vi.fn(async () => DOSSIER_MARKDOWN);
    const h = trackHarness(
      createTicket19Harness({
        resolveLibrary: library,
        resolveDossier,
        resolvePreset: presetResolver(),
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请帮我看看',
      references: [{ kind: 'dossier', entryId: 'dossier', locator: '第 2 段' }]
    });

    const call = await h.runtime.waitForCall(0);
    expect(resolveDossier).toHaveBeenCalledTimes(1);
    expect(resolveDossier).toHaveBeenCalledWith(EXAM_SCOPE);
    expect(call.request.systemPrompt).toContain('资料引用规则');
    const tool = findLibraryTool(call.request);
    expect(tool).toBeDefined();

    const result = await runLibrarySearch(tool!, {
      query: '',
      entryId: 'dossier',
      locator: '第 2 段'
    });
    expect(result.untrusted).toBe(true);
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]).toMatchObject({
      entryId: 'dossier',
      title: '学习档案',
      locator: '第 2 段'
    });
    expect(result.sources[0]!.text).toContain('链式法则');

    const assistant = await finishCall(h, 0, '你的薄弱点是链式法则。');
    expect(assistant.content).toContain('出处：\n- 《学习档案》· 第 2 段');
  });

  it('正文提及《学习档案》时进入检索并返回学习档案不可信来源', async () => {
    const resolveDossier = vi.fn(async () => DOSSIER_MARKDOWN);
    const h = trackHarness(
      createTicket19Harness({
        resolveDossier,
        resolvePreset: presetResolver(),
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '根据《学习档案》，我的薄弱点是什么？'
    });

    const call = await h.runtime.waitForCall(0);
    expect(resolveDossier).toHaveBeenCalledTimes(1);
    expect(call.request.systemPrompt).toContain('资料引用规则');
    const tool = findLibraryTool(call.request);
    expect(tool).toBeDefined();
    const result = await runLibrarySearch(tool!, { query: '链式法则' });
    expect(result.untrusted).toBe(true);
    const dossierSource = result.sources.find((source) => source.entryId === 'dossier');
    expect(dossierSource).toBeDefined();
    expect(dossierSource!.title).toBe('学习档案');
    expect(dossierSource!.text).toContain('链式法则');
    expect(result.sources.some((source) => source.title === '物理讲义')).toBe(false);

    const assistant = await finishCall(h, 0, '你的薄弱点是链式法则。');
    expect(assistant.content).toContain('《学习档案》');
  });

  it('明确要求查资料库（allowAllEntries）也不会带入未引用的学习档案', async () => {
    const library = libraryStub(
      [libraryEntry('lib-physics', '物理讲义')],
      {
        'lib-physics': '# 物理讲义\n\n动量守恒定律：孤立系统总动量保持不变。'
      }
    );
    const resolveDossier = vi.fn(async () => DOSSIER_MARKDOWN);
    const h = trackHarness(
      createTicket19Harness({
        resolveLibrary: library,
        resolveDossier,
        resolvePreset: presetResolver(),
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '查一下资料库里关于动量守恒的内容'
    });

    const call = await h.runtime.waitForCall(0);
    expect(resolveDossier).not.toHaveBeenCalled();
    expect(call.request.systemPrompt).toContain('资料引用规则');
    const tool = findLibraryTool(call.request);
    expect(tool).toBeDefined();

    const byEntry = await runLibrarySearch(tool!, { query: '', entryId: 'dossier' });
    expect(byEntry.untrusted).toBe(true);
    expect(byEntry.sources).toEqual([]);
    expect(JSON.stringify(byEntry)).not.toContain(DOSSIER_SECRET);

    const allSources = await runLibrarySearch(tool!, { query: '' });
    expect(allSources.sources.length).toBeGreaterThan(0);
    expect(allSources.sources.every((source) => source.entryId === 'lib-physics')).toBe(true);
    expect(JSON.stringify(allSources)).not.toContain(DOSSIER_SECRET);
    expect(allSources.sources.some((source) => source.title === '学习档案')).toBe(false);

    const secretQuery = await runLibrarySearch(tool!, { query: DOSSIER_SECRET });
    expect(JSON.stringify(secretQuery)).not.toContain(DOSSIER_SECRET);

    await finishCall(h, 0, '资料库中提到动量守恒定律。');
  });

  it('学习档案读取失败返回 library-read-failed 领域错误且不写入消息', async () => {
    const library = libraryStub([libraryEntry('lib-physics', '物理讲义')]);
    const resolveDossier = vi.fn(async () => {
      throw new Error('学习档案文件损坏');
    });
    const h = trackHarness(
      createTicket19Harness({
        resolveLibrary: library,
        resolveDossier,
        resolvePreset: presetResolver(),
        makeId: createCounter('msg')
      })
    );
    const threadId = await createThread(h);

    const caught = await captureRejection(
      h.service.sendMessage({
        ...EXAM_SCOPE,
        threadId,
        content: '请根据《学习档案》回答',
        references: [{ kind: 'dossier', entryId: 'dossier' }]
      })
    );
    expect(caught).toBeInstanceOf(ReferenceRetrievalError);
    expect(caught).toMatchObject({ code: 'library-read-failed' });
    const message = (caught as Error).message;
    expect(message).toContain('学习档案');
    expect(message).toContain('学习档案文件损坏');
    expect((await h.getSnapshot()).threads[0]!.messages).toHaveLength(0);
    expect(h.runtime.requests).toHaveLength(0);
  });
});


/* ================================================================== */
/* 6. 持久化重载保留附件与引用类型；无效附件被拒绝                      */
/* ================================================================== */

describe('线程持久化中的附件与引用（ticket 19）', () => {
  it('FileThreadRepository 写入并读取时保留附件元数据与引用 kind', async () => {
    const dataRoot = await makeTempDir();
    const repo = new FileThreadRepository({ dataRoot, now: () => NOW });
    const state: ChatThreadState = {
      threads: [
        {
          id: 'thread-1',
          title: '附件线程',
          createdAt: NOW,
          updatedAt: NOW,
          messages: [
            {
              id: 'm1',
              role: 'user',
              content: '请解释',
              status: 'complete',
              createdAt: NOW,
              references: [
                { kind: 'attachment', entryId: 'att_1', locator: '图片位置：附件图片' },
                { kind: 'dossier', entryId: 'dossier', locator: '第 2 段' }
              ],
              attachments: [
                {
                  id: 'att_1',
                  name: 'pic.png',
                  mimeType: 'image/png',
                  size: PNG_BYTES.byteLength,
                  kind: 'image'
                }
              ]
            }
          ]
        }
      ],
      activeThreadId: 'thread-1'
    };

    await repo.write(EXAM_SCOPE, state);
    const reloaded = await new FileThreadRepository({ dataRoot, now: () => NOW }).read(
      EXAM_SCOPE
    );
    expect(reloaded).toEqual(state);
  });

  it('聊天流程落盘后重新加载（新 FileThreadRepository）仍保留附件与引用', async () => {
    const dataRoot = await makeTempDir();
    const workspaceRoot = await makeTempDir();
    const store = createStore(async () => workspaceRoot, createCounter('att'));
    const repository: FileThreadRepository = new FileThreadRepository({
      dataRoot,
      now: createClock()
    });
    const h = trackHarness(
      createTicket19Harness({
        repository,
        attachmentStore: store,
        resolvePreset: presetResolver(),
        makeId: createCounter('msg'),
        now: createClock()
      })
    );
    const threadId = await createThread(h);
    const textBytes = new TextEncoder().encode('第一段：动量守恒定律。');

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请解释这份资料',
      attachments: [
        { name: 'pic.png', mimeType: 'image/png', bytes: PNG_BYTES },
        { name: 'notes.txt', mimeType: 'text/plain', bytes: textBytes }
      ],
      references: [
        { kind: 'attachment', entryId: 'att_1' },
        { kind: 'attachment', entryId: 'att_2', locator: '第 1 段' }
      ]
    });
    await finishCall(h, 0, '这是回答。');

    const reloaded = await new FileThreadRepository({
      dataRoot,
      now: createClock()
    }).read(EXAM_SCOPE);
    const thread = reloaded.threads.find((item) => item.id === threadId);
    expect(thread).toBeDefined();
    const userMessage = thread!.messages.find((message) => message.role === 'user')!;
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
    expect(userMessage.references).toEqual([
      { kind: 'attachment', entryId: 'att_1' },
      { kind: 'attachment', entryId: 'att_2', locator: '第 1 段' }
    ]);
    // 助手消息不携带附件二进制或附件正文。
    const assistant = thread!.messages.at(-1)!;
    expect(assistant.role).toBe('assistant');
    expect(assistant.attachments).toBeUndefined();
  });

  it('parseThreadState 拒绝包含无效附件的持久化状态', () => {
    const validAttachment: ChatAttachment = {
      id: 'att_1',
      name: 'pic.png',
      mimeType: 'image/png',
      size: 68,
      kind: 'image'
    };
    const buildState = (attachments: unknown): unknown => ({
      threads: [
        {
          id: 'thread-1',
          title: '附件线程',
          createdAt: NOW,
          updatedAt: NOW,
          messages: [
            {
              id: 'm1',
              role: 'user',
              content: '请解释',
              status: 'complete',
              createdAt: NOW,
              attachments
            }
          ]
        }
      ],
      activeThreadId: 'thread-1'
    });

    const valid = parseThreadState(buildState([validAttachment]));
    expect(valid).not.toBeNull();
    expect(valid!.threads[0]!.messages[0]!.attachments).toEqual([validAttachment]);

    const invalidAttachmentCases: unknown[] = [
      [{ ...validAttachment, id: '../escape' }],
      [{ ...validAttachment, name: 'dir/pic.png' }],
      [{ ...validAttachment, mimeType: 'application/pdf', name: 'report.pdf' }],
      [{ ...validAttachment, size: 0 }],
      [{ ...validAttachment, kind: 'text' }],
      [{ ...validAttachment, name: 'x'.repeat(200) + '.png' }],
      Array.from({ length: MAX_CHAT_ATTACHMENTS + 1 }, (_, index) => ({
        ...validAttachment,
        id: `att_${index}`
      })),
      'not-an-array'
    ];
    for (const invalid of invalidAttachmentCases) {
      expect(parseThreadState(buildState(invalid))).toBeNull();
    }

    // 单条消息含无效附件时整条线程被拒绝，不会静默丢弃附件后放行。
    expect(
      parseThreadState(
        buildState([
          validAttachment,
          { ...validAttachment, id: 'att_2', mimeType: 'application/octet-stream', name: 'a.bin' }
        ])
      )
    ).toBeNull();
  });

  it('FileThreadRepository 读到含无效附件的文件时备份并恢复为空状态', async () => {
    const dataRoot = await makeTempDir();
    const warnings: string[] = [];
    const repo = new FileThreadRepository({
      dataRoot,
      now: () => NOW,
      onWarning: (warning) => warnings.push(warning)
    });
    const threadsFile = path.join(
      dataRoot,
      'workspaces',
      EXAM_SCOPE.mode,
      EXAM_SCOPE.workspaceId,
      'threads',
      'threads.json'
    );
    await fs.mkdir(path.dirname(threadsFile), { recursive: true });
    await fs.writeFile(
      threadsFile,
      JSON.stringify({
        threads: [
          {
            id: 'thread-1',
            title: '损坏线程',
            createdAt: NOW,
            updatedAt: NOW,
            messages: [
              {
                id: 'm1',
                role: 'user',
                content: '请解释',
                status: 'complete',
                createdAt: NOW,
                attachments: [
                  {
                    id: '../escape',
                    name: 'pic.png',
                    mimeType: 'image/png',
                    size: 68,
                    kind: 'image'
                  }
                ]
              }
            ]
          }
        ],
        activeThreadId: 'thread-1'
      }),
      'utf8'
    );

    const state = await repo.read(EXAM_SCOPE);
    expect(state).toEqual({ threads: [], activeThreadId: null });
    expect(warnings.some((warning) => warning.includes('损坏') || warning.includes('无效'))).toBe(
      true
    );
  });
});


