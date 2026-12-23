// 真机验证用本地假模型服务：仅监听 127.0.0.1，模拟 OpenAI 兼容视觉与转写端点。
import http from 'node:http';

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length)
  });
  res.end(body);
}

export async function startFakeModelServer({ apiKey = 'verify-key', log = () => {} } = {}) {
  const requests = [];
  const state = { failNextAudio: false };
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const body = await readBody(req);
      const auth = String(req.headers.authorization ?? '');
      const record = {
        method: req.method ?? '',
        path: url.pathname,
        authOk: auth === `Bearer ${apiKey}`,
        contentType: String(req.headers['content-type'] ?? ''),
        bodyBytes: body.length
      };
      requests.push(record);
      log(`[fake-model] ${record.method} ${record.path} auth=${record.authOk} bytes=${record.bodyBytes}`);

      if (!record.authOk) {
        sendJson(res, 401, { error: { message: 'invalid api key' } });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        const parsed = JSON.parse(body.toString('utf8'));
        const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
        const userMessage = messages.find((message) => message.role === 'user');
        const content = Array.isArray(userMessage?.content) ? userMessage.content : [];
        const textParts = content
          .filter((part) => part.type === 'text')
          .map((part) => String(part.text ?? ''))
          .join('\n');
        const imageParts = content.filter((part) => part.type === 'image_url');
        const pageMatch = /第\s*(\d+)\s*页/.exec(textParts);
        const isScan = /扫描版 PDF/.test(textParts);
        const answer = isScan
          ? `## 扫描页 OCR 结果\n\n本页识别出「函数与极限」要点：\n\n- 自变量趋近有限值时函数值趋近确定常数\n- 保持行列式与表格结构完整（第 ${pageMatch?.[1] ?? 1} 页）`
          : `## 图片理解结果\n\n这是一张用于真机验证的示意图，包含标注文字「极限与连续」与坐标轴草图。\n\n- 已收到图片块 ${imageParts.length} 个`;
        sendJson(res, 200, {
          choices: [{ message: { role: 'assistant', content: answer }, finish_reason: 'stop' }]
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/audio/transcriptions') {
        if (state.failNextAudio) {
          state.failNextAudio = false;
          sendJson(res, 500, { error: { message: 'simulated transcription outage' } });
          return;
        }
        const contentType = record.contentType;
        if (!contentType.startsWith('multipart/form-data') || body.length === 0) {
          sendJson(res, 400, { error: { message: 'missing multipart audio' } });
          return;
        }
        sendJson(res, 200, {
          duration: 4.5,
          text: '第一段转写：极限的定义。第二段转写：连续与可导。',
          segments: [
            { start: 0, end: 2, text: '第一段转写：极限的定义。' },
            { start: 2.2, end: 4.4, text: '第二段转写：连续与可导。' }
          ]
        });
        return;
      }

      sendJson(res, 404, { error: { message: 'not found' } });
    } catch (error) {
      sendJson(res, 500, { error: { message: error instanceof Error ? error.message : String(error) } });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    state,
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}
