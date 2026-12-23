// 真机验证用本地假模型服务：仅监听 127.0.0.1，模拟 OpenAI 兼容视觉与转写端点。
import http from 'node:http';
import { inflateSync } from 'node:zlib';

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

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 解码并校验 PNG（签名、IHDR、各 chunk CRC、IDAT zlib 像素长度），确保假服务确实验证了 OCR/图片上传。 */
function decodeAndValidatePng(bytes) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 8 || signature.some((value, index) => bytes[index] !== value)) {
    throw new Error('PNG 签名无效');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let bitDepth = 0;
  const idat = [];
  let sawEnd = false;
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) throw new Error('PNG chunk 截断');
    const length = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) throw new Error('PNG chunk 数据截断');
    const data = bytes.subarray(dataStart, dataEnd);
    const expectedCrc = bytes.readUInt32BE(dataEnd);
    const actualCrc = crc32(bytes.subarray(offset + 4, dataEnd));
    if (actualCrc !== expectedCrc) throw new Error(`PNG chunk CRC 不匹配：${type}`);
    if (type === 'IHDR') {
      if (length !== 13) throw new Error('IHDR 长度无效');
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      const channelsByColorType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
      const channels = channelsByColorType[colorType];
      if (bitDepth !== 8 || channels === undefined) {
        throw new Error(`不支持的 PNG 格式：bitDepth=${bitDepth}, colorType=${colorType}`);
      }
      if (width <= 0 || height <= 0) throw new Error('PNG 尺寸无效');
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'IEND') {
      sawEnd = true;
    }
    offset = dataEnd + 4;
  }
  if (!sawEnd || idat.length === 0) throw new Error('PNG 缺少 IDAT/IEND');
  const pixels = inflateSync(Buffer.concat(idat));
  const bytesPerPixel = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType] ?? 1;
  const expectedLength = (width * bytesPerPixel + 1) * height;
  if (pixels.length !== expectedLength) {
    throw new Error(`PNG 像素长度不符：期望 ${expectedLength}，实际 ${pixels.length}`);
  }
  for (let y = 0; y < height; y += 1) {
    const filterType = pixels[y * (width * bytesPerPixel + 1)];
    if (filterType === undefined || filterType > 4) {
      throw new Error(`PNG 扫描行过滤类型无效：${String(filterType)}`);
    }
  }
  return { width, height, colorType, pixels: pixels.length };
}

export async function startFakeModelServer({ apiKey = 'verify-key', log = () => {} } = {}) {
  const requests = [];
  const state = { failNextAudio: false, validPngCount: 0 };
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
        bodyBytes: body.length,
        validatedPngs: 0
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
        if (imageParts.length === 0) {
          sendJson(res, 400, { error: { message: 'missing image_url content' } });
          return;
        }
        const decodedImages = [];
        for (const part of imageParts) {
          const dataUrl = String(part?.image_url?.url ?? '');
          const match = /^data:image\/png;base64,(.+)$/s.exec(dataUrl);
          if (!match) {
            sendJson(res, 400, { error: { message: 'image_url 必须是 PNG data URL' } });
            return;
          }
          try {
            decodedImages.push(decodeAndValidatePng(Buffer.from(match[1], 'base64')));
          } catch (error) {
            sendJson(res, 400, {
              error: { message: `PNG 校验失败：${error instanceof Error ? error.message : String(error)}` }
            });
            return;
          }
        }
        record.validatedPngs = decodedImages.length;
        state.validPngCount += decodedImages.length;
        const pageMatch = /第\s*(\d+)\s*页/.exec(textParts);
        const isScan = /扫描版 PDF/.test(textParts);
        const dimensions = decodedImages.map((image) => `${image.width}×${image.height}`).join('、');
        const answer = isScan
          ? `## 扫描页 OCR 结果\n\n本页识别出「函数与极限」要点：\n\n- 自变量趋近有限值时函数值趋近确定常数\n- 保持行列式与表格结构完整（第 ${pageMatch?.[1] ?? 1} 页，校验 PNG ${dimensions}）`
          : `## 图片理解结果\n\n这是一张用于真机验证的示意图，包含标注文字「极限与连续」与坐标轴草图。\n\n- 已收到并校验 PNG ${imageParts.length} 个（${dimensions}）`;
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
