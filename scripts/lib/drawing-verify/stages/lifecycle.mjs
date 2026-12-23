// 验证前段阶段：构建、隔离临时目录、首次启动解析工作区、写入夹具与二次启动渲染。
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assert,
  evaluate,
  runBuild,
  verifyBuildOutputs
} from '../../electron-harness.mjs';
import { navigateToWorkspace } from '../../chat-markdown-verify/browser.mjs';
import { createMonitor, toRepoRelativePosixPath } from '../../chat-markdown-verify/helpers.mjs';
import { describeDrawings, openWorkspace } from '../browser.mjs';
import {
  FIXTURE_FILES,
  TEMP_PREFIX,
  buildDrawingMessage,
  createFixtureThreadsState,
  readFixtureSource
} from '../fixture.mjs';
import { closeSession, launchSession } from '../session.mjs';

export async function runBuildStage(ctx) {
  await ctx.check('构建主进程与渲染层并校验产物', async () => {
    if (!ctx.options.skipBuild) await runBuild(ctx.root, { log: ctx.log });
    await verifyBuildOutputs(ctx.root);
  });
}

export async function prepareFirstSessionStage(ctx) {
  await ctx.check('准备隔离数据目录，首次启动 Electron 并解析备考工作区', async () => {
    ctx.tempRoot = await mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
    ctx.dataRoot = path.join(ctx.tempRoot, 'data');
    ctx.profileDir = path.join(ctx.tempRoot, 'profile');
    await mkdir(ctx.dataRoot, { recursive: true });
    await mkdir(ctx.profileDir, { recursive: true });
    const monitor = createMonitor();
    const session = await launchSession(ctx, '首次启动', monitor);
    const snapshot = await evaluate(session.client, 'window.workbench.getSnapshot()', {
      awaitPromise: true,
      returnByValue: true,
      timeoutMs: ctx.options.timeoutMs
    });
    const workspaces = Array.isArray(snapshot?.workspaces) ? snapshot.workspaces : [];
    const exam = workspaces.find((workspace) => workspace?.mode === 'exam');
    assert(exam && typeof exam.id === 'string' && exam.id.length > 0, '未找到备考工作区');
    ctx.evidence.fixtures.workspaceId = exam.id;
    await closeSession(ctx, session);
    return { workspaceId: exam.id, workspaceName: exam.name ?? null };
  });
}

export async function writeFixtureStage(ctx) {
  await ctx.check('写入包含 Mermaid / SVG / 函数图 / 几何图的 threads.json 夹具', async () => {
    const fixtures = {
      mermaid: await readFixtureSource(ctx.root, 'mermaid.mmd'),
      svg: await readFixtureSource(ctx.root, 'sample.svg'),
      functionJson: await readFixtureSource(ctx.root, 'function.json'),
      geometryJson: await readFixtureSource(ctx.root, 'geometry.json')
    };
    ctx.evidence.fixtures.files = [...FIXTURE_FILES];
    const message = buildDrawingMessage(fixtures);
    const threadsPath = path.join(
      ctx.dataRoot,
      'workspaces',
      'exam',
      ctx.evidence.fixtures.workspaceId,
      'threads',
      'threads.json'
    );
    await mkdir(path.dirname(threadsPath), { recursive: true });
    await writeFile(
      threadsPath,
      `${JSON.stringify(createFixtureThreadsState(message), null, 2)}\n`,
      'utf8'
    );
    return { threadsPath: toRepoRelativePosixPath(ctx.root, threadsPath) };
  });
}

export async function launchSecondSessionStage(ctx) {
  await ctx.check('二次启动 Electron 并等待四类绘图在对话内完成渲染', async () => {
    ctx.session2 = await launchSession(ctx, '绘图渲染启动', ctx.monitor2);
    const session = ctx.session2;
    await navigateToWorkspace(session.client, ctx.options.timeoutMs);
    await openWorkspace(session.client, session.assertAlive, ctx.options);
    const info = await describeDrawings(session.client, ctx.options);
    ctx.evidence.drawingDom = { chat: info };
    const kinds = info.views.map((view) => view.kind);
    ctx.evidence.fixtures.kinds = kinds;
    for (const view of info.views) {
      assert(view?.present, `缺少 ${view.kind} 绘图视图`);
      if (view.kind === 'mermaid' || view.kind === 'svg') {
        assert(view.dataUrl && view.imageComplete, `${view.kind} 未渲染为本地 data URL 图像`);
      } else {
        assert(view.svgShapes > 0, `${view.kind} 未生成 SVG 图形`);
      }
    }
    assert(info.saveButtons >= 4, `保存为产物按钮数量不足：${info.saveButtons}`);
    assert(info.drawingErrors === 0, `存在绘图错误：${info.drawingErrors}`);
    assert(info.imageSources.length === 0, `存在非 data URL 图像：${info.imageSources.join(', ')}`);
    return { kinds, views: info.views, saveButtons: info.saveButtons };
  });
}
