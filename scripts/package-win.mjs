#!/usr/bin/env node
// 运行 electron-builder；本机到 GitHub 的下载超时时，默认改用 npmmirror 的 Electron 与
// electron-builder 二进制镜像（可用 ELECTRON_MIRROR / ELECTRON_BUILDER_BINARIES_MIRROR 覆盖）。
// 用法：node scripts/package-win.mjs [--dir]

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };
if (!env.ELECTRON_MIRROR) env.ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/';
if (!env.ELECTRON_BUILDER_BINARIES_MIRROR) {
  env.ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/';
}

const given = process.argv.slice(2);
const args = given.length === 0 ? ['--win', '--x64'] : given[0] === '--dir' ? ['--win', 'dir', '--x64'] : given;
const cli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
const result = spawnSync(process.execPath, [cli, ...args], {
  cwd: root,
  env,
  stdio: 'inherit'
});
if (result.error) {
  console.error(`无法启动 electron-builder：${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
