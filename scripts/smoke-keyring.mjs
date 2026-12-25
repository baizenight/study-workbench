#!/usr/bin/env node
/**
 * 真机冒烟：生产构建 Electron 44 主进程 + Windows 凭据管理器（@napi-rs/keyring）。
 *
 * 运行方式（Windows，先构建）：
 *   pnpm build
 *   node scripts/smoke-keyring.mjs
 *
 * 脚本会：
 * - 用隔离的临时 STUDY_WORKBENCH_DATA_DIR 与临时 Chromium user-data-dir 启动真实 Electron 应用；
 * - 通过 CDP 驱动真实渲染进程的 window.workbench（主进程 KeyringCredentialStore + provider adapter）；
 * - 创建模型配置（主进程写入凭据管理器），再从外部用同一个 keyring Entry 校验值；
 * - 用已保存 Key 发起测试连接（主进程读取凭据管理器；端口不可达返回 network 即证明读到了 Key）；
 * - 检查真实界面显示「已保存（不回显）」，页面 DOM / 数据目录 / 进程日志均不含明文 Key；
 * - 清除已保存 Key 与删除配置，分别验证主进程删除了凭据管理器条目；
 * - 清理临时目录、进程与探针凭据，输出不含 secret 的 JSON 摘要。
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildElectronEnv, loadIpcChannels } from './lib/electron-harness.mjs';

const require = createRequire(import.meta.url);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(scriptDir, '..');
const electronPath = require('electron');
const { Entry } = require('@napi-rs/keyring');

const KEYRING_SERVICE = 'study-workbench';
const MODEL_NAME = 'smoke-model';
const CONFIG_NAME = '真实凭据冒烟';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('无法获取本地空闲端口'));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    ws.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (typeof message.id !== 'number') return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message || 'CDP 调用失败'));
      } else {
        pending.resolve(message.result);
      }
    });
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const pending of this.pending.values()) {
        pending.reject(new Error('CDP 连接已关闭'));
      }
      this.pending.clear();
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接 CDP WebSocket 超时')), 10000);
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('连接 CDP WebSocket 失败'));
        },
        { once: true }
      );
    });
    return new CdpClient(ws);
  }

  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error('CDP 连接已关闭'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 调用超时：${method}`));
      }, 15000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const response = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    });
    if (response.exceptionDetails) {
      const description =
        response.exceptionDetails.exception?.description ||
        response.exceptionDetails.text ||
        '页面脚本执行失败';
      throw new Error(description);
    }
    return response.result ? response.result.value : undefined;
  }

  close() {
    if (!this.closed) {
      this.closed = true;
      try {
        this.ws.close();
      } catch {
        // ignore
      }
    }
  }
}

async function waitForPageTarget(port, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (response.ok) {
        const targets = await response.json();
        const page = targets.find(
          (target) =>
            target.type === 'page' &&
            typeof target.webSocketDebuggerUrl === 'string' &&
            (String(target.url).includes('index.html') || String(target.url).startsWith('file:'))
        );
        if (page) return page;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(200);
  }
  throw new Error(`等待 Electron 调试页面超时：${lastError ? lastError.message : '无 page target'}`);
}

async function waitForWorkbench(cdp, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const ready = await cdp.evaluate(
        `typeof window.workbench === 'object' && window.workbench !== null && typeof window.workbench.getSnapshot === 'function'`
      );
      if (ready === true) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw new Error(`等待 window.workbench 超时：${lastError ? lastError.message : ''}`);
}

async function waitForProfileUi(cdp, expectedText, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let lastSnapshot = null;
  while (Date.now() < deadline) {
    try {
      const snapshot = await cdp.evaluate(`(() => {
        const heading = document.querySelector('h1');
        return {
          heading: heading ? heading.textContent : '',
          text: document.body ? document.body.innerText : '',
          html: document.documentElement ? document.documentElement.innerHTML : '',
          inputValues: Array.from(document.querySelectorAll('input')).map((input) => input.value)
        };
      })()`);
      lastSnapshot = snapshot;
      if (snapshot.heading === '个人' && snapshot.text.includes(expectedText)) {
        return snapshot;
      }
    } catch {
      // 页面刷新期间执行上下文可能短暂不可用，重试即可。
    }
    await sleep(150);
  }
  const text = lastSnapshot ? lastSnapshot.text.slice(0, 400) : '';
  throw new Error(`等待个人页渲染超时（heading/text：${text}）`);
}

async function listFilesRecursive(root) {
  const files = [];
  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
  }
  await walk(root);
  return files;
}

async function findFilesContaining(root, secret) {
  const needle = Buffer.from(secret, 'utf8');
  const hits = [];
  const files = await listFilesRecursive(root);
  for (const file of files) {
    let data;
    try {
      data = await fs.readFile(file);
    } catch {
      continue;
    }
    if (data.indexOf(needle) !== -1) {
      hits.push(path.relative(root, file));
    }
  }
  return { fileCount: files.length, hits };
}

function readKeyringPassword(account) {
  try {
    const entry = new Entry(KEYRING_SERVICE, account);
    const value = entry.getPassword();
    return typeof value === 'string' && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function deleteKeyringEntry(account) {
  try {
    const entry = new Entry(KEYRING_SERVICE, account);
    entry.deletePassword();
  } catch {
    // 不存在时忽略，保证清理幂等。
  }
}

async function main() {
  const mainBundle = path.join(appRoot, 'dist-electron', 'main', 'main.js');
  const rendererIndex = path.join(appRoot, 'dist', 'renderer', 'index.html');
  for (const file of [mainBundle, rendererIndex]) {
    try {
      await fs.access(file);
    } catch {
      throw new Error(`缺少构建产物 ${path.relative(appRoot, file)}，请先运行 pnpm build`);
    }
  }

  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'study-workbench-keyring-smoke-'));
  const dataRoot = path.join(tempRoot, 'data');
  const userDataDir = path.join(tempRoot, 'electron-user-data');
  await fs.mkdir(userDataDir, { recursive: true });
  const secret = `sk-smoke-${Date.now()}-${randomBytes(12).toString('hex')}`;
  const debugPort = await getFreePort();
  const deadPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${deadPort}/v1`;

  let child = null;
  let cdp = null;
  let createdConfigId = null;
  let logs = '';
  let exitInfo = null;
  const summary = { ok: false };

  const appendLogs = (chunk) => {
    logs += chunk.toString('utf8');
    if (logs.length > 200000) logs = logs.slice(-100000);
  };

  try {
    child = spawn(
      electronPath,
      [appRoot, `--remote-debugging-port=${debugPort}`, `--user-data-dir=${userDataDir}`],
      {
        cwd: appRoot,
        env: buildElectronEnv(process.env, { dataDir: dataRoot }),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      }
    );
    child.stdout.on('data', appendLogs);
    child.stderr.on('data', appendLogs);
    const exited = new Promise((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    child.once('error', (error) => {
      appendLogs(`child error: ${error.message}`);
    });

    const page = await waitForPageTarget(debugPort);
    cdp = await CdpClient.connect(page.webSocketDebuggerUrl);
    await waitForWorkbench(cdp);

    const userAgent = await cdp.evaluate('navigator.userAgent');
    const contractInfo = await loadIpcChannels(appRoot);
    const expectedWorkbenchMethods = [
      ...contractInfo.keys,
      'onAppCloseRequest',
      'onChatStream',
      'onWorkspaceFilesChanged'
    ].sort();
    const bridge = await cdp.evaluate(`(() => {
      const api = window.workbench;
      const keys = Object.keys(api).sort();
      const expected = ${JSON.stringify(expectedWorkbenchMethods)};
      return {
        count: keys.length,
        expectedCount: expected.length,
        missing: expected.filter((key) => typeof api[key] !== 'function'),
        extra: keys.filter((key) => !expected.includes(key)),
        hasProfileMethod: typeof api.createModelConfig === 'function' && typeof api.testModelConnection === 'function',
        hasTodoMethod: typeof api.getTodos === 'function' && typeof api.createTodo === 'function',
        hasTimerMethod: typeof api.getTimerSnapshot === 'function' && typeof api.updateTimerSettings === 'function'
      };
    })()`);
    if (
      bridge.count !== bridge.expectedCount ||
      bridge.missing.length > 0 ||
      bridge.extra.length > 0 ||
      !bridge.hasProfileMethod ||
      !bridge.hasTodoMethod ||
      !bridge.hasTimerMethod
    ) {
      throw new Error(`preload 方法数量或组成不符合预期：${JSON.stringify(bridge)}`);
    }

    const created = await cdp.evaluate(`(async () => {
      const snapshot = await window.workbench.createModelConfig({
        name: ${JSON.stringify(CONFIG_NAME)},
        providerTemplateId: 'custom',
        baseUrl: ${JSON.stringify(baseUrl)},
        model: ${JSON.stringify(MODEL_NAME)},
        apiKey: ${JSON.stringify(secret)}
      });
      const config = snapshot.modelConfigs[0];
      return {
        id: config ? config.id : null,
        hasApiKey: config ? config.hasApiKey : null,
        defaultModelConfigId: snapshot.defaultModelConfigId,
        configCount: snapshot.modelConfigs.length
      };
    })()`);
    if (!created.id || created.hasApiKey !== true || created.defaultModelConfigId !== created.id) {
      throw new Error(`创建模型配置结果不符合预期：${JSON.stringify(created)}`);
    }
    createdConfigId = created.id;
    const keyringAccount = `model-api-key:${createdConfigId}`;
    const keyringAfterCreate = readKeyringPassword(keyringAccount);
    if (keyringAfterCreate !== secret) {
      throw new Error('主进程保存后，外部 keyring 读取值与探针 Key 不一致');
    }

    const connection = await cdp.evaluate(`window.workbench.testModelConnection({
      configId: ${JSON.stringify(createdConfigId)},
      providerTemplateId: 'custom',
      baseUrl: ${JSON.stringify(baseUrl)},
      model: ${JSON.stringify(MODEL_NAME)}
    })`);
    const storedKeyReadProven =
      connection &&
      connection.ok === false &&
      connection.code === 'network' &&
      typeof connection.message === 'string' &&
      !connection.message.includes(secret);
    if (!storedKeyReadProven) {
      throw new Error(`已保存 Key 测试连接结果不符合预期：${JSON.stringify(connection)}`);
    }

    await cdp.evaluate(`(async () => {
      window.location.hash = '#/profile';
      window.location.reload();
      return true;
    })()`);
    await waitForWorkbench(cdp);
    const ui = await waitForProfileUi(cdp, CONFIG_NAME);
    const uiNoSecret =
      !ui.text.includes(secret) &&
      !ui.html.includes(secret) &&
      !ui.inputValues.some((value) => value.includes(secret));
    const uiShowsSavedStatus =
      ui.text.includes('模型设置') &&
      ui.text.includes('API Key 已保存（不回显）') &&
      ui.text.includes(CONFIG_NAME);
    if (!uiNoSecret || !uiShowsSavedStatus) {
      throw new Error(`个人页界面校验失败：noSecret=${uiNoSecret} showsSaved=${uiShowsSavedStatus}`);
    }

    const dataScan = await findFilesContaining(dataRoot, secret);
    if (dataScan.hits.length > 0) {
      throw new Error(`数据目录发现明文 Key：${dataScan.hits.join(', ')}`);
    }
    const modelsJsonText = await fs.readFile(path.join(dataRoot, 'models.json'), 'utf8');
    const modelsJson = JSON.parse(modelsJsonText);
    if (modelsJsonText.includes(secret) || modelsJson.configs?.[0]?.hasApiKey !== true) {
      throw new Error('models.json 校验失败');
    }

    const cleared = await cdp.evaluate(`(async () => {
      const snapshot = await window.workbench.updateModelConfig({
        id: ${JSON.stringify(createdConfigId)},
        name: ${JSON.stringify(CONFIG_NAME)},
        providerTemplateId: 'custom',
        baseUrl: ${JSON.stringify(baseUrl)},
        model: ${JSON.stringify(MODEL_NAME)},
        clearApiKey: true
      });
      const config = snapshot.modelConfigs.find((item) => item.id === ${JSON.stringify(createdConfigId)});
      return { hasApiKey: config ? config.hasApiKey : null };
    })()`);
    if (cleared.hasApiKey !== false || readKeyringPassword(keyringAccount) !== null) {
      throw new Error('清除已保存 Key 后凭据管理器仍存在条目或配置状态不正确');
    }

    const reAdded = await cdp.evaluate(`(async () => {
      const snapshot = await window.workbench.updateModelConfig({
        id: ${JSON.stringify(createdConfigId)},
        name: ${JSON.stringify(CONFIG_NAME)},
        providerTemplateId: 'custom',
        baseUrl: ${JSON.stringify(baseUrl)},
        model: ${JSON.stringify(MODEL_NAME)},
        apiKey: ${JSON.stringify(secret)}
      });
      const config = snapshot.modelConfigs.find((item) => item.id === ${JSON.stringify(createdConfigId)});
      return { hasApiKey: config ? config.hasApiKey : null };
    })()`);
    if (reAdded.hasApiKey !== true || readKeyringPassword(keyringAccount) !== secret) {
      throw new Error('重新写入 Key 后凭据状态不符合预期');
    }

    const deleted = await cdp.evaluate(`(async () => {
      const snapshot = await window.workbench.deleteModelConfig({
        id: ${JSON.stringify(createdConfigId)}
      });
      return {
        configCount: snapshot.modelConfigs.length,
        defaultModelConfigId: snapshot.defaultModelConfigId
      };
    })()`);
    if (deleted.configCount !== 0 || deleted.defaultModelConfigId !== null) {
      throw new Error(`删除配置结果不符合预期：${JSON.stringify(deleted)}`);
    }
    if (readKeyringPassword(keyringAccount) !== null) {
      throw new Error('删除模型配置后凭据管理器仍存在条目');
    }

    try {
      await cdp.evaluate('window.close(); true');
    } catch {
      // 窗口关闭后执行上下文可能立即销毁。
    }
    cdp.close();
    cdp = null;

    const exitResult = await Promise.race([exited, sleep(10000).then(() => null)]);
    if (exitResult === null) {
      child.kill();
      exitInfo = await Promise.race([exited, sleep(3000).then(() => ({ code: null, signal: 'killed' }))]);
    } else {
      exitInfo = exitResult;
    }
    child = null;

    const finalTreeScan = await findFilesContaining(tempRoot, secret);
    const logsHaveSecret = logs.includes(secret);
    if (finalTreeScan.hits.length > 0 || logsHaveSecret) {
      throw new Error(
        `最终扫描发现明文 Key：files=${finalTreeScan.hits.join(',')} logs=${logsHaveSecret}`
      );
    }

    Object.assign(summary, {
      ok: true,
      electronUserAgent: userAgent,
      ipcMethodCount: bridge.count,
      keyringSetVerified: true,
      storedKeyReadVerified: storedKeyReadProven,
      connectionCode: connection.code,
      connectionMessage: connection.message,
      profileUiNoSecret: uiNoSecret,
      profileUiShowsStoredCredential: uiShowsSavedStatus,
      dataDirFilesScanned: dataScan.fileCount,
      dataDirNoPlaintextSecret: dataScan.hits.length === 0,
      tempTreeFilesScanned: finalTreeScan.fileCount,
      tempTreeAndLogsNoPlaintextSecret: true,
      modelsJsonHasApiKeyOnly: modelsJson.configs[0]?.hasApiKey === true,
      clearKeyRemovedKeyringEntry: true,
      deleteConfigRemovedKeyringEntry: true,
      appExit: exitInfo
    });
    console.log(JSON.stringify(summary, null, 2));
  } catch (error) {
    summary.ok = false;
    summary.error = error instanceof Error ? error.message : String(error);
    summary.appExit = exitInfo;
    console.error(JSON.stringify(summary, null, 2));
    process.exitCode = 1;
  } finally {
    if (cdp) {
      try {
        await cdp.evaluate('window.close(); true');
      } catch {
        // ignore
      }
      cdp.close();
    }
    if (child && child.exitCode === null) {
      try {
        child.kill();
      } catch {
        // ignore
      }
      await sleep(500);
    }
    if (createdConfigId) {
      deleteKeyringEntry(`model-api-key:${createdConfigId}`);
    }
    await sleep(200);
    try {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // 临时目录清理失败不影响主结果；路径已打印在下方（不含 secret）。
      console.error(`清理临时目录失败：${tempRoot}`);
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
