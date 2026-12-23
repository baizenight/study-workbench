// Electron / CDP 运行时封装：复用 electron-harness 的启动参数、CDP、等待与进程清理原语。
import { spawn } from 'node:child_process';
import electronPath from 'electron';
import {
  buildElectronArgs,
  buildElectronEnv,
  CdpClient,
  errorMessage,
  evaluate,
  getFreePort,
  killProcessTree,
  removeDirectory,
  sleep,
  waitForChildExit,
  waitForEval,
  waitForPageTarget
} from '../electron-harness.mjs';
import { SELECTORS } from './selectors.mjs';

export function createLogger() {
  return (...parts) => {
    const line = parts
      .map((part) => (typeof part === 'string' ? part : String(part)))
      .join(' ');
    process.stderr.write(`${line}\n`);
  };
}

export function createState() {
  return {
    child: null,
    client: null,
    tempRoot: null,
    dataRoot: null,
    profileDir: null,
    cleanupPromise: null
  };
}

function attachElectronProcess(child, { log, launchState }) {
  const append = (chunk, streamName) => {
    const text = chunk.toString('utf8');
    launchState.outputTail = (launchState.outputTail + text).slice(-6000);
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (line.length > 0) log(`[electron:${streamName}] ${line}`);
    }
  };
  child.stdout?.on('data', (chunk) => append(chunk, 'out'));
  child.stderr?.on('data', (chunk) => append(chunk, 'err'));
  child.once('error', (error) => {
    launchState.error = error;
    log(`[verify] Electron 进程错误：${errorMessage(error)}`);
  });
  child.once('exit', (code, signal) => {
    launchState.exited = true;
    launchState.exitInfo = { code, signal };
    log(`[verify] Electron 已退出（code=${code ?? 'null'}${signal ? `，signal=${signal}` : ''}）`);
  });
}

export function createAliveChecker({ launchState, getClient }) {
  return () => {
    if (launchState.error) {
      throw new Error(
        `启动 Electron 失败：${errorMessage(launchState.error)}${
          launchState.outputTail.trim() ? `\n--- Electron 输出末尾 ---\n${launchState.outputTail.trim()}` : ''
        }`
      );
    }
    if (launchState.exited) {
      const code = launchState.exitInfo?.code ?? 'null';
      const hint =
        code === 0
          ? '退出码为 0 通常意味着单实例锁被占用（请先结束残留 Electron 进程）。'
          : '可能原因：单实例锁被占用、构建产物缺失或主进程启动报错。';
      throw new Error(
        `Electron 在验证完成前退出（退出码 ${code}）。${hint}${
          launchState.outputTail.trim() ? `\n--- Electron 输出末尾 ---\n${launchState.outputTail.trim()}` : ''
        }`
      );
    }
    const client = typeof getClient === 'function' ? getClient() : null;
    if (client && client.closed) throw new Error('CDP 连接已关闭（Electron 可能已退出）');
  };
}

export function waitForCondition(client, expression, { timeoutMs, description, beforePoll, intervalMs = 150 }) {
  return waitForEval(client, expression, {
    timeoutMs,
    intervalMs,
    description,
    ignoreErrors: true,
    beforePoll
  });
}

export async function waitForPageReady(client, { timeoutMs, beforePoll }) {
  const deadline = Date.now() + timeoutMs;
  const remaining = (label) => {
    if (typeof beforePoll === 'function') beforePoll();
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`等待${label}超时（${timeoutMs}ms）`);
    return left;
  };
  const rootLiteral = JSON.stringify(SELECTORS.root);
  const fatalLiteral = JSON.stringify(SELECTORS.appFatal);
  const headingLiteral = JSON.stringify(SELECTORS.pageHeading);
  await waitForCondition(client, 'document.readyState === "complete"', {
    timeoutMs: remaining('页面加载'),
    description: '页面就绪（readyState=complete）',
    beforePoll
  });
  await waitForCondition(
    client,
    `Boolean(document.querySelector(${rootLiteral}) && document.querySelector(${rootLiteral}).childElementCount > 0)`,
    {
      timeoutMs: remaining('React 挂载'),
      description: '页面就绪（#root 已挂载）',
      beforePoll
    }
  );
  await waitForCondition(
    client,
    'typeof window.workbench === "object" && window.workbench !== null',
    {
      timeoutMs: remaining('preload API'),
      description: '页面就绪（window.workbench 可用）',
      beforePoll
    }
  );
  for (;;) {
    const left = remaining('应用主界面');
    const state = await evaluate(
      client,
      `(() => {
        const root = document.querySelector(${rootLiteral});
        if (!root) return { kind: 'pending' };
        const fatal = root.querySelector(${fatalLiteral});
        if (fatal) return { kind: 'fatal', message: String(fatal.textContent || '').trim().slice(0, 400) };
        const heading = root.querySelector(${headingLiteral});
        if (heading) return { kind: 'ready' };
        return { kind: 'pending' };
      })()`,
      { awaitPromise: false, returnByValue: true, timeoutMs: Math.max(500, Math.min(left, 10000)) }
    );
    if (state?.kind === 'ready') break;
    if (state?.kind === 'fatal') throw new Error(`应用渲染了致命错误界面：${state.message || '未知错误'}`);
    if (Date.now() >= deadline) throw new Error(`等待应用主界面超时（${timeoutMs}ms）`);
    await sleep(150);
  }
  await evaluate(
    client,
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
    { awaitPromise: true, returnByValue: true, timeoutMs: remaining('两帧 rAF') }
  );
  await sleep(250);
}

export async function applyViewport(client, { width, height, timeoutMs }) {
  await client.send(
    'Emulation.setDeviceMetricsOverride',
    { width, height, deviceScaleFactor: 1, mobile: false },
    { timeoutMs }
  );
  const viewport = await evaluate(
    client,
    '({ innerWidth: window.innerWidth, innerHeight: window.innerHeight, devicePixelRatio: window.devicePixelRatio })',
    { awaitPromise: false, returnByValue: true, timeoutMs }
  );
  if (!viewport || viewport.innerWidth !== width || viewport.innerHeight !== height) {
    throw new Error(
      `视口尺寸不符：期望 ${width}x${height}，实际 ${viewport?.innerWidth}x${viewport?.innerHeight}`
    );
  }
  return viewport;
}

export async function spawnElectronInstance({ root, dataRoot, profileDir, log, state }) {
  const port = await getFreePort();
  const args = buildElectronArgs({ port, profileDir });
  const env = buildElectronEnv(process.env, { dataDir: dataRoot });
  log(`[verify] 启动 Electron（调试端口 ${port}）：${electronPath} ${args.join(' ')}`);
  log(`[verify] 隔离数据目录：${dataRoot}`);
  log(`[verify] 隔离 user-data-dir：${profileDir}`);
  let child;
  try {
    child = spawn(electronPath, args, {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: false
    });
  } catch (error) {
    throw new Error(`启动 Electron 失败：${errorMessage(error)}`);
  }
  state.child = child;
  const launchState = { exited: false, exitInfo: null, error: null, outputTail: '' };
  attachElectronProcess(child, { log, launchState });
  return { child, port, args, launchState };
}

export async function connectPageSession({ port, timeoutMs, assertAlive, state, monitor, log }) {
  const deadline = Date.now() + timeoutMs;
  const remaining = () => {
    assertAlive();
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`连接 CDP 超时（${timeoutMs}ms）`);
    return Math.max(1, left);
  };
  let target;
  try {
    target = await waitForPageTarget({
      port,
      timeoutMs: remaining(),
      onPoll: assertAlive
    });
  } catch (error) {
    assertAlive();
    throw error;
  }
  log(`[verify] 已发现调试页面：${target.url ?? '(无 URL)'}`);
  const client = new CdpClient(target.webSocketDebuggerUrl, { defaultTimeoutMs: timeoutMs });
  state.client = client;
  await client.connect();
  client.onEvent((method, params) => {
    const payload = params && typeof params === 'object' ? params : {};
    try {
      if (method === 'Network.requestWillBeSent') {
        const url = String(payload.request?.url ?? '');
        monitor.requests.push(url);
        if (/^(https?|wss?):/i.test(url)) monitor.externalRequests.push(url);
      } else if (method === 'Network.webSocketCreated') {
        const url = String(payload.url ?? '');
        monitor.requests.push(url);
        monitor.externalRequests.push(url);
      } else if (method === 'Runtime.exceptionThrown') {
        const details = payload.exceptionDetails ?? {};
        const description =
          details.exception?.description ?? details.exception?.value ?? details.text ?? '未知异常';
        monitor.exceptions.push(String(description));
      } else if (method === 'Runtime.consoleAPICalled') {
        if (payload.type !== 'error') return;
        const text = (payload.args ?? [])
          .map((arg) => (arg && 'value' in arg ? String(arg.value) : arg?.description ?? arg?.type ?? ''))
          .join(' ');
        monitor.consoleErrors.push(text || '（控制台错误无文本参数）');
      } else if (method === 'Log.entryAdded') {
        const entry = payload.entry ?? {};
        if (entry.level === 'error') monitor.logErrors.push(String(entry.text ?? ''));
      } else if (method === 'Page.javascriptDialogOpening') {
        monitor.dialogs.push(String(payload.message ?? payload.type ?? 'dialog'));
        client.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
      }
    } catch {
      // 事件监听异常不影响主验证流程
    }
  });
  for (const method of ['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable']) {
    await client.send(method, {}, { timeoutMs: remaining() });
  }
  return { client, target };
}

async function shutdownElectron(state, { log } = {}) {
  const child = state.child;
  const client = state.client;
  if (!child) return;
  const hasExited = () => child.exitCode !== null || child.signalCode !== null;
  if (hasExited()) return;
  if (client && !client.closed) {
    try {
      client
        .send(
          'Runtime.evaluate',
          {
            expression: '(() => { try { window.close(); } catch (_) {} return true; })()',
            awaitPromise: false,
            returnByValue: true
          },
          { timeoutMs: 1500 }
        )
        .catch(() => {});
    } catch {
      // ignore
    }
    if (await waitForChildExit(child, 3000)) {
      log?.('[verify] Electron 已通过 window.close() 退出');
      return;
    }
    try {
      await client.send('Browser.close', {}, { timeoutMs: 1000 });
    } catch {
      // 继续走进程树清理
    }
    if (await waitForChildExit(child, 1000)) {
      log?.('[verify] Electron 已通过 Browser.close 退出');
      return;
    }
  }
  if (hasExited()) return;
  if (child.pid) {
    log?.(`[verify] 优雅关闭超时，使用 taskkill 结束进程树（PID ${child.pid}）`);
    await killProcessTree(child.pid);
    await waitForChildExit(child, 3000);
  }
}

export async function cleanupRuntime(state, { log } = {}) {
  if (state.cleanupPromise) return state.cleanupPromise;
  state.cleanupPromise = (async () => {
    const cleanupErrors = [];
    try {
      await shutdownElectron(state, { log });
    } catch (error) {
      cleanupErrors.push({ stage: 'shutdown', message: errorMessage(error) });
    }
    if (state.client) {
      try {
        state.client.close();
      } catch {
        // ignore
      }
      state.client = null;
    }
    state.child = null;
    if (state.tempRoot && !state.keepData) {
      try {
        await removeDirectory(state.tempRoot);
      } catch (error) {
        cleanupErrors.push({ stage: 'remove-temp', message: errorMessage(error) });
      }
    }
    return cleanupErrors;
  })();
  return state.cleanupPromise;
}
