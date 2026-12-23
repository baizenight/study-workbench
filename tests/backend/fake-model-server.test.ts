import { afterEach, describe, expect, it } from 'vitest';
// 验证脚本使用纯 JS ESM（不在 tsconfig 声明范围内），这里直接导入真实实现做行为测试。
// @ts-expect-error - 无类型声明的验证脚本模块
import { startFakeModelServer } from '../../scripts/lib/model-digest-verify/fake-model-server.mjs';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

let server: { baseUrl: string; requests: Array<{ validatedPngs: number }>; state: { failNextAudio: boolean; validPngCount: number }; close: () => Promise<void> } | null = null;

afterEach(async () => {
  if (server) {
    await server.close();
    server = null;
  }
});

describe('真机验证假模型服务行为', () => {
  it('视觉端解码校验上传 PNG 并累计数量，非法 PNG 返回 400', async () => {
    server = (await startFakeModelServer({ apiKey: 'test-key' })) as NonNullable<typeof server>;
    const request = (imageBase64: string) =>
      fetch(`${server!.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: '请 OCR 扫描版 PDF 第 1 页' },
                { type: 'image_url', image_url: { url: `data:image/png;base64,${imageBase64}` } }
              ]
            }
          ]
        })
      });

    const ok = await request(PNG_BASE64);
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as { choices: Array<{ message: { content: string } }> };
    expect(payload.choices[0]!.message.content).toContain('扫描页 OCR 结果');
    expect(server.state.validPngCount).toBe(1);
    expect(server.requests[0]!.validatedPngs).toBe(1);

    const invalid = await request(Buffer.from('not a png').toString('base64'));
    expect(invalid.status).toBe(400);
    const errorPayload = (await invalid.json()) as { error: { message: string } };
    expect(errorPayload.error.message).toContain('PNG 校验失败');
    expect(server.state.validPngCount).toBe(1);
  });

  it('音频转写模拟 500 失败后下次恢复，并校验 multipart', async () => {
    server = (await startFakeModelServer({ apiKey: 'test-key' })) as NonNullable<typeof server>;
    server.state.failNextAudio = true;
    const form = new FormData();
    form.append('model', 'whisper-1');
    form.append('response_format', 'verbose_json');
    form.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' }), 'a.mp3');
    const send = () =>
      fetch(`${server!.baseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: 'Bearer test-key' },
        body: form
      });
    const failed = await send();
    expect(failed.status).toBe(500);
    const ok = await send();
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as { segments: Array<{ start: number; end: number; text: string }> };
    expect(payload.segments[0]).toEqual({ start: 0, end: 2, text: '第一段转写：极限的定义。' });
  });
});
