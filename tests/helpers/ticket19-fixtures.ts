import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse
} from 'node:http';
import { vi } from 'vitest';
import type { ChatMessage, ChatScope } from '../../src/shared/chat';
import type { LibraryEntry } from '../../src/shared/library';
import { createDefaultBuiltinPresets, type Preset } from '../../src/shared/presets';
import {
  type AgentRuntimeModelConfig,
  type AgentRuntimeRequest,
  type AgentRuntimeTool
} from '../../src/main/backend/agent-runtime';
import { FileChatAttachmentStore } from '../../src/main/backend/attachment-store';
import {
  LIBRARY_SEARCH_TOOL_NAME,
  type ChatLibraryResolver
} from '../../src/main/backend/reference-retrieval';
import type { Ticket19Harness } from './ticket19-chat-harness';
import { createTempDir, removeTempDir } from './temp-dir';

export const NOW = '2026-12-24T00:00:00.000Z';

// 1x1 透明 PNG（真实 PNG 字节，便于证明多模态请求体编码）。
export const PNG_BYTES = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  )
);
export const PNG_BASE64 = Buffer.from(PNG_BYTES).toString('base64');

/* ------------------------------------------------------------------ */
/* 临时目录、harness 与清理                                            */
/* ------------------------------------------------------------------ */

const cleanups: Array<() => Promise<void>> = [];
const openServers: TestServer[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await createTempDir('ticket19-');
  cleanups.push(() => removeTempDir(dir));
  return dir;
}

function trackHarness(h: Ticket19Harness): Ticket19Harness {
  cleanups.push(() => h.dispose());
  return h;
}

/** 每个测试文件的 afterEach 调用：释放 harness、删除临时目录并关闭本地服务器。 */
export async function cleanupTicket19(): Promise<void> {
  vi.restoreAllMocks();
  const tasks = cleanups.splice(0).reverse();
  for (const task of tasks) {
    await task().catch(() => undefined);
  }
  const servers = openServers.splice(0);
  await Promise.all(servers.map((server) => server.close()));
}

function createCounter(prefix: string): () => string {
  let counter = 0;
  return () => `${prefix}_${(counter += 1)}`;
}

/* ------------------------------------------------------------------ */
/* 预设、资料库与附件存储 stub                                         */
/* ------------------------------------------------------------------ */

function presetMap(): Map<string, Preset> {
  const map = new Map<string, Preset>();
  for (const preset of createDefaultBuiltinPresets(NOW)) map.set(preset.id, preset);
  map.set('preset-no-search', {
    id: 'preset-no-search',
    name: '无检索',
    description: '关闭资料检索',
    icon: '禁',
    prompt: '请按步骤回答。',
    tools: ['drawing', 'artifact-write'],
    outputConstraints: {
      maxCharacters: null,
      contentLimits: '',
      style: '',
      mustInclude: [],
      mustAvoid: []
    },
    defaultModelConfigId: null,
    builtin: false,
    createdAt: NOW,
    updatedAt: NOW
  });
  return map;
}

function presetResolver(
  presets: Map<string, Preset> = presetMap()
): (presetId: string) => Promise<Preset | null> {
  return async (presetId: string) => presets.get(presetId) ?? null;
}

function libraryEntry(id: string, title: string): LibraryEntry {
  return {
    id,
    title,
    fileName: `${title}.md`,
    extension: '.md',
    type: 'md',
    size: 64,
    importedAt: NOW,
    updatedAt: NOW,
    digest: { status: 'done', updatedAt: NOW, summary: title }
  };
}

function libraryStub(
  entries: LibraryEntry[],
  digestByEntry: Record<string, string> = {}
): ChatLibraryResolver & { listCalls: number; readCalls: string[] } {
  const stub = {
    listCalls: 0,
    readCalls: [] as string[],
    async listEntries() {
      stub.listCalls += 1;
      return entries;
    },
    async readDigest(_scope: ChatScope, entryId: string) {
      stub.readCalls.push(entryId);
      return digestByEntry[entryId] ?? '# 资料\n\n未提供正文。';
    }
  };
  return stub;
}

function createStore(
  resolveWorkspaceRoot: (scope: ChatScope) => Promise<string>,
  makeId?: () => string
): FileChatAttachmentStore {
  return new FileChatAttachmentStore({
    resolveWorkspaceRoot,
    ...(makeId ? { makeId } : {})
  });
}

/* ------------------------------------------------------------------ */
/* 运行时调用控制与断言辅助                                            */
/* ------------------------------------------------------------------ */

async function finishCall(
  h: Ticket19Harness,
  index: number,
  text: string
): Promise<ChatMessage> {
  const call = await h.runtime.waitForCall(index);
  const assistantId = (await h.getSnapshot()).threads[0]!.messages.at(-1)!.id;
  call.push(text);
  call.finish();
  await h.events.waitFor(
    (event) =>
      event.type === 'message-updated' &&
      event.message.id === assistantId &&
      event.message.status === 'complete'
  );
  const snapshot = await h.getSnapshot();
  return snapshot.threads[0]!.messages.find((message) => message.id === assistantId)!;
}

async function failCall(
  h: Ticket19Harness,
  index: number,
  error: unknown
): Promise<ChatMessage> {
  const call = await h.runtime.waitForCall(index);
  const assistantId = (await h.getSnapshot()).threads[0]!.messages.at(-1)!.id;
  call.fail(error);
  await h.events.waitFor(
    (event) =>
      event.type === 'message-updated' &&
      event.message.id === assistantId &&
      event.message.status === 'error'
  );
  const snapshot = await h.getSnapshot();
  return snapshot.threads[0]!.messages.find((message) => message.id === assistantId)!;
}

async function createThread(h: Ticket19Harness, title = '测试线程'): Promise<string> {
  const created = await h.service.createThread({ ...h.scope, title });
  return created.activeThreadId!;
}

function findLibraryTool(request: AgentRuntimeRequest): AgentRuntimeTool | undefined {
  return request.tools?.find((tool) => tool.name === LIBRARY_SEARCH_TOOL_NAME);
}

interface LibrarySearchSource {
  entryId: string;
  title: string;
  fileName: string;
  locator: string;
  text: string;
}

async function runLibrarySearch(
  tool: AgentRuntimeTool,
  input: Record<string, unknown>
): Promise<{ untrusted: boolean; sources: LibrarySearchSource[] }> {
  const result = (await tool.execute(input)) as { output: unknown };
  return JSON.parse(String(result.output)) as {
    untrusted: boolean;
    sources: LibrarySearchSource[];
  };
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('预期 Promise 被拒绝，但它成功了');
}

/* ------------------------------------------------------------------ */
/* 本地 HTTP 服务（复用 ai-sdk-agent-runtime.test.ts 的模式）          */
/* ------------------------------------------------------------------ */

interface CapturedRequest {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface TestServer {
  baseUrl: string;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>
): Promise<TestServer> {
  const requests: CapturedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      Promise.resolve(handler(req, res, body)).catch(() => {
        res.destroy();
      });
    });
    req.on('error', () => {
      res.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('测试服务器未返回 TCP 端口');
  }
  let closed = false;
  const testServer: TestServer = {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => {
      if (closed) return Promise.resolve();
      closed = true;
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  };
  openServers.push(testServer);
  return testServer;
}

function openAiEvent(delta: Record<string, unknown>, finishReason: string | null = null): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-test',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'gpt-4o-mini',
    choices: [{ index: 0, delta, finish_reason: finishReason }]
  })}\n\n`;
}

function openAiStream(texts: readonly string[]): string {
  const first = texts[0] ?? '';
  const events = [openAiEvent({ role: 'assistant', content: first })];
  for (const text of texts.slice(1)) events.push(openAiEvent({ content: text }));
  events.push(openAiEvent({}, 'stop'));
  events.push('data: [DONE]\n\n');
  return events.join('');
}

function openAiModelConfig(
  baseUrl: string,
  overrides: Partial<AgentRuntimeModelConfig> = {}
): AgentRuntimeModelConfig {
  return {
    configId: 'cfg-openai',
    name: 'OpenAI 测试模型',
    providerTemplateId: 'openai',
    baseUrl: `${baseUrl}/v1`,
    model: 'gpt-4o-mini',
    apiKey: 'sk-test-SECRET-ticket19',
    ...overrides
  };
}

function runtimeRequest(
  model: AgentRuntimeModelConfig,
  messages: AgentRuntimeRequest['messages']
): AgentRuntimeRequest {
  return {
    threadId: 'thread-1',
    messages,
    attempt: 1,
    signal: new AbortController().signal,
    model,
    systemPrompt: '你是测试助手。'
  };
}

async function collectChunks(stream: AsyncIterable<string>): Promise<string[]> {
  const chunks: string[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

export {
  makeTempDir,
  trackHarness,
  createCounter,
  presetMap,
  presetResolver,
  libraryEntry,
  libraryStub,
  createStore,
  finishCall,
  failCall,
  createThread,
  findLibraryTool,
  runLibrarySearch,
  captureRejection,
  startServer,
  openAiEvent,
  openAiStream,
  openAiModelConfig,
  runtimeRequest,
  collectChunks
};
