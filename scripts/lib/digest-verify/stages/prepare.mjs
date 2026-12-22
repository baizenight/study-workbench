// 准备阶段：读取夹具、按需构建并校验产物、创建隔离临时数据目录。
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { errorMessage, runBuild, verifyBuildOutputs } from '../../electron-harness.mjs';
import { FIXTURE_DEFINITIONS } from '../config.mjs';

export async function loadFixtures(ctx) {
  ctx.setStage('fixtures');
  for (const definition of FIXTURE_DEFINITIONS) {
    let data;
    try {
      data = await readFile(path.join(ctx.fixturesDir, definition.file));
    } catch (error) {
      if (definition.optional) {
        ctx.warn(`可选夹具缺失，已跳过：${definition.file}`);
        continue;
      }
      throw new Error(
        `缺少夹具 ${path.join(ctx.fixturesDir, definition.file)}：${errorMessage(error)}。请先运行 node scripts/generate-digest-fixtures.mjs`
      );
    }
    ctx.fixtures.push({ ...definition, data });
  }
}

export async function buildApplication(ctx) {
  ctx.setStage('build');
  if (!ctx.options.skipBuild) {
    ctx.log('[verify] 开始构建主进程与渲染层…');
    await runBuild(ctx.root, { log: ctx.log });
  } else {
    ctx.log('[verify] 已指定 --skip-build，跳过构建');
  }
  await verifyBuildOutputs(ctx.root);
}

export async function createRuntimeDirs(ctx) {
  ctx.setStage('temp');
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'study-workbench-t13-'));
  const dataRoot = path.join(tempRoot, 'data');
  const profileDir = path.join(tempRoot, 'profile');
  ctx.state.tempRoot = tempRoot;
  ctx.state.dataRoot = dataRoot;
  ctx.state.profileDir = profileDir;
  ctx.state.keepData = ctx.options.keepData;
  await mkdir(dataRoot, { recursive: true });
  await mkdir(profileDir, { recursive: true });
  ctx.log(`[verify] 临时根目录：${tempRoot}`);
}
