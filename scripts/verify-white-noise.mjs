// 零依赖的真实 Electron 白噪音验收脚本（ESM，Node 22+）。
// 通过 CDP 驱动生产构建的 Electron，验证用户导入型白噪音的完整真机路径：
// 空态 → 导入（含非法文件跳过）→ 播放/暂停/切歌/音量 0 静音 → 解码失败可重试且不假播放
// → 与计时器并行 → 切页/最小化不中断 → 暗/亮截图 → 删除 → 重启列表保留。
// 测试音频由本脚本在临时目录内生成（正弦波 WAV 与损坏 WAV），不下载任何外部素材。
//
// 用法：node scripts/verify-white-noise.mjs [--skip-build] [--out <dir>] [--evidence <file>] [--keep-data]
// 说明：本脚本是自动化真机验证，不包含人工听测；脚本不会打开系统文件选择框，而是通过 CDP
//      DOM.setFileInputFiles 把真实文件路径设置到页面文件输入框，走完整导入链路。

import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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
const VIEWPORT_HEIGHT = 1400;

function toRepoRelativePosixPath(targetPath) {
  return path.relative(ROOT, targetPath).split(path.sep).join('/');
}

function parseCli(argv) {
  const options = {
    skipBuild: false,
    keepData: false,
    outDir: path.join(ROOT, 'docs', 'ui', 'screenshots'),
    evidencePath: path.join(ROOT, 'docs', 'ui', 'white-noise-evidence.json')
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--skip-build') options.skipBuild = true;
    else if (token === '--keep-data') options.keepData = true;
    else if (token === '--out' || token === '--evidence') {
      const value = argv[i + 1];
      if (!value) throw new Error(`${token} 缺少路径`);
      i += 1;
      if (token === '--out') options.outDir = path.resolve(value);
      else options.evidencePath = path.resolve(value);
    } else if (token === '--help' || token === '-h') {
      options.help = true;
    } else {
      throw new Error(`未知参数：${token}`);
    }
  }
  return options;
}

// ---------------------------------------------------------------------------
// 测试音频生成（全部在临时目录内生成，无外部素材）
// ---------------------------------------------------------------------------

function createPcmWav(frequency, seconds = 2, sampleRate = 44100) {
  const samples = Math.floor(sampleRate * seconds);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) {
    const fade = Math.min(1, i / (sampleRate * 0.05), (samples - i) / (sampleRate * 0.05));
    const sample = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 0.35 * fade;
    buffer.writeInt16LE(Math.round(sample * 32767), 44 + i * 2);
  }
  return buffer;
}

async function createAudioFixtures(dir) {
  await mkdir(dir, { recursive: true });
  const files = {
    rain: path.join(dir, '雨声测试.wav'),
    ocean: path.join(dir, '海浪测试.wav'),
    corrupt: path.join(dir, '坏文件.wav'),
    unsupported: path.join(dir, '不支持.txt')
  };
  await writeFile(files.rain, createPcmWav(440));
  await writeFile(files.ocean, createPcmWav(660));
  // 仅保留合法的 RIFF/WAVE 魔数（可通过导入魔数校验），其后 chunk 结构损坏，必然解码失败。
  const corrupt = Buffer.alloc(4096);
  corrupt.write('RIFF', 0, 'ascii');
  corrupt.writeUInt32LE(4088, 4);
  corrupt.write('WAVE', 8, 'ascii');
  corrupt.fill(0x7f, 12);
  await writeFile(files.corrupt, corrupt);
  await writeFile(files.unsupported, '这不是音频文件\n', 'utf8');
  return files;
}

// ---------------------------------------------------------------------------
// Electron 启动与会话
// ---------------------------------------------------------------------------

function createSessionState() {
  return { child: null, client: null, tempRoot: null, dataRoot: null, profileDir: null };
}

async function spawnElectron({ state, root, dataRoot, profileDir }) {
  const port = await getFreePort();
  const child = spawn(electronPath, buildElectronArgs({ port, profileDir }), {
    cwd: root,
    env: buildElectronEnv(process.env, { dataDir: dataRoot }),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false
  });
  const launch = { exited: false, code: null, outputTail: '' };
  const append = (chunk) => {
    launch.outputTail = (launch.outputTail + chunk.toString('utf8')).slice(-4000);
  };
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);
  child.once('exit', (code) => {
    launch.exited = true;
    launch.code = code;
  });
  state.child = child;
  const target = await waitForPageTarget({ port, timeoutMs: 30000 });
  const client = new CdpClient(target.webSocketDebuggerUrl, { defaultTimeoutMs: 20000 });
  await client.connect();
  const diagnostics = createDiagnostics();
  client.onEvent((method, params) => diagnostics.handleEvent(method, params));
  for (const method of ['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable', 'DOM.enable']) {
    await client.send(method, {});
  }
  state.client = client;
  return { port, client, launch, diagnostics };
}

async function setViewport(client, width, height) {
  await client.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false
  });
}

async function waitForReady(client) {
  await waitForEval(client, "Boolean(document.querySelector('a[href=\"#/timer\"]') && document.querySelector('#root')?.textContent)", {
    timeoutMs: 20000,
    description: '应用就绪'
  });
}

async function closeSession(state, { graceful = true } = {}) {
  const { client, child } = state;
  if (graceful && client && !client.closed) {
    try {
      await evaluate(client, 'window.windowControls?.close?.(); true');
    } catch {
      // 关闭过程中页面可能先销毁
    }
    if (child) await waitForChildExit(child, 6000);
  }
  if (client && !client.closed) client.close();
  if (child && child.exitCode === null) {
    await killProcessTree(child.pid).catch(() => {});
    await waitForChildExit(child, 4000);
  }
  state.client = null;
  state.child = null;
}

// ---------------------------------------------------------------------------
// 页面辅助
// ---------------------------------------------------------------------------

async function evalPage(client, expression) {
  return evaluate(client, expression, { awaitPromise: true, returnByValue: true, userGesture: true });
}

function jsString(value) {
  return JSON.stringify(String(value));
}

async function clickByAriaLabel(client, label) {
  return evalPage(
    client,
    `(() => { const el = document.querySelector(${jsString(`[aria-label=${JSON.stringify(label)}]`)}); if (!el || el.disabled) return false; el.click(); return true; })()`
  );
}

async function clickButtonText(client, text) {
  return evalPage(
    client,
    `(() => { const el = [...document.querySelectorAll('button')].find(b => (b.textContent || '').trim() === ${jsString(text)}); if (!el || el.disabled) return false; el.click(); return true; })()`
  );
}

async function setInputValue(client, selector, value) {
  return evalPage(
    client,
    `(() => {
      const el = document.querySelector(${jsString(selector)});
      if (!el) return false;
      const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${jsString(String(value))});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`
  );
}

async function setFileInputFiles(client, selector, files) {
  const documentNode = await client.send('DOM.getDocument', { depth: -1 });
  const found = await client.send('DOM.querySelector', {
    nodeId: documentNode.root.nodeId,
    selector
  });
  assert(found && found.nodeId > 0, `未找到文件输入框 ${selector}`);
  await client.send('DOM.setFileInputFiles', { nodeId: found.nodeId, files });
}

async function navigate(client, hash) {
  await evalPage(client, `(() => { location.hash = ${jsString(hash)}; return location.hash; })()`);
  await sleep(200);
}

const PROBE_SOURCE = `(() => {
  const Orig = window.AudioContext || window.webkitAudioContext;
  if (!Orig) return false;
  const probe = {
    contexts: [], sources: [], gains: [], decodes: [], resumes: [], suspends: [], closes: []
  };
  window.__wnProbe = probe;
  const ensure = (ctx) => {
    let rec = probe.contexts.find((item) => item.ctx === ctx);
    if (!rec) {
      rec = { id: probe.contexts.length + 1, ctx, events: [], closed: false };
      probe.contexts.push(rec);
    }
    return rec;
  };
  const proto = Orig.prototype;
  const wrap = (name, factory) => {
    const original = proto[name];
    if (typeof original !== 'function') return;
    proto[name] = function () {
      const rec = ensure(this);
      return factory.call(this, original, rec, arguments);
    };
  };
  wrap('createGain', function (original, rec, args) {
    const gain = original.apply(this, args);
    probe.gains.push(gain);
    return gain;
  });
  wrap('createBufferSource', function (original, rec, args) {
    const source = original.apply(this, args);
    const item = { source, started: false, stopped: false, loop: false, startAt: 0, stopAt: 0 };
    const start = source.start.bind(source);
    const stop = source.stop.bind(source);
    source.start = function () {
      item.started = true;
      item.loop = Boolean(source.loop);
      item.startAt = Date.now();
      return start.apply(source, arguments);
    };
    source.stop = function () {
      item.stopped = true;
      item.stopAt = Date.now();
      return stop.apply(source, arguments);
    };
    probe.sources.push(item);
    return source;
  });
  wrap('decodeAudioData', function (original, rec, args) {
    probe.decodes.push(Date.now());
    return original.apply(this, args);
  });
  wrap('resume', function (original, rec, args) {
    rec.events.push('resume');
    probe.resumes.push(Date.now());
    return original.apply(this, args);
  });
  wrap('suspend', function (original, rec, args) {
    rec.events.push('suspend');
    probe.suspends.push(Date.now());
    return original.apply(this, args);
  });
  wrap('close', function (original, rec, args) {
    rec.events.push('close');
    rec.closed = true;
    probe.closes.push(Date.now());
    return original.apply(this, args);
  });
  return true;
})()`;

async function probeSummary(client) {
  return evalPage(
    client,
    `(() => {
      const p = window.__wnProbe;
      if (!p) return null;
      return {
        contexts: p.contexts.map((rec) => ({
          id: rec.id, state: rec.ctx.state, events: rec.events.slice(), closed: rec.closed
        })),
        sources: p.sources.map((item) => ({
          started: item.started, stopped: item.stopped, loop: item.loop,
          startAt: item.startAt || null, stopAt: item.stopAt || null
        })),
        gains: p.gains.map((gain) => Number(gain.gain.value)),
        decodeCalls: p.decodes.length,
        resumeCalls: p.resumes.length,
        suspendCalls: p.suspends.length,
        closeCalls: p.closes.length
      };
    })()`
  );
}

async function uiSummary(client) {
  return evalPage(
    client,
    `(() => {
      const q = (selector) => document.querySelector(selector);
      const noise = q('.timer-noise-card');
      const dial = q('.timer-dial-card');
      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) };
      };
      return {
        hash: location.hash,
        theme: document.documentElement.dataset.theme || null,
        emptyText: q('.timer-noise-empty')?.textContent || '',
        loadingText: q('.timer-noise-card')?.textContent?.includes('正在读取白噪音列表') || false,
        tracks: [...document.querySelectorAll('.timer-noise-track')].map((item) => ({
          text: item.textContent || '',
          selected: item.querySelector('button[aria-pressed]')?.getAttribute('aria-pressed') === 'true'
        })),
        playLabel: q('.timer-noise-toggle')?.getAttribute('aria-label') || null,
        playText: (q('.timer-noise-toggle')?.textContent || '').trim(),
        volumeText: (q('.timer-noise-volume-value')?.textContent || '').trim(),
        sliderValue: q('#timer-noise-volume')?.value ?? null,
        sliderText: q('#timer-noise-volume')?.getAttribute('aria-valuetext') ?? null,
        errorText: (q('.timer-noise-error')?.textContent || '').trim(),
        errorRole: q('.timer-noise-error')?.getAttribute('role') || null,
        noticeText: (q('.timer-noise-notice')?.textContent || '').trim(),
        noticeRole: q('.timer-noise-notice')?.getAttribute('role') || null,
        timerText: (q('[role="timer"]')?.textContent || '').trim(),
        noiseRect: rect(noise),
        dialRect: rect(dial),
        viewportHeight: window.innerHeight,
        documentHidden: document.hidden,
        visibilityState: document.visibilityState
      };
    })()`
  );
}

function isWindowMinimized(pid) {
  if (process.platform !== 'win32') return null;
  const script = [
    'Add-Type -TypeDefinition @"',
    'using System; using System.Runtime.InteropServices;',
    'public class WnWin {',
    '  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);',
    '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);',
    '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);',
    '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
    '  public static bool AnyMinimized(uint target) {',
    '    bool found = false;',
    '    EnumWindows((h, l) => {',
    '      uint pid; GetWindowThreadProcessId(h, out pid);',
    '      if (pid == target && IsWindowVisible(h) && IsIconic(h)) found = true;',
    '      return true;',
    '    }, IntPtr.Zero);',
    '    return found;',
    '  }',
    '}',
    '"@',
    '[WnWin]::AnyMinimized([uint32]$env:WN_PID)'
  ].join('\n');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, WN_PID: String(pid) },
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true
  });
  if (result.status !== 0) return null;
  return /True/i.test(result.stdout);
}

async function waitForMinimized(client, pid, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let last = { native: null, hidden: false };
  while (Date.now() < deadline) {
    const hidden = await evalPage(client, 'document.hidden || document.visibilityState === "hidden"');
    const native = isWindowMinimized(pid);
    last = { native, hidden: Boolean(hidden) };
    if (native === true || hidden) return last;
    await sleep(150);
  }
  return last;
}

async function waitForWindowRestored(client, pid, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let last = { native: null, hidden: false };
  while (Date.now() < deadline) {
    const hidden = Boolean(await evalPage(client, 'document.hidden || document.visibilityState === "hidden"'));
    const native = isWindowMinimized(pid);
    last = { native, hidden };
    if (native !== true && !hidden) return last;
    await sleep(150);
  }
  return last;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function main() {
  const options = parseCli(process.argv.slice(2));
  if (options.help) {
    console.log('用法：node scripts/verify-white-noise.mjs [--skip-build] [--out <dir>] [--evidence <file>] [--keep-data]');
    return 0;
  }
  const startedAt = new Date();
  const checks = [];
  const evidence = {
    script: 'scripts/verify-white-noise.mjs',
    generatedAt: startedAt.toISOString(),
    audibleListening: false,
    audibleNote: '本脚本仅验证真实 Electron 中的 Web Audio 节点、解码、状态与界面行为，不包含人工听测，可听性未由脚本验证。',
    checks,
    screenshots: [],
    probe: {},
    storage: {},
    minimize: {},
    network: {},
    diagnostics: {},
    notes: []
  };
  let state = createSessionState();
  let client = null;
  let tempRoot = null;
  let exitCode = 0;
  let failed = false;

  const record = async (name, fn) => {
    try {
      const detail = await fn();
      checks.push({ name, ok: true, ...(detail && typeof detail === 'object' ? detail : {}) });
      process.stdout.write(`  ✓ ${name}\n`);
      return detail;
    } catch (error) {
      failed = true;
      checks.push({ name, ok: false, error: errorMessage(error) });
      process.stdout.write(`  ✗ ${name}：${errorMessage(error)}\n`);
      throw error;
    }
  };

  try {
    if (!options.skipBuild) {
      process.stdout.write('[verify] 构建中…\n');
      await runBuild(ROOT, { log: (line) => process.stderr.write(`${line}\n`) });
    }
    await verifyBuildOutputs(ROOT);

    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ticket08-white-noise-'));
    const dataRoot = path.join(tempRoot, 'data');
    const profileDir = path.join(tempRoot, 'profile');
    const audioDir = path.join(tempRoot, 'audio');
    await mkdir(dataRoot, { recursive: true });
    await mkdir(profileDir, { recursive: true });
    state.dataRoot = dataRoot;
    state.profileDir = profileDir;
    const fixtures = await createAudioFixtures(audioDir);
    await mkdir(options.outDir, { recursive: true });
    await mkdir(path.dirname(options.evidencePath), { recursive: true });

    const requests = [];
    let diagnostics = null;
    let launch = null;
    const boot = await spawnElectron({ state, root: ROOT, dataRoot, profileDir });
    client = boot.client;
    launch = boot.launch;
    diagnostics = boot.diagnostics;
    client.onEvent((method, params) => {
      if (method === 'Network.requestWillBeSent') {
        const url = params?.request?.url;
        if (typeof url === 'string') requests.push(url);
      }
    });
    await setViewport(client, WIDTH, VIEWPORT_HEIGHT);
    await waitForReady(client);

    await record('空态：未导入音频时显示空态引导且尚未创建 AudioContext', async () => {
      await navigate(client, '#/timer');
      await waitForEval(client, "document.querySelector('.timer-noise-card') && !document.body.textContent.includes('正在读取白噪音列表')", {
        timeoutMs: 10000,
        description: '白噪音面板加载完成'
      });
      const injected = await evalPage(client, PROBE_SOURCE);
      assert(injected === true, '注入 Web Audio 探针失败');
      const ui = await uiSummary(client);
      assert(ui.emptyText.includes('还没有导入白噪音'), `空态文案缺失：${ui.emptyText}`);
      assertEqual(ui.tracks.length, 0, '初始白噪音列表数量');
      assertEqual(ui.playLabel, '播放白噪音', '空态播放按钮 aria-label');
      const probe = await probeSummary(client);
      assertEqual(probe.contexts.length, 0, '空态时 AudioContext 数量');
      return {};
    });

    await record('导入音频：文件选择框一次导入多个文件，非法格式被跳过且不影响合法音频', async () => {
      await setFileInputFiles(client, '#white-noise-file-input', [
        fixtures.rain,
        fixtures.ocean,
        fixtures.corrupt,
        fixtures.unsupported
      ]);
      await waitForEval(client, "document.querySelectorAll('.timer-noise-track').length === 3", {
        timeoutMs: 15000,
        description: '导入后列表出现 3 首音频'
      });
      const ui = await uiSummary(client);
      const names = ui.tracks.map((item) => item.text).join(' | ');
      assert(names.includes('雨声测试.wav') && names.includes('海浪测试.wav') && names.includes('坏文件.wav'), `音频列表不完整：${names}`);
      assert(!names.includes('不支持.txt'), '不支持的文本文件不应出现在列表');
      assert(ui.noticeText.includes('未导入') || ui.noticeText.includes('跳过') || ui.noticeText.includes('不支持'), `缺少导入跳过提示：${ui.noticeText}`);
      assertEqual(ui.noticeRole, 'status', '导入提示 role');
      const manifest = JSON.parse(await readFile(path.join(dataRoot, 'white-noise.json'), 'utf8'));
      assertEqual(manifest.version, 1, 'white-noise.json version');
      assertEqual(manifest.tracks.length, 3, 'manifest 曲目数量');
      const audioFiles = await readdir(path.join(dataRoot, 'white-noise'));
      assertEqual(audioFiles.length, 3, '数据目录音频文件数量');
      evidence.storage.afterImport = { manifest, audioFiles };
      return {};
    });

    await record('计时器与播放：新增科目开始计时，选择并播放雨声音频（真实 Web Audio 节点）', async () => {
      await setInputValue(client, '#timer-new-subject', '白噪音并发科目');
      assert(await clickButtonText(client, '新增科目'), '点击新增科目失败');
      await waitForEval(client, "Boolean(document.querySelector('.timer-subject-pill, .timer-subject-chip') || !document.querySelector('.timer-add-button')?.disabled)", {
        timeoutMs: 8000,
        description: '科目已创建'
      });
      await sleep(250);
      assert(await clickButtonText(client, '开始'), '点击开始计时失败');
      await waitForEval(client, "Boolean(document.querySelector('[role=\"timer\"]'))", {
        timeoutMs: 8000,
        description: '计时器运行中'
      });
      assert(
        await clickByAriaLabel(client, '选择白噪音 雨声测试.wav'),
        '选择雨声测试.wav 失败'
      );
      assert(
        await clickByAriaLabel(client, '播放白噪音'),
        '点击播放白噪音失败'
      );
      await waitForEval(
        client,
        "(() => { const p = window.__wnProbe; return Boolean(p && p.sources.some(s => s.started && !s.stopped) && p.contexts.some(c => c.ctx.state === 'running') && document.querySelector('.timer-noise-toggle')?.getAttribute('aria-label') === '暂停白噪音'); })()",
        { timeoutMs: 15000, description: '音频开始播放且界面显示暂停白噪音' }
      );
      const probe = await probeSummary(client);
      const ui = await uiSummary(client);
      assert(probe.sources.some((item) => item.started && item.loop && !item.stopped), '未找到循环播放的音频源');
      assertEqual(probe.contexts.length, 1, 'AudioContext 数量');
      assert(probe.gains.some((value) => Math.abs(value - 0.6) < 0.001), `默认音量增益应为 0.6，实际 ${JSON.stringify(probe.gains)}`);
      assert(ui.timerText.length > 0, '未找到计时器展示');
      await sleep(400);
      await clickByAriaLabel(client, '选择白噪音 海浪测试.wav');
      await waitForEval(
        client,
        "(() => { const p = window.__wnProbe; const started = p.sources.filter(s => s.started); return started.length >= 2 && started[0].stopped && started[1].started && !started[1].stopped && document.querySelector('.timer-noise-toggle')?.getAttribute('aria-label') === '暂停白噪音'; })()",
        { timeoutMs: 15000, description: '播放中切换到海浪测试.wav' }
      );
      await clickByAriaLabel(client, '选择白噪音 雨声测试.wav');
      await waitForEval(
        client,
        "(() => { const p = window.__wnProbe; const started = p.sources.filter(s => s.started); const last = started[started.length - 1]; return started.length >= 3 && last.started && !last.stopped && document.querySelector('.timer-noise-toggle')?.getAttribute('aria-label') === '暂停白噪音'; })()",
        { timeoutMs: 15000, description: '切回雨声测试.wav' }
      );
      const afterSwitch = await probeSummary(client);
      const runningSources = afterSwitch.sources.filter((item) => item.started && !item.stopped);
      assertEqual(runningSources.length, 1, '同一时刻只应有一个活动音频源');
      evidence.probe.playing = afterSwitch;
      return {};
    });

    await record('音量：中间值、0 严格静音、100 与恢复 45%', async () => {
      await setInputValue(client, '#timer-noise-volume', '0');
      await waitForEval(
        client,
        "(() => { const p = window.__wnProbe; return p && p.gains.length > 0 && [...p.gains].some(g => g.gain.value === 0) && document.querySelector('.timer-noise-volume-value')?.textContent?.includes('已静音') && document.querySelector('#timer-noise-volume')?.getAttribute('aria-valuetext') === '已静音'; })()",
        { timeoutMs: 5000, description: '音量 0 严格静音' }
      );
      const mutedProbe = await probeSummary(client);
      const latestGain = mutedProbe.gains[mutedProbe.gains.length - 1];
      assertEqual(latestGain, 0, '音量 0 时主增益');
      evidence.probe.muted = mutedProbe;
      await setInputValue(client, '#timer-noise-volume', '35');
      await waitForEval(
        client,
        "(() => { const p = window.__wnProbe; return p && Math.abs(p.gains[p.gains.length - 1].gain.value - 0.35) < 0.001; })()",
        { timeoutMs: 5000, description: '音量 35%' }
      );
      await setInputValue(client, '#timer-noise-volume', '100');
      await waitForEval(
        client,
        "(() => { const p = window.__wnProbe; return p && Math.abs(p.gains[p.gains.length - 1].gain.value - 1) < 0.001; })()",
        { timeoutMs: 5000, description: '音量 100%' }
      );
      await setInputValue(client, '#timer-noise-volume', '45');
      await waitForEval(
        client,
        "(() => { const p = window.__wnProbe; const ui = document.querySelector('.timer-noise-volume-value')?.textContent?.trim(); return p && Math.abs(p.gains[p.gains.length - 1].gain.value - 0.45) < 0.001 && ui === '45%'; })()",
        { timeoutMs: 5000, description: '音量 45%' }
      );
      evidence.probe.volume45 = await probeSummary(client);
      return {};
    });

    await record('暂停/恢复：暂停释放节点并 suspend，恢复不重复解码且维持 45% 音量', async () => {
      const before = await probeSummary(client);
      const hiddenBefore = await evalPage(client, 'document.querySelector(".timer-noise-toggle")?.getAttribute("aria-label")');
      assertEqual(hiddenBefore, '暂停白噪音', '暂停前播放按钮标签');
      assert(await clickByAriaLabel(client, '暂停白噪音'), '点击暂停失败');
      await waitForEval(
        client,
        "(() => { const p = window.__wnProbe; const ui = document.querySelector('.timer-noise-toggle')?.getAttribute('aria-label') === '播放白噪音'; return Boolean(p && p.contexts.some(c => c.ctx.state === 'suspended') && ui); })()",
        { timeoutMs: 5000, description: '暂停后上下文挂起' }
      );
      const paused = await probeSummary(client);
      assert(paused.sources.some((item) => item.stopped), '暂停后音频源应停止');
      assertEqual(paused.sources.filter((item) => item.started && !item.stopped).length, 0, '暂停后活动音频源数量');
      evidence.probe.paused = paused;
      assert(await clickByAriaLabel(client, '播放白噪音'), '点击恢复播放失败');
      await waitForEval(
        client,
        "(() => { const p = window.__wnProbe; return Boolean(p && p.contexts.some(c => c.ctx.state === 'running') && document.querySelector('.timer-noise-toggle')?.getAttribute('aria-label') === '暂停白噪音'); })()",
        { timeoutMs: 8000, description: '恢复播放运行中' }
      );
      const resumed = await probeSummary(client);
      assertEqual(resumed.decodeCalls, before.decodeCalls, '暂停恢复不应重复 decode / 读取音频');
      const lastGain = resumed.gains[resumed.gains.length - 1];
      assert(Math.abs(lastGain - 0.45) < 0.001, `恢复后音量应保持 0.45，实际 ${lastGain}`);
      evidence.probe.resumed = resumed;
      return {};
    });

    await record('解码失败：损坏 WAV 给出可读错误、不显示播放中且可重试', async () => {
      assert(await clickByAriaLabel(client, '暂停白噪音'), '暂停失败');
      await waitForEval(client, "document.querySelector('.timer-noise-toggle')?.getAttribute('aria-label') === '播放白噪音'", {
        timeoutMs: 5000,
        description: '暂停后显示播放白噪音'
      });
      assert(await clickByAriaLabel(client, '选择白噪音 坏文件.wav'), '选择坏文件.wav 失败');
      assert(await clickByAriaLabel(client, '播放白噪音'), '点击播放坏文件失败');
      await waitForEval(client, "Boolean(document.querySelector('.timer-noise-error'))", {
        timeoutMs: 10000,
        description: '解码失败错误提示出现'
      });
      const ui = await uiSummary(client);
      assert(ui.errorRole === 'alert', `错误提示应有 role=alert，实际 ${ui.errorRole}`);
      assert(ui.errorText.includes('无法解码') || ui.errorText.includes('解码'), `错误原因不可读：${ui.errorText}`);
      assertEqual(ui.playLabel, '播放白噪音', '解码失败后播放按钮状态');
      assert(!ui.tracks.some((item) => item.text.includes('播放中')), '解码失败不应显示播放中');
      const probe = await probeSummary(client);
      const running = probe.sources.filter((item) => item.started && !item.stopped);
      assertEqual(running.length, 0, '解码失败后不应有活动音频源');
      evidence.probe.decodeFailed = probe;
      // 失败重试仍应走播放重试，不误触其他动作
      assert(await clickButtonText(client, '重试'), '点击错误重试失败');
      await waitForEval(client, "document.querySelector('.timer-noise-error') && !document.body.textContent.includes('正在读取白噪音列表')", {
        timeoutMs: 8000,
        description: '重试后仍给出可读错误'
      });
      await clickButtonText(client, '关闭');
      assert(await clickByAriaLabel(client, '选择白噪音 雨声测试.wav'), '错误后重新选择雨声失败');
      assert(await clickByAriaLabel(client, '播放白噪音'), '错误后重新播放雨声失败');
      await waitForEval(
        client,
        "(() => { const p = window.__wnProbe; return Boolean(p && p.sources.some(s => s.started && !s.stopped) && document.querySelector('.timer-noise-toggle')?.getAttribute('aria-label') === '暂停白噪音' && !document.querySelector('.timer-noise-error')); })()",
        { timeoutMs: 10000, description: '重新播放雨声成功且清除错误' }
      );
      return {};
    });

    await record('暗色截图：计时器运行 + 白噪音播放中（含列表、音量、跳过提示）', async () => {
      const uiBefore = await uiSummary(client);
      const neededHeight = Math.min(1900, Math.max(VIEWPORT_HEIGHT, Math.ceil((uiBefore.noiseRect?.bottom || VIEWPORT_HEIGHT) + 24)));
      if (neededHeight !== uiBefore.viewportHeight) {
        await setViewport(client, WIDTH, neededHeight);
        await sleep(300);
      }
      const ui = await uiSummary(client);
      assert(ui.dialRect && ui.dialRect.top >= 0 && ui.dialRect.bottom <= ui.viewportHeight, `截图视口未完整包含计时器：${JSON.stringify(ui.dialRect)}`);
      assert(ui.noiseRect && ui.noiseRect.top >= 0 && ui.noiseRect.bottom <= ui.viewportHeight, `截图视口未完整包含白噪音面板：${JSON.stringify(ui.noiseRect)}`);
      const filePath = path.join(options.outDir, `white-noise-timer-dark-${WIDTH}x${ui.viewportHeight}.png`);
      const shot = await captureScreenshot(client, { filePath, width: WIDTH, height: ui.viewportHeight });
      evidence.screenshots.push({ theme: 'dark', ...shot, path: toRepoRelativePosixPath(filePath) });
      return {};
    });

    await record('切页不中断：切到主页再返回，白噪音源未停止、上下文未关闭且计时器继续', async () => {
      const before = await probeSummary(client);
      const timerBefore = (await uiSummary(client)).timerText;
      await navigate(client, '#/home');
      await waitForEval(client, "location.hash === '#/home' && !document.querySelector('.timer-noise-card')", {
        timeoutMs: 5000,
        description: '已切到主页'
      });
      await evalPage(client, 'window.dispatchEvent(new Event("blur")); document.dispatchEvent(new Event("visibilitychange")); true');
      await sleep(900);
      const during = await probeSummary(client);
      assertEqual(during.sources.filter((item) => item.started && !item.stopped).length, 1, '切页后活动音频源数量');
      assert(during.contexts.every((item) => !item.closed), '切页不应关闭 AudioContext');
      assert(during.closeCalls === before.closeCalls, '切页不应调用 close');
      await navigate(client, '#/timer');
      await waitForEval(client, "Boolean(document.querySelector('.timer-noise-card')) && document.querySelector('.timer-noise-toggle')?.getAttribute('aria-label') === '暂停白噪音'", {
        timeoutMs: 8000,
        description: '返回计时页后白噪音保持播放中'
      });
      const ui = await uiSummary(client);
      assertEqual(ui.playLabel, '暂停白噪音', '跨页返回后播放按钮标签');
      assertEqual(ui.volumeText, '45%', '跨页返回后音量显示');
      assert(ui.tracks.some((item) => item.selected && item.text.includes('雨声测试.wav')), '跨页返回后选中项丢失');
      assert(ui.timerText.length > 0 && ui.timerText !== timerBefore, '跨页返回后计时器应持续推进');
      assert(ui.noticeRole === 'status', '导入跳过提示应保留为 role=status');
      evidence.probe.afterPageSwitch = await probeSummary(client);
      return {};
    });

    await record('真实最小化后计时持续推进、播放与音量保持：点击最小化按钮并通过第二实例恢复', async () => {
      const before = await probeSummary(client);
      const timerBeforeMinimize = (await uiSummary(client)).timerText;
      assert(timerBeforeMinimize.length > 0, '最小化前未找到计时器展示');
      const minimizedClick = await clickByAriaLabel(client, '最小化窗口');
      assert(minimizedClick, '点击最小化窗口按钮失败');
      const minimized = await waitForMinimized(client, state.child.pid);
      evidence.minimize = {
        nativeMinimized: minimized.native,
        documentHidden: minimized.hidden,
        hiddenAfterClick: minimized.hidden,
        timerBefore: timerBeforeMinimize
      };
      if (minimized.native === true || minimized.hidden) {
        await sleep(700);
      } else {
        evidence.notes.push('最小化按钮已点击，但当前环境未能通过 Win32/document.hidden 观测到最小化窗口状态；仍执行了第二实例恢复。');
      }
      // 以第二实例触发 single-instance 的 second-instance 处理器，恢复被最小化的主窗口。
      const secondPort = await getFreePort();
      const second = spawn(electronPath, buildElectronArgs({ port: secondPort, profileDir }), {
        cwd: ROOT,
        env: buildElectronEnv(process.env, { dataDir: dataRoot }),
        stdio: 'ignore',
        windowsHide: true
      });
      await waitForChildExit(second, 6000).then(async (exited) => {
        if (!exited && second.exitCode === null) await killProcessTree(second.pid).catch(() => {});
      });
      await sleep(900);
      const restored = await waitForWindowRestored(client, state.child.pid);
      evidence.minimize.restoredNativeMinimized = restored.native;
      evidence.minimize.restoredDocumentHidden = restored.hidden;
      assert(
        restored.native !== true && !restored.hidden,
        `第二实例触发后窗口未恢复：nativeMinimized=${restored.native}，documentHidden=${restored.hidden}`
      );
      const during = await probeSummary(client);
      assertEqual(during.sources.filter((item) => item.started && !item.stopped).length, 1, '最小化后活动音频源数量');
      assert(during.contexts.every((item) => !item.closed), '最小化不应关闭 AudioContext');
      let ui = await uiSummary(client);
      const timerDeadline = Date.now() + 6000;
      while (Date.now() < timerDeadline && (ui.timerText.length === 0 || ui.timerText === timerBeforeMinimize)) {
        await sleep(150);
        ui = await uiSummary(client);
      }
      assert(
        ui.timerText.length > 0 && ui.timerText !== timerBeforeMinimize,
        `真实最小化恢复后计时器应持续推进：最小化前 ${timerBeforeMinimize}，恢复后 ${ui.timerText || '（空）'}`
      );
      assertEqual(ui.playLabel, '暂停白噪音', '最小化恢复后播放按钮标签');
      assertEqual(ui.volumeText, '45%', '最小化恢复后音量显示');
      evidence.minimize.timerAfter = ui.timerText;
      evidence.minimize.timerAdvanced = true;
      evidence.probe.afterMinimize = { ...during, timerText: ui.timerText };
      return {};
    });

    await record('删除当前播放音频：停止播放、释放活动源并回退选中项', async () => {
      const before = await probeSummary(client);
      const removedName = '雨声测试.wav';
      assert(await clickByAriaLabel(client, `删除白噪音 ${removedName}`), '点击删除当前白噪音失败');
      await waitForEval(client, `document.querySelectorAll('.timer-noise-track').length === 2 && !document.querySelector('.timer-noise-tracks, .timer-noise-list')?.textContent?.includes(${jsString(removedName)})`, {
        timeoutMs: 8000,
        description: '删除后列表减少为 2 首'
      });
      await waitForEval(client, "document.querySelector('.timer-noise-toggle')?.getAttribute('aria-label') === '播放白噪音'", {
        timeoutMs: 5000,
        description: '删除当前曲后显示播放白噪音'
      });
      const after = await probeSummary(client);
      assertEqual(after.sources.filter((item) => item.started && !item.stopped).length, 0, '删除当前播放音频后活动源数量');
      assert(after.sources.some((item) => item.stopped), '删除后应停止音频源');
      const manifest = JSON.parse(await readFile(path.join(dataRoot, 'white-noise.json'), 'utf8'));
      assertEqual(manifest.tracks.length, 2, '删除后 manifest 曲目数量');
      assert(!manifest.tracks.some((track) => track.name === removedName), '已删除音频仍在 manifest');
      const audioFiles = await readdir(path.join(dataRoot, 'white-noise'));
      assertEqual(audioFiles.length, 2, '删除后数据目录音频文件数量');
      evidence.probe.afterDelete = after;
      return {};
    });

    await record('亮色截图 + 重启持久化：关闭应用后用同一数据目录重启，列表保留且可继续播放', async () => {
      // 亮色截图前重新播放海浪测试.wav，并确认计时器仍可用。
      if ((await uiSummary(client)).tracks.some((item) => item.text.includes('海浪测试.wav'))) {
        await clickByAriaLabel(client, '选择白噪音 海浪测试.wav');
        await clickByAriaLabel(client, '播放白噪音');
        await waitForEval(client, "document.querySelector('.timer-noise-toggle')?.getAttribute('aria-label') === '暂停白噪音'", {
          timeoutMs: 10000,
          description: '切换亮色前重新播放'
        });
      }
      const themeButton = await evalPage(
        client,
        "(() => { const el = document.querySelector('[aria-label=\"切换到浅色主题\"]'); if (!el) return false; el.click(); return true; })()"
      );
      assert(themeButton, '点击切换到浅色主题失败');
      await waitForEval(client, "document.documentElement.dataset.theme === 'light'", {
        timeoutMs: 5000,
        description: '亮色主题生效'
      });
      await sleep(500);
      const ui = await uiSummary(client);
      const height = Math.min(1900, Math.max(VIEWPORT_HEIGHT, Math.ceil((ui.noiseRect?.bottom || VIEWPORT_HEIGHT) + 24)));
      await setViewport(client, WIDTH, height);
      await sleep(300);
      const ready = await uiSummary(client);
      assert(ready.dialRect && ready.dialRect.bottom <= ready.viewportHeight, '亮色截图未完整包含计时器');
      assert(ready.noiseRect && ready.noiseRect.bottom <= ready.viewportHeight, '亮色截图未完整包含白噪音面板');
      const filePath = path.join(options.outDir, `white-noise-timer-light-${WIDTH}x${ready.viewportHeight}.png`);
      const shot = await captureScreenshot(client, { filePath, width: WIDTH, height: ready.viewportHeight });
      evidence.screenshots.push({ theme: 'light', ...shot, path: toRepoRelativePosixPath(filePath) });

      await closeSession(state, { graceful: true });
      const restartProfile = path.join(tempRoot, 'profile-restart');
      await mkdir(restartProfile, { recursive: true });
      const restarted = await spawnElectron({ state, root: ROOT, dataRoot, profileDir: restartProfile });
      client = restarted.client;
      launch = restarted.launch;
      diagnostics = restarted.diagnostics;
      await setViewport(client, WIDTH, VIEWPORT_HEIGHT);
      await waitForReady(client);
      const reinjected = await evalPage(client, PROBE_SOURCE);
      assert(reinjected === true, '重启后注入 Web Audio 探针失败');
      await navigate(client, '#/timer');
      await waitForEval(client, "document.querySelectorAll('.timer-noise-track').length === 2", {
        timeoutMs: 10000,
        description: '重启后白噪音列表保留 2 首'
      });
      const uiAfter = await uiSummary(client);
      assert(uiAfter.tracks.some((item) => item.text.includes('海浪测试.wav')), '重启后缺少海浪测试.wav');
      assert(uiAfter.tracks.some((item) => item.text.includes('坏文件.wav')), '重启后缺少坏文件.wav');
      assertEqual(uiAfter.playLabel, '播放白噪音', '重启后默认不自动播放');
      assert(await clickByAriaLabel(client, '选择白噪音 海浪测试.wav'), '重启后选择海浪失败');
      assert(await clickByAriaLabel(client, '播放白噪音'), '重启后播放海浪失败');
      await waitForEval(
        client,
        "(() => { const p = window.__wnProbe; return Boolean(p && p.sources.some(s => s.started && !s.stopped) && document.querySelector('.timer-noise-toggle')?.getAttribute('aria-label') === '暂停白噪音'); })()",
        { timeoutMs: 10000, description: '重启后播放成功' }
      );
      evidence.storage.afterRestart = {
        manifest: JSON.parse(await readFile(path.join(dataRoot, 'white-noise.json'), 'utf8')),
        audioFiles: await readdir(path.join(dataRoot, 'white-noise'))
      };
      return {};
    });

    await record('删除全部剩余音频后恢复空态引导', async () => {
      for (const name of ['海浪测试.wav', '坏文件.wav']) {
        const clicked = await clickByAriaLabel(client, `删除白噪音 ${name}`);
        if (!clicked) continue;
        await sleep(350);
        await waitForEval(client, `!document.querySelector('.timer-noise-list')?.textContent?.includes(${jsString(name)})`, {
          timeoutMs: 6000,
          description: `删除 ${name}`
        });
      }
      await waitForEval(client, "document.querySelector('.timer-noise-empty')?.textContent?.includes('还没有导入白噪音')", {
        timeoutMs: 6000,
        description: '删除全部音频后显示空态'
      });
      const evidenceFiles = await readdir(path.join(dataRoot, 'white-noise')).catch(() => []);
      assertEqual(evidenceFiles.length, 0, '空态后数据目录仍残留音频文件');
      return {};
    });

    await record('离线与安全：运行期间无外部网络请求、无未处理异常/错误日志', async () => {
      const external = requests.filter((url) => /^https?:\/\//i.test(url));
      assertEqual(external.length, 0, `不应有外部网络请求：${external.slice(0, 3).join(', ')}`);
      const resourceEntries = await evalPage(
        client,
        "performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => /^https?:\\/\\//i.test(name))"
      );
      assertEqual(resourceEntries.length, 0, `performance resource 中存在外部地址：${resourceEntries.slice(0, 3).join(', ')}`);
      const diagErrors = [...(diagnostics?.errors ?? [])];
      evidence.network = { requestCount: requests.length, requestUrls: requests.slice(-12), externalRequestCount: external.length };
      evidence.diagnostics = { errors: diagErrors, ignored: diagnostics?.ignored ?? [] };
      assertEqual(diagErrors.length, 0, `运行期间出现错误日志：${JSON.stringify(diagErrors.slice(0, 2))}`);
      return {};
    });

    evidence.storage.final = {
      manifest: JSON.parse(await readFile(path.join(dataRoot, 'white-noise.json'), 'utf8')),
      audioFiles: await readdir(path.join(dataRoot, 'white-noise'))
    };
    evidence.ok = true;
  } catch (error) {
    evidence.ok = false;
    evidence.error = errorMessage(error);
    process.stderr.write(`[verify] 失败：${errorMessage(error)}\n`);
    exitCode = 1;
  } finally {
    if (!failed) {
      await closeSession(state, { graceful: true }).catch(() => {});
    } else {
      await closeSession(state, { graceful: false }).catch(() => {});
    }
    await writeFile(options.evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8').catch(() => {});
    if (!options.keepData && tempRoot) {
      await removeDirectory(tempRoot).catch(() => {});
    } else if (options.keepData && tempRoot) {
      process.stdout.write(`[verify] 保留临时目录：${tempRoot}\n`);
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
