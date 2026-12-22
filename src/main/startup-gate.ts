import { promises as fs } from 'node:fs';

const START_GATE_ENV = 'STUDY_WORKBENCH_SMOKE_START_GATE';
const DEFAULT_POLL_MS = 25;
const DEFAULT_TIMEOUT_MS = 15000;

export interface SmokeStartGateOptions {
  pollMs?: number;
  timeoutMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * 冒烟专用启动门闩：仅当 STUDY_WORKBENCH_SMOKE_START_GATE 存在时等待对应文件出现。
 * 只把 ENOENT（文件尚未出现）视为可重试；其它访问错误立即抛出，避免隐藏权限/路径问题。
 */
export async function waitForSmokeStartGate(
  env: NodeJS.ProcessEnv,
  options: SmokeStartGateOptions = {}
): Promise<void> {
  const gatePath = env[START_GATE_ENV]?.trim();
  if (!gatePath) return;

  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    try {
      await fs.access(gatePath);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code !== 'ENOENT') {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`检查冒烟启动门闩失败（${gatePath}）：${message}`);
      }
      // 门闩文件尚未出现，继续轮询等待
    }
    if (Date.now() >= deadline) {
      throw new Error(`等待冒烟启动门闩超时（${timeoutMs}ms）：${gatePath}`);
    }
    await sleep(pollMs);
  }
}
