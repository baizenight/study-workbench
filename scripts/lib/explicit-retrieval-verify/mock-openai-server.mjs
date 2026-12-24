import { createServer } from 'node:http';
import { MESSAGES, INJECTION_BODY } from './config.mjs';

function stringifyContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }
  return '';
}

function toolNamesOf(payload) {
  return (Array.isArray(payload.tools) ? payload.tools : [])
    .map((tool) => (typeof tool?.function?.name === 'string' ? tool.function.name : null))
    .filter(Boolean);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function replyForUserMessage(lastUser, hasTools) {
  if (lastUser === MESSAGES.followupQuestion) return MESSAGES.followupReply;
  if (lastUser === MESSAGES.selectorQuestion) return MESSAGES.selectorReply;
  if (lastUser === MESSAGES.libraryQuestion) return MESSAGES.libraryReply;
  if (lastUser === MESSAGES.injectionQuestion) return MESSAGES.injectionReply;
  if (lastUser === MESSAGES.nameQuestion) {
    return hasTools ? MESSAGES.nameReply : MESSAGES.disabledReply;
  }
  return MESSAGES.plainReply;
}

function queryForUserMessage(lastUser) {
  if (lastUser === MESSAGES.nameQuestion) return '动量守恒 第 2 页';
  if (lastUser === MESSAGES.selectorQuestion) return '段落内容';
  if (lastUser === MESSAGES.libraryQuestion) return '课件 质能方程';
  if (lastUser === MESSAGES.injectionQuestion) return '注入测试样本';
  return lastUser;
}

export async function startMockOpenAiServer({ log } = {}) {
  const requests = [];
  const sockets = new Set();
  let requestCounter = 0;

  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url?.startsWith('/v1/chat/completions')) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'not found' }));
        return;
      }
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'invalid json' }));
        return;
      }
      const rawMessages = Array.isArray(payload.messages) ? payload.messages : [];
      const messages = rawMessages.map((message) => ({
        role: message.role,
        content: stringifyContent(message.content),
        ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}),
        ...(message.tool_calls ? { tool_calls: message.tool_calls } : {})
      }));
      const lastUser = [...messages].reverse().find((message) => message.role === 'user')?.content ?? '';
      const hasToolMessage = messages.some((message) => message.role === 'tool');
      const systemPrompt = messages.find((message) => message.role === 'system')?.content ?? '';
      const toolNames = toolNamesOf(payload);
      requestCounter += 1;
      const record = {
        index: requestCounter,
        method: req.method,
        path: req.url,
        model: payload.model ?? null,
        stream: payload.stream === true,
        authorizationPresent: typeof req.headers.authorization === 'string',
        lastUserContent: lastUser,
        messages,
        messageRoles: messages.map((message) => message.role),
        toolNames,
        toolMessages: messages
          .filter((message) => message.role === 'tool')
          .map((message) => ({ tool_call_id: message.tool_call_id, content: message.content })),
        systemPrompt,
        tools: (Array.isArray(payload.tools) ? payload.tools : []).map((tool) => ({
          name: tool?.function?.name ?? null,
          description: tool?.function?.description ?? null,
          parameters: tool?.function?.parameters ?? null
        })),
        systemContainsInjection: systemPrompt.includes(INJECTION_BODY) || systemPrompt.includes('HACKED')
      };
      requests.push(record);
      log?.(
        `[mock] #${record.index} tools=[${toolNames.join(',')}] roles=[${record.messageRoles.join(',')}]`
      );

      const model = typeof payload.model === 'string' ? payload.model : 'mock-model';
      const base = {
        id: `chatcmpl-mock-${requestCounter}`,
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model
      };
      const writeChunk = (delta, finishReason = null) => {
        res.write(
          `data: ${JSON.stringify({
            ...base,
            choices: [{ index: 0, delta, finish_reason: finishReason }]
          })}\n\n`
        );
      };

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });

      const timers = [];
      const later = (fn, delay) => {
        const timer = setTimeout(fn, delay);
        timers.push(timer);
      };
      res.on('close', () => {
        for (const timer of timers) clearTimeout(timer);
      });

      const retrievalTool = toolNames.find((name) => name === 'library_search') ?? null;
      const shouldCallTool =
        retrievalTool !== null &&
        !hasToolMessage &&
        [MESSAGES.nameQuestion, MESSAGES.selectorQuestion, MESSAGES.libraryQuestion, MESSAGES.injectionQuestion].includes(
          lastUser
        );

      if (shouldCallTool) {
        const args = JSON.stringify({ query: queryForUserMessage(lastUser) });
        const midpoint = Math.max(1, Math.floor(args.length / 2));
        const fragments = [args.slice(0, midpoint), args.slice(midpoint)];
        writeChunk({
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              index: 0,
              id: `call_retrieval_${requestCounter}`,
              type: 'function',
              function: { name: retrievalTool, arguments: '' }
            }
          ]
        });
        later(() => {
          for (const [index, fragment] of fragments.entries()) {
            later(() => {
              writeChunk({
                tool_calls: [{ index: 0, function: { arguments: fragment } }]
              });
              if (index === fragments.length - 1) {
                later(() => {
                  writeChunk({}, 'tool_calls');
                  res.write('data: [DONE]\n\n');
                  res.end();
                }, 20);
              }
            }, 20);
          }
        }, 20);
        return;
      }

      const reply = replyForUserMessage(lastUser, retrievalTool !== null);
      const midpoint = Math.max(1, Math.floor(reply.length / 2));
      const parts = [reply.slice(0, midpoint), reply.slice(midpoint)].filter(Boolean);
      writeChunk({ role: 'assistant', content: '' });
      let delay = 20;
      for (const part of parts) {
        later(() => writeChunk({ content: part }), delay);
        delay += 20;
      }
      later(() => {
        writeChunk({}, 'stop');
        res.write('data: [DONE]\n\n');
        res.end();
      }, delay);
    });
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('mock server 未取得端口');
  let closed = false;
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: async () => {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}
