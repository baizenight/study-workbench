import { describe, expect, it, vi } from 'vitest';
import {
  RESETTING_IPC_ERROR,
  RuntimeIpcRegistry
} from '../../src/main/backend/runtime-ipc-registry';
import {
  disposeBackendResources,
  performDataReset,
  type DataResetLifecycleHooks
} from '../../src/main/backend/reset-lifecycle';
import { createFakeIpcMain } from '../helpers/fake-ipc';

interface FakeResetOptions {
  initialDisk?: string;
  closeErrors?: Error[];
  openErrors?: Error[];
  resetData?: (getDisk: () => string, setDisk: (value: string) => void) => Promise<void>;
}

function createFakeLifecycle(options: FakeResetOptions = {}) {
  const events: string[] = [];
  let disk = options.initialDisk ?? 'old-data';
  let backend: 'open' | 'closed' = 'open';
  let openCalls = 0;
  const closeErrors = [...(options.closeErrors ?? [])];
  const openErrors = [...(options.openErrors ?? [])];
  let failResetData = options.resetData !== undefined;

  const hooks: DataResetLifecycleHooks = {
    beginIsolation: vi.fn(() => {
      events.push('beginIsolation');
    }),
    endIsolation: vi.fn(() => {
      events.push('endIsolation');
    }),
    removeRuntimeIpc: vi.fn(() => {
      events.push('removeRuntimeIpc');
    }),
    closeBackend: vi.fn(async () => {
      events.push('closeBackend');
      backend = 'closed';
      const error = closeErrors.shift();
      if (error) throw error;
    }),
    resetData: vi.fn(async () => {
      events.push('resetData');
      if (failResetData && options.resetData) {
        await options.resetData(
          () => disk,
          (value) => {
            disk = value;
          }
        );
        return;
      }
      disk = 'default-data';
    }),
    openBackend: vi.fn(async () => {
      events.push('openBackend');
      openCalls += 1;
      const error = openErrors.shift();
      if (error) {
        backend = 'closed';
        throw error;
      }
      backend = 'open';
    }),
    registerRuntimeIpc: vi.fn(() => {
      events.push('registerRuntimeIpc');
      if (backend !== 'open') throw new Error('后端未打开时不能注册 IPC');
    }),
    onRecoveryWarning: vi.fn()
  };

  return {
    hooks,
    events,
    snapshot: () => ({ disk, backend, openCalls }),
    disableResetFailure: () => {
      failResetData = false;
    }
  };
}

describe('运行期 IPC 注册表：隔离门控与摘除', () => {
  it('隔离期间旧/新运行期通道均拒绝，removeAll 摘除通道，结束隔离后新通道恢复服务', async () => {
    const fake = createFakeIpcMain();
    const registry = new RuntimeIpcRegistry(fake.ipcMain);
    registry.ipcMain.handle('runtime:a', () => 'old');
    expect(await fake.invoke('runtime:a')).toBe('old');
    expect(registry.registeredChannels()).toEqual(['runtime:a']);

    registry.beginIsolation();
    await expect(fake.invoke('runtime:a')).rejects.toThrow(RESETTING_IPC_ERROR);

    registry.removeAll();
    expect(registry.registeredChannels()).toEqual([]);
    await expect(fake.invoke('runtime:a')).rejects.toThrow('未注册的通道');

    registry.ipcMain.handle('runtime:b', () => 'new');
    await expect(fake.invoke('runtime:b')).rejects.toThrow(RESETTING_IPC_ERROR);

    registry.endIsolation();
    expect(await fake.invoke('runtime:b')).toBe('new');
    expect(registry.registeredChannels()).toEqual(['runtime:b']);

    // removeAll 幂等：未注册的通道不会抛错。
    registry.removeAll();
    registry.removeAll();
  });
});

describe('数据重置生命周期编排', () => {
  it('成功路径：先隔离、关闭、摘除通道、清盘、重开、重注册，最后恢复隔离', async () => {
    const lifecycle = createFakeLifecycle();
    const result = await performDataReset(lifecycle.hooks);

    expect(result).toEqual({ recoveredFromOpenFailure: false });
    expect(lifecycle.events).toEqual([
      'beginIsolation',
      'closeBackend',
      'removeRuntimeIpc',
      'resetData',
      'openBackend',
      'registerRuntimeIpc',
      'endIsolation'
    ]);
    expect(lifecycle.snapshot()).toEqual({ disk: 'default-data', backend: 'open', openCalls: 1 });
  });

  it('关闭失败不吞错也不清盘：重新打开后端并重新注册，错误冒泡且磁盘保持旧数据', async () => {
    const lifecycle = createFakeLifecycle({ closeErrors: [new Error('计时存储排空失败')] });
    await expect(performDataReset(lifecycle.hooks)).rejects.toThrow('计时存储排空失败');

    expect(lifecycle.hooks.resetData).not.toHaveBeenCalled();
    expect(lifecycle.hooks.openBackend).toHaveBeenCalledTimes(1);
    expect(lifecycle.hooks.registerRuntimeIpc).toHaveBeenCalledTimes(1);
    expect(lifecycle.hooks.endIsolation).toHaveBeenCalledTimes(1);
    expect(lifecycle.snapshot()).toEqual({ disk: 'old-data', backend: 'open', openCalls: 1 });
    // 恢复时移除旧 handler 并重新注册。
    const removeCalls = (lifecycle.hooks.removeRuntimeIpc as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(removeCalls).toBeGreaterThanOrEqual(1);
  });

  it('清盘部分删除后抛错：重开与重注册当前磁盘一致的后端，API 可用且可重试成功', async () => {
    const lifecycle = createFakeLifecycle({
      resetData: async (getDisk, setDisk) => {
        setDisk(`${getDisk()}+partial`);
        throw new Error('清盘中途失败');
      }
    });
    await expect(performDataReset(lifecycle.hooks)).rejects.toThrow('清盘中途失败');

    expect(lifecycle.snapshot()).toEqual({
      disk: 'old-data+partial',
      backend: 'open',
      openCalls: 1
    });
    expect(lifecycle.hooks.registerRuntimeIpc).toHaveBeenCalledTimes(1);
    expect(lifecycle.hooks.endIsolation).toHaveBeenCalledTimes(1);
    expect(lifecycle.events.slice(-5)).toEqual([
      'removeRuntimeIpc',
      'closeBackend',
      'openBackend',
      'registerRuntimeIpc',
      'endIsolation'
    ]);

    // 重试：当前后端可用并成功完成重置。
    lifecycle.disableResetFailure();
    lifecycle.events.length = 0;
    await expect(performDataReset(lifecycle.hooks)).resolves.toEqual({
      recoveredFromOpenFailure: false
    });
    expect(lifecycle.snapshot()).toEqual({
      disk: 'default-data',
      backend: 'open',
      openCalls: 2
    });
    expect(lifecycle.hooks.registerRuntimeIpc).toHaveBeenCalledTimes(2);
  });

  it('重开后端首次失败但自动恢复成功：重置完成且新后端已注册', async () => {
    const lifecycle = createFakeLifecycle({ openErrors: [new Error('首次重开失败')] });
    const result = await performDataReset(lifecycle.hooks);
    expect(result).toEqual({ recoveredFromOpenFailure: true });
    expect(lifecycle.snapshot()).toEqual({ disk: 'default-data', backend: 'open', openCalls: 2 });
    expect(lifecycle.hooks.registerRuntimeIpc).toHaveBeenCalledTimes(1);
    expect(lifecycle.events).toEqual([
      'beginIsolation',
      'closeBackend',
      'removeRuntimeIpc',
      'resetData',
      'openBackend',
      'closeBackend',
      'openBackend',
      'registerRuntimeIpc',
      'endIsolation'
    ]);
  });

  it('重开持续失败：不保留旧 handler，结束隔离后可由数据管理通道重试成功', async () => {
    const lifecycle = createFakeLifecycle({
      openErrors: [new Error('重开失败-1'), new Error('重开失败-2')]
    });
    await expect(performDataReset(lifecycle.hooks)).rejects.toThrow(/重开失败-1.*重开失败-2/);
    expect(lifecycle.hooks.registerRuntimeIpc).not.toHaveBeenCalled();
    expect(lifecycle.hooks.endIsolation).toHaveBeenCalledTimes(1);
    expect(lifecycle.snapshot().backend).toBe('closed');
    expect(lifecycle.snapshot().disk).toBe('default-data');
    // 失败后确保旧 handler 已移除（最后一次动作包含 removeRuntimeIpc）。
    expect(lifecycle.events.at(-2)).toBe('removeRuntimeIpc');

    const openCallsBefore = lifecycle.snapshot().openCalls;
    await expect(performDataReset(lifecycle.hooks)).resolves.toEqual({
      recoveredFromOpenFailure: false
    });
    expect(lifecycle.snapshot()).toEqual({
      disk: 'default-data',
      backend: 'open',
      openCalls: openCallsBefore + 1
    });
    expect(lifecycle.hooks.registerRuntimeIpc).toHaveBeenCalledTimes(1);
  });
});

describe('重置生命周期与运行期 IPC 注册表集成', () => {
  it('重置中运行期通道被门控拒绝、数据管理通道保持在线，旧 handler 被新后端 handler 替换', async () => {
    const fake = createFakeIpcMain();
    const registry = new RuntimeIpcRegistry(fake.ipcMain);
    let generation = 1;
    let disk = 'old-data';
    const registerGeneration = (): void => {
      registry.ipcMain.handle('runtime:snapshot', () => ({ generation, disk }));
    };
    registerGeneration();
    fake.ipcMain.handle('data-management:reset', () => ({ online: true }));

    let checksDuringClose: Array<PromiseSettledResult<unknown>> = [];
    let checksDuringReset: Array<PromiseSettledResult<unknown>> = [];
    await performDataReset({
      beginIsolation: () => registry.beginIsolation(),
      endIsolation: () => registry.endIsolation(),
      removeRuntimeIpc: () => registry.removeAll(),
      closeBackend: async () => {
        checksDuringClose = await Promise.allSettled([
          fake.invoke('runtime:snapshot'),
          fake.invoke('data-management:reset')
        ]);
      },
      resetData: async () => {
        checksDuringReset = await Promise.allSettled([fake.invoke('runtime:snapshot')]);
        disk = 'default-data';
      },
      openBackend: async () => {
        generation = 2;
      },
      registerRuntimeIpc: registerGeneration
    });

    // 关闭/排空阶段：旧 handler 仍在注册表中，但被隔离门控直接拒绝，且数据管理通道保持在线。
    expect(checksDuringClose[0]!.status).toBe('rejected');
    const runtimeFailure = checksDuringClose[0] as PromiseRejectedResult;
    expect(String(runtimeFailure.reason)).toContain(RESETTING_IPC_ERROR);
    expect(checksDuringClose[1]!.status).toBe('fulfilled');
    // 清盘阶段：旧运行期 handler 已被摘除，不再服务任何调用。
    expect(checksDuringReset[0]!.status).toBe('rejected');
    expect(String((checksDuringReset[0] as PromiseRejectedResult).reason)).toContain('未注册的通道');
    // 重开并重注册后：同名通道由新后端 handler 提供服务。
    expect((await fake.invoke('runtime:snapshot'))).toEqual({ generation: 2, disk: 'default-data' });
    expect(registry.registeredChannels()).toEqual(['runtime:snapshot']);
    expect(registry.isIsolated()).toBe(false);
  });

  it('重开持续失败后运行期通道不再服务旧 handler，可通过仍在线数据管理通道重试成功', async () => {
    const fake = createFakeIpcMain();
    const registry = new RuntimeIpcRegistry(fake.ipcMain);
    let generation = 1;
    let disk = 'old-data';
    let openShouldFail = true;
    const registerGeneration = (): void => {
      registry.ipcMain.handle('runtime:snapshot', () => ({ generation, disk }));
    };
    registerGeneration();
    const resetLifecycle = (): Promise<{ generation: number; disk: string }> =>
      performDataReset({
        beginIsolation: () => registry.beginIsolation(),
        endIsolation: () => registry.endIsolation(),
        removeRuntimeIpc: () => registry.removeAll(),
        closeBackend: async () => undefined,
        resetData: async () => {
          disk = 'default-data';
        },
        openBackend: async () => {
          if (openShouldFail) throw new Error('工作区存储重开失败');
          generation += 1;
        },
        registerRuntimeIpc: registerGeneration
      }).then(() => ({ generation, disk }));
    // 数据管理通道不纳入运行期注册表，重置失败后仍在线。
    fake.ipcMain.handle('data-management:reset', resetLifecycle);

    await expect(fake.invoke('data-management:reset')).rejects.toThrow(/工作区存储重开失败/);
    await expect(fake.invoke('runtime:snapshot')).rejects.toThrow('未注册的通道');
    expect(registry.registeredChannels()).toEqual([]);
    expect(registry.isIsolated()).toBe(false);

    openShouldFail = false;
    expect(await fake.invoke('data-management:reset')).toEqual({ generation: 2, disk: 'default-data' });
    expect(await fake.invoke('runtime:snapshot')).toEqual({ generation: 2, disk: 'default-data' });
    expect(registry.registeredChannels()).toEqual(['runtime:snapshot']);
  });
});

describe('disposeBackendResources：顺序关闭且不吞错', () => {
  it('按顺序关闭全部资源并汇总错误，不因单项失败提前中断', async () => {
    const order: string[] = [];
    const error = await disposeBackendResources([
      {
        name: 'first',
        resource: {
          dispose: async () => {
            order.push('first');
            throw new Error('first 失败');
          }
        }
      },
      { name: 'missing', resource: null },
      {
        name: 'second',
        resource: {
          dispose: async () => {
            order.push('second');
          }
        }
      },
      {
        name: 'third',
        resource: {
          dispose: async () => {
            order.push('third');
            throw new Error('third 失败');
          }
        }
      }
    ]).catch((caught: unknown) => caught);

    expect(order).toEqual(['first', 'second', 'third']);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain('first: first 失败');
    expect(message).toContain('third: third 失败');
    expect(message).not.toContain('second');
  });

  it('全部成功时按顺序完成且 resolve', async () => {
    const order: string[] = [];
    await disposeBackendResources([
      { name: 'a', resource: { dispose: async () => void order.push('a') } },
      { name: 'b', resource: { dispose: async () => void order.push('b') } }
    ]);
    expect(order).toEqual(['a', 'b']);
  });
});
