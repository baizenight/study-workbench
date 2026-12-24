#!/usr/bin/env node
// Ticket 21 真机验收：个人页数据管理区域、打开文件夹、导出备份（无明文 Key）与重置回初始状态。
// 用法：node scripts/verify-data-management.mjs [--skip-build] [--keep-data] [--out-dir <dir>]
// 说明：使用隔离的 STUDY_WORKBENCH_DATA_DIR 启动真实 Electron；备份保存路径通过主进程验收环境变量
// STUDY_WORKBENCH_BACKUP_SAVE_PATH 指定，跳过原生保存对话框以保证自动化可重复；渲染进程仍不能传任意路径。
// 不会向真实 Windows 凭据管理器写入/删除条目（仅对比重置前后 cmdkey /list 输出）。

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import electronPath from 'electron';
import {
  CdpClient,
  assert,
  assertEqual,
  buildElectronArgs,
  buildElectronEnv,
  captureScreenshot,
  createDiagnostics,
  errorMessage,
  evaluate,
  getFreePort,
  killProcessTree,
  removeDirectory,
  resolveRootFromMetaUrl,
  runBuild,
  sleep,
  verifyBuildOutputs,
  waitForChildExit,
  waitForEval,
  waitForPageTarget
} from './lib/electron-harness.mjs';

const ROOT = resolveRootFromMetaUrl(import.meta.url);
const WIDTH = 1512;
const HEIGHT = 982;
const SENTINEL_KEY = 'sk-ticket21-REAL-ELECTRON-SENTINEL-7c1d-DO-NOT-LEAK';
const USER_CREDENTIAL_SOURCE = '# 用户资料 credentials.md\n合法资料内容不应被备份脱敏跳过\n';
const USER_JSON_ARTIFACT =
  '{"token":"user-keep-token","secret":"user-keep-secret","password":"user-keep-password","nested":{"accessToken":"user-keep-access","note":"原样保留"}}';
const PIXEL_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';

function parseCli(argv) {
  const options = {
    skipBuild: false,
    keepData: false,
    outDir: path.join(ROOT, 'docs', 'ui', 'screenshots'),
    evidencePath: path.join(ROOT, 'docs', 'ui', 'data-management-evidence.json')
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--skip-build') options.skipBuild = true;
    else if (token === '--keep-data') options.keepData = true;
    else if (token === '--out-dir' || token === '--evidence') {
      const value = argv[index + 1];
      if (!value) throw new Error(`${token} 缺少路径`);
      index += 1;
      if (token === '--out-dir') options.outDir = path.resolve(value);
      else options.evidencePath = path.resolve(value);
    } else if (token === '--help' || token === '-h') {
      options.help = true;
    } else {
      throw new Error(`未知参数：${token}`);
    }
  }
  return options;
}

function toRepoRelativePosixPath(targetPath) {
  return path.relative(ROOT, targetPath).split(path.sep).join('/');
}

function jsString(value) {
  return JSON.stringify(String(value));
}

async function evalPage(client, expression) {
  return evaluate(client, expression, {
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  });
}

async function listRelativeFiles(root) {
  const files = [];
  const walk = async (dir, prefix) => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error && error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(fullPath, relative);
      else if (entry.isFile()) files.push(relative);
    }
  };
  await walk(root, '');
  return files.sort();
}

function readCredentialSnapshot() {
  if (process.platform !== 'win32') return { available: false, output: null };
  const result = spawnSync('cmdkey', ['/list'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (result.status !== 0) return { available: false, output: null };
  return { available: true, output: result.stdout ?? '' };
}

function clickDataButtonScript(label) {
  return `(() => {
    const section = [...document.querySelectorAll('section.profile-card')].find(
      (item) => item.querySelector('h2')?.textContent?.trim() === '数据管理'
    );
    if (!section) return 'no-section';
    const button = [...section.querySelectorAll('button')].find(
      (item) => (item.textContent || '').trim() === ${jsString(label)}
    );
    if (!button) return 'no-button';
    if (button.disabled) return 'disabled';
    button.click();
    return 'clicked';
  })()`;
}

async function main() {
  const options = parseCli(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(
      '用法：node scripts/verify-data-management.mjs [--skip-build] [--keep-data] [--out-dir <dir>] [--evidence <file>]\n'
    );
    return 0;
  }

  const startedAt = new Date();
  const checks = [];
  const evidence = {
    script: 'scripts/verify-data-management.mjs',
    generatedAt: startedAt.toISOString(),
    viewport: { width: WIDTH, height: HEIGHT },
    checks,
    screenshots: [],
    archive: {},
    reset: {},
    credentialManager: {},
    diagnostics: {},
    cleanup: {},
    electronExitCode: null,
    ok: false
  };

  const record = async (name, fn) => {
    try {
      const detail = (await fn()) ?? {};
      checks.push({ name, ok: true, detail });
      process.stdout.write(`✓ ${name}\n`);
    } catch (error) {
      checks.push({ name, ok: false, error: errorMessage(error) });
      process.stdout.write(`✗ ${name}：${errorMessage(error)}\n`);
      throw error;
    }
  };

  let tempRoot = null;
  let state = { child: null, client: null };
  let client = null;
  let diagnostics = null;
  let exitCode = 0;
  let failed = false;

  try {
    if (!options.skipBuild) {
      process.stdout.write('[verify] 构建主进程与渲染层…\n');
      await runBuild(ROOT, { log: (line) => process.stderr.write(`${line}\n`) });
    }
    await verifyBuildOutputs(ROOT);

    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'study-workbench-ticket21-'));
    const dataRoot = path.join(tempRoot, 'data');
    const profileDir = path.join(tempRoot, 'profile');
    const backupPath = path.join(tempRoot, 'ticket21-backup.zip');
    await fs.mkdir(profileDir, { recursive: true });
    evidence.dataRoot = '<temp>/data';
    evidence.backupPath = '<temp>/ticket21-backup.zip';

    const port = await getFreePort();
    const child = spawn(electronPath, buildElectronArgs({ port, profileDir }), {
      cwd: ROOT,
      env: buildElectronEnv(process.env, {
        dataDir: dataRoot,
        extraEnv: { STUDY_WORKBENCH_BACKUP_SAVE_PATH: backupPath }
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: false
    });
    state.child = child;
    let outputTail = '';
    child.stdout?.on('data', (chunk) => {
      outputTail = (outputTail + chunk.toString('utf8')).slice(-4000);
    });
    child.stderr?.on('data', (chunk) => {
      outputTail = (outputTail + chunk.toString('utf8')).slice(-4000);
    });

    const target = await waitForPageTarget({ port, timeoutMs: 30000 });
    client = new CdpClient(target.webSocketDebuggerUrl, { defaultTimeoutMs: 20000 });
    await client.connect();
    state.client = client;
    diagnostics = createDiagnostics();
    client.onEvent((method, params) => diagnostics.handleEvent(method, params));
    for (const method of ['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable', 'DOM.enable']) {
      await client.send(method, {});
    }
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: WIDTH,
      height: HEIGHT,
      deviceScaleFactor: 1,
      mobile: false
    });

    await waitForEval(
      client,
      "Boolean(document.querySelector('a[href=\"#/profile\"]') && document.querySelector('#root')?.textContent)",
      { timeoutMs: 30000, description: '应用就绪' }
    );

    // 通过真实 preload/IPC 预置应用数据（不向真实凭据管理器写入 API Key）。
    const seeded = await evalPage(
      client,
      `(async () => {
        const api = window.workbench;
        await api.updateProfile({ nickname: '真机验收用户' });
        await api.setProfileAvatar({ dataUrl: ${jsString(PIXEL_PNG_DATA_URL)} });
        await api.createModelConfig({
          name: '真机验收模型',
          providerTemplateId: 'ollama',
          baseUrl: 'http://localhost:11434/v1',
          model: 'qwen2.5:7b'
        });
        await api.createTodo({ title: '真机验收待办', date: '2026-12-24' });
        await api.addSubject({ name: '数学' });
        await api.updateTimerSettings({ mode: 'countdown', countdownMinutes: 25 });
        const withWorkspace = await api.createWorkspace({ mode: 'exploration', name: '真机验收工作区' });
        await api.setActiveMode({ mode: 'exploration' });
        return withWorkspace.workspaces.map((item) => ({ id: item.id, mode: item.mode, name: item.name }));
      })()`
    );
    const explorationWorkspace = seeded.find((item) => item.mode === 'exploration');
    assert(explorationWorkspace, '未能创建探索工作区');
    const examWorkspace = seeded.find((item) => item.mode === 'exam');
    assert(examWorkspace, '缺少默认备考工作区');

    // 向真实数据目录故意注入明文 Key 字段与凭据文件，验证归档脱敏。
    const modelsPath = path.join(dataRoot, 'models.json');
    const modelsRaw = JSON.parse(await fs.readFile(modelsPath, 'utf8'));
    modelsRaw.configs = (modelsRaw.configs ?? []).map((config) => ({
      ...config,
      apiKey: SENTINEL_KEY,
      secret: SENTINEL_KEY
    }));
    await fs.writeFile(modelsPath, `${JSON.stringify(modelsRaw, null, 2)}\n`, 'utf8');
    await fs.writeFile(
      path.join(dataRoot, 'credentials.json'),
      `${JSON.stringify({ apiKey: SENTINEL_KEY }, null, 2)}\n`,
      'utf8'
    );
    // 用户内容反向验证：资料库同名凭据文件与工作区 JSON 产物字段必须原字节保留。
    const userSourceRelative = `workspaces/exam/${examWorkspace.id}/library/sources/credentials.md`;
    const userArtifactRelative = `workspaces/exam/${examWorkspace.id}/artifacts/function.json`;
    await fs.mkdir(path.dirname(path.join(dataRoot, userSourceRelative)), { recursive: true });
    await fs.mkdir(path.dirname(path.join(dataRoot, userArtifactRelative)), { recursive: true });
    await fs.writeFile(path.join(dataRoot, userSourceRelative), USER_CREDENTIAL_SOURCE, 'utf8');
    await fs.writeFile(path.join(dataRoot, userArtifactRelative), USER_JSON_ARTIFACT, 'utf8');
    evidence.userContent = { userSourceRelative, userArtifactRelative };

    // 预置数据通过 API 直接写入后端，重载页面让渲染层从后端重新读取完整初始状态。
    await evalPage(client, 'location.reload(); true');
    await waitForEval(
      client,
      "Boolean(document.querySelector('a[href=\"#/profile\"]') && document.querySelector('#root')?.textContent)",
      { timeoutMs: 30000, description: '重载后应用就绪' }
    );

    await record('打开个人页并展示数据管理区域、数据目录与工作区存储位置', async () => {
      await evalPage(
        client,
        "(() => { location.hash = '#/profile'; return true; })()"
      );
      await waitForEval(
        client,
        "location.hash === '#/profile' && document.querySelector('h1')?.textContent?.trim() === '个人'",
        { timeoutMs: 10000, description: '个人页' }
      );
      await waitForEval(
        client,
        `document.body.textContent.includes(${jsString(dataRoot)}) && document.body.textContent.includes(${jsString(path.join(dataRoot, 'workspaces'))})`,
        { timeoutMs: 10000, description: '存储位置展示' }
      );
      const info = await evalPage(
        client,
        `(() => {
          const section = [...document.querySelectorAll('section.profile-card')].find(
            (item) => item.querySelector('h2')?.textContent?.trim() === '数据管理'
          );
          if (!section) return null;
          return {
            title: section.querySelector('h2')?.textContent?.trim(),
            text: section.textContent,
            buttons: [...section.querySelectorAll('button')].map((button) => ({
              text: (button.textContent || '').trim(),
              disabled: button.disabled
            })),
            horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth
          };
        })()`
      );
      assert(info, '未找到数据管理区域');
      assertEqual(info.title, '数据管理', '数据管理标题');
      assert(info.text.includes(dataRoot), '数据管理区域未展示数据目录');
      assert(info.text.includes(path.join(dataRoot, 'workspaces')), '数据管理区域未展示工作区位置');
      for (const label of ['打开数据文件夹', '打开工作区文件夹', '导出备份', '重置所有数据']) {
        assert(info.buttons.some((button) => button.text === label && !button.disabled), `缺少可用按钮：${label}`);
      }
      assert(!info.horizontalOverflow, '个人页存在横向溢出');
      return { buttons: info.buttons.map((button) => button.text) };
    });

    await record('暗色 1512x982 截图（数据管理区域）', async () => {
      assertEqual(await evalPage(client, "document.documentElement.dataset.theme || null"), 'dark', '初始主题');
      await evalPage(
        client,
        `(() => {
          const section = [...document.querySelectorAll('section.profile-card')].find(
            (item) => item.querySelector('h2')?.textContent?.trim() === '数据管理'
          );
          section?.scrollIntoView({ block: 'center' });
          return true;
        })()`
      );
      await sleep(300);
      const filePath = path.join(options.outDir, `data-management-dark-${WIDTH}x${HEIGHT}.png`);
      const shot = await captureScreenshot(client, { filePath, width: WIDTH, height: HEIGHT });
      const sha256 = createHash('sha256').update(await fs.readFile(filePath)).digest('hex');
      evidence.screenshots.push({
        theme: 'dark',
        ...shot,
        path: toRepoRelativePosixPath(filePath),
        sha256
      });
      return { path: toRepoRelativePosixPath(filePath), bytes: shot.bytes, sha256 };
    });

    await record('打开数据文件夹与工作区文件夹（走真实 shell/后端固定目录）', async () => {
      await evalPage(client, clickDataButtonScript('打开数据文件夹'));
      await waitForEval(
        client,
        "document.body.textContent.includes('已打开数据文件夹')",
        { timeoutMs: 8000, description: '打开数据文件夹反馈' }
      );
      await evalPage(client, clickDataButtonScript('打开工作区文件夹'));
      await waitForEval(
        client,
        "document.body.textContent.includes('已打开工作区文件夹')",
        { timeoutMs: 8000, description: '打开工作区文件夹反馈' }
      );
      return { openedDataFolder: true, openedWorkspaceFolder: true };
    });

    await record('导出备份：真实 IPC 生成归档，清单完整且无明文 API Key/凭据文件', async () => {
      const clicked = await evalPage(client, clickDataButtonScript('导出备份'));
      assertEqual(clicked, 'clicked', '点击导出备份');
      await waitForEval(
        client,
        `document.body.textContent.includes(${jsString(`备份已导出：${backupPath}`)})`,
        { timeoutMs: 15000, description: '导出成功反馈' }
      );
      const archiveBytes = await fs.readFile(backupPath);
      const entries = unzipSync(new Uint8Array(archiveBytes));
      const manifest = JSON.parse(strFromU8(entries['manifest.json']));
      const paths = Object.keys(entries).sort();
      const dataPaths = paths.filter((entry) => entry !== 'manifest.json');

      assertEqual(manifest.format, 'study-workbench-backup', '归档清单 format');
      assertEqual(manifest.version, 1, '归档清单 version');
      assertEqual(manifest.files.map((file) => file.path).join('|'), dataPaths.join('|'), '清单文件列表');
      for (const file of manifest.files) {
        assert(entries[file.path], `归档缺少清单成员 ${file.path}`);
        const memberBytes = Buffer.from(entries[file.path]);
        assertEqual(file.bytes, memberBytes.byteLength, `成员字节数 ${file.path}`);
        const actualSha256 = createHash('sha256').update(memberBytes).digest('hex');
        assertEqual(file.sha256, actualSha256, `成员 SHA-256 不一致 ${file.path}`);
      }
      for (const expected of [
        'settings.json',
        'presets.json',
        'skills.json',
        'todos.json',
        'timer.json',
        'profile.json',
        'models.json'
      ]) {
        assert(paths.includes(expected), `归档缺少 ${expected}`);
      }
      assert(paths.some((entry) => entry.startsWith('profile/')), '归档缺少头像文件');
      assert(paths.some((entry) => entry.endsWith('/workspace.json')), '归档缺少工作区元数据');
      assert(paths.some((entry) => entry.endsWith('/学习档案.md')), '归档缺少学习档案');
      // 顶层已知凭据文件必须跳过；用户资料库里的同名文件必须原字节保留。
      assert(!paths.includes('credentials.json'), '顶层 credentials.json 不应进入归档');
      assert(paths.includes(userSourceRelative), '用户资料 credentials.md 不应被跳过');
      assertEqual(strFromU8(entries[userSourceRelative]), USER_CREDENTIAL_SOURCE, '用户资料 credentials.md 字节');
      assert(paths.includes(userArtifactRelative), '工作区 JSON 产物不应被跳过');
      assertEqual(strFromU8(entries[userArtifactRelative]), USER_JSON_ARTIFACT, '工作区 JSON 产物字段与格式');
      assertEqual(archiveBytes.indexOf(Buffer.from(SENTINEL_KEY, 'utf8')), -1, '归档原始字节不应含明文 Key');
      for (const entryPath of paths) {
        assertEqual(
          Buffer.from(entries[entryPath]).indexOf(Buffer.from(SENTINEL_KEY, 'utf8')),
          -1,
          `归档成员不应含明文 Key：${entryPath}`
        );
      }
      const archivedModels = JSON.parse(strFromU8(entries['models.json']));
      const archivedConfig = archivedModels.configs.find((config) => config.name === '真机验收模型');
      assert(archivedConfig, '归档缺少模型配置');
      assert(!('apiKey' in archivedConfig) && !('secret' in archivedConfig), '模型配置仍含密钥字段');
      assertEqual(archivedConfig.hasApiKey, false, '模型配置 hasApiKey 应保持 false');

      evidence.archive = {
        path: '<temp>/ticket21-backup.zip',
        bytes: archiveBytes.length,
        sha256: createHash('sha256').update(archiveBytes).digest('hex'),
        entryCount: paths.length,
        manifestFormat: manifest.format,
        manifestVersion: manifest.version,
        manifestSha256Recomputed: true,
        hasCredentialFile: false,
        sentinelAbsentInRawBytes: true,
        sentinelAbsentInAllMembers: true,
        userContentPreservedByteExact: true,
        userContent: { userSourceRelative, userArtifactRelative },
        modelConfigNames: archivedModels.configs.map((config) => config.name)
      };
      return evidence.archive;
    });

    await record('切换浅色主题并保存 1512x982 截图（数据管理区域）', async () => {
      const clickedLight = await evalPage(
        client,
        `(() => {
          const region = [...document.querySelectorAll('section')].find(
            (item) => item.querySelector('h2')?.textContent?.trim() === '外观'
          );
          const button = region && [...region.querySelectorAll('button')].find(
            (item) => (item.textContent || '').trim() === '浅色'
          );
          if (!button || button.disabled) return false;
          button.click();
          return true;
        })()`
      );
      assert(clickedLight, '无法点击浅色主题');
      await waitForEval(client, "document.documentElement.dataset.theme === 'light'", {
        timeoutMs: 8000,
        description: '浅色主题生效'
      });
      await evalPage(
        client,
        `(() => {
          const section = [...document.querySelectorAll('section.profile-card')].find(
            (item) => item.querySelector('h2')?.textContent?.trim() === '数据管理'
          );
          section?.scrollIntoView({ block: 'center' });
          return true;
        })()`
      );
      await sleep(300);
      const filePath = path.join(options.outDir, `data-management-light-${WIDTH}x${HEIGHT}.png`);
      const shot = await captureScreenshot(client, { filePath, width: WIDTH, height: HEIGHT });
      const sha256 = createHash('sha256').update(await fs.readFile(filePath)).digest('hex');
      evidence.screenshots.push({
        theme: 'light',
        ...shot,
        path: toRepoRelativePosixPath(filePath),
        sha256
      });
      return { path: toRepoRelativePosixPath(filePath), bytes: shot.bytes, sha256 };
    });

    await record('重置二次确认：对话框可访问、确认后清空数据并重回初始状态', async () => {
      const preResetUi = await evalPage(
        client,
        `(() => {
          const identity = [...document.querySelectorAll('section')].find(
            (item) => item.querySelector('h2')?.textContent?.trim() === '个人资料'
          );
          const modelRegion = [...document.querySelectorAll('section')].find(
            (item) => item.querySelector('h2')?.textContent?.trim() === '模型设置'
          );
          const nickname = identity?.querySelector('input[type="text"], input:not([type])');
          return {
            nicknameValue: nickname ? nickname.value : null,
            modelArticles: modelRegion ? modelRegion.querySelectorAll('article').length : -1,
            workspaceVisible: document.body.textContent.includes('真机验收工作区')
          };
        })()`
      );
      assertEqual(preResetUi.nicknameValue, '真机验收用户', '重置前页面昵称');
      assert(preResetUi.modelArticles >= 1, '重置前页面应展示已配置模型');
      assert(preResetUi.workspaceVisible, '重置前侧边栏应展示探索工作区');

      const credentialBefore = readCredentialSnapshot();
      const clicked = await evalPage(client, clickDataButtonScript('重置所有数据'));
      assertEqual(clicked, 'clicked', '点击重置所有数据');
      await waitForEval(client, "Boolean(document.querySelector('[role=\"dialog\"]'))", {
        timeoutMs: 5000,
        description: '重置确认对话框'
      });
      const dialog = await evalPage(
        client,
        `(() => {
          const dialog = document.querySelector('[role="dialog"]');
          const active = document.activeElement;
          return {
            ariaModal: dialog?.getAttribute('aria-modal'),
            labelledby: dialog?.getAttribute('aria-labelledby'),
            describedby: dialog?.getAttribute('aria-describedby'),
            title: document.getElementById(dialog?.getAttribute('aria-labelledby') || '')?.textContent?.trim(),
            description: document.getElementById(dialog?.getAttribute('aria-describedby') || '')?.textContent || '',
            focusedText: (active?.textContent || '').trim(),
            buttons: [...(dialog?.querySelectorAll('button') || [])].map((button) => (button.textContent || '').trim())
          };
        })()`
      );
      assertEqual(dialog.ariaModal, 'true', '对话框 aria-modal');
      assertEqual(dialog.title, '重置所有数据', '对话框标题');
      assert(dialog.description.includes('API Key 不会被删除'), '对话框应说明不删除凭据管理器 Key');
      assertEqual(dialog.focusedText, '取消', '初始焦点应在取消按钮');
      assert(dialog.buttons.includes('取消') && dialog.buttons.includes('确认重置'), '对话框按钮不完整');

      await evalPage(
        client,
        `(() => {
          const button = [...document.querySelectorAll('[role="dialog"] button')].find(
            (item) => (item.textContent || '').trim() === '确认重置'
          );
          if (!button) throw new Error('未找到确认重置按钮');
          button.click();
          return true;
        })()`
      );
      await waitForEval(
        client,
        "document.body.textContent.includes('数据已重置，已恢复到初始状态')",
        { timeoutMs: 20000, description: '重置成功提示' }
      );
      await waitForEval(client, "document.documentElement.dataset.theme === 'dark'", {
        timeoutMs: 10000,
        description: '重置后恢复默认暗色主题'
      });
      await waitForEval(client, "!document.querySelector('[role=\"dialog\"]')", {
        timeoutMs: 5000,
        description: '重置后对话框关闭'
      });

      const stateAfter = await evalPage(
        client,
        `(async () => {
          const api = window.workbench;
          const snapshot = await api.getSnapshot();
          const todos = await api.getTodos();
          const timer = await api.getTimerSnapshot();
          const avatar = await api.getProfileAvatar();
          const section = [...document.querySelectorAll('section.profile-card')].find(
            (item) => item.querySelector('h2')?.textContent?.trim() === '数据管理'
          );
          const appearance = [...document.querySelectorAll('section')].find(
            (item) => item.querySelector('h2')?.textContent?.trim() === '外观'
          );
          const modelRegion = [...document.querySelectorAll('section')].find(
            (item) => item.querySelector('h2')?.textContent?.trim() === '模型设置'
          );
          const identity = [...document.querySelectorAll('section')].find(
            (item) => item.querySelector('h2')?.textContent?.trim() === '个人资料'
          );
          const nickname = identity?.querySelector('input[type="text"], input:not([type])');
          const darkButton = appearance && [...appearance.querySelectorAll('button')].find(
            (item) => (item.textContent || '').trim() === '深色'
          );
          return {
            theme: document.documentElement.dataset.theme || null,
            snapshot,
            todos,
            timerSubjects: timer.subjects,
            avatar,
            dataManagementVisible: Boolean(section && section.textContent.includes('数据已重置，已恢复到初始状态')),
            modelArticles: modelRegion ? modelRegion.querySelectorAll('article').length : -1,
            nicknameValue: nickname ? nickname.value : null,
            darkPressed: darkButton?.getAttribute('aria-pressed') || null
          };
        })()`
      );
      const snapshot = stateAfter.snapshot;
      assertEqual(snapshot.settings.theme, 'dark', '重置后主题');
      assertEqual(snapshot.settings.activeMode, 'exam', '重置后模式');
      assertEqual(snapshot.profile.nickname, '', '重置后昵称');
      assertEqual(snapshot.profile.hasAvatar, false, '重置后头像状态');
      assertEqual(snapshot.modelConfigs.length, 0, '重置后模型配置数量');
      assertEqual(snapshot.workspaces.length, 1, '重置后工作区数量');
      assertEqual(snapshot.workspaces[0].name, '默认工作区', '重置后默认工作区');
      assert(!snapshot.workspaces.some((workspace) => workspace.id === explorationWorkspace.id), '旧探索工作区仍存在');
      assertEqual(stateAfter.todos.items.length, 0, '重置后待办数量');
      assertEqual(stateAfter.timerSubjects.length, 0, '重置后计时科目数量');
      assertEqual(stateAfter.avatar, null, '重置后头像内容');
      assertEqual(stateAfter.nicknameValue, '', '重置后页面昵称输入框');
      assertEqual(stateAfter.modelArticles, 0, '重置后页面模型配置卡片数量');
      assertEqual(stateAfter.darkPressed, 'true', '重置后页面外观选中深色');
      assert(stateAfter.dataManagementVisible, '重置后数据管理区域未展示重置提示');

      const diskFiles = await listRelativeFiles(dataRoot);
      assert(!diskFiles.some((file) => file.includes(explorationWorkspace.id)), '数据目录仍残留旧工作区文件');
      assert(!diskFiles.some((file) => /profile\/avatar/i.test(file)), '数据目录仍残留头像文件');
      for (const file of diskFiles) {
        const content = await fs.readFile(path.join(dataRoot, file));
        assertEqual(
          content.indexOf(Buffer.from(SENTINEL_KEY, 'utf8')),
          -1,
          `重置后数据文件不应含旧 Key：${file}`
        );
        const text = content.toString('utf8');
        if (file === 'models.json') {
          const models = JSON.parse(text);
          assertEqual((models.configs ?? []).length, 0, '重置后磁盘 models.json 仍有配置');
        }
        if (file === 'profile.json') {
          assert(!text.includes('真机验收用户'), '重置后 profile.json 仍有旧昵称');
        }
        if (file === 'todos.json') {
          const todos = JSON.parse(text);
          assertEqual((todos.items ?? []).length, 0, '重置后磁盘 todos.json 仍有待办');
        }
      }
      const credentialAfter = readCredentialSnapshot();
      const unchanged = credentialBefore.available && credentialAfter.available
        ? credentialBefore.output === credentialAfter.output
        : null;
      if (unchanged === false) throw new Error('重置前后 Windows 凭据管理器条目发生变化');
      evidence.credentialManager = {
        method: 'cmdkey /list before/after reset',
        available: credentialBefore.available && credentialAfter.available,
        unchanged
      };
      evidence.reset = {
        preResetUi,
        workspaceFilesRemaining: diskFiles,
        snapshotDefault: true,
        themeRevertedToDark: stateAfter.theme === 'dark',
        uiRefreshed:
          preResetUi.nicknameValue === '真机验收用户' &&
          preResetUi.modelArticles >= 1 &&
          stateAfter.nicknameValue === '' &&
          stateAfter.modelArticles === 0
      };
      assert(evidence.reset.uiRefreshed, '重置前后页面状态未正确刷新');
      return { filesRemaining: diskFiles.length, credentialManagerUnchanged: unchanged };
    });

    await record('重置后主页预设入口仍指向新 store 并可正常进入预设对话', async () => {
      const result = await evalPage(
        client,
        `(async () => {
          const api = window.workbench;
          const entered = await api.enterHomePreset({ presetId: 'builtin-math' });
          const snapshot = await api.getSnapshot();
          const persistedThreads = entered.chat.threads.find((thread) => thread.id === entered.threadId) || null;
          return {
            presetId: entered.presetId,
            workspaceId: entered.workspaceId,
            threadId: entered.threadId,
            createdThread: entered.createdThread,
            snapshot,
            enteredSnapshot: entered.snapshot,
            persistedThreadFound: Boolean(persistedThreads),
            activeMode: snapshot.settings.activeMode
          };
        })()`
      );
      assertEqual(result.presetId, 'builtin-math', '主页预设入口 presetId');
      assertEqual(result.createdThread, true, '重置后进入预设应创建新对话');
      assertEqual(result.activeMode, 'exam', '主页预设入口应切回备考模式');
      assert(result.snapshot.workspaces.some((workspace) => workspace.id === result.workspaceId), '入口指向的工作区不在新快照中');
      assert(result.enteredSnapshot.workspaces.some((workspace) => workspace.id === result.workspaceId), '入口返回快照未包含新工作区');
      assert(result.persistedThreadFound, '入口返回的对话线程不在新快照中');
      return {
        presetId: result.presetId,
        workspaceId: result.workspaceId,
        threadId: result.threadId
      };
    });

    await record('运行期无未捕获异常/错误日志，无外部网络请求', async () => {
      const external = await evalPage(
        client,
        "performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => /^https?:\\/\\//i.test(name))"
      );
      assertEqual(external.length, 0, '不应有外部资源请求');
      evidence.diagnostics = {
        errors: [...diagnostics.errors],
        ignored: [...diagnostics.ignored],
        externalResources: external
      };
      assertEqual(diagnostics.errors.length, 0, `存在运行期错误日志：${JSON.stringify(diagnostics.errors.slice(0, 2))}`);
      return { errors: 0 };
    });

    evidence.ok = true;
  } catch (error) {
    failed = true;
    evidence.ok = false;
    evidence.error = errorMessage(error);
    process.stderr.write(`[verify] 失败：${errorMessage(error)}\n`);
    exitCode = 1;
  } finally {
    if (client && !client.closed) {
      try {
        if (!failed) {
          await evaluate(client, 'window.windowControls?.close?.(); true', {
            awaitPromise: false,
            returnByValue: true
          });
          if (state.child) await waitForChildExit(state.child, 6000);
        }
      } catch {
        // 窗口可能已关闭
      }
      client.close();
    }
    if (state.child && state.child.exitCode === null) {
      await killProcessTree(state.child.pid).catch(() => {});
      await waitForChildExit(state.child, 4000);
    }
    evidence.electronExitCode = state.child?.exitCode ?? null;
    if (evidence.ok && evidence.electronExitCode !== 0) {
      evidence.ok = false;
      if (exitCode === 0) exitCode = 1;
      process.stderr.write(`[verify] Electron 退出码异常：${evidence.electronExitCode}\n`);
    }
    if (tempRoot) {
      if (options.keepData) {
        evidence.cleanup = { kept: true, tempRootRemoved: false, error: null };
        process.stdout.write(`[verify] 保留临时目录：${tempRoot}\n`);
      } else {
        let cleanupError = null;
        try {
          await removeDirectory(tempRoot);
        } catch (error) {
          cleanupError = errorMessage(error);
        }
        const stillExists = await fs.access(tempRoot).then(
          () => true,
          () => false
        );
        if (!cleanupError && stillExists) cleanupError = '删除后临时目录仍存在';
        evidence.cleanup = {
          kept: false,
          tempRootRemoved: !stillExists && !cleanupError,
          error: cleanupError
        };
        if (cleanupError) {
          evidence.ok = false;
          if (exitCode === 0) exitCode = 1;
          process.stderr.write(`[verify] 临时目录清理失败：${cleanupError}\n`);
        }
      }
    } else {
      evidence.cleanup = { kept: false, tempRootRemoved: null, error: null, note: '未创建临时目录' };
    }
    try {
      let serialized = JSON.stringify(evidence, null, 2);
      if (tempRoot) {
        const escapedTempRoot = JSON.stringify(tempRoot).slice(1, -1);
        serialized = serialized.split(escapedTempRoot).join('<temp>').split(tempRoot).join('<temp>');
      }
      await fs.mkdir(path.dirname(options.evidencePath), { recursive: true });
      await fs.writeFile(options.evidencePath, `${serialized}\n`, 'utf8');
    } catch (error) {
      evidence.ok = false;
      if (exitCode === 0) exitCode = 1;
      process.stderr.write(`[verify] 写入证据失败：${errorMessage(error)}\n`);
    }
  }

  process.stdout.write(
    `[verify] ${evidence.ok ? '通过' : '失败'}：${checks.filter((item) => item.ok).length}/${checks.length} 项检查，证据 ${options.evidencePath}\n`
  );
  return exitCode;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    process.stderr.write(`[verify] 未预期异常：${errorMessage(error)}\n`);
    process.exitCode = 1;
  });
