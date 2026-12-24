// Ticket 19 真机验收用本机 OpenAI 兼容模拟服务：支持多模态消息体捕获与 library_search 工具调用回合。
import http from 'node:http';
import { writeSseEvent } from '../openai-mock/sse.mjs';

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function contentToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
    .join('\n');
}

function streamChunks(res, model, index, chunks) {
  const base = {
    id: `chatcmpl-t19-${index}`,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model
  };
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive'
  });
  let cancelled = false;
  const timers = [];
  const send = (delta, finishReason = null) => {
    if (cancelled || res.destroyed) return;
    writeSseEvent(res, { ...base, choices: [{ index: 0, delta, finish_reason: finishReason }] });
  };
  send({ role: 'assistant', content: '' });
  chunks.forEach((chunk, chunkIndex) => {
    const timer = setTimeout(() => {
      if (cancelled || res.destroyed) return;
      send({ content: chunk });
      if (chunkIndex === chunks.length - 1) {
        send({}, 'stop');
        res.write('data: [DONE]\n\n');
        res.end();
      }
    }, 20 * (chunkIndex + 1));
    timers.push(timer);
  });
  res.on('close', () => {
    cancelled = true;
    for (const timer of timers) clearTimeout(timer);
  });
}

function sendToolCall(res, model, index, args) {
  const base = {
    id: `chatcmpl-t19-${index}`,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model
  };
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive'
  });
  writeSseEvent(res, {
    ...base,
    choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }]
  });
  writeSseEvent(res, {
    ...base,
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: `call_t19_${index}`,
              type: 'function',
              function: { name: 'library_search', arguments: args }
            }
          ]
        },
        finish_reason: null
      }
    ]
  });
  writeSseEvent(res, {
    ...base,
    choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }]
  });
  res.write('data: [DONE]\n\n');
  res.end();
}

export async function startTicket19MockServer() {
  const requests = [];
  const sockets = new Set();
  let counter = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    let payload;
    try {
      payload = JSON.parse(await readBody(req));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    counter += 1;
    const model = typeof payload.model === 'string' ? payload.model : '';
    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    const toolNames = Array.isArray(payload.tools)
      ? payload.tools.map((tool) => tool?.function?.name ?? tool?.name).filter(Boolean)
      : [];
    const last = messages.at(-1);
    const hasToolResult = messages.some((message) => message?.role === 'tool');
    const bodyText = JSON.stringify(payload);
    const record = {
      index: counter,
      model,
      toolNames,
      hasLibrarySearchTool: toolNames.includes('library_search'),
      hasImageContentPart: messages.some(
        (message) =>
          Array.isArray(message?.content) &&
          message.content.some((part) => part?.type && part.type !== 'text')
      ),
      lastRole: last?.role ?? null,
      messages: messages.map((message) => ({
        role: message?.role,
        contentType: Array.isArray(message?.content) ? 'parts' : typeof message?.content,
        text: contentToText(message?.content)
      })),
      rawBody: bodyText
    };
    requests.push(record);

    if (record.hasLibrarySearchTool && !hasToolResult) {
      sendToolCall(res, model, counter, JSON.stringify({ query: '薄弱点' }));
      return;
    }
    if (hasToolResult) {
      streamChunks(res, model, counter, [
        '根据《学习档案》· 第 2 段：',
        '你的薄弱点是电磁感应。\n\n出处：\n- 《学习档案》· 第 2 段'
      ]);
      return;
    }
    streamChunks(res, model, counter, [`普通回答（第 ${counter} 轮）：`, '已完成。']);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}
