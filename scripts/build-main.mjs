import { build } from 'esbuild';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = path.join(root, 'dist-electron');

await rm(outdir, { recursive: true, force: true });

const sharedOptions = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', '@napi-rs/keyring'],
  sourcemap: true,
  logLevel: 'info'
};

await build({
  ...sharedOptions,
  entryPoints: [path.join(root, 'src/main/main.ts')],
  outfile: path.join(outdir, 'main', 'main.js')
});

await build({
  ...sharedOptions,
  entryPoints: [path.join(root, 'src/preload/preload.ts')],
  outfile: path.join(outdir, 'preload', 'preload.js')
});

await build({
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['pdfjs-dist', 'fflate', 'fast-xml-parser'],
  sourcemap: true,
  logLevel: 'info',
  entryPoints: [path.join(root, 'src/main/backend/digest/worker/entry.ts')],
  outfile: path.join(outdir, 'main', 'digest-worker.mjs')
});
