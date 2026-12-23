#!/usr/bin/env node
// Ticket 14 真机 Electron 验证：模型驱动的扫描 PDF OCR、图片理解、音视频转写、失败原因与重试。
// 模型请求发往本机 127.0.0.1 的临时假模型服务（不访问外网、不使用真实 key）。
//
// 用法：pnpm build 后运行 node scripts/verify-model-digest-ui.mjs [--skip-build] [--keep-data]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assert,
  captureScreenshot,
  evaluate,
  resolveRootFromMetaUrl,
  runBuild,
  verifyBuildOutputs
} from './lib/electron-harness.mjs';
import {
  callWorkbench,
  importFixturesViaIpc,
  inspectDetail
} from './lib/digest-verify/ipc.mjs';
import { PROBE_SCRIPT } from './lib/digest-verify/probes.mjs';
import {
  applyViewport,
  cleanupRuntime,
  connectPageSession,
  createAliveChecker,
  createLogger,
  createState,
  spawnElectronInstance,
  waitForCondition,
  waitForPageReady
} from './lib/digest-verify/runtime.mjs';
import {
  buildCopyClickExpression,
  buildDetailMetaExpression,
  buildDigestReadyExpression,
  buildLibraryPageReadyExpression,
  buildSelectEntryExpression
} from './lib/digest-verify/selectors.mjs';
import { startFakeModelServer } from './lib/model-digest-verify/fake-model-server.mjs';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);
const DUMMY_MP3 = Buffer.concat([
  Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00', 'binary'),
  Buffer.from([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0])
]);
const DUMMY_MP4 = Buffer.from([
  0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d,
  0x6d, 0x70, 0x34, 0x31
]);

const WORKSPACE_NAME = '模型消化真机验证';
const SCOPE_MODE = 'exam';

function parseArgs(argv) {
  const options = {
    skipBuild: false,
    keepData: false,
    width: 1512,
    height: 982,
    timeoutMs: 60_000,
    digestTimeoutMs: 45_000
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--skip-build') options.skipBuild = true;
    else if (arg === '--keep-data') options.keepData = true;
    else if (arg === '--width') options.width = Number(argv[++index]);
    else if (arg === '--height') options.height = Number(argv[++index]);
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(
        '用法：node scripts/verify-model-digest-ui.mjs [--skip-build] [--keep-data] [--width 1512] [--height 982]\n'
      );
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const root = resolveRootFromMetaUrl(import.meta.url);
  const log = createLogger();
  const state = createState();
  state.keepData = options.keepData;
  const checks = [];
  const monitor = { requests: [], externalRequests: [], exceptions: [], consoleErrors: [], logErrors: [], dialogs: [] };
  let fakeServer = null;
  let modelConfigId = null;
  let client = null;

  const check = async (name, fn) => {
    const started = Date.now();
    try {
      const detail = await fn();
      checks.push({ name, ok: true, detail });
      log(`[verify] PASS ${name}`);
    } catch (error) {
      checks.push({ name, ok: false, error: error instanceof Error ? error.message : String(error) });
      log(`[verify] FAIL ${name}：${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
    return { name, ok: true, elapsedMs: Date.now() - started };
  };

  try {
    if (!options.skipBuild) {
      await check('构建主进程、preload、worker 与渲染层', async () => {
        await runBuild(root, { log });
        await verifyBuildOutputs(root);
      });
    } else {
      await verifyBuildOutputs(root);
    }

    fakeServer = await startFakeModelServer({ apiKey: 'verify-key', log });

    const tempRoot = path.join(os.tmpdir(), `study-workbench-ticket14-${Date.now()}`);
    state.tempRoot = tempRoot;
    state.dataRoot = path.join(tempRoot, 'data');
    state.profileDir = path.join(tempRoot, 'profile');
    await mkdir(state.profileDir, { recursive: true });
    await mkdir(path.join(root, 'docs', 'ui', 'screenshots'), { recursive: true });

    let scope;
    let entriesByFile;

    await check('启动隔离 Electron、连接 CDP 并注入安全探针', async () => {
      const launch = await spawnElectronInstance({
        root,
        dataRoot: state.dataRoot,
        profileDir: state.profileDir,
        log,
        state
      });
      const assertAlive = createAliveChecker({ launchState: launch.launchState, getClient: () => state.client });
      const session = await connectPageSession({
        port: launch.port,
        timeoutMs: options.timeoutMs,
        assertAlive,
        state,
        monitor,
        log
      });
      client = session.client;
      await waitForPageReady(client, { timeoutMs: options.timeoutMs });
      await client.send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE_SCRIPT }, { timeoutMs: options.timeoutMs });
      await client.send('Page.reload', {}, { timeoutMs: options.timeoutMs });
      await waitForPageReady(client, { timeoutMs: options.timeoutMs });
      const hasProbe = await evaluate(client, 'Boolean(window.__digestProbe && Array.isArray(window.__digestProbe.networkCalls))', {
        awaitPromise: false,
        returnByValue: true,
        timeoutMs: options.timeoutMs
      });
      assert(hasProbe === true, '安全探针未注入');
      await applyViewport(client, { width: options.width, height: options.height, timeoutMs: options.timeoutMs });
    });

    const call = async (method, arg) => {
      const outcome = await callWorkbench(client, method, arg, options.timeoutMs);
      if (!outcome.ok) throw new Error(`${method} 失败：${outcome.error}`);
      return outcome.value;
    };

    await check('创建隔离工作区并配置仅含视觉能力的默认模型', async () => {
      let snapshot = await call('getSnapshot');
      if (snapshot.settings?.activeMode !== SCOPE_MODE) snapshot = await call('setActiveMode', { mode: SCOPE_MODE });
      let workspace = snapshot.workspaces.find((item) => item.mode === SCOPE_MODE && item.name === WORKSPACE_NAME);
      if (!workspace) {
        snapshot = await call('createWorkspace', { mode: SCOPE_MODE, name: WORKSPACE_NAME });
        workspace = snapshot.workspaces.find((item) => item.mode === SCOPE_MODE && item.name === WORKSPACE_NAME);
      }
      assert(workspace, '未能创建工作区');
      snapshot = await call('selectWorkspace', { mode: SCOPE_MODE, id: workspace.id });
      snapshot = await call('createModelConfig', {
        name: '真机验证假模型',
        providerTemplateId: 'openai',
        baseUrl: fakeServer.baseUrl,
        model: 'gpt-4o-mini',
        apiKey: 'verify-key',
        capabilities: ['vision']
      });
      const created = snapshot.modelConfigs.find((item) => item.name === '真机验证假模型');
      assert(created, '模型配置未创建');
      modelConfigId = created.id;
      if (snapshot.defaultModelConfigId !== modelConfigId) {
        snapshot = await call('setDefaultModel', { id: modelConfigId });
      }
      assert(snapshot.defaultModelConfigId === modelConfigId, '默认模型未生效');
      scope = { mode: SCOPE_MODE, workspaceId: workspace.id };
      return { workspaceId: workspace.id, modelConfigId };
    });

    await check('导入扫描 PDF、图片、音频、视频夹具', async () => {
      const scanPdf = await readFile(path.join(root, 'tests/fixtures/digest/scan-no-text.pdf'));
      const fixtures = [
        { file: 'scan-no-text.pdf', data: scanPdf },
        { file: 'diagram.png', data: PNG_1X1 },
        { file: 'lecture.mp3', data: DUMMY_MP3 },
        { file: 'lesson.mp4', data: DUMMY_MP4 }
      ];
      const outcome = await importFixturesViaIpc(client, { ...scope, fixtures }, options.timeoutMs);
      if (!outcome.ok) throw new Error(`importLibraryFiles 失败：${outcome.error}`);
      assert(outcome.value.importedIds.length === fixtures.length, '导入数量不符');
    });

    const waitForIdle = async () => {
      const deadline = Date.now() + options.digestTimeoutMs;
      for (;;) {
        const library = await call('getLibrary', scope);
        const pending = library.entries.filter((entry) => entry.digest.status === 'digesting');
        if (pending.length === 0) return library;
        if (Date.now() >= deadline) throw new Error(`等待消化超时：${pending.map((item) => item.title).join('、')}`);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    };

    await check('扫描 PDF 经视觉 OCR 完成并保留页码定位，图片生成定位说明', async () => {
      const library = await waitForIdle();
      entriesByFile = new Map(library.entries.map((entry) => [entry.fileName, entry]));
      const scan = entriesByFile.get('scan-no-text.pdf');
      const image = entriesByFile.get('diagram.png');
      assert(scan?.digest.status === 'done', `扫描 PDF 未完成：${scan?.digest.status}（${scan?.digest.error ?? ''}）`);
      assert(image?.digest.status === 'done', `图片未完成：${image?.digest.status}（${image?.digest.error ?? ''}）`);
      const scanDigest = await call('readLibraryDigest', { ...scope, entryId: scan.id });
      assert(scanDigest.markdown.includes('> 第 1 页'), '扫描 PDF 产物缺少页码定位');
      assert(scanDigest.markdown.includes('扫描页 OCR 结果'), '扫描 PDF 产物未包含 OCR 内容');
      const imageDigest = await call('readLibraryDigest', { ...scope, entryId: image.id });
      assert(imageDigest.markdown.includes('> 图片位置：diagram.png'), '图片产物缺少位置说明');
      assert(imageDigest.markdown.includes('图片理解结果'), '图片产物未包含模型描述');
      assert(fakeServer.requests.every((item) => item.authOk), '假模型服务收到未鉴权请求');
      assert(
        fakeServer.state.validPngCount >= 2,
        `假模型服务未校验到 2 张 PNG（实际 ${fakeServer.state.validPngCount}）`
      );
    });

    await check('无音频能力时音视频失败给出中文原因且不调用转写', async () => {
      const audio = entriesByFile.get('lecture.mp3');
      const video = entriesByFile.get('lesson.mp4');
      for (const [entry, label] of [[audio, '音频'], [video, '视频']]) {
        assert(entry?.digest.status === 'failed', `${label}应因能力不足失败`);
        assert(/音频/.test(entry.digest.error ?? '') && /能力/.test(entry.digest.error ?? ''), `${label}失败原因不清晰：${entry?.digest.error}`);
      }
      const audioRequests = fakeServer.requests.filter((item) => item.path === '/v1/audio/transcriptions');
      assert(audioRequests.length === 0, '无音频能力时不应发起转写请求');
      const index = await call('readLibraryIndex', scope);
      assert(index.markdown.includes('未生成'), '索引未标记未生成');
      await call('setActiveMode', { mode: SCOPE_MODE });
      await evaluate(client, 'window.location.hash = "#/library"; window.location.hash', {
        awaitPromise: false,
        returnByValue: true
      });
      await client.send('Page.reload', {}, { timeoutMs: options.timeoutMs });
      await waitForCondition(client, buildLibraryPageReadyExpression(4), {
        timeoutMs: options.timeoutMs,
        description: '资料库页面就绪（4 条）'
      });
      const selectOutcome = await evaluate(client, buildSelectEntryExpression(audio, '音频'), {
        awaitPromise: false,
        returnByValue: true
      });
      assert(selectOutcome?.ok === true, `选择音频失败：${selectOutcome?.error ?? '未知'}`);
      await waitForCondition(client, buildDetailMetaExpression(audio.fileName), {
        timeoutMs: 15_000,
        description: '音频详情已选中'
      });
      await waitForCondition(client, `document.querySelector('.library-detail-pane')?.innerText.includes('未启用音频转写') ?? false`, {
        timeoutMs: 15_000,
        description: '音频失败原因展示'
      });
      await captureScreenshot(client, {
        filePath: path.join(root, 'docs/ui/screenshots/digest-model-audio-capability-failed.png'),
        width: options.width,
        height: options.height,
        timeoutMs: options.timeoutMs,
        log
      });
    });

    await check('启用音频能力后模拟转写失败并重试成功，生成时间戳产物', async () => {
      await call('updateModelConfig', {
        id: modelConfigId,
        name: '真机验证假模型',
        providerTemplateId: 'openai',
        baseUrl: fakeServer.baseUrl,
        model: 'gpt-4o-mini',
        capabilities: ['vision', 'audio']
      });
      fakeServer.state.failNextAudio = true;
      const audio = entriesByFile.get('lecture.mp3');
      const clickRetry = async () => {
        await waitForCondition(
          client,
          `(() => { const pane = document.querySelector('.library-detail-pane'); const btn = Array.from(pane?.querySelectorAll('button') ?? []).find((b) => String(b.textContent || '').includes('重新消化')); return Boolean(btn && !btn.disabled); })()`,
          { timeoutMs: 15_000, description: '重新消化按钮可点击' }
        );
        const clicked = await evaluate(
          client,
          `(() => { const pane = document.querySelector('.library-detail-pane'); const btn = Array.from(pane?.querySelectorAll('button') ?? []).find((b) => String(b.textContent || '').includes('重新消化')); if (!btn || btn.disabled) return false; btn.click(); return true; })()`,
          { awaitPromise: false, returnByValue: true }
        );
        assert(clicked === true, '点击重新消化按钮失败');
      };
      await clickRetry();
      await waitForCondition(
        client,
        `document.querySelector('.library-detail-pane')?.innerText.includes('模型服务暂时不可用') ?? false`,
        { timeoutMs: 20_000, description: '界面显示模型服务失败原因' }
      );
      let library = await waitForIdle();
      const latest = library.entries.find((entry) => entry.id === audio.id);
      assert(latest.digest.status === 'failed', `首次转写应失败，实际 ${latest.digest.status}`);
      assert(/模型服务暂时不可用/.test(latest.digest.error ?? ''), `首次失败原因不清晰：${latest.digest.error}`);
      await captureScreenshot(client, {
        filePath: path.join(root, 'docs/ui/screenshots/digest-model-transcribe-failed.png'),
        width: options.width,
        height: options.height,
        timeoutMs: options.timeoutMs,
        log
      });
      await clickRetry();
      await waitForCondition(
        client,
        `document.querySelector('.library-detail-pane')?.innerText.includes('时间戳：00:00') ?? false`,
        { timeoutMs: 20_000, description: '音频重试成功并展示时间戳产物' }
      );
      library = await waitForIdle();
      const audioAfterUiRetry = library.entries.find((entry) => entry.id === audio.id);
      assert(audioAfterUiRetry?.digest.status === 'done', `音频重试后未完成：${audioAfterUiRetry?.digest.status}（${audioAfterUiRetry?.digest.error ?? ''}）`);
      const video = entriesByFile.get('lesson.mp4');
      const videoOutcome = await evaluate(client, buildSelectEntryExpression(video, '视频'), {
        awaitPromise: false,
        returnByValue: true
      });
      assert(videoOutcome?.ok === true, `选择视频失败：${videoOutcome?.error ?? '未知'}`);
      await waitForCondition(client, buildDetailMetaExpression(video.fileName), {
        timeoutMs: 15_000,
        description: '视频详情已选中'
      });
      await clickRetry();
      await waitForCondition(
        client,
        `document.querySelector('.library-detail-pane')?.innerText.includes('时间戳：00:00') ?? false`,
        { timeoutMs: 20_000, description: '视频重试成功并展示时间戳产物' }
      );
      library = await waitForIdle();
      for (const fileName of ['lecture.mp3', 'lesson.mp4']) {
        const entry = library.entries.find((item) => item.fileName === fileName);
        assert(entry.digest.status === 'done', `${fileName} 经界面重试后未完成：${entry.digest.status}（${entry.digest.error ?? ''}）`);
        const digest = await call('readLibraryDigest', { ...scope, entryId: entry.id });
        assert(digest.markdown.includes('> 时间戳：00:00 - 00:02'), `${fileName} 产物缺少时间戳`);
        assert(digest.markdown.includes('第一段转写'), `${fileName} 产物缺少转写正文`);
      }
      const index = await call('readLibraryIndex', scope);
      for (const fileName of ['lecture.mp3', 'lesson.mp4']) {
        const entry = library.entries.find((item) => item.fileName === fileName);
        assert(index.markdown.includes(`digested/${entry.id}.md`), `索引缺少 ${fileName} 产物链接`);
      }
    });

    await check('详情区渲染定位内容、复制 Markdown 原文并截图，无页面异常或外部请求', async () => {
      const library = await call('getLibrary', scope);
      const scan = library.entries.find((entry) => entry.fileName === 'scan-no-text.pdf');
      const selectOutcome = await evaluate(client, buildSelectEntryExpression(scan, 'PDF'), {
        awaitPromise: false,
        returnByValue: true
      });
      assert(selectOutcome?.ok === true, `选择扫描 PDF 失败：${selectOutcome?.error ?? '未知'}（候选：${(selectOutcome?.candidates ?? []).join(' | ')}）`);
      await waitForCondition(client, buildDetailMetaExpression(scan.fileName), {
        timeoutMs: 15_000,
        description: `扫描 PDF 详情已选中（${scan.title} / ${scan.fileName}）`
      });
      await waitForCondition(client, buildDigestReadyExpression(), {
        timeoutMs: 20_000,
        description: '扫描 PDF 详情渲染就绪'
      });
      const detail = await inspectDetail(client, options.timeoutMs);
      assert(detail.text?.includes('扫描页 OCR 结果') || JSON.stringify(detail).includes('扫描页 OCR 结果'), '详情渲染视图缺少 OCR 内容');
      const copyClick = await evaluate(client, buildCopyClickExpression(), {
        awaitPromise: false,
        returnByValue: true
      });
      assert(copyClick?.ok === true, `复制按钮不可用：${copyClick?.error ?? ''}`);
      await waitForCondition(client, `document.querySelector('.library-detail-pane')?.innerText.includes('已复制') ?? false`, {
        timeoutMs: 10_000,
        description: '复制状态显示已复制'
      });
      await captureScreenshot(client, {
        filePath: path.join(root, 'docs/ui/screenshots/digest-model-scan-pdf-ocr.png'),
        width: options.width,
        height: options.height,
        timeoutMs: options.timeoutMs,
        log
      });
      await waitForCondition(client, buildLibraryPageReadyExpression(4), {
        timeoutMs: 15_000,
        description: '资料库页面稳定'
      });
      assert(monitor.exceptions.length === 0, `页面异常：${monitor.exceptions.join(' | ')}`);
      assert(monitor.consoleErrors.length === 0, `控制台错误：${monitor.consoleErrors.join(' | ')}`);
      assert(monitor.logErrors.length === 0, `日志错误：${monitor.logErrors.join(' | ')}`);
      assert(monitor.dialogs.length === 0, `意外弹窗：${monitor.dialogs.join(' | ')}`);
      const pageRequests = await evaluate(
        client,
        '(window.__digestProbe?.networkCalls ?? []).map((item) => typeof item === "string" ? item : JSON.stringify(item))',
        { awaitPromise: false, returnByValue: true }
      );
      const externalFromPage = (Array.isArray(pageRequests) ? pageRequests : []).filter((item) => /^https?:\/\//.test(item));
      assert(externalFromPage.length === 0, `渲染页面发起外部请求：${externalFromPage.join(', ')}`);
      assert(scan, '缺少扫描 PDF 条目');
    });

    const result = { ok: true, checks, fakeRequests: fakeServer.requests.length, screenshots: [
      'docs/ui/screenshots/digest-model-scan-pdf-ocr.png',
      'docs/ui/screenshots/digest-model-audio-capability-failed.png',
      'docs/ui/screenshots/digest-model-transcribe-failed.png'
    ] };
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`[verify] 验证失败：${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  } finally {
    if (client && modelConfigId) {
      try {
        await callWorkbench(client, 'deleteModelConfig', { id: modelConfigId }, 5000);
      } catch {
        // 清理失败不影响验证结果
      }
    }
    await cleanupRuntime(state, { log }).catch(() => {});
    if (fakeServer) await fakeServer.close().catch(() => {});
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
