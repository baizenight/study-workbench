import { build } from 'esbuild';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { STUDY_WORKBENCH_ROOT, digestWorkerCachePath } from './helpers/digest-worker-build';

const outfile = digestWorkerCachePath();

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
      entryPoints: [path.join(STUDY_WORKBENCH_ROOT, 'src/main/backend/digest/worker/entry.ts')],
      outfile: temp
    });
    await rename(temp, outfile);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
