import { createServer } from 'node:http';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { writeOpenAiStream } from '../openai-mock/sse.mjs';

function reply(payload, response, requests) {
  const { model, messages = [], tools = [] } = payload;
  const hasLibrarySearchTool = tools.some(tool => tool.function?.name === 'library_search');
  const hasResult = messages.some(m => m.role === 'tool');
  const image = messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
    .find(part => part.type === 'image_url');
  const record = {
    index: requests.length + 1,
    rawBody: JSON.stringify(payload),
    messages,
    hasLibrarySearchTool,
    toolChoice: payload.tool_choice ?? null,
    hasImageContentPart: Boolean(image),
    imageUrl: image?.image_url?.url
  };
  requests.push(record);
  response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  if (hasLibrarySearchTool && !hasResult) {
    const call = {
      index: 0,
      id: `call_${record.index}`,
      type: 'function',
      function: { name: 'library_search', arguments: JSON.stringify({ query: '薄弱点' }) }
    };
    writeOpenAiStream(response, model, [{ role: 'assistant', tool_calls: [call] }], 'tool_calls');
    return;
  }
  record.reply = hasResult ? '根据检索资料整理了建议。' : '普通回答，已完成。';
  writeOpenAiStream(response, model, [{ role: 'assistant', content: record.reply }], 'stop');
}

export async function startTicket19MockServer() {
  const requests = [];
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end();
      return;
    }
    try {
      reply(JSON.parse(await text(request)), response, requests);
    } catch {
      response.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    requests,
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
  };
}
