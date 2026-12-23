import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  resolveDigestWorkerPath,
  resolveDigestWorkerPathWithContext,
  runDigestWorker,
  type DigestWorkerPathContext
} from '../../src/main/backend/digest/worker/client';
import {
  DIGEST_WORKER_CACHE_RELATIVE_PATH,
  DIGEST_WORKER_DIST_RELATIVE_PATH,
  digestWorkerCachePath
} from '../helpers/digest-worker-build';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const cacheWorkerPath = digestWorkerCachePath();
const dirs: string[] = [];
let previousWorkerEnv: string | undefined;

async function tempDir(): Promise<string> {
  const dir = await createTempDir('study-workbench-digest-worker-resolution-');
  dirs.push(dir);
  return dir;
}

async function writeWorker(dir: string, relativePath: string, source: string): Promise<string> {
  const target = path.join(dir, relativePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, source, 'utf8');
  return target;
}

beforeEach(() => {
  previousWorkerEnv = process.env.STUDY_DIGEST_WORKER_PATH;
  delete process.env.STUDY_DIGEST_WORKER_PATH;
});

afterEach(async () => {
  if (previousWorkerEnv === undefined) delete process.env.STUDY_DIGEST_WORKER_PATH;
  else process.env.STUDY_DIGEST_WORKER_PATH = previousWorkerEnv;
  while (dirs.length > 0) {
    await removeTempDir(dirs.pop()!).catch(() => undefined);
  }
});

describe('digest worker 解析边界', () => {
  it('vitest 默认使用 globalSetup 新建缓存 worker，忽略隔离工作区中陈旧损坏的 dist-electron worker', async () => {
    expect(existsSync(cacheWorkerPath)).toBe(true);
    expect(resolveDigestWorkerPath()).toBe(cacheWorkerPath);

    const dir = await tempDir();
    const staleWorker = await writeWorker(
      dir,
      DIGEST_WORKER_DIST_RELATIVE_PATH,
      "throw new Error('陈旧 dist worker 不应被加载');\n"
    );
    expect(existsSync(staleWorker)).toBe(true);

    const originalCwd = process.cwd();
    process.chdir(dir);
    try {
      expect(resolveDigestWorkerPath()).toBe(cacheWorkerPath);
      const markdown = await runDigestWorker({
        kind: 'txt',
        title: '新鲜内容',
        fileName: '新鲜内容.txt',
        bytes: new TextEncoder().encode('# 新鲜内容\n\n来自刚构建的缓存 worker')
      });
      expect(markdown).toContain('来自刚构建的缓存 worker');
    } finally {
      process.chdir(originalCwd);
    }
  });

  it('显式 workerPath 最高优先于测试缓存与 dist-electron worker，并可实际执行', async () => {
    const dir = await tempDir();
    const custom = await writeWorker(
      dir,
      'custom-worker.mjs',
      "import { parentPort } from 'node:worker_threads';\nparentPort.postMessage({ ok: true, markdown: '# 显式 worker 结果' });\n"
    );
    const cacheWorker = await writeWorker(
      dir,
      DIGEST_WORKER_CACHE_RELATIVE_PATH,
      "throw new Error('缓存 worker 不应覆盖显式路径');\n"
    );
    const distWorker = await writeWorker(
      dir,
      DIGEST_WORKER_DIST_RELATIVE_PATH,
      "throw new Error('dist worker 不应覆盖显式路径');\n"
    );
    const context: DigestWorkerPathContext = {
      testWorkerPath: cacheWorker,
      cwd: dir,
      mainDir: path.dirname(distWorker),
      fileExists: existsSync
    };

    expect(resolveDigestWorkerPath({ workerPath: custom })).toBe(path.resolve(custom));
    expect(resolveDigestWorkerPathWithContext({ workerPath: custom }, context)).toBe(
      path.resolve(custom)
    );
    expect(
      resolveDigestWorkerPathWithContext({ workerPath: 'custom-worker.mjs' }, context)
    ).toBe(custom);
    expect(
      resolveDigestWorkerPathWithContext({ workerPath: path.join(dir, 'missing.mjs') }, context)
    ).toBe(cacheWorker);
    const markdown = await runDigestWorker({
      kind: 'txt',
      title: '显式',
      fileName: '显式.txt',
      bytes: new TextEncoder().encode('将被显式 worker 忽略'),
      workerPath: custom
    });
    expect(markdown).toBe('# 显式 worker 结果');
  });

  it('测试解析只回退到 globalSetup 缓存 worker，不回退 dist-electron', async () => {
    const dir = await tempDir();
    const cacheWorker = await writeWorker(
      dir,
      DIGEST_WORKER_CACHE_RELATIVE_PATH,
      '// 缓存 worker\n'
    );
    const distWorker = await writeWorker(
      dir,
      DIGEST_WORKER_DIST_RELATIVE_PATH,
      '// 陈旧 dist worker\n'
    );
    const context: DigestWorkerPathContext = {
      testWorkerPath: cacheWorker,
      cwd: dir,
      mainDir: path.dirname(distWorker),
      fileExists: existsSync
    };

    expect(resolveDigestWorkerPathWithContext({}, context)).toBe(cacheWorker);

    const missingCacheContext: DigestWorkerPathContext = {
      testWorkerPath: path.join(dir, 'missing-cache-worker.mjs'),
      cwd: dir,
      mainDir: path.dirname(distWorker),
      fileExists: existsSync
    };
    expect(() => resolveDigestWorkerPathWithContext({}, missingCacheContext)).toThrow(
      /本地消化工作线程未构建/
    );
  });

  it('普通/生产解析从主进程产物同目录或 dist-electron 加载 worker，测试缓存不参与', async () => {
    const dir = await tempDir();
    const cacheWorker = await writeWorker(
      dir,
      DIGEST_WORKER_CACHE_RELATIVE_PATH,
      '// 新鲜测试缓存\n'
    );
    const distWorker = await writeWorker(
      dir,
      DIGEST_WORKER_DIST_RELATIVE_PATH,
      '// dist worker\n'
    );
    const packagedWorker = await writeWorker(
      path.join(dir, 'packaged'),
      path.join('main', 'digest-worker.mjs'),
      '// 打包主进程同目录 worker\n'
    );
    const packagedMainDir = path.dirname(packagedWorker);

    expect(
      resolveDigestWorkerPathWithContext(
        {},
        { cwd: dir, mainDir: packagedMainDir, fileExists: existsSync }
      )
    ).toBe(packagedWorker);
    expect(
      resolveDigestWorkerPathWithContext(
        {},
        { cwd: dir, mainDir: path.join(dir, 'missing-main'), fileExists: existsSync }
      )
    ).toBe(distWorker);
    expect(
      resolveDigestWorkerPathWithContext({}, { cwd: dir, fileExists: existsSync })
    ).toBe(distWorker);
    expect(existsSync(cacheWorker)).toBe(true);
  });

  it('生产解析缺少 dist-electron worker 时直接报错，不回退到测试缓存', async () => {
    const dir = await tempDir();
    const cacheWorker = await writeWorker(
      dir,
      DIGEST_WORKER_CACHE_RELATIVE_PATH,
      '// 新鲜测试缓存\n'
    );

    expect(() =>
      resolveDigestWorkerPathWithContext(
        {},
        {
          cwd: dir,
          mainDir: path.join(dir, 'dist-electron', 'main'),
          fileExists: existsSync
        }
      )
    ).toThrow(/本地消化工作线程未构建/);
    expect(existsSync(cacheWorker)).toBe(true);
  });

  it('STUDY_DIGEST_WORKER_PATH 环境变量不会劫持测试或生产解析', async () => {
    const dir = await tempDir();
    const envWorker = await writeWorker(
      dir,
      'env-worker.mjs',
      "throw new Error('环境变量指定的 worker 不应被使用');\n"
    );
    const distWorker = await writeWorker(
      dir,
      DIGEST_WORKER_DIST_RELATIVE_PATH,
      '// dist worker\n'
    );
    process.env.STUDY_DIGEST_WORKER_PATH = envWorker;
    expect(resolveDigestWorkerPath()).toBe(cacheWorkerPath);
    expect(
      resolveDigestWorkerPathWithContext({}, { cwd: dir, fileExists: existsSync })
    ).toBe(distWorker);

    const emptyDir = await tempDir();
    expect(() =>
      resolveDigestWorkerPathWithContext({}, { cwd: emptyDir, fileExists: existsSync })
    ).toThrow(/本地消化工作线程未构建/);
  });
});
