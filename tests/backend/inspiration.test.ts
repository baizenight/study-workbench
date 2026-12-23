import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEmptyInspirationSnapshot,
  type InspirationItem,
  type InspirationSnapshot,
  type InspirationSource
} from '../../src/shared/inspiration';
import { createEmptyTimerSnapshot, toLocalDateKey } from '../../src/shared/timer';
import { openPresetStore, type PresetStore } from '../../src/main/backend/preset-store';
import { InspirationError } from '../../src/main/backend/inspiration-errors';
import { parseInspirationItems } from '../../src/main/backend/inspiration-parser';
import { buildInspirationPrompt } from '../../src/main/backend/inspiration-prompt';
import { resolveInspirationSource } from '../../src/main/backend/inspiration-source';
import {
  createMockInspirationModelClient,
  createProviderInspirationModelClient,
  type InspirationModelRequest
} from '../../src/main/backend/inspiration-model-client';
import {
  openInspirationService,
  type InspirationModelResolution,
  type InspirationServiceOptions
} from '../../src/main/backend/inspiration-service';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

function makeItems(count: number, prefix = '概念'): InspirationItem[] {
  return Array.from({ length: count }, (_, index) => ({
    term: `${prefix}${index + 1}`,
    explanation: `这是第 ${index + 1} 条一句话解释。`
  }));
}

const ITEMS_4 = makeItems(4);
const SOURCE_TIMER: InspirationSource = { kind: 'timer-subjects', labels: ['微积分', '线性代数'] };
const MODEL_AVAILABLE: InspirationModelResolution = {
  status: 'model',
  model: {
    name: '测试模型',
    providerTemplateId: 'ollama',
    baseUrl: 'http://localhost:11434/v1',
    model: 'mock-model',
    apiKey: null
  }
};

describe('每日灵感解析与提示词', () => {
  it('解析 JSON 数组、代码围栏与 { items } 包装，并清洗空白、去重、截断到 5 条', () => {
    const raw = [
      '```json',
      JSON.stringify([
        { term: '  边际效用  ', explanation: ' 新增\n满足感递减 ' },
        { term: '边际效用', explanation: '重复条目应被忽略' },
        { term: '', explanation: '缺少名词' },
        { term: '机会成本', explanation: '放弃的最高价值用途' },
        { term: '元认知', explanation: '对思考的觉察' },
        { term: '间隔重复', explanation: '分散复习' },
        { term: '提取练习', explanation: '主动回忆' },
        { term: '第六条', explanation: '超过上限应截断' }
      ]),
      '```'
    ].join('\n');
    const parsed = parseInspirationItems(raw);
    expect(parsed).toHaveLength(5);
    expect(parsed[0]).toEqual({ term: '边际效用', explanation: '新增 满足感递减' });
    expect(parsed.some((item) => item.term === '第六条')).toBe(false);

    const wrapped = parseInspirationItems(
      `以下是结果：${JSON.stringify({ items: makeItems(3) })} 希望有帮助。`
    );
    expect(wrapped).toHaveLength(3);
  });

  it('格式异常、空结果与不足 3 条给出可读错误', () => {
    expect(() => parseInspirationItems('   ')).toThrowError(
      expect.objectContaining({ code: 'empty', message: '模型没有返回灵感内容，请重试' })
    );
    expect(() => parseInspirationItems('not json at all')).toThrowError(
      expect.objectContaining({ code: 'invalid-response' })
    );
    expect(() => parseInspirationItems(JSON.stringify({ foo: [] }))).toThrowError(
      expect.objectContaining({ code: 'invalid-response' })
    );
    expect(() => parseInspirationItems(JSON.stringify([]))).toThrowError(
      expect.objectContaining({ code: 'empty' })
    );
    expect(() => parseInspirationItems(JSON.stringify(makeItems(2)))).toThrowError(
      expect.objectContaining({ code: 'invalid-count', message: expect.stringContaining('不足 3 条') })
    );
  });

  it('提示词包含取材信息与防注入约束', () => {
    const prompt = buildInspirationPrompt({
      kind: 'recent-preset',
      labels: ['数学'],
      detail: '定义先行'
    });
    expect(prompt.system).toContain('JSON');
    expect(prompt.system).toContain('不可信数据');
    expect(prompt.user).toContain('最近使用的备考预设：数学');
    expect(prompt.user).toContain('预设说明：定义先行');
    const timerPrompt = buildInspirationPrompt(SOURCE_TIMER);
    expect(timerPrompt.user).toContain('最近 7 天计时科目：微积分、线性代数');
  });
});

describe('每日灵感取材规则', () => {
  let dataRoot: string;
  let presetStore: PresetStore;

  beforeEach(async () => {
    dataRoot = await createTempDir();
    presetStore = await openPresetStore({ dataRoot });
  });

  afterEach(async () => {
    await presetStore.dispose();
    await removeTempDir(dataRoot);
  });

  function record(
    id: string,
    subjectId: string,
    subjectName: string,
    date: Date,
    endedOffsetMinutes = 0
  ) {
    const startedAt = date.toISOString();
    const endedAt = new Date(date.getTime() + 10 * 60_000 + endedOffsetMinutes * 60_000).toISOString();
    return {
      id,
      subjectId,
      subjectName,
      mode: 'pomodoro' as const,
      startedAt,
      endedAt,
      effectiveSeconds: 600,
      date: toLocalDateKey(date)
    };
  }

  it('优先取最近 7 天计时科目，排除过期记录并保留已删除科目后缀', async () => {
    const now = new Date(2026, 11, 23, 10, 0, 0);
    const snapshot = createEmptyTimerSnapshot();
    snapshot.subjects = [
      { id: 's1', name: '微积分', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
    ];
    snapshot.records = [
      record('r-old', 's-old', '过期科目', new Date(2026, 11, 10, 9, 0, 0)),
      record('r1', 's1', '微积分', new Date(2026, 11, 23, 9, 0, 0)),
      record('r2', 's2', '线性代数', new Date(2026, 11, 22, 9, 0, 0)),
      record('r3', 's1', '微积分', new Date(2026, 11, 20, 9, 0, 0))
    ];
    const source = await resolveInspirationSource({
      dataRoot,
      now: () => now,
      getTimerSnapshot: () => snapshot,
      getPreset: (id) => presetStore.getPreset(id)
    });
    expect(source).toEqual({ kind: 'timer-subjects', labels: ['微积分', '线性代数（已删除）'] });
  });

  it('没有近 7 天记录时取最近使用过的备考预设，再回退默认预设', async () => {
    const now = new Date(2026, 11, 23, 10, 0, 0);
    const snapshot = createEmptyTimerSnapshot();
    snapshot.records = [record('old', 's1', '微积分', new Date(2026, 11, 1, 9, 0, 0))];

    const beforeThreads = await resolveInspirationSource({
      dataRoot,
      now: () => now,
      getTimerSnapshot: () => snapshot,
      getPreset: (id) => presetStore.getPreset(id)
    });
    expect(beforeThreads.kind).toBe('default-preset');
    expect(beforeThreads.labels).toEqual(['通用']);

    const threadsDir = path.join(dataRoot, 'workspaces', 'exam', 'ws-1', 'threads');
    await fs.mkdir(threadsDir, { recursive: true });
    await fs.writeFile(
      path.join(threadsDir, 'threads.json'),
      JSON.stringify({
        threads: [
          {
            id: 't1',
            title: '线代复习',
            createdAt: '2026-12-20T09:00:00.000Z',
            updatedAt: '2026-12-20T09:00:00.000Z',
            presetId: 'builtin-language',
            messages: []
          },
          {
            id: 't2',
            title: '高数复习',
            createdAt: '2026-12-22T09:00:00.000Z',
            updatedAt: '2026-12-22T09:00:00.000Z',
            presetId: 'builtin-math',
            messages: []
          }
        ],
        activeThreadId: 't2'
      }),
      'utf8'
    );
    const recent = await resolveInspirationSource({
      dataRoot,
      now: () => now,
      getTimerSnapshot: () => snapshot,
      getPreset: (id) => presetStore.getPreset(id)
    });
    expect(recent.kind).toBe('recent-preset');
    expect(recent.labels).toEqual(['数学']);
    expect(recent.detail).toBe('定义与公式先行，完整推导与例题不跳步');

    await fs.writeFile(
      path.join(threadsDir, 'threads.json'),
      JSON.stringify({
        threads: [
          {
            id: 't3',
            title: '未知预设',
            createdAt: '2026-12-22T09:00:00.000Z',
            updatedAt: '2026-12-22T09:00:00.000Z',
            presetId: 'custom-deleted',
            messages: []
          }
        ],
        activeThreadId: 't3'
      }),
      'utf8'
    );
    const fallback = await resolveInspirationSource({
      dataRoot,
      now: () => now,
      getTimerSnapshot: () => snapshot,
      getPreset: (id) => presetStore.getPreset(id)
    });
    expect(fallback.kind).toBe('default-preset');
    expect(fallback.labels).toEqual(['通用']);
  });
});

describe('每日灵感真实模型客户端', () => {
  const baseConfig = {
    name: '测试',
    baseUrl: 'https://example.test/v1',
    model: 'gpt-test'
  };
  const requestBody = {
    config: {
      ...baseConfig,
      providerTemplateId: 'openai' as const,
      apiKey: 'sk-secret'
    },
    systemPrompt: 'system-prompt',
    userPrompt: 'user-prompt'
  };

  it('按 OpenAI 兼容协议发送非流式请求并提取助手文本', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(ITEMS_4) } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const client = createProviderInspirationModelClient({ fetchImpl: fetchImpl as unknown as typeof fetch });
    const text = await client.generate(requestBody);
    expect(JSON.parse(text)).toEqual(ITEMS_4);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.test/v1/chat/completions');
    expect(init.redirect).toBe('manual');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk-secret');
    const body = JSON.parse(String(init.body)) as {
      model: string;
      stream: boolean;
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.model).toBe('gpt-test');
    expect(body.stream).toBe(false);
    expect(body.messages.map((message) => message.role)).toEqual(['system', 'user']);
  });

  it('按 Anthropic Messages 协议发送请求并拼接文本块', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          content: [
            { type: 'text', text: '["a"' },
            { type: 'text', text: ':1]' }
          ]
        }),
        { status: 200 }
      )
    );
    const client = createProviderInspirationModelClient({ fetchImpl: fetchImpl as unknown as typeof fetch });
    const text = await client.generate({
      ...requestBody,
      config: {
        name: 'Anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        model: 'claude-test',
        providerTemplateId: 'anthropic',
        apiKey: 'sk-ant-secret'
      }
    });
    expect(text).toBe('["a":1]');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-ant-secret');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(String(init.body)) as { system: string; messages: unknown[] };
    expect(body.system).toBe('system-prompt');
    expect(body.messages).toHaveLength(1);
  });

  it('映射 HTTP 状态、重定向、非预期响应与空内容为可读错误', async () => {
    const run = async (status: number, body = '{}') => {
      const client = createProviderInspirationModelClient({
        fetchImpl: (async () => new Response(body, { status })) as unknown as typeof fetch
      });
      await client.generate(requestBody);
    };
    await expect(run(401)).rejects.toMatchObject({ code: 'auth' });
    await expect(run(429)).rejects.toMatchObject({ code: 'rate-limited' });
    await expect(run(500)).rejects.toMatchObject({ code: 'server-error' });
    await expect(run(404)).rejects.toMatchObject({ code: 'model-not-found' });
    await expect(run(302)).rejects.toMatchObject({
      code: 'request-failed',
      message: expect.stringContaining('重定向')
    });

    const invalidJson = createProviderInspirationModelClient({
      fetchImpl: (async () => new Response('not-json', { status: 200 })) as unknown as typeof fetch
    });
    await expect(invalidJson.generate(requestBody)).rejects.toMatchObject({ code: 'invalid-response' });

    const wrongShape = createProviderInspirationModelClient({
      fetchImpl: (async () => new Response('{"foo":1}', { status: 200 })) as unknown as typeof fetch
    });
    await expect(wrongShape.generate(requestBody)).rejects.toMatchObject({ code: 'invalid-response' });

    const blank = createProviderInspirationModelClient({
      fetchImpl: (async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: '   ' } }] }), { status: 200 })) as unknown as typeof fetch
    });
    await expect(blank.generate(requestBody)).rejects.toMatchObject({ code: 'empty' });

    const noKey = createProviderInspirationModelClient({ fetchImpl: vi.fn() as unknown as typeof fetch });
    await expect(
      noKey.generate({ ...requestBody, config: { ...requestBody.config, apiKey: '' } })
    ).rejects.toMatchObject({ code: 'invalid-config', message: '请先填写 API Key' });
  });

  it('处理网络错误、超时、外部取消与已取消信号', async () => {
    const network = createProviderInspirationModelClient({
      fetchImpl: (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch
    });
    await expect(network.generate(requestBody)).rejects.toMatchObject({ code: 'network' });

    const hangingFetch = ((_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      })) as unknown as typeof fetch;
    const timeoutClient = createProviderInspirationModelClient({ fetchImpl: hangingFetch, timeoutMs: 10 });
    await expect(timeoutClient.generate(requestBody)).rejects.toMatchObject({ code: 'timeout' });

    const abortClient = createProviderInspirationModelClient({ fetchImpl: hangingFetch });
    const controller = new AbortController();
    const pending = abortClient.generate({ ...requestBody, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      abortClient.generate({ ...requestBody, signal: preAborted.signal })
    ).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('离线 mock 客户端返回可解析的 4 条灵感', async () => {
    const client = createMockInspirationModelClient();
    const raw = await client.generate(requestBody);
    expect(parseInspirationItems(raw)).toHaveLength(4);
  });
});

describe('每日灵感服务与缓存', () => {
  let dataRoot: string;
  const fixedNow = new Date(2026, 11, 23, 10, 0, 0);

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  function createService(overrides: Partial<InspirationServiceOptions> & {
    generate?: (request: InspirationModelRequest) => Promise<string> | string;
  } = {}) {
    const generateImpl =
      overrides.generate ??
      (async () => JSON.stringify(ITEMS_4));
    const generate = vi.fn(
      async (request: InspirationModelRequest): Promise<string> =>
        await generateImpl(request)
    );
    let currentNow = overrides.now?.() ?? fixedNow;
    const service = openInspirationService({
      dataRoot,
      now: () => currentNow,
      resolveModel: overrides.resolveModel ?? (async () => MODEL_AVAILABLE),
      resolveSource: overrides.resolveSource ?? (async () => SOURCE_TIMER),
      modelClient: { generate },
      onWarning: overrides.onWarning,
      hooks: overrides.hooks
    });
    return {
      service,
      generate,
      setNow: (date: Date) => {
        currentNow = date;
      }
    };
  }

  it('每日首次生成并写入缓存；同日重复打开与重建服务不重复调用模型', async () => {
    const first = createService();
    const service = await first.service;
    const ready = await service.getDailyInspiration();
    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') return;
    expect(ready.snapshot.dateKey).toBe('2026-12-23');
    expect(ready.snapshot.items).toEqual(ITEMS_4);
    expect(ready.snapshot.source).toEqual(SOURCE_TIMER);
    expect(ready.snapshot.modelName).toBe('测试模型');
    expect(first.generate).toHaveBeenCalledTimes(1);
    const request = first.generate.mock.calls[0]?.[0];
    expect(request?.userPrompt).toContain('微积分、线性代数');

    const cacheFile = path.join(dataRoot, 'inspiration.json');
    const cached = JSON.parse(await fs.readFile(cacheFile, 'utf8')) as {
      version: number;
      dateKey: string;
      items: InspirationItem[];
    };
    expect(cached.version).toBe(1);
    expect(cached.dateKey).toBe('2026-12-23');
    expect(cached.items).toEqual(ITEMS_4);

    expect(await service.getDailyInspiration()).toMatchObject({ status: 'ready' });
    expect(first.generate).toHaveBeenCalledTimes(1);
    await service.dispose();

    const reopened = createService();
    const secondService = await reopened.service;
    const fromCache = await secondService.getDailyInspiration();
    expect(fromCache.status).toBe('ready');
    expect(reopened.generate).not.toHaveBeenCalled();
    await secondService.dispose();
  });

  it('跨日重新生成；换一批更新缓存内容与时间', async () => {
    let counter = 0;
    const { service: pending, generate, setNow } = createService({
      generate: async () => {
        counter += 1;
        return JSON.stringify(makeItems(4, `批次${counter}-`));
      }
    });
    const service = await pending;
    const first = await service.getDailyInspiration();
    expect(first.status).toBe('ready');
    if (first.status !== 'ready') return;
    expect(first.snapshot.items[0]?.term).toBe('批次1-1');

    const refreshed = await service.refreshDailyInspiration();
    expect(refreshed.status).toBe('ready');
    if (refreshed.status !== 'ready') return;
    expect(refreshed.snapshot.items[0]?.term).toBe('批次2-1');
    expect(generate).toHaveBeenCalledTimes(2);
    const cached = JSON.parse(
      await fs.readFile(path.join(dataRoot, 'inspiration.json'), 'utf8')
    ) as InspirationSnapshot;
    expect(cached.items[0]?.term).toBe('批次2-1');

    setNow(new Date(2026, 11, 24, 8, 0, 0));
    const nextDay = await service.getDailyInspiration();
    expect(nextDay.status).toBe('ready');
    if (nextDay.status !== 'ready') return;
    expect(nextDay.snapshot.dateKey).toBe('2026-12-24');
    expect(generate).toHaveBeenCalledTimes(3);
    await service.dispose();
  });

  it('未配置可用模型时返回配置引导，不调用模型也不写缓存', async () => {
    const { service: pending, generate } = createService({
      resolveModel: async () => ({ status: 'unavailable', message: '尚未配置默认模型，请先配置' })
    });
    const service = await pending;
    const response = await service.getDailyInspiration();
    expect(response).toMatchObject({
      status: 'needs-model',
      message: '尚未配置默认模型，请先配置',
      snapshot: { dateKey: '2026-12-23', items: [] }
    });
    expect(generate).not.toHaveBeenCalled();
    await expect(fs.access(path.join(dataRoot, 'inspiration.json'))).rejects.toThrow();
    await service.dispose();
  });

  it('并发读取与换一批共享同一次进行中的生成', async () => {
    let resolveGeneration: ((value: string) => void) | null = null;
    const generate = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveGeneration = resolve;
        })
    );
    const service = await openInspirationService({
      dataRoot,
      now: () => fixedNow,
      resolveModel: async () => MODEL_AVAILABLE,
      resolveSource: async () => SOURCE_TIMER,
      modelClient: { generate }
    });
    const first = service.getDailyInspiration();
    const second = service.getDailyInspiration();
    const third = service.refreshDailyInspiration();
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
    resolveGeneration!(JSON.stringify(ITEMS_4));
    const results = await Promise.all([first, second, third]);
    expect(results.every((result) => result.status === 'ready')).toBe(true);
    expect(generate).toHaveBeenCalledTimes(1);
    await service.dispose();
  });

  it('取消生成返回可读错误并保留已有缓存，随后可重试成功', async () => {
    let aborted = false;
    let mode: 'success' | 'hang' = 'success';
    const generate = vi.fn(
      (request: InspirationModelRequest) =>
        new Promise<string>((resolve, reject) => {
          if (mode === 'success') {
            resolve(JSON.stringify(ITEMS_4));
            return;
          }
          request.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new InspirationError('cancelled', '生成已取消，请重试'));
          });
        })
    );
    const service = await openInspirationService({
      dataRoot,
      now: () => fixedNow,
      resolveModel: async () => MODEL_AVAILABLE,
      resolveSource: async () => SOURCE_TIMER,
      modelClient: { generate }
    });
    const initial = await service.getDailyInspiration();
    expect(initial.status).toBe('ready');

    mode = 'hang';
    const pending = service.refreshDailyInspiration();
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
    await service.cancelGeneration();
    const cancelled = await pending;
    expect(cancelled).toMatchObject({
      status: 'error',
      code: 'cancelled',
      message: '生成已取消，请重试',
      snapshot: { items: ITEMS_4 }
    });
    expect(aborted).toBe(true);

    mode = 'success';
    const retried = await service.refreshDailyInspiration();
    expect(retried.status).toBe('ready');
    await service.dispose();
  });

  it('模型失败/格式异常保持已有内容并可恢复，首次失败不写缓存', async () => {
    let responseText = 'not json';
    const generate = vi.fn(async () => responseText);
    const service = await openInspirationService({
      dataRoot,
      now: () => fixedNow,
      resolveModel: async () => MODEL_AVAILABLE,
      resolveSource: async () => SOURCE_TIMER,
      modelClient: { generate }
    });
    const failed = await service.getDailyInspiration();
    expect(failed).toMatchObject({ status: 'error', code: 'invalid-response', snapshot: null });
    await expect(fs.access(path.join(dataRoot, 'inspiration.json'))).rejects.toThrow();

    responseText = JSON.stringify(ITEMS_4);
    const recovered = await service.getDailyInspiration();
    expect(recovered.status).toBe('ready');

    responseText = JSON.stringify(makeItems(2));
    const tooFew = await service.refreshDailyInspiration();
    expect(tooFew).toMatchObject({
      status: 'error',
      code: 'invalid-count',
      snapshot: { items: ITEMS_4 }
    });
    const cached = JSON.parse(
      await fs.readFile(path.join(dataRoot, 'inspiration.json'), 'utf8')
    ) as InspirationSnapshot;
    expect(cached.items).toEqual(ITEMS_4);
    await service.dispose();
  });

  it('忽略损坏缓存并告警；写入失败返回可读错误', async () => {
    await fs.writeFile(path.join(dataRoot, 'inspiration.json'), '{broken', 'utf8');
    const warnings: string[] = [];
    const generate = vi.fn(async () => JSON.stringify(ITEMS_4));
    const corrupted = await openInspirationService({
      dataRoot,
      now: () => fixedNow,
      resolveModel: async () => MODEL_AVAILABLE,
      resolveSource: async () => SOURCE_TIMER,
      modelClient: { generate },
      onWarning: (warning) => warnings.push(warning)
    });
    expect(warnings.some((warning) => warning.includes('损坏'))).toBe(true);
    const regen = await corrupted.getDailyInspiration();
    expect(regen.status).toBe('ready');
    expect(generate).toHaveBeenCalledTimes(1);
    await corrupted.dispose();

    const failing = await openInspirationService({
      dataRoot: await createTempDir(),
      now: () => fixedNow,
      resolveModel: async () => MODEL_AVAILABLE,
      resolveSource: async () => SOURCE_TIMER,
      modelClient: { generate: async () => JSON.stringify(ITEMS_4) },
      hooks: {
        beforeWrite: async () => {
          throw new Error('disk full');
        }
      }
    });
    const writeFailed = await failing.getDailyInspiration();
    expect(writeFailed).toMatchObject({ status: 'error', code: 'write-failed', snapshot: null });
    expect(writeFailed.status === 'error' && writeFailed.message).toContain('写入本地缓存失败');
    await failing.dispose();
  });

  it('默认空快照构造器与空结果语义一致', () => {
    expect(createEmptyInspirationSnapshot('2026-12-23')).toEqual({
      dateKey: '2026-12-23',
      items: [],
      source: null,
      generatedAt: null,
      modelName: null
    });
  });
});
