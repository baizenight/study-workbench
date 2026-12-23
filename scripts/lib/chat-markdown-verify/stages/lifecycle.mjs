// 验证前段阶段：构建、隔离临时目录、两次 Electron 启动、工作区解析与夹具写入。
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assert,
  evaluate,
  runBuild,
  sleep,
  verifyBuildOutputs
} from '../../electron-harness.mjs';
import {
  applyViewport,
  cleanupRuntime,
  connectPageSession,
  createAliveChecker,
  spawnElectronInstance,
  waitForCondition,
  waitForPageReady
} from '../../digest-verify/runtime.mjs';
import { navigateToWorkspace } from '../browser.mjs';
import {
  FIXTURE,
  FIXTURE_THREAD_ID,
  TEMP_PREFIX,
  createFixtureThreadsState
} from '../fixture.mjs';
import { normalizeDevicePixelRatio } from '../helpers.mjs';
import { FIXTURE_READY_EXPRESSION } from '../probes.mjs';

export async function runBuildStage(ctx) {
  ctx.setStage('build');
  const result = await ctx.runner.check('构建主进程与渲染层并校验构建产物', async () => {
    if (!ctx.options.skipBuild) {
      ctx.log('[verify] 开始构建主进程与渲染层…');
      await runBuild(ctx.root, { log: ctx.log });
    } else {
      ctx.log('[verify] 已指定 --skip-build，跳过构建');
    }
    await verifyBuildOutputs(ctx.root);
  });
  if (!result.ok) throw new Error(result.error ?? '构建失败');
}

export async function prepareTempWorkspace(ctx) {
  ctx.setStage('temp');
  ctx.tempRoot = await mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
  ctx.dataRoot = path.join(ctx.tempRoot, 'data');
  ctx.profileDir = path.join(ctx.tempRoot, 'profile');
  await mkdir(ctx.dataRoot, { recursive: true });
  await mkdir(ctx.profileDir, { recursive: true });
  for (const state of [ctx.state1, ctx.state2]) {
    state.dataRoot = ctx.dataRoot;
    state.profileDir = ctx.profileDir;
    state.keepData = ctx.options.keepData;
    state.tempRoot = null;
  }
  ctx.log(`[verify] 临时根目录：${ctx.tempRoot}`);
}

export async function launchFirstStage(ctx) {
  ctx.setStage('launch-1');
  const result = await ctx.runner.check('首次启动 Electron，解析备考工作区 ID', async () => {
    const launch = await spawnElectronInstance({
      root: ctx.root,
      dataRoot: ctx.dataRoot,
      profileDir: ctx.profileDir,
      log: ctx.log,
      state: ctx.state1
    });
    const assertAlive1 = createAliveChecker({
      launchState: launch.launchState,
      getClient: () => ctx.state1.client
    });
    const { client } = await connectPageSession({
      port: launch.port,
      timeoutMs: ctx.options.timeoutMs,
      assertAlive: assertAlive1,
      state: ctx.state1,
      monitor: ctx.monitor1,
      log: ctx.log
    });
    await waitForPageReady(client, { timeoutMs: ctx.options.timeoutMs, beforePoll: assertAlive1 });
    const viewport = await applyViewport(client, {
      width: ctx.options.width,
      height: ctx.options.height,
      timeoutMs: ctx.options.timeoutMs
    });
    ctx.evidence.viewport.devicePixelRatio = normalizeDevicePixelRatio(viewport?.devicePixelRatio);
    const snapshot = await evaluate(client, 'window.workbench.getSnapshot()', {
      awaitPromise: true,
      returnByValue: true,
      timeoutMs: ctx.options.timeoutMs
    });
    const workspaces = Array.isArray(snapshot?.workspaces) ? snapshot.workspaces : [];
    const selectedExamId = snapshot?.settings?.selectedWorkspaceByMode?.exam;
    const selectedWorkspace = workspaces.find((workspace) => workspace && workspace.id === selectedExamId);
    const examWorkspace = selectedWorkspace ?? workspaces.find((workspace) => workspace && workspace.mode === 'exam');
    assert(
      examWorkspace && typeof examWorkspace.id === 'string' && examWorkspace.id.length > 0,
      '未在快照中找到备考模式工作区'
    );
    ctx.workspaceId = examWorkspace.id;
    ctx.evidence.fixture.workspaceId = ctx.workspaceId;
    return {
      workspaceId: ctx.workspaceId,
      workspaceName: examWorkspace.name ?? null,
      workspaceCount: workspaces.length
    };
  });
  if (!result.ok) throw new Error(result.error ?? '首次启动失败');
}

export async function closeFirstStage(ctx) {
  ctx.setStage('close-1');
  const result = await ctx.runner.check('关闭首次启动实例以释放单实例锁（保留隔离数据目录）', async () => {
    ctx.state1.tempRoot = null;
    const cleanupErrors = await cleanupRuntime(ctx.state1, { log: ctx.log });
    if (Array.isArray(cleanupErrors) && cleanupErrors.length > 0) {
      throw new Error(`首次启动实例清理异常：${JSON.stringify(cleanupErrors)}`);
    }
  });
  if (!result.ok) throw new Error(result.error ?? '关闭首次启动实例失败');
  await sleep(350);
}

export async function writeFixtureStage(ctx) {
  ctx.setStage('fixture');
  const result = await ctx.runner.check('写入 threads.json 对话夹具（牛顿第二定律）', async () => {
    const threadsPath = path.join(
      ctx.dataRoot,
      'workspaces',
      'exam',
      ctx.workspaceId,
      'threads',
      'threads.json'
    );
    await mkdir(path.dirname(threadsPath), { recursive: true });
    const fixtureState = createFixtureThreadsState();
    await writeFile(threadsPath, `${JSON.stringify(fixtureState, null, 2)}\n`, 'utf8');
    const parsed = JSON.parse(await readFile(threadsPath, 'utf8'));
    assert(
      parsed.activeThreadId === FIXTURE_THREAD_ID &&
        parsed.threads?.[0]?.messages?.[1]?.content === FIXTURE,
      'threads.json 夹具回读校验失败'
    );
    ctx.log(`[verify] 已写入夹具：${threadsPath}`);
    return { threadsPath };
  });
  if (!result.ok) throw new Error(result.error ?? '写入夹具失败');
}

export async function launchSecondStage(ctx) {
  ctx.setStage('launch-2');
  const result = await ctx.runner.check('复用数据目录二次启动 Electron，连接 CDP 并应用视口', async () => {
    const launch = await spawnElectronInstance({
      root: ctx.root,
      dataRoot: ctx.dataRoot,
      profileDir: ctx.profileDir,
      log: ctx.log,
      state: ctx.state2
    });
    ctx.assertAlive2 = createAliveChecker({
      launchState: launch.launchState,
      getClient: () => ctx.state2.client
    });
    const { client } = await connectPageSession({
      port: launch.port,
      timeoutMs: ctx.options.timeoutMs,
      assertAlive: ctx.assertAlive2,
      state: ctx.state2,
      monitor: ctx.monitor2,
      log: ctx.log
    });
    ctx.client2 = client;
    await waitForPageReady(ctx.client2, { timeoutMs: ctx.options.timeoutMs, beforePoll: ctx.assertAlive2 });
    const viewport = await applyViewport(ctx.client2, {
      width: ctx.options.width,
      height: ctx.options.height,
      timeoutMs: ctx.options.timeoutMs
    });
    ctx.evidence.viewport.devicePixelRatio = normalizeDevicePixelRatio(viewport?.devicePixelRatio);
    return { viewport };
  });
  if (!result.ok) throw new Error(result.error ?? '二次启动失败');
}

export async function verifyFixtureReadyStage(ctx) {
  ctx.setStage('fixture-dom');
  const result = await ctx.runner.check(
    '进入备考工作区并等待夹具 Markdown 与 2 个 KaTeX 公式渲染',
    async () => {
      await navigateToWorkspace(ctx.client2, ctx.options.timeoutMs);
      await waitForCondition(ctx.client2, FIXTURE_READY_EXPRESSION, {
        timeoutMs: ctx.options.timeoutMs,
        description: '工作区对话夹具就绪（标题 + 2 个 role=math + 2 个 .katex + 1 个 .katex-display）',
        beforePoll: ctx.assertAlive2
      });
    }
  );
  if (!result.ok) throw new Error(result.error ?? '夹具未渲染');
}
