// 验收环境准备：校验构建产物、创建隔离数据目录并启动本地模拟模型服务。
import { mkdir, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runBuild, verifyBuildOutputs } from '../../electron-harness.mjs';
import { startMockOpenAiServer } from '../../chat-model-verify/mock-openai-server.mjs';
import { TEMP_PREFIX } from '../context.mjs';

export async function runSetup(ctx) {
  const { log, options, runner } = ctx;

  await runner.check('校验现有构建产物存在且可加载（dist/dist-electron；默认不重建源码，--rebuild 可显式重建）', async () => {
    if (options.rebuild) await runBuild(ctx.root, { log });
    await verifyBuildOutputs(ctx.root);
  });

  ctx.tempRoot = await mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
  ctx.dataRoot = path.join(ctx.tempRoot, 'data');
  ctx.profileDir = path.join(ctx.tempRoot, 'profile');
  ctx.downloadDir = path.join(ctx.tempRoot, 'downloads');
  await mkdir(ctx.dataRoot, { recursive: true });
  await mkdir(ctx.profileDir, { recursive: true });
  await mkdir(ctx.downloadDir, { recursive: true });
  for (const state of [ctx.state1, ctx.state2]) {
    state.dataRoot = ctx.dataRoot;
    state.profileDir = ctx.profileDir;
    state.keepData = options.keepData;
    state.tempRoot = null;
  }
  ctx.log(`[verify] 隔离数据目录：${ctx.dataRoot}`);
  // 主页接入每日灵感后，同一个 mock 服务也会收到灵感请求；预设验收的轮次标记
  // 按本轮对话的用户消息数编号，避免灵感请求把「第 N 轮请求」推偏。
  ctx.server = await startMockOpenAiServer({
    roundIndex: ({ messages }) =>
      Math.max(1, messages.filter((message) => message && message.role === 'user').length)
  });
}
