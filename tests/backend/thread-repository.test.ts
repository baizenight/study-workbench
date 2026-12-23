import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FileThreadRepository,
  type FileThreadRepositoryOptions
} from '../../src/main/backend/thread-repository';
import type { ChatMessage, ChatScope, ChatThread, ChatThreadState } from '../../src/shared/chat';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';

const FIXED_NOW = '2026-12-22T09:00:00.000Z';
const EMPTY_STATE: ChatThreadState = { threads: [], activeThreadId: null };
const EMPTY_STATE_RAW = `${JSON.stringify(EMPTY_STATE, null, 2)}\n`;

function scopeFor(mode: ChatScope['mode'], workspaceId: string): ChatScope {
  return { mode, workspaceId };
}

function threadsFilePath(dataRoot: string, scope: ChatScope): string {
  return path.join(dataRoot, 'workspaces', scope.mode, scope.workspaceId, 'threads', 'threads.json');
}

function makeRepo(
  dataRoot: string,
  overrides: Partial<FileThreadRepositoryOptions> = {}
): FileThreadRepository {
  return new FileThreadRepository({
    dataRoot,
    now: () => FIXED_NOW,
    ...overrides
  });
}

function makeMessage(
  id: string,
  overrides: Partial<ChatMessage> = {}
): ChatMessage {
  return {
    id,
    role: 'user',
    content: '导数是什么？',
    status: 'complete',
    createdAt: '2026-12-22T08:01:00.000Z',
    ...overrides
  };
}

function makeThread(id: string, title: string): ChatThread {
  return {
    id,
    title,
    createdAt: '2026-12-22T08:00:00.000Z',
    updatedAt: '2026-12-22T08:30:00.000Z',
    messages: [makeMessage(`${id}-m1`)]
  };
}

function sampleState(): ChatThreadState {
  return {
    threads: [
      {
        id: 'thread-1',
        title: '导数复习',
        createdAt: '2026-12-22T08:00:00.000Z',
        updatedAt: '2026-12-22T08:30:00.000Z',
        messages: [
          makeMessage('m1', { content: '请解释导数的几何意义' }),
          {
            id: 'm2',
            role: 'assistant',
            content: '导数表示函数曲线在某一点处的切线斜率。',
            status: 'complete',
            createdAt: '2026-12-22T08:02:00.000Z',
            attempt: 1,
            replyToMessageId: 'm1'
          }
        ]
      },
      {
        id: 'thread-2',
        title: '积分练习',
        createdAt: '2026-12-22T08:10:00.000Z',
        updatedAt: '2026-12-22T08:15:00.000Z',
        messages: [
          {
            id: 'm3',
            role: 'assistant',
            content: '',
            status: 'error',
            createdAt: '2026-12-22T08:12:00.000Z',
            errorCode: 'network',
            errorMessage: '网络连接失败，请检查网络后重试'
          }
        ]
      }
    ],
    activeThreadId: 'thread-1'
  };
}

async function listBackupNames(dataRoot: string, scope: ChatScope): Promise<string[]> {
  const dir = path.dirname(threadsFilePath(dataRoot, scope));
  const entries = await fs.readdir(dir);
  return entries.filter((name) => /^threads\.json\.bak-/.test(name)).sort();
}

describe('FileThreadRepository', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('文件缺失时返回空状态且不写盘、不告警', async () => {
    const scope = scopeFor('exam', 'ws-missing');
    const warnings: string[] = [];
    const repo = makeRepo(dataRoot, { onWarning: (warning) => warnings.push(warning) });

    await expect(repo.read(scope)).resolves.toEqual(EMPTY_STATE);
    expect(await pathExists(threadsFilePath(dataRoot, scope))).toBe(false);
    expect(warnings).toEqual([]);
  });

  it('写入后按原子漂亮格式落盘，并能读回嵌套消息与可选字段', async () => {
    const scope = scopeFor('exam', 'ws-roundtrip');
    const state = sampleState();
    const repo = makeRepo(dataRoot);

    await repo.write(scope, state);

    const filePath = threadsFilePath(dataRoot, scope);
    expect(await pathExists(filePath)).toBe(true);
    const raw = await fs.readFile(filePath, 'utf8');
    expect(raw).toBe(`${JSON.stringify(state, null, 2)}\n`);
    await expect(repo.read(scope)).resolves.toEqual(state);
  });

  it('重新创建仓库实例后仍能从磁盘读取已持久化的状态', async () => {
    const scope = scopeFor('exam', 'ws-reload');
    const state = sampleState();
    await makeRepo(dataRoot).write(scope, state);

    const reloaded = makeRepo(dataRoot);
    await expect(reloaded.read(scope)).resolves.toEqual(state);
  });

  it('再次写入会完整覆盖旧状态，不残留旧线程或消息', async () => {
    const scope = scopeFor('exam', 'ws-overwrite');
    const repo = makeRepo(dataRoot);
    await repo.write(scope, sampleState());

    const next: ChatThreadState = {
      threads: [makeThread('thread-new', '新线程')],
      activeThreadId: null
    };
    await repo.write(scope, next);

    await expect(repo.read(scope)).resolves.toEqual(next);
    const raw = await fs.readFile(threadsFilePath(dataRoot, scope), 'utf8');
    expect(raw).not.toContain('导数复习');
    expect(JSON.parse(raw)).toEqual(next);
  });

  it('写入时深拷贝状态：调用方在写入钩子挂起期间修改对象不影响落盘内容', async () => {
    const scope = scopeFor('exam', 'ws-deep-copy');
    const state = sampleState();
    const original = sampleState();
    const repo = makeRepo(dataRoot, {
      hooks: {
        beforeWrite: async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }
    });

    const pending = repo.write(scope, state);
    state.threads[0]!.title = '被外部修改';
    state.threads[0]!.messages[0]!.content = '被外部修改';
    state.activeThreadId = 'changed';
    await pending;

    await expect(repo.read(scope)).resolves.toEqual(original);
  });

  it('不同 workspaceId 的工作区互不可见', async () => {
    const repo = makeRepo(dataRoot);
    const scopeA = scopeFor('exam', 'ws-a');
    const scopeB = scopeFor('exam', 'ws-b');
    const stateA = sampleState();

    await repo.write(scopeA, stateA);
    await expect(repo.read(scopeB)).resolves.toEqual(EMPTY_STATE);

    const stateB: ChatThreadState = {
      threads: [makeThread('thread-b', 'B 工作区线程')],
      activeThreadId: 'thread-b'
    };
    await repo.write(scopeB, stateB);

    await expect(repo.read(scopeA)).resolves.toEqual(stateA);
    await expect(repo.read(scopeB)).resolves.toEqual(stateB);
    expect(await pathExists(threadsFilePath(dataRoot, scopeA))).toBe(true);
    expect(await pathExists(threadsFilePath(dataRoot, scopeB))).toBe(true);
    expect(await fs.readFile(threadsFilePath(dataRoot, scopeA), 'utf8')).not.toBe(
      await fs.readFile(threadsFilePath(dataRoot, scopeB), 'utf8')
    );
  });

  it('相同 workspaceId 在 exam 与 exploration 下使用独立文件、互不覆盖', async () => {
    const repo = makeRepo(dataRoot);
    const examScope = scopeFor('exam', 'same-id');
    const explorationScope = scopeFor('exploration', 'same-id');
    const examState = sampleState();
    const explorationState: ChatThreadState = {
      threads: [makeThread('thread-explore', '探索线程')],
      activeThreadId: null
    };

    await repo.write(examScope, examState);
    await repo.write(explorationScope, explorationState);

    await expect(repo.read(examScope)).resolves.toEqual(examState);
    await expect(repo.read(explorationScope)).resolves.toEqual(explorationState);
    expect(threadsFilePath(dataRoot, examScope)).not.toBe(threadsFilePath(dataRoot, explorationScope));
    expect(await fs.readFile(threadsFilePath(dataRoot, examScope), 'utf8')).not.toBe(
      await fs.readFile(threadsFilePath(dataRoot, explorationScope), 'utf8')
    );
  });

  it('损坏 JSON：先以原始字节备份，再原子重置为空状态并调用 onWarning', async () => {
    const scope = scopeFor('exam', 'ws-corrupt');
    const filePath = threadsFilePath(dataRoot, scope);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const raw = Buffer.from('{ "threads": [ 这不是合法 JSON', 'utf8');
    await fs.writeFile(filePath, raw);

    const warnings: string[] = [];
    const repo = makeRepo(dataRoot, { onWarning: (warning) => warnings.push(warning) });

    await expect(repo.read(scope)).resolves.toEqual(EMPTY_STATE);

    const backupPath = `${filePath}.bak-2026-12-22T09-00-00-000Z`;
    expect(await fs.readFile(backupPath)).toEqual(raw);
    expect(await fs.readFile(filePath, 'utf8')).toBe(EMPTY_STATE_RAW);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(backupPath);
    expect(warnings[0]).toContain('备份');
  });

  it('备份文件名会清洗 now() 时间戳并限制在原目录内', async () => {
    const scope = scopeFor('exam', 'ws-timestamp');
    const filePath = threadsFilePath(dataRoot, scope);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const raw = '{ broken';
    await fs.writeFile(filePath, raw, 'utf8');

    const repo = makeRepo(dataRoot, { now: () => '../2026/12/22 09:00:00' });
    await expect(repo.read(scope)).resolves.toEqual(EMPTY_STATE);

    const dir = path.dirname(filePath);
    expect((await listBackupNames(dataRoot, scope)).length).toBe(1);
    const backupPath = path.join(dir, 'threads.json.bak-2026-12-22-09-00-00');
    expect(await fs.readFile(backupPath, 'utf8')).toBe(raw);
    expect(await pathExists(path.join(dataRoot, '2026-12-22-09-00-00'))).toBe(false);
  });

  it.each([
    ['顶层不是对象', '"just a string"'],
    ['threads 不是数组', '{"threads":"nope","activeThreadId":null}'],
    [
      'thread 缺少 messages',
      '{"threads":[{"id":"t1","title":"标题","createdAt":"a","updatedAt":"b"}],"activeThreadId":null}'
    ],
    [
      'thread 字段类型错误',
      '{"threads":[{"id":"t1","title":123,"createdAt":"a","updatedAt":"b","messages":[]}],"activeThreadId":null}'
    ],
    [
      'message 缺少 content',
      '{"threads":[{"id":"t1","title":"标题","createdAt":"a","updatedAt":"b","messages":[{"id":"m1","role":"user","status":"complete","createdAt":"a"}]}],"activeThreadId":null}'
    ],
    [
      'message role 非法',
      '{"threads":[{"id":"t1","title":"标题","createdAt":"a","updatedAt":"b","messages":[{"id":"m1","role":"system","content":"x","status":"complete","createdAt":"a"}]}],"activeThreadId":null}'
    ],
    [
      'message status 非法',
      '{"threads":[{"id":"t1","title":"标题","createdAt":"a","updatedAt":"b","messages":[{"id":"m1","role":"user","content":"x","status":"pending","createdAt":"a"}]}],"activeThreadId":null}'
    ],
    [
      'activeThreadId 类型非法',
      '{"threads":[],"activeThreadId":42}'
    ],
    [
      '线程 id 为空白',
      '{"threads":[{"id":"   ","title":"标题","createdAt":"a","updatedAt":"b","messages":[]}],"activeThreadId":null}'
    ],
    [
      '线程 id 重复',
      '{"threads":[{"id":"t1","title":"A","createdAt":"a","updatedAt":"b","messages":[]},{"id":"t1","title":"B","createdAt":"a","updatedAt":"b","messages":[]}],"activeThreadId":null}'
    ],
    [
      '消息 id 重复',
      '{"threads":[{"id":"t1","title":"标题","createdAt":"a","updatedAt":"b","messages":[{"id":"m1","role":"user","content":"x","status":"complete","createdAt":"a"},{"id":"m1","role":"user","content":"y","status":"complete","createdAt":"a"}]}],"activeThreadId":null}'
    ],
    [
      '消息 attempt 非正整数',
      '{"threads":[{"id":"t1","title":"标题","createdAt":"a","updatedAt":"b","messages":[{"id":"m1","role":"assistant","content":"x","status":"complete","createdAt":"a","attempt":0}]}],"activeThreadId":null}'
    ],
    [
      '消息 attempt 非整数',
      '{"threads":[{"id":"t1","title":"标题","createdAt":"a","updatedAt":"b","messages":[{"id":"m1","role":"assistant","content":"x","status":"complete","createdAt":"a","attempt":1.5}]}],"activeThreadId":null}'
    ],
    [
      '消息 attempt 类型错误',
      '{"threads":[{"id":"t1","title":"标题","createdAt":"a","updatedAt":"b","messages":[{"id":"m1","role":"assistant","content":"x","status":"complete","createdAt":"a","attempt":"1"}]}],"activeThreadId":null}'
    ],
    [
      '消息 replyToMessageId 为空白',
      '{"threads":[{"id":"t1","title":"标题","createdAt":"a","updatedAt":"b","messages":[{"id":"m1","role":"assistant","content":"x","status":"complete","createdAt":"a","replyToMessageId":"  "}]}],"activeThreadId":null}'
    ],
    [
      '消息 errorCode 非法',
      '{"threads":[{"id":"t1","title":"标题","createdAt":"a","updatedAt":"b","messages":[{"id":"m1","role":"assistant","content":"x","status":"error","createdAt":"a","errorCode":"timeout"}]}],"activeThreadId":null}'
    ],
    [
      '消息 errorMessage 类型错误',
      '{"threads":[{"id":"t1","title":"标题","createdAt":"a","updatedAt":"b","messages":[{"id":"m1","role":"assistant","content":"x","status":"error","createdAt":"a","errorMessage":42}]}],"activeThreadId":null}'
    ],
    ['内容为 null', 'null'],
    ['内容为数组', '[]']
  ])('非法结构（%s）同样先备份原始字节再重置为空状态', async (_label, raw) => {
    const scope = scopeFor('exam', 'ws-invalid-shape');
    const filePath = threadsFilePath(dataRoot, scope);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, raw, 'utf8');

    const warnings: string[] = [];
    const repo = makeRepo(dataRoot, { onWarning: (warning) => warnings.push(warning) });

    await expect(repo.read(scope)).resolves.toEqual(EMPTY_STATE);

    const backups = await listBackupNames(dataRoot, scope);
    expect(backups).toEqual(['threads.json.bak-2026-12-22T09-00-00-000Z']);
    const backupPath = path.join(path.dirname(filePath), backups[0]!);
    expect(await fs.readFile(backupPath, 'utf8')).toBe(raw);
    expect(await fs.readFile(filePath, 'utf8')).toBe(EMPTY_STATE_RAW);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(backupPath);
  });

  it('合法结构保留已知可选字段、丢弃未知字段，省略 activeThreadId 归一为 null', async () => {
    const scope = scopeFor('exam', 'ws-valid-shape');
    const filePath = threadsFilePath(dataRoot, scope);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const stored = {
      threads: [
        {
          id: 't1',
          title: '标题',
          createdAt: 'a',
          updatedAt: 'b',
          messages: [
            {
              id: 'm1',
              role: 'assistant',
              status: 'stopped',
              content: '',
              createdAt: 'c',
              attempt: 2,
              replyToMessageId: 'm0',
              errorCode: 'auth',
              errorMessage: '鉴权失败',
              customOptionalField: 'dropped'
            }
          ],
          extraThreadField: true
        }
      ]
    };
    await fs.writeFile(filePath, `${JSON.stringify(stored, null, 2)}\n`, 'utf8');

    const warnings: string[] = [];
    const repo = makeRepo(dataRoot, { onWarning: (warning) => warnings.push(warning) });
    const state = await repo.read(scope);

    expect(state).toEqual({
      threads: [
        {
          id: 't1',
          title: '标题',
          createdAt: 'a',
          updatedAt: 'b',
          messages: [
            {
              id: 'm1',
              role: 'assistant',
              status: 'stopped',
              content: '',
              createdAt: 'c',
              attempt: 2,
              replyToMessageId: 'm0',
              errorCode: 'auth',
              errorMessage: '鉴权失败'
            }
          ]
        }
      ],
      activeThreadId: null
    });
    expect(state.threads[0]).not.toHaveProperty('extraThreadField');
    expect(state.threads[0]!.messages[0]).not.toHaveProperty('customOptionalField');
    expect(warnings).toEqual([]);
    expect(await listBackupNames(dataRoot, scope)).toEqual([]);
  });

  it('写入时同样按严格结构丢弃未知字段并保留已知可选字段', async () => {
    const scope = scopeFor('exam', 'ws-strict-write');
    const repo = makeRepo(dataRoot);
    const withUnknown = {
      threads: [
        {
          ...makeThread('thread-strict', '严格写入'),
          extraThreadField: 'dropped',
          messages: [
            {
              ...makeMessage('m-strict', {
                role: 'assistant',
                status: 'error',
                attempt: 3,
                replyToMessageId: 'm-user',
                errorCode: 'network',
                errorMessage: '网络错误'
              }),
              unknownMessageField: 42
            }
          ]
        }
      ],
      activeThreadId: 'thread-strict',
      unknownTopLevelField: true
    } as unknown as ChatThreadState;

    await repo.write(scope, withUnknown);
    const raw = JSON.parse(
      await fs.readFile(threadsFilePath(dataRoot, scope), 'utf8')
    ) as ChatThreadState;
    expect(raw).toEqual({
      threads: [
        {
          id: 'thread-strict',
          title: '严格写入',
          createdAt: '2026-12-22T08:00:00.000Z',
          updatedAt: '2026-12-22T08:30:00.000Z',
          messages: [
            {
              id: 'm-strict',
              role: 'assistant',
              content: '导数是什么？',
              status: 'error',
              createdAt: '2026-12-22T08:01:00.000Z',
              attempt: 3,
              replyToMessageId: 'm-user',
              errorCode: 'network',
              errorMessage: '网络错误'
            }
          ]
        }
      ],
      activeThreadId: 'thread-strict'
    });
    expect(raw).not.toHaveProperty('unknownTopLevelField');
  });

  it('备份文件冲突或重复损坏时使用 -1/-2 后缀，绝不覆盖已有备份', async () => {
    const scope = scopeFor('exam', 'ws-collision');
    const filePath = threadsFilePath(dataRoot, scope);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const baseBackup = `${filePath}.bak-2026-12-22T09-00-00-000Z`;
    await fs.writeFile(baseBackup, '已有备份', 'utf8');

    const warnings: string[] = [];
    const repo = makeRepo(dataRoot, { onWarning: (warning) => warnings.push(warning) });
    const raw1 = Buffer.from('{ first corrupt', 'utf8');
    await fs.writeFile(filePath, raw1);

    await expect(repo.read(scope)).resolves.toEqual(EMPTY_STATE);
    expect(await fs.readFile(baseBackup, 'utf8')).toBe('已有备份');
    expect(await fs.readFile(`${baseBackup}-1`)).toEqual(raw1);
    expect(await fs.readFile(filePath, 'utf8')).toBe(EMPTY_STATE_RAW);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`${baseBackup}-1`);

    const raw2 = Buffer.from('[ second corrupt', 'utf8');
    await fs.writeFile(filePath, raw2);

    await expect(repo.read(scope)).resolves.toEqual(EMPTY_STATE);
    expect(await fs.readFile(baseBackup, 'utf8')).toBe('已有备份');
    expect(await fs.readFile(`${baseBackup}-1`)).toEqual(raw1);
    expect(await fs.readFile(`${baseBackup}-2`)).toEqual(raw2);
    expect(await fs.readFile(filePath, 'utf8')).toBe(EMPTY_STATE_RAW);
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toContain(`${baseBackup}-2`);
  });

  it.each([
    ['作用域为 null', null as unknown as ChatScope],
    ['模式非法', { mode: 'review' as ChatScope['mode'], workspaceId: 'ws-1' }],
    ['workspaceId 为空', scopeFor('exam', '')],
    ['workspaceId 含路径穿越', scopeFor('exam', '../escape')],
    ['workspaceId 含斜杠', scopeFor('exam', 'a/b')],
    ['workspaceId 含反斜杠', scopeFor('exam', 'a\\b')],
    ['workspaceId 以点开头', scopeFor('exam', '.hidden')],
    ['workspaceId 含空格', scopeFor('exam', 'ws 1')],
    ['workspaceId 超长', scopeFor('exam', `${'a'.repeat(128)}b`)]
  ])('非法作用域（%s）读取与写入都抛出可读中文错误且不触碰磁盘或钩子', async (_label, scope) => {
    const beforeWrite = vi.fn(() => {
      throw new Error('hook should not run');
    });
    const repo = makeRepo(dataRoot, { hooks: { beforeWrite } });

    await expect(repo.read(scope)).rejects.toThrow(/[\u4e00-\u9fff]/);
    await expect(repo.write(scope, EMPTY_STATE)).rejects.toThrow(/[\u4e00-\u9fff]/);
    expect(beforeWrite).not.toHaveBeenCalled();
    expect(await pathExists(path.join(dataRoot, 'workspaces'))).toBe(false);
    expect(await pathExists(path.join(dataRoot, 'escape'))).toBe(false);
  });

  it('beforeWrite 钩子抛错时原文件保持不变且新状态不落盘', async () => {
    const scope = scopeFor('exam', 'ws-hook-failure');
    const initial = sampleState();
    const filePath = threadsFilePath(dataRoot, scope);
    await makeRepo(dataRoot).write(scope, initial);
    const beforeRaw = await fs.readFile(filePath, 'utf8');

    const failing = makeRepo(dataRoot, {
      hooks: {
        beforeWrite: () => {
          throw new Error('模拟写入失败');
        }
      }
    });
    const next: ChatThreadState = {
      threads: [makeThread('thread-next', '不应该写入')],
      activeThreadId: 'thread-next'
    };

    await expect(failing.write(scope, next)).rejects.toThrow('模拟写入失败');
    expect(await fs.readFile(filePath, 'utf8')).toBe(beforeRaw);
    await expect(makeRepo(dataRoot).read(scope)).resolves.toEqual(initial);
  });

  it('原子写入失败时旧文件保持不变且不残留临时文件', async () => {
    const scope = scopeFor('exam', 'ws-atomic-failure');
    const initial = sampleState();
    const repo = makeRepo(dataRoot);
    await repo.write(scope, initial);
    const filePath = threadsFilePath(dataRoot, scope);
    const beforeRaw = await fs.readFile(filePath, 'utf8');

    const originalRename = fs.rename.bind(fs);
    const renameSpy = vi.spyOn(fs, 'rename').mockImplementation((async (
      from: Parameters<typeof fs.rename>[0],
      to: Parameters<typeof fs.rename>[1]
    ) => {
      if (typeof to === 'string' && to === filePath) {
        const error = new Error('EACCES: permission denied') as NodeJS.ErrnoException;
        error.code = 'EACCES';
        throw error;
      }
      return originalRename(from, to);
    }) as typeof fs.rename);

    try {
      const next: ChatThreadState = {
        threads: [makeThread('thread-failed', '失败写入')],
        activeThreadId: null
      };
      await expect(repo.write(scope, next)).rejects.toThrow();
    } finally {
      renameSpy.mockRestore();
    }

    expect(await fs.readFile(filePath, 'utf8')).toBe(beforeRaw);
    await expect(makeRepo(dataRoot).read(scope)).resolves.toEqual(initial);
    expect(await fs.readdir(path.dirname(filePath))).toEqual(['threads.json']);
  });

  it.each([
    ['threads 非数组', { threads: 'nope', activeThreadId: null }],
    [
      '消息 role 非法',
      {
        threads: [
          {
            ...makeThread('thread-invalid', '非法'),
            messages: [
              {
                ...makeMessage('m-invalid'),
                role: 'system'
              }
            ]
          }
        ],
        activeThreadId: null
      }
    ],
    ['activeThreadId 类型非法', { threads: [], activeThreadId: 123 }]
  ])('写入非法状态（%s）时拒绝且不修改已有文件、不调用钩子', async (_label, invalid) => {
    const scope = scopeFor('exam', 'ws-invalid-write');
    const initial = sampleState();
    const filePath = threadsFilePath(dataRoot, scope);
    await makeRepo(dataRoot).write(scope, initial);
    const beforeRaw = await fs.readFile(filePath, 'utf8');

    const beforeWrite = vi.fn();
    const repo = makeRepo(dataRoot, { hooks: { beforeWrite } });
    await expect(
      repo.write(scope, invalid as unknown as ChatThreadState)
    ).rejects.toThrow(/[\u4e00-\u9fff]/);

    expect(beforeWrite).not.toHaveBeenCalled();
    expect(await fs.readFile(filePath, 'utf8')).toBe(beforeRaw);
  });

  it('非 ENOENT 的读取 IO 错误直接抛出，不当作损坏覆盖也不创建新备份', async () => {
    const scope = scopeFor('exam', 'ws-io-error');
    const filePath = threadsFilePath(dataRoot, scope);
    await fs.mkdir(filePath, { recursive: true });

    const repo = makeRepo(dataRoot);
    await expect(repo.read(scope)).rejects.toThrow();
    expect((await fs.stat(filePath)).isDirectory()).toBe(true);
    expect(await listBackupNames(dataRoot, scope)).toEqual([]);
  });
});
