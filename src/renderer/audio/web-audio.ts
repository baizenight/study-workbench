/**
 * 共享的 Web Audio 辅助函数：提示音（chime）与白噪音播放器共用。
 * 所有函数都不向控制台输出，且在任何环境下都不会向调用方抛出异常。
 */

export type AudioContextCtor = new () => AudioContext;

/** 解析当前环境的 AudioContext 构造器；SSR / jsdom 无实现时返回 null。 */
export function resolveAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const scope = window as unknown as { AudioContext?: unknown; webkitAudioContext?: unknown };
  const candidate = scope.AudioContext ?? scope.webkitAudioContext;
  return typeof candidate === 'function' ? (candidate as AudioContextCtor) : null;
}

/** 对 thenable 的拒绝静默吞掉，不抛异常。 */
export function swallow(promise: unknown): void {
  try {
    if (promise && typeof (promise as { catch?: unknown }).catch === 'function') {
      void (promise as Promise<unknown>).catch(() => undefined);
    }
  } catch {
    // 忽略 thenable.catch 自身同步抛出的异常
  }
}

/**
 * 尝试恢复 AudioContext。
 * - 已经是 running：返回 true，不调用 resume；
 * - 已经 closed：返回 false，不调用 resume；
 * - resume 缺失、同步抛错或返回 rejected promise：返回 false；
 * - resume 成功后只要没有变成 closed 就返回 true（兼容不更新 state 的假实现）。
 */
export async function safeResume(context: AudioContext): Promise<boolean> {
  if (context.state === 'running') {
    return true;
  }
  if (context.state === 'closed') {
    return false;
  }
  if (typeof context.resume !== 'function') {
    return (context.state as string) === 'running';
  }
  try {
    await context.resume();
  } catch {
    return false;
  }
  return (context.state as string) !== 'closed';
}

/** 尝试挂起处于 running 的 AudioContext；非 running、缺失 suspend 或失败时静默完成，绝不 reject。 */
export async function safeSuspend(context: AudioContext): Promise<void> {
  if (context.state !== 'running' || typeof context.suspend !== 'function') {
    return;
  }
  try {
    await context.suspend();
  } catch {
    // 忽略挂起失败
  }
}

/** 关闭 AudioContext：同步异常与返回的 rejected promise 都被吞掉，不要求等待。 */
export function safeClose(context: AudioContext): void {
  try {
    const promise = context.close();
    swallow(promise);
  } catch {
    // 忽略关闭失败
  }
}

/** 断开音频节点；节点为空、没有 disconnect 或断开抛错时都静默忽略。 */
export function disconnectQuietly(node: { disconnect?: () => void } | null | undefined): void {
  try {
    node?.disconnect?.();
  } catch {
    // 忽略断开失败
  }
}
