import { build } from 'esbuild';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.join(root, 'node_modules', '.cache', 'study-workbench', 'digest-worker.mjs');

export default async function globalSetup(): Promise<void> {
  await mkdir(path.dirname(outfile), { recursive: true });
  const temp = `${outfile}.${process.pid}.tmp`;
  try {
    await build({
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      external: ['pdfjs-dist', 'fflate', 'fast-xml-parser'],
      sourcemap: false,
      logLevel: 'error',
      entryPoints: [path.join(root, 'src/main/backend/digest/worker/entry.ts')],
      outfile: temp
    });
    await rename(temp, outfile);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
