#!/usr/bin/env node
// 对打包后的 Windows exe 做隔离验收：启动打包应用（不是 electron .），通过 CDP 验证
// 主页加载、window.workbench 快照、本地 TXT/MD 消化 worker、原生 @napi-rs/keyring 读写与清理。
//
// 用法：node scripts/verify-packaged.mjs [--exe <path>] [--out-dir <dir>] [--keep-data] [--json]
// 默认 exe：release/win-unpacked/study-workbench.exe；每次使用独立临时数据目录与 Chromium profile。

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CdpClient,
  buildElectronEnv,
  evaluate,
  getFreePort,
  removeDirectory,
  sleep,
  waitForEval,
  waitForPageTarget
} from './lib/electron-harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const options = {
    exe: path.join(root, 'release', 'win-unpacked', 'study-workbench.exe'),
    outDir: null,
    keepData: false,
    json: false,
    help: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--keep-data') options.keepData = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--exe' || arg === '--out-dir') {
      const value = argv[i + 1];
      if (!value) throw new Error(`${arg} 缺少参数值`);
      options[arg === '--exe' ? 'exe' : 'outDir'] = path.resolve(value);
      i += 1;
    } else if (arg.startsWith('--')) throw new Error(`未知参数：${arg}`);
  }
  return options;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function findFiles(rootDir, predicate, out = []) {
  for (const entry of readDirSafe(rootDir)) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) findFiles(full, predicate, out);
    else if (entry.isFile() && predicate(full)) out.push(full);
  }
  return out;
}

function readDirSafe(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function browserWindowTarget(targets) {
  return targets.find(
    (target) =>
      target?.type === 'page' &&
      typeof target.webSocketDebuggerUrl === 'string' &&
      (String(target.url).includes('index.html') || String(target.url).startsWith('file:'))
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      [
        '用法：node scripts/verify-packaged.mjs [--exe <path>] [--out-dir <dir>] [--keep-data] [--json]',
        '默认：--exe release/win-unpacked/study-workbench.exe',
        '验证：主页/快照、本地 Markdown 消化 worker、原生 keyring 模型配置读写；使用隔离临时数据目录。'
      ].join('\n')
    );
    return;
  }
  assert(existsSync(options.exe), `找不到打包后的 exe：${options.exe}（请先运行 pnpm package:win 或传入 --exe）`);
  const startedAt = Date.now();
  const exeBytes = (await stat(options.exe)).size;

  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'study-workbench-packaged-verify-'));
  const dataDir = path.join(tempRoot, 'data');
  const profileDir = path.join(tempRoot, 'profile');
  await mkdir(dataDir, { recursive: true });
  await mkdir(profileDir, { recursive: true });

  const port = await getFreePort('127.0.0.1');
  const checks = [];
  const summary = {
    ok: false,
    exe: options.exe,
    exeBytes,
    electronVersion: null,
    dataDirKept: false,
    content: null,
    checks
  };

  let logs = '';
  const appendLogs = (chunk) => {
    logs = (logs + chunk.toString('utf8')).slice(-80000);
  };
  const child = spawn(
    options.exe,
    [
      `--remote-debugging-port=${port}`,
      '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${profileDir}`
    ],
    {
      cwd: path.dirname(options.exe),
      env: buildElectronEnv(process.env, { dataDir }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: false
    }
  );
  child.stdout.on('data', appendLogs);
  child.stderr.on('data', appendLogs);
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });

  let client = null;
  let modelConfigId = null;
  let failure = null;
  try {
    const target = await waitForPageTarget({
      port,
      timeoutMs: 30000,
      onPoll: () => {
        if (child.exitCode !== null) {
          throw new Error(`打包应用在调试页面就绪前退出（exit=${child.exitCode}）：${logs.slice(-800)}`);
        }
      },
      pickTarget: browserWindowTarget
    });
    client = new CdpClient(target.webSocketDebuggerUrl, { defaultTimeoutMs: 20000 });
    await client.connect();
    await client.send('Runtime.enable', {}, { timeoutMs: 15000 });

    await waitForEval(
      client,
      "typeof window.workbench === 'object' && window.workbench !== null && document.querySelector('#root')?.childElementCount > 0",
      { timeoutMs: 30000, description: '打包应用渲染并暴露 window.workbench' }
    );
    await waitForEval(
      client,
      "(document.querySelector('h1')?.textContent || '').includes('主页')",
      { timeoutMs: 30000, description: '打包应用进入主页' }
    );

    const view = await evaluate(
      client,
      `(() => ({
        title: document.title,
        h1: document.querySelector('h1')?.textContent || '',
        userAgent: navigator.userAgent,
        hasRequire: typeof window.require !== 'undefined',
        hasProcess: typeof window.process !== 'undefined',
        theme: document.documentElement.dataset.theme
      }))()`
    );
    summary.electronVersion = view.userAgent;
    assert(view.title.includes('香香软软小南梁专属可爱学习大集吧'), `document.title 不符合预期：${view.title}`);
    assert(view.h1.includes('主页'), `主页 h1 不符合预期：${view.h1}`);
    assert(view.userAgent.includes('Electron/44.10.2'), `Electron 版本不是 44.10.2：${view.userAgent}`);
    assert(!view.hasRequire && !view.hasProcess, '打包后渲染层仍暴露 Node 的 require/process');
    checks.push({ name: '主页渲染、标题、Electron 版本与渲染层隔离', ok: true });

    if (options.outDir) {
      await mkdir(options.outDir, { recursive: true });
      await client.send('Page.enable', {}, { timeoutMs: 15000 });
      const shot = await client.send('Page.captureScreenshot', { format: 'png' }, { timeoutMs: 30000 });
      await writeFile(path.join(options.outDir, 'packaged-home.png'), Buffer.from(shot.data, 'base64'));
    }

    const snapshot = await evaluate(
      client,
      `(async () => {
        const s = await window.workbench.getSnapshot();
        return {
          theme: s.settings.theme,
          modelConfigCount: s.modelConfigs.length,
          workspaces: s.workspaces.map((w) => ({ id: w.id, name: w.name, mode: w.mode }))
        };
      })()`
    );
    const exam = snapshot.workspaces.find((workspace) => workspace.mode === 'exam');
    assert(exam && typeof exam.id === 'string', '打包应用没有默认备考工作区');
    checks.push({ name: 'window.workbench.getSnapshot 与默认备考工作区', ok: true, workspaces: snapshot.workspaces.length });

    const appDir = path.join(path.dirname(options.exe), 'resources', 'app');
    assert(existsSync(appDir), `打包应用缺少 resources/app：${appDir}`);
    const bannedExtension = /\.(?:ts|tsx|mts|cts|mdx|map)$/i;
    const bannedDirs = new Set(['docs', 'doc', 'tests', 'test', '__tests__', '__mocks__', 'examples', 'example']);
    const licenseDoc = /^(?:LICENSE|NOTICE|COPYING)[^/]*\.md$/i;
    const appFiles = findFiles(appDir, () => true);
    const unwanted = appFiles.filter((file) => {
      const relative = path.relative(appDir, file).replace(/\\/g, '/');
      if (bannedExtension.test(relative) || /\.(test|spec)\./i.test(path.basename(relative))) return true;
      if (/\.md$/i.test(relative) && !licenseDoc.test(path.basename(relative))) return true;
      return relative.split('/').slice(0, -1).some((segment) => bannedDirs.has(segment));
    });
    assert(
      unwanted.length === 0,
      `打包内容仍含源码/测试/文档等非运行时文件：${unwanted.slice(0, 8).join(', ')}（共 ${unwanted.length} 个）`
    );
    const appFilesBytes = appFiles.reduce((total, file) => {
      try {
        return total + statSync(file).size;
      } catch {
        return total;
      }
    }, 0);
    summary.content = { files: appFiles.length, bytes: appFilesBytes };
    checks.push({
      name: '打包内容递归检查：无源码/测试/文档（保留 LICENSE/NOTICE/COPYING 的 .md）与 .map',
      ok: true,
      files: appFiles.length
    });

    const markdown = '# 打包验收\n\n打包后的本地消化验证。\n\n- 第一项\n- 第二项\n\n| 列 | 值 |\n| --- | --- |\n| A | 1 |\n';
    const imported = await evaluate(
      client,
      `(async () => {
        const bytes = new TextEncoder().encode(${JSON.stringify(markdown)});
        const result = await window.workbench.importLibraryFiles({
          mode: 'exam',
          workspaceId: ${JSON.stringify(exam.id)},
          files: [{ name: 'packaged-smoke.md', bytes }]
        });
        return { importedIds: result.importedIds, skipped: result.skipped };
      })()`
    );
    assert(imported.importedIds.length === 1, `导入应得到 1 个条目，实际：${JSON.stringify(imported)}`);
    const entryId = imported.importedIds[0];
    let digestStatus = 'unknown';
    let digestError = '';
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const library = await evaluate(
        client,
        `window.workbench.getLibrary({ mode: 'exam', workspaceId: ${JSON.stringify(exam.id)} })`
      );
      const entry = library.entries.find((item) => item.id === entryId);
      digestStatus = entry?.digest?.status ?? 'missing';
      digestError = entry?.digest?.error ?? '';
      if (digestStatus === 'done' || digestStatus === 'failed') break;
      await sleep(250);
    }
    assert(digestStatus === 'done', `打包应用中本地 digest worker 未成功：status=${digestStatus} ${digestError}`);
    const digest = await evaluate(
      client,
      `window.workbench.readLibraryDigest({ mode: 'exam', workspaceId: ${JSON.stringify(exam.id)}, entryId: ${JSON.stringify(entryId)} })`
    );
    assert(digest.markdown.includes('打包后的本地消化验证'), '打包应用的消化产物内容不符合预期');
    assert(digest.markdown.includes('第一项'), '打包应用的消化产物缺少列表内容');
    checks.push({ name: '打包应用内本地 Markdown 消化（digest-worker + pdfjs/fflate 等运行时依赖）', ok: true });

    const secret = `sk-packaged-smoke-${randomBytes(12).toString('hex')}`;
    const created = await evaluate(
      client,
      `(async () => {
        const s = await window.workbench.createModelConfig({
          name: '打包验收临时模型',
          providerTemplateId: 'ollama',
          baseUrl: 'http://127.0.0.1:9/v1',
          model: 'packaged-smoke-model',
          apiKey: ${JSON.stringify(secret)}
        });
        const config = s.modelConfigs.find((item) => item.name === '打包验收临时模型');
        return {
          id: config?.id ?? null,
          hasApiKey: config?.hasApiKey ?? false,
          defaultModelConfigId: s.defaultModelConfigId ?? null
        };
      })()`
    );
    modelConfigId = created.id;
    assert(created.id && created.hasApiKey === true, '打包应用中原生 keyring 写入失败或 hasApiKey 不为 true');
    assert(created.defaultModelConfigId === created.id, '打包应用默认模型应为刚创建的临时配置');
    const modelsFile = path.join(dataDir, 'models.json');
    let modelsContent = '';
    try {
      modelsContent = await readFile(modelsFile, 'utf8');
    } catch {
      // 下面断言会失败
    }
    assert(modelsContent.length > 0 && !modelsContent.includes(secret), 'models.json 含明文 API Key');
    const filesWithSecret = findFiles(dataDir, (file) => {
      try {
        return readFileSync(file).includes(Buffer.from(secret));
      } catch {
        return false;
      }
    });
    assert(filesWithSecret.length === 0, `数据目录存在明文 Key 文件：${filesWithSecret.join(', ')}`);

    const deleted = await evaluate(
      client,
      `(async () => {
        const s = await window.workbench.deleteModelConfig({ id: ${JSON.stringify(created.id)} });
        return { modelConfigCount: s.modelConfigs.length };
      })()`
    );
    modelConfigId = null;
    assert(deleted.modelConfigCount === 0, `删除临时模型配置后仍有 ${deleted.modelConfigCount} 个配置`);
    checks.push({ name: '打包应用内原生 @napi-rs/keyring 可读写，models.json 无明文 Key，配置已删除', ok: true });

    assert(!logs.includes(secret), '打包应用进程日志泄露临时 API Key');
    summary.ok = true;
  } catch (error) {
    failure = error;
    summary.error = error instanceof Error ? error.message : String(error);
  } finally {
    if (client && modelConfigId) {
      try {
        await evaluate(
          client,
          `window.workbench.deleteModelConfig({ id: ${JSON.stringify(modelConfigId)} })`,
          { timeoutMs: 10000 }
        );
      } catch {
        // best-effort
      }
    }
    if (client) {
      try {
        await client.send(
          'Runtime.evaluate',
          { expression: 'window.close(); true', awaitPromise: false, returnByValue: true },
          { timeoutMs: 1500 }
        );
      } catch {
        // ignore
      }
      client.close();
    }
    const exited = await Promise.race([exitPromise, sleep(5000).then(() => null)]);
    if (exited === null && child.exitCode === null) {
      try {
        child.kill();
      } catch {
        // ignore
      }
      await Promise.race([exitPromise, sleep(2000)]);
    }
    if (child.exitCode === null && child.pid) {
      try {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {
        // ignore
      }
    }
    if (options.keepData) summary.dataDirKept = true;
    if (options.keepData) {
      summary.tempRoot = tempRoot;
      summary.dataDir = dataDir;
      summary.profileDir = profileDir;
    } else {
      await removeDirectory(tempRoot).catch(() => {});
    }
  }

  summary.durationMs = Date.now() - startedAt;
  if (failure) {
    summary.ok = false;
    console.error(JSON.stringify(summary, null, 2));
    process.exitCode = 1;
    return;
  }
  if (options.outDir) {
    await mkdir(options.outDir, { recursive: true });
    await writeFile(
      path.join(options.outDir, 'packaged-verification.json'),
      `${JSON.stringify(summary, null, 2)}\n`
    );
  }
  if (options.json) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log('打包应用真机验收：通过');
    for (const check of checks) console.log(`✓ ${check.name}`);
    if (options.outDir) console.log(`证据写入：${options.outDir}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
