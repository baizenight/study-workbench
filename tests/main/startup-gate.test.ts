import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { waitForSmokeStartGate } from '../../src/main/startup-gate';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await createTempDir('study-workbench-startup-gate-');
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => removeTempDir(dir)));
});

describe('冒烟启动门闩', () => {
  it('未设置门闩环境变量时立即 resolve', async () => {
    await expect(waitForSmokeStartGate({})).resolves.toBeUndefined();
  });

  it('门闩环境变量为空字符串时立即 resolve', async () => {
    await expect(waitForSmokeStartGate({ STUDY_WORKBENCH_SMOKE_START_GATE: '' })).resolves.toBeUndefined();
    await expect(
      waitForSmokeStartGate({ STUDY_WORKBENCH_SMOKE_START_GATE: '   ' })
    ).resolves.toBeUndefined();
  });

  it('门闩文件已存在时立即 resolve', async () => {
    const dir = await makeTempDir();
    const gatePath = path.join(dir, 'start.gate');
    await fs.writeFile(gatePath, '');
    const startedAt = Date.now();

    await expect(
      waitForSmokeStartGate({ STUDY_WORKBENCH_SMOKE_START_GATE: gatePath })
    ).resolves.toBeUndefined();
    expect(Date.now() - startedAt).toBeLessThan(500);
  });

  it('门闩文件稍后出现时能等到并 resolve', async () => {
    const dir = await makeTempDir();
    const gatePath = path.join(dir, 'start.gate');
    const startedAt = Date.now();
    const writer = setTimeout(() => {
      void fs.writeFile(gatePath, '');
    }, 80);

    try {
      await waitForSmokeStartGate(
        { STUDY_WORKBENCH_SMOKE_START_GATE: gatePath },
        { pollMs: 10, timeoutMs: 2000 }
      );
    } finally {
      clearTimeout(writer);
    }

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(60);
  });

  it('超时后 reject 带路径的中文错误', async () => {
    const dir = await makeTempDir();
    const gatePath = path.join(dir, 'missing.gate');
    let caught: unknown;
    try {
      await waitForSmokeStartGate(
        { STUDY_WORKBENCH_SMOKE_START_GATE: gatePath },
        { pollMs: 10, timeoutMs: 60 }
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain('等待冒烟启动门闩超时');
    expect(message).toContain(gatePath);
  });

  it('非 ENOENT 访问错误立即抛出而不是等到超时', async () => {
    const dir = await makeTempDir();
    const gatePath = path.join(dir, 'bad\0.gate');
    const startedAt = Date.now();
    let caught: unknown;
    try {
      await waitForSmokeStartGate(
        { STUDY_WORKBENCH_SMOKE_START_GATE: gatePath },
        { pollMs: 10, timeoutMs: 5000 }
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('检查冒烟启动门闩失败');
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });
});
