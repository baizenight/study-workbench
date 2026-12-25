// Ticket 03c 真机验收用本地 OpenAI 兼容流式服务：只监听 127.0.0.1，不访问外网、不需要真实 API Key。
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

function buildChunks(model, index) {
  return [
    `模型 ${model} 已收到第 ${index} 轮请求：`,
    `历史消息 ${index} 条，`,
    '本地模拟流式回答完成。'
  ];
}

export async function startMockOpenAiServer({ onRequest, roundIndex } = {}) {
  const requests = [];
  const sockets = new Set();
  let requestCounter = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
      return;
    }
    let payload;
    try {
      payload = JSON.parse(await readBody(req));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'invalid json' } }));
      return;
    }
    const model = typeof payload.model === 'string' ? payload.model : '';
    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    requestCounter += 1;
    const record = {
      index: requestCounter,
      path: url.pathname,
      model,
      stream: payload.stream === true,
      messageCount: messages.length,
      messages: messages.map((item) => ({
        role: item?.role,
        content: typeof item?.content === 'string' ? item.content : ''
      })),
      authorizationPresent: typeof req.headers.authorization === 'string'
    };
    requests.push(record);
    onRequest?.(record);

    // 默认按服务收到的请求数编号（chat-model 验证的既有契约）。
    // 需要区分灵感/对话的调用方可传 roundIndex，按本轮用户消息数等自定义编号。
    const responseRound =
      typeof roundIndex === 'function' ? roundIndex({ messages, requestIndex: requestCounter, model }) : requestCounter;
    const chunkTexts = buildChunks(model, responseRound);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    });
    const base = {
      id: `chatcmpl-mock-${requestCounter}`,
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model
    };
    let cancelled = false;
    const timers = [];
    req.on('close', () => {
      cancelled = true;
      for (const timer of timers) clearTimeout(timer);
    });
    const send = (delta, finishReason = null) => {
      if (cancelled || res.destroyed) return;
      writeSseEvent(res, {
        ...base,
        choices: [{ index: 0, delta, finish_reason: finishReason }]
      });
    };
    send({ role: 'assistant', content: '' });
    chunkTexts.forEach((chunk, chunkIndex) => {
      const timer = setTimeout(() => {
        if (cancelled || res.destroyed) return;
        send({ content: chunk });
        if (chunkIndex === chunkTexts.length - 1) {
          send({}, 'stop');
          res.write('data: [DONE]\n\n');
          res.end();
        }
      }, 25 * (chunkIndex + 1));
      timers.push(timer);
    });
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
