import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppShutdownCoordinator } from '../../src/main/shutdown-coordinator';
import { createShutdownCoordinator } from '../../src/main/shutdown';
import { openTimerStore } from '../../src/main/backend/timer-store';
import { openWorkbenchStore } from '../../src/main/backend/workbench-store';
import { InMemoryCredentialStore } from '../../src/main/backend/credentials';
import { pauseRunningTimerForClose } from '../../src/main/timer-close';
import { createTimerSession } from '../../src/shared/timer-engine';
import { createDefaultTimerSettings } from '../../src/shared/timer';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

type BeforeQuitListener = (event: { preventDefault(): void }) => void;

function createFakeApp() {
  const beforeQuitListeners: BeforeQuitListener[] = [];
  const windowAllClosedListeners: Array<() => void> = [];
  let onQuit: (() => void) | undefined;

  const quit = vi.fn<() => void>(() => {
    onQuit?.();
  });
  const app = {
    on(event: string, listener: (...args: never[]) => void): unknown {
      if (event === 'before-quit') {
        beforeQuitListeners.push(listener as unknown as BeforeQuitListener);
      } else if (event === 'window-all-closed') {
        windowAllClosedListeners.push(listener as unknown as () => void);
      }
      return app;
    },
    quit
  };

  return {
    app,
    beforeQuitListeners,
    windowAllClosedListeners,
    setOnQuit(listener: () => void): void {
      onQuit = listener;
    },
    emitBeforeQuit(): { preventDefault: ReturnType<typeof vi.fn> } {
      const event = { preventDefault: vi.fn() };
      for (const listener of [...beforeQuitListeners]) {
        listener(event);
      }
      return event;
    },
    emitWindowAllClosed(): void {
      for (const listener of [...windowAllClosedListeners]) {
        listener();
      }
    }
  };
}

describe('应用退出与关窗统一协调器', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('只注册一套 before-quit / window-all-closed 监听，清理单次执行且按注册顺序启动后退出', async () => {
    const fake = createFakeApp();
    const events: string[] = [];
    const shutdown = createShutdownCoordinator({ onError: () => undefined });
    const coordinator = createAppShutdownCoordinator({
      app: fake.app,
      shutdown,
      platform: 'win32',
      onError: () => undefined
    });

    expect(fake.beforeQuitListeners).toHaveLength(1);
    expect(fake.windowAllClosedListeners).toHaveLength(1);

    let releaseLibrary!: () => void;
    const libraryGate = new Promise<void>((resolve) => {
      releaseLibrary = resolve;
    });
    coordinator.register({
      name: 'library-store-dispose',
      run: async () => {
        events.push('library:start');
        await libraryGate;
        events.push('library:done');
      }
    });
    coordinator.register({
      name: 'chat-service-dispose',
      run: () => {
        events.push('chat');
      }
    });
    coordinator.register({
      name: 'white-noise-store-dispose',
      run: () => {
        events.push('white-noise');
      }
    });

    let quitResolve!: () => void;
    const quitSignal = new Promise<void>((resolve) => {
      quitResolve = resolve;
    });
    fake.setOnQuit(quitResolve);

    const firstEvent = fake.emitBeforeQuit();
    expect(firstEvent.preventDefault).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(events).toEqual(['library:start', 'chat', 'white-noise']);

    const secondEvent = fake.emitBeforeQuit();
    expect(secondEvent.preventDefault).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(events).toEqual(['library:start', 'chat', 'white-noise']);
    expect(fake.app.quit).not.toHaveBeenCalled();

    releaseLibrary();
    await quitSignal;
    expect(events).toEqual(['library:start', 'chat', 'white-noise', 'library:done']);
    expect(fake.app.quit).toHaveBeenCalledTimes(1);
    expect(coordinator.isQuitAllowed()).toBe(true);

    const thirdEvent = fake.emitBeforeQuit();
    expect(thirdEvent.preventDefault).not.toHaveBeenCalled();
    expect(fake.app.quit).toHaveBeenCalledTimes(1);
  });

  it('清理任务超时隔离：挂起任务超时后不阻塞其他任务并保底退出', async () => {
    vi.useFakeTimers();
    const fake = createFakeApp();
    const errors: Array<{ message: string; error?: unknown }> = [];
    const shutdown = createShutdownCoordinator({
      onError: (message, error) => errors.push({ message, error })
    });
    const coordinator = createAppShutdownCoordinator({
      app: fake.app,
      shutdown,
      platform: 'win32',
      onError: () => undefined
    });

    const healthy = vi.fn(async () => undefined);
    const hanging = vi.fn(() => new Promise<void>(() => undefined));
    coordinator.register({ name: 'healthy-dispose', run: healthy, timeoutMs: 100 });
    coordinator.register({ name: 'hanging-dispose', run: hanging, timeoutMs: 20 });

    const event = fake.emitBeforeQuit();
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(healthy).toHaveBeenCalledTimes(1);
    expect(hanging).toHaveBeenCalledTimes(1);
    expect(fake.app.quit).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(20);
    expect(fake.app.quit).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toContain('hanging-dispose');
    expect(errors[0]!.message).toContain('超时');
    expect(hanging).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(200);
    expect(fake.app.quit).toHaveBeenCalledTimes(1);
    expect(healthy).toHaveBeenCalledTimes(1);
  });

  it('window-all-closed 在非 macOS 直接触发退出，在 macOS 仅在退出已放行后退出', async () => {
    const win32 = createFakeApp();
    createAppShutdownCoordinator({
      app: win32.app,
      platform: 'win32',
      onError: () => undefined
    });
    win32.emitWindowAllClosed();
    expect(win32.app.quit).toHaveBeenCalledTimes(1);

    const mac = createFakeApp();
    const macCoordinator = createAppShutdownCoordinator({
      app: mac.app,
      platform: 'darwin',
      onError: () => undefined
    });
    mac.emitWindowAllClosed();
    expect(mac.app.quit).not.toHaveBeenCalled();

    const quitSignal = new Promise<void>((resolve) => {
      mac.setOnQuit(resolve);
    });
    macCoordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    await quitSignal;
    expect(macCoordinator.isQuitAllowed()).toBe(true);
    mac.app.quit.mockClear();
    mac.emitWindowAllClosed();
    expect(mac.app.quit).toHaveBeenCalledTimes(1);
  });

  it('关窗：重复关闭只发一次请求，确认后销毁并取消兜底', () => {
    vi.useFakeTimers();
    const fake = createFakeApp();
    const coordinator = createAppShutdownCoordinator({
      app: fake.app,
      platform: 'win32',
      onError: () => undefined
    });
    const sendCloseRequest = vi.fn();
    const pauseStore = vi.fn(async () => undefined);
    const destroyWindow = vi.fn();
    coordinator.attachWindow({ sendCloseRequest, pauseStore, destroyWindow, timeoutMs: 100 });

    const firstEvent = { preventDefault: vi.fn() };
    coordinator.handleWindowClose(firstEvent);
    expect(firstEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(sendCloseRequest).toHaveBeenCalledTimes(1);

    const secondEvent = { preventDefault: vi.fn() };
    coordinator.handleWindowClose(secondEvent);
    expect(secondEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(sendCloseRequest).toHaveBeenCalledTimes(1);

    coordinator.confirmActiveWindowClose();
    expect(destroyWindow).toHaveBeenCalledTimes(1);
    coordinator.confirmActiveWindowClose();
    expect(destroyWindow).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1000);
    expect(pauseStore).not.toHaveBeenCalled();
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('关窗：未确认时先暂停落盘再销毁，迟到确认不重复销毁', async () => {
    vi.useFakeTimers();
    const fake = createFakeApp();
    const coordinator = createAppShutdownCoordinator({
      app: fake.app,
      platform: 'win32',
      onError: () => undefined
    });
    const order: string[] = [];
    let windowClose!: { release(): void };
    const destroyWindow = vi.fn(() => {
      order.push('destroy');
      windowClose.release();
    });
    const pauseStore = vi.fn(async () => {
      order.push('pause');
    });
    windowClose = coordinator.attachWindow({
      sendCloseRequest: vi.fn(),
      pauseStore,
      destroyWindow,
      timeoutMs: 100,
      pauseStoreTimeoutMs: 20
    });

    coordinator.handleWindowClose({ preventDefault: vi.fn() });
    await vi.advanceTimersByTimeAsync(100);
    expect(order).toEqual(['pause', 'destroy']);
    expect(destroyWindow).toHaveBeenCalledTimes(1);

    coordinator.confirmActiveWindowClose();
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('关窗：旧窗口释放句柄不会清空新窗口握手', () => {
    vi.useFakeTimers();
    const fake = createFakeApp();
    const coordinator = createAppShutdownCoordinator({
      app: fake.app,
      platform: 'win32',
      onError: () => undefined
    });
    const firstDestroy = vi.fn();
    const secondDestroy = vi.fn();
    const firstClose = coordinator.attachWindow({
      sendCloseRequest: vi.fn(),
      pauseStore: vi.fn(async () => undefined),
      destroyWindow: firstDestroy
    });
    coordinator.attachWindow({
      sendCloseRequest: vi.fn(),
      pauseStore: vi.fn(async () => undefined),
      destroyWindow: secondDestroy
    });

    firstClose.release();
    coordinator.handleWindowClose({ preventDefault: vi.fn() });
    coordinator.confirmActiveWindowClose();
    expect(firstDestroy).not.toHaveBeenCalled();
    expect(secondDestroy).toHaveBeenCalledTimes(1);
  });

  it('关窗：兜底 pauseStore 挂起时独立短超时后仍销毁窗口', async () => {
    vi.useFakeTimers();
    const fake = createFakeApp();
    const coordinator = createAppShutdownCoordinator({
      app: fake.app,
      platform: 'win32',
      onError: () => undefined
    });
    const pauseStore = vi.fn(() => new Promise<void>(() => undefined));
    const destroyWindow = vi.fn();
    coordinator.attachWindow({
      sendCloseRequest: vi.fn(),
      pauseStore,
      destroyWindow,
      timeoutMs: 100,
      pauseStoreTimeoutMs: 25
    });

    coordinator.handleWindowClose({ preventDefault: vi.fn() });
    await vi.advanceTimersByTimeAsync(100);
    expect(pauseStore).toHaveBeenCalledTimes(1);
    expect(destroyWindow).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(25);
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('计时关窗握手超时兜底会暂停 running 会话落盘，重开仍为暂停且无补写记录', async () => {
    const dataRoot = await createTempDir();
    try {
      const timerStore = await openTimerStore({ dataRoot, makeId: () => 'sub_1' });
      await timerStore.addSubject({ name: '数学' });
      const startedMs = Date.parse('2026-12-22T01:00:00.000Z');
      const session = createTimerSession({
        mode: 'stopwatch',
        subject: { id: 'sub_1', name: '数学' },
        settings: createDefaultTimerSettings(),
        nowMs: startedMs
      });
      await timerStore.saveTimerSession({ session });

      const fake = createFakeApp();
      const coordinator = createAppShutdownCoordinator({
        app: fake.app,
        platform: 'win32',
        onError: () => undefined
      });
      const destroyed = new Promise<void>((resolve) => {
        coordinator.attachWindow({
          sendCloseRequest: vi.fn(),
          pauseStore: async () => {
            await pauseRunningTimerForClose(timerStore, startedMs + 7_500);
          },
          destroyWindow: resolve,
          timeoutMs: 5,
          pauseStoreTimeoutMs: 1000
        });
      });

      coordinator.handleWindowClose({ preventDefault: vi.fn() });
      await destroyed;

      const closed = await timerStore.getTimerSnapshot();
      expect(closed.activeSession).toMatchObject({
        status: 'paused',
        accumulatedMs: 7_500,
        runAnchorMs: null
      });
      expect(closed.records).toEqual([]);

      const reopened = await openTimerStore({ dataRoot });
      const afterReopen = await reopened.getTimerSnapshot();
      expect(afterReopen.activeSession).toMatchObject({
        status: 'paused',
        accumulatedMs: 7_500,
        runAnchorMs: null
      });
      expect(afterReopen.records).toEqual([]);
    } finally {
      await removeTempDir(dataRoot);
    }
  });

  it('before-quit 执行资料库 dispose 后存储拒绝后续资料库访问', async () => {
    const dataRoot = await createTempDir();
    const credentialStore = new InMemoryCredentialStore();
    try {
      const store = await openWorkbenchStore({ dataRoot, credentialStore });
      const workspace = (await store.getSnapshot()).workspaces[0]!;
      const scope = { mode: workspace.mode, workspaceId: workspace.id };
      await store.getLibrary(scope);

      const fake = createFakeApp();
      const coordinator = createAppShutdownCoordinator({
        app: fake.app,
        platform: 'win32',
        onError: () => undefined
      });
      coordinator.register({
        name: 'library-store-dispose',
        run: () => store.dispose(),
        timeoutMs: 5000
      });
      const quitSignal = new Promise<void>((resolve) => {
        fake.setOnQuit(resolve);
      });

      fake.emitBeforeQuit();
      await quitSignal;

      await expect(store.getLibrary(scope)).rejects.toThrow('工作区存储已关闭，无法访问资料库');
    } finally {
      await removeTempDir(dataRoot);
    }
  });
});
