// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  disconnectQuietly,
  resolveAudioContextCtor,
  safeClose,
  safeResume,
  safeSuspend,
  swallow
} from '../../src/renderer/audio/web-audio';
import {
  FakeAudioContext,
  FakeNode,
  installFakeAudioContext,
  resetFakeAudioContext
} from '../helpers/fake-web-audio';

afterEach(() => {
  resetFakeAudioContext();
});

describe('resolveAudioContextCtor', () => {
  it('没有 AudioContext 时返回 null', () => {
    expect(resolveAudioContextCtor()).toBeNull();
  });

  it('优先返回 window.AudioContext', () => {
    installFakeAudioContext();
    expect(resolveAudioContextCtor()).toBe(FakeAudioContext);
  });

  it('缺少 AudioContext 时回退到 webkitAudioContext', () => {
    Object.defineProperty(window, 'webkitAudioContext', {
      value: FakeAudioContext,
      configurable: true,
      writable: true
    });
    expect(resolveAudioContextCtor()).toBe(FakeAudioContext);
  });

  it('AudioContext 不是函数时视为不可用', () => {
    Object.defineProperty(window, 'AudioContext', {
      value: 'not-a-constructor',
      configurable: true,
      writable: true
    });
    expect(resolveAudioContextCtor()).toBeNull();
  });
});

describe('swallow', () => {
  it('吞掉 rejected promise 且不抛错', async () => {
    expect(() => swallow(Promise.reject(new Error('boom')))).not.toThrow();
    await Promise.resolve();
  });

  it('调用 thenable 的 catch 并吞掉拒绝', () => {
    let handler: ((reason: unknown) => unknown) | undefined;
    const thenable = {
      catch(next: (reason: unknown) => unknown) {
        handler = next;
        return Promise.resolve();
      }
    };
    expect(() => swallow(thenable)).not.toThrow();
    expect(handler).toBeTypeOf('function');
    expect(handler?.(new Error('rejected'))).toBeUndefined();
  });

  it('对非 thenable 与自身抛错的 catch 静默忽略', () => {
    const throwingThenable = {
      get catch(): never {
        throw new Error('catch getter failed');
      }
    };
    expect(() => swallow(null)).not.toThrow();
    expect(() => swallow(undefined)).not.toThrow();
    expect(() => swallow(42)).not.toThrow();
    expect(() => swallow({})).not.toThrow();
    expect(() => swallow(throwingThenable)).not.toThrow();
  });
});

describe('safeResume', () => {
  it('running 时直接返回 true 且不调用 resume', async () => {
    const context = new FakeAudioContext({ state: 'running' });
    await expect(safeResume(context as unknown as AudioContext)).resolves.toBe(true);
    expect(context.resumeCalls).toBe(0);
  });

  it('closed 时返回 false 且不调用 resume', async () => {
    const context = new FakeAudioContext({ state: 'closed' });
    await expect(safeResume(context as unknown as AudioContext)).resolves.toBe(false);
    expect(context.resumeCalls).toBe(0);
  });

  it('suspended 时调用 resume 并恢复为 running', async () => {
    const context = new FakeAudioContext({ state: 'suspended' });
    await expect(safeResume(context as unknown as AudioContext)).resolves.toBe(true);
    expect(context.resumeCalls).toBe(1);
    expect(context.state).toBe('running');
  });

  it('resume reject 或同步抛错时返回 false 并保持 suspended', async () => {
    const rejecting = new FakeAudioContext({
      state: 'suspended',
      resumeImpl: async () => {
        throw new Error('blocked');
      }
    });
    await expect(safeResume(rejecting as unknown as AudioContext)).resolves.toBe(false);
    expect(rejecting.resumeCalls).toBe(1);
    expect(rejecting.state).toBe('suspended');

    const throwing = new FakeAudioContext({
      state: 'suspended',
      resumeImpl: () => {
        throw new Error('sync failure');
      }
    });
    await expect(safeResume(throwing as unknown as AudioContext)).resolves.toBe(false);
    expect(throwing.resumeCalls).toBe(1);
    expect(throwing.state).toBe('suspended');
  });

  it('resume 成功后仍为 suspended 也返回 true（兼容不更新 state 的假实现）', async () => {
    const resume = vi.fn(async () => undefined);
    const context = { state: 'suspended', resume } as unknown as AudioContext;
    await expect(safeResume(context)).resolves.toBe(true);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('resume 后变成 closed 时返回 false', async () => {
    const context: { state: string; resume: () => Promise<void> } = {
      state: 'suspended',
      resume: async () => {
        context.state = 'closed';
      }
    };
    await expect(safeResume(context as unknown as AudioContext)).resolves.toBe(false);
  });

  it('缺少 resume 方法时按 state 判断', async () => {
    const suspended = { state: 'suspended' } as unknown as AudioContext;
    await expect(safeResume(suspended)).resolves.toBe(false);
    const running = { state: 'running' } as unknown as AudioContext;
    await expect(safeResume(running)).resolves.toBe(true);
  });
});

describe('safeSuspend', () => {
  it('running 时挂起并变为 suspended，重复调用保持幂等', async () => {
    const context = new FakeAudioContext({ state: 'running' });
    await expect(safeSuspend(context as unknown as AudioContext)).resolves.toBeUndefined();
    expect(context.suspendCalls).toBe(1);
    expect(context.state).toBe('suspended');

    await expect(safeSuspend(context as unknown as AudioContext)).resolves.toBeUndefined();
    expect(context.suspendCalls).toBe(1);
  });

  it('非 running 状态直接完成，不调用 suspend', async () => {
    const suspended = new FakeAudioContext({ state: 'suspended' });
    await safeSuspend(suspended as unknown as AudioContext);
    expect(suspended.suspendCalls).toBe(0);

    const closed = new FakeAudioContext({ state: 'closed' });
    await safeSuspend(closed as unknown as AudioContext);
    expect(closed.suspendCalls).toBe(0);
    expect(closed.state).toBe('closed');
  });

  it('suspend reject 或同步抛错时也绝不 reject', async () => {
    const rejecting = new FakeAudioContext({
      state: 'running',
      suspendImpl: async () => {
        throw new Error('suspend failed');
      }
    });
    await expect(safeSuspend(rejecting as unknown as AudioContext)).resolves.toBeUndefined();
    expect(rejecting.suspendCalls).toBe(1);
    expect(rejecting.state).toBe('running');

    const throwing = new FakeAudioContext({
      state: 'running',
      suspendImpl: () => {
        throw new Error('sync suspend failure');
      }
    });
    await expect(safeSuspend(throwing as unknown as AudioContext)).resolves.toBeUndefined();
    expect(throwing.suspendCalls).toBe(1);
  });

  it('缺少 suspend 方法时静默完成', async () => {
    const context = { state: 'running' } as unknown as AudioContext;
    await expect(safeSuspend(context)).resolves.toBeUndefined();
  });
});

describe('safeClose', () => {
  it('关闭上下文并标记 closed', () => {
    const context = new FakeAudioContext();
    safeClose(context as unknown as AudioContext);
    expect(context.closeCalls).toBe(1);
    expect(context.closed).toBe(true);
    expect(context.state).toBe('closed');
  });

  it('close reject 或同步抛错都不向调用方抛出', async () => {
    const rejecting = new FakeAudioContext({
      closeImpl: async () => {
        throw new Error('close failed');
      }
    });
    expect(() => safeClose(rejecting as unknown as AudioContext)).not.toThrow();
    expect(rejecting.closed).toBe(true);
    expect(rejecting.closeCalls).toBe(1);
    await Promise.resolve();

    const throwing = {
      close(): Promise<void> {
        throw new Error('sync close failure');
      }
    } as unknown as AudioContext;
    expect(() => safeClose(throwing)).not.toThrow();
  });

  it('重复调用不会抛错', () => {
    const context = new FakeAudioContext();
    expect(() => {
      safeClose(context as unknown as AudioContext);
      safeClose(context as unknown as AudioContext);
    }).not.toThrow();
  });
});

describe('disconnectQuietly', () => {
  it('调用 disconnect 并标记节点已断开', () => {
    const node = new FakeNode();
    disconnectQuietly(node);
    expect(node.disconnected).toBe(true);
  });

  it('空节点、缺少方法或 disconnect 抛错时静默忽略', () => {
    expect(() => disconnectQuietly(null)).not.toThrow();
    expect(() => disconnectQuietly(undefined)).not.toThrow();
    expect(() => disconnectQuietly({})).not.toThrow();
    expect(() =>
      disconnectQuietly({
        disconnect() {
          throw new Error('disconnect failed');
        }
      })
    ).not.toThrow();
  });
});

describe('FakeAudioContext 共享 helper', () => {
  it('installFakeAudioContext 安装构造器，reset 清理属性与实例', () => {
    const installed = installFakeAudioContext();
    expect(installed).toBe(FakeAudioContext);
    new FakeAudioContext();
    expect(FakeAudioContext.instances).toHaveLength(1);

    resetFakeAudioContext();
    expect(FakeAudioContext.instances).toHaveLength(0);
    expect(Object.prototype.hasOwnProperty.call(window, 'AudioContext')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(window, 'webkitAudioContext')).toBe(false);
  });

  it('decodeAudioData 记录输入与缓冲，并支持注入失败', async () => {
    const context = new FakeAudioContext();
    const input = new ArrayBuffer(8);
    const decoded = await context.decodeAudioData(input);
    expect(context.decodedInputs).toContain(input);
    expect(context.buffers).toContain(decoded);

    const customContext = new FakeAudioContext({
      decodeImpl: async () => {
        throw new Error('decode failed');
      }
    });
    const failingInput = new ArrayBuffer(4);
    await expect(customContext.decodeAudioData(failingInput)).rejects.toThrow('decode failed');
    expect(customContext.decodedInputs).toContain(failingInput);
  });

  it('statechange 监听器可添加、移除并同步派发', () => {
    const context = new FakeAudioContext({ state: 'suspended' });
    const events: Array<Event | { type: string }> = [];
    const listener = (event: Event | { type: string }): void => {
      events.push(event);
    };
    context.addEventListener('statechange', listener);
    expect(context.listenerCount('statechange')).toBe(1);
    expect(context.listenerCount()).toBe(1);

    context.dispatchStateChange('running');
    expect(context.state).toBe('running');
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('statechange');

    context.removeEventListener('statechange', listener);
    expect(context.listenerCount('statechange')).toBe(0);
    context.dispatchStateChange('suspended');
    expect(events).toHaveLength(1);
  });
});
