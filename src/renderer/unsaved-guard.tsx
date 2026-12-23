import { createContext, useContext, type ReactNode } from 'react';

export type UnsavedLeaveReason = 'leave' | 'close-app';

/**
 * 关窗/切换保护接口：主进程关窗握手（TimerProvider）与侧边栏切换入口通过
 * 同一注册表询问未保存修改的编辑器，避免绕过提示直接丢失内容。
 */
export interface UnsavedCloseGuard {
  isActive(): boolean;
  /** 依次调用已注册处理器；任一处理器返回 false 或抛错即阻止离开。 */
  confirmLeave(reason?: UnsavedLeaveReason): Promise<boolean>;
}

export interface UnsavedGuardRegistry extends UnsavedCloseGuard {
  register(handler: (reason?: UnsavedLeaveReason) => Promise<boolean>): () => void;
}

export function createUnsavedGuardRegistry(): UnsavedGuardRegistry {
  const handlers = new Set<(reason?: UnsavedLeaveReason) => Promise<boolean>>();
  return {
    register(handler) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    isActive() {
      return handlers.size > 0;
    },
    async confirmLeave(reason = 'leave') {
      for (const handler of [...handlers]) {
        try {
          const allowed = await handler(reason);
          if (!allowed) return false;
        } catch {
          return false;
        }
      }
      return true;
    }
  };
}

const UnsavedGuardContext = createContext<UnsavedGuardRegistry | null>(null);

export function UnsavedGuardProvider({
  registry,
  children
}: {
  registry: UnsavedGuardRegistry;
  children: ReactNode;
}): React.JSX.Element {
  return <UnsavedGuardContext.Provider value={registry}>{children}</UnsavedGuardContext.Provider>;
}

/** 没有 Provider（如组件单测直接渲染）时返回 null，调用方应跳过全局拦截。 */
export function useUnsavedGuard(): UnsavedGuardRegistry | null {
  return useContext(UnsavedGuardContext);
}
