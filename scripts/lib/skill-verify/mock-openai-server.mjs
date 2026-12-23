import http from 'node:http';

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
    .join('\n');
}

function writeSseEvent(response, payload) {
  response.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function writeOpenAiStream(response, model, deltas, finishReason) {
  const base = {
    id: 'chatcmpl-skill-verify',
    object: 'chat.completion.chunk',
    created: 1,
    model
  };
  for (const delta of deltas) {
    writeSseEvent(response, {
      ...base,
      choices: [{ index: 0, delta, finish_reason: null }]
    });
  }
  writeSseEvent(response, {
    ...base,
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }]
  });
  response.write('data: [DONE]\n\n');
  response.end();
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
  });
}

/**
 * 技能验收专用的本地 OpenAI 兼容模拟服务：
 * - 记录完整请求体（tools / messages），供证据断言；
 * - auto-tool 模式：模型首次请求时调用 builtin-explain 工具，收到工具结果后输出最终回答；
 * - manual 模式：系统提示词含手动技巧时直接返回文本，用于验证手动技巧注入。
 */
export async function startSkillMockOpenAiServer() {
  const requests = [];
  let mode = 'manual';
  let requestCounter = 0;

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'not found' } }));
      return;
    }
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'invalid json' } }));
      return;
    }
    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    const tools = Array.isArray(payload.tools) ? payload.tools : [];
    const systemPrompt = contentText(messages.find((item) => item?.role === 'system')?.content);
    const hasToolResult = messages.some((item) => item?.role === 'tool');
    const index = requestCounter;
    requestCounter += 1;
    requests.push({
      index,
      path: url.pathname,
      model: typeof payload.model === 'string' ? payload.model : null,
      stream: payload.stream === true,
      messages,
      tools,
      systemPrompt,
      hasToolResult
    });

    const model = typeof payload.model === 'string' ? payload.model : 'gpt-4o-mini';
    const headers = {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive'
    };

    if (payload.stream !== true) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          id: 'chatcmpl-skill-verify',
          object: 'chat.completion',
          created: 1,
          model,
          choices: [{ index: 0, message: { role: 'assistant', content: '本地模拟回答' }, finish_reason: 'stop' }]
        })
      );
      return;
    }

    response.writeHead(200, headers);

    if (mode === 'auto-tool' && tools.length > 0 && !hasToolResult) {
      const toolNames = tools
        .map((item) => item?.function?.name)
        .filter((name) => typeof name === 'string');
      const toolName = toolNames.includes('builtin-explain') ? 'builtin-explain' : toolNames[0];
      writeOpenAiStream(
        response,
        model,
        [
          {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                index: 0,
                id: 'call_explain_1',
                type: 'function',
                function: { name: toolName, arguments: '' }
              }
            ]
          },
          { tool_calls: [{ index: 0, function: { arguments: '{}' } }] }
        ],
        'tool_calls'
      );
      return;
    }

    if (mode === 'auto-tool' && hasToolResult) {
      writeOpenAiStream(
        response,
        model,
        [{ role: 'assistant', content: '已按讲解与推导技巧完成回答。' }],
        'stop'
      );
      return;
    }

    if (systemPrompt.includes('## 当前调用技巧：')) {
      writeOpenAiStream(response, model, [{ role: 'assistant', content: '已按手动技巧完成回答。' }], 'stop');
      return;
    }

    writeOpenAiStream(response, model, [{ role: 'assistant', content: '本地模拟流式回答完成。' }], 'stop');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    setMode(nextMode) {
      mode = nextMode;
    },
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    }
  };
}
