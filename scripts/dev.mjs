import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const devServerPort = 5173;
const devServerUrl = `http://localhost:${devServerPort}`;

/** @type {Set<import('node:child_process').ChildProcess>} */
const children = new Set();
let shuttingDown = false;

function terminate(child) {
  if (!child || child.exitCode !== null) return;
  try {
    child.kill();
  } catch {
    // 进程可能已退出
  }
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    terminate(child);
  }
  process.exitCode = exitCode;
  setTimeout(() => process.exit(exitCode), 250).unref();
}

function runNodeScript(scriptPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, scriptPath)], {
      cwd: root,
      stdio: 'inherit',
      env: process.env
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${scriptPath} 退出，代码 ${code ?? 'unknown'}`));
    });
  });
}

function waitForPort(host, port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (shuttingDown) {
        reject(new Error('开发服务器启动已取消'));
        return;
      }
      const socket = net.connect({ host, port });
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`等待 Vite 开发服务器超时：${host}:${port}`));
        } else {
          setTimeout(attempt, 200);
        }
      });
    };
    attempt();
  });
}

process.on('SIGINT', () => shutdown(130));
process.on('SIGTERM', () => shutdown(143));

try {
  await runNodeScript('scripts/build-main.mjs');

  const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  const vite = spawn(process.execPath, [viteBin], {
    cwd: root,
    stdio: 'inherit',
    env: process.env
  });
  children.add(vite);
  vite.once('error', (error) => {
    console.error('启动 Vite 开发服务器失败：', error);
    shutdown(1);
  });
  vite.once('exit', (code) => {
    if (!shuttingDown) {
      console.error(`Vite 开发服务器意外退出，代码 ${code ?? 'unknown'}`);
      shutdown(code ?? 1);
    }
  });

  await waitForPort('localhost', devServerPort, 30000);

  const electron = spawn(electronPath, ['.'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RENDERER_URL: devServerUrl }
  });
  children.add(electron);
  electron.once('error', (error) => {
    console.error('启动 Electron 失败：', error);
    shutdown(1);
  });
  electron.once('exit', (code) => {
    shutdown(code ?? 0);
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  shutdown(1);
}
