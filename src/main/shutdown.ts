/**
 * 应用退出清理协调器（纯 Node 实现，不依赖 Electron，便于单元测试）。
 *
 * 使用方式：
 * 1. 功能模块初始化时注册清理任务：
 *    const unregister = registerShutdownTask({
 *      name: 'library-store-dispose',
 *      run: () => store.dispose(),
 *      timeoutMs: 5000 // 可选；不填则使用协调器默认超时
 *    });
 *    需要取消注册时调用 unregister()（可重复调用）。
 * 2. 主进程只保留一个 before-quit 退出入口：
 *    event.preventDefault();
 *    await appShutdownCoordinator.run();
 *    app.quit();
 *
 * 约定：
 * - run() 只执行一次：重复或并发调用返回同一个 Promise，完成后也不会重跑任务；
 * - 所有已注册任务在 run() 开始时并发启动，各自拥有独立超时，互不阻塞、互不中止；
 * - 单个任务抛错或超时只通过 onError 记录，不会影响其他任务，run() 永不 reject；
 * - run() 在所有任务完成或各自超时后 resolve；
 * - run() 开始后新注册的任务不会执行，任务应在退出流程开始前注册。
 */

export interface ShutdownTask {
  /** 任务名称，仅用于超时/错误日志定位。 */
  name: string;
  /** 清理逻辑，可为同步或异步；抛出的错误会被捕获。 */
  run: () => void | Promise<void>;
  /** 该任务独立的超时时间（毫秒）；未设置时使用协调器默认值。 */
  timeoutMs?: number;
}

export interface ShutdownCoordinatorOptions {
  /** 所有任务的默认超时（毫秒），默认 5000。 */
  defaultTimeoutMs?: number;
  /** 任务失败或超时时的回调；默认输出到 console.error。回调自身抛错也会被吞掉。 */
  onError?: (message: string, error?: unknown) => void;
}

export interface ShutdownCoordinator {
  /**
   * 注册清理任务，返回注销函数。
   * 注销函数可重复调用且安全；若注销发生在 run() 之前，该任务不会执行。
   */
  register(task: ShutdownTask): () => void;
  /**
   * 执行所有已注册任务。首次调用启动执行，后续重复/并发调用复用同一个 Promise；
   * 返回的 Promise 永不 reject，并在所有任务完成或各自超时后 resolve。
   */
  run(): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 5000;

function resolveTimeoutMs(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function createShutdownCoordinator(options: ShutdownCoordinatorOptions = {}): ShutdownCoordinator {
  const defaultTimeoutMs = resolveTimeoutMs(options.defaultTimeoutMs, DEFAULT_TIMEOUT_MS);
  const reportError =
    options.onError ??
    ((message: string, error?: unknown) => {
      if (error === undefined) {
        console.error(message);
      } else {
        console.error(message, error);
      }
    });

  const tasks: ShutdownTask[] = [];
  let inFlight: Promise<void> | null = null;

  const notifyError = (message: string, error?: unknown): void => {
    try {
      reportError(message, error);
    } catch {
      // 错误回调自身异常不能影响退出流程。
    }
  };

  const runTask = (task: ShutdownTask): Promise<void> => {
    const timeoutMs = resolveTimeoutMs(task.timeoutMs, defaultTimeoutMs);
    return new Promise<void>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const finish = (): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        resolve();
      };

      timer = setTimeout(() => {
        if (settled) return;
        notifyError(`退出清理任务「${task.name}」超时（${timeoutMs}ms），已停止等待`);
        finish();
      }, timeoutMs);

      Promise.resolve()
        .then(() => task.run())
        .then(
          () => finish(),
          (error: unknown) => {
            if (!settled) {
              notifyError(`退出清理任务「${task.name}」失败：`, error);
            }
            finish();
          }
        );
    });
  };

  return {
    register(task: ShutdownTask): () => void {
      tasks.push(task);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const index = tasks.indexOf(task);
        if (index >= 0) {
          tasks.splice(index, 1);
        }
      };
    },
    run(): Promise<void> {
      if (!inFlight) {
        const snapshot = [...tasks];
        inFlight = Promise.all(snapshot.map((task) => runTask(task))).then(() => undefined);
      }
      return inFlight;
    }
  };
}

/** 应用级默认协调器：main.ts 的 before-quit 与各功能模块的清理任务共用此实例。 */
export const appShutdownCoordinator = createShutdownCoordinator();

/** 向应用级默认协调器注册退出清理任务的快捷函数（返回注销函数）。 */
export function registerShutdownTask(task: ShutdownTask): () => void {
  return appShutdownCoordinator.register(task);
}
