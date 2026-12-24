export interface ResettableResource {
  dispose(): Promise<void>;
}

export interface NamedResettableResource {
  name: string;
  resource: ResettableResource | null | undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 按给定顺序逐个关闭后端资源：单项失败不提前中断，全部尝试后汇总抛错，
 * 不静默吞掉 dispose 失败（由调用方决定中止或进入恢复流程）。
 */
export async function disposeBackendResources(
  resources: readonly NamedResettableResource[]
): Promise<void> {
  const failures: string[] = [];
  for (const { name, resource } of resources) {
    if (!resource) continue;
    try {
      await resource.dispose();
    } catch (error) {
      failures.push(`${name}: ${errorMessage(error)}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`关闭后端资源失败：${failures.join('；')}`);
  }
}

export interface DataResetLifecycleHooks {
  /** 立即进入隔离门控：此后运行期 IPC 调用一律拒绝。 */
  beginIsolation(): void;
  /** 退出隔离门控（成功、恢复或彻底失败后都必须调用）。 */
  endIsolation(): void;
  /** 摘除所有运行期 IPC handler（幂等）；数据管理与启动主题通道不在此列。 */
  removeRuntimeIpc(): void;
  /** 关闭/排空全部后端资源并清空引用；任一失败需抛错（不吞错）。 */
  closeBackend(): Promise<void>;
  /** 清空数据根内容；允许部分删除后抛错。 */
  resetData(): Promise<void>;
  /** 按当前磁盘重新打开全部后端资源；失败需抛错，允许留下部分已打开资源供再次 closeBackend 清理。 */
  openBackend(): Promise<void>;
  /** 为当前已打开的后端重新注册全部运行期 IPC。 */
  registerRuntimeIpc(): void;
  /** 恢复过程中出现的次级异常（不影响主错误上报）。 */
  onRecoveryWarning?(message: string, error: unknown): void;
}

export interface DataResetLifecycleResult {
  /** 清盘后首次重开失败、经自动关闭清理后第二次重开成功。 */
  recoveredFromOpenFailure: boolean;
}

/**
 * 数据重置生命周期编排：
 * 1. 先隔离运行期 IPC；
 * 2. 关闭/排空后端（含 in-flight 写入）；失败则中止清盘并恢复到当前磁盘后端；
 * 3. 摘除旧运行期 handler 后清空数据根；
 * 4. 重开全部后端并重新注册运行期 IPC；首次重开失败自动清理后重试一次；
 * 5. 任何失败路径都保证旧 handler 不再服务，并尽量重新打开当前磁盘状态的后端（或保持无 handler 以便重试）。
 */
export async function performDataReset(
  hooks: DataResetLifecycleHooks
): Promise<DataResetLifecycleResult> {
  let isolationEnded = false;
  const endIsolationOnce = (): void => {
    if (isolationEnded) return;
    isolationEnded = true;
    hooks.endIsolation();
  };
  hooks.beginIsolation();

  const recoverAfterAbort = async (originalError: unknown): Promise<never> => {
    hooks.removeRuntimeIpc();
    const secondaryErrors: string[] = [];
    try {
      await hooks.closeBackend();
    } catch (error) {
      secondaryErrors.push(`清理残留资源失败：${errorMessage(error)}`);
      hooks.onRecoveryWarning?.('清理残留资源失败', error);
    }
    let recoveryFailed = false;
    try {
      await hooks.openBackend();
      hooks.registerRuntimeIpc();
      endIsolationOnce();
    } catch (error) {
      recoveryFailed = true;
      secondaryErrors.push(`恢复后端失败：${errorMessage(error)}`);
      hooks.onRecoveryWarning?.('恢复后端失败', error);
      hooks.removeRuntimeIpc();
      try {
        await hooks.closeBackend();
      } catch (closeError) {
        secondaryErrors.push(`恢复失败后清理资源失败：${errorMessage(closeError)}`);
        hooks.onRecoveryWarning?.('恢复失败后清理资源失败', closeError);
      }
      endIsolationOnce();
    }
    const details =
      secondaryErrors.length > 0
        ? `（${secondaryErrors.join('；')}${recoveryFailed ? '；当前后端未恢复，可稍后重试重置' : ''}）`
        : '';
    throw new Error(`重置数据失败：${errorMessage(originalError)}${details}`);
  };

  try {
    try {
      await hooks.closeBackend();
    } catch (error) {
      return await recoverAfterAbort(error);
    }

    hooks.removeRuntimeIpc();
    try {
      await hooks.resetData();
    } catch (error) {
      return await recoverAfterAbort(error);
    }

    // 数据根已清空：重开失败先清理残留并自动重试一次；仍失败则保持无运行期 handler 并允许再次调用重置。
    try {
      await hooks.openBackend();
    } catch (firstError) {
      hooks.onRecoveryWarning?.('重置后首次重开后端失败，将重试', firstError);
      try {
        await hooks.closeBackend();
      } catch (closeError) {
        hooks.onRecoveryWarning?.('重试前清理残留资源失败', closeError);
      }
      try {
        await hooks.openBackend();
      } catch (secondError) {
        hooks.removeRuntimeIpc();
        try {
          await hooks.closeBackend();
        } catch (closeError) {
          hooks.onRecoveryWarning?.('重开失败后清理资源失败', closeError);
        }
        throw new Error(
          `重置后重新打开后端失败：${errorMessage(firstError)}；重试仍失败：${errorMessage(secondError)}`
        );
      }
      hooks.registerRuntimeIpc();
      endIsolationOnce();
      return { recoveredFromOpenFailure: true };
    }

    hooks.registerRuntimeIpc();
    endIsolationOnce();
    return { recoveredFromOpenFailure: false };
  } catch (error) {
    // 未被上面分支消费的异常（含重开持续失败）也必须摘除 handler 并结束隔离，避免应用永久卡在隔离态。
    if (!isolationEnded) {
      hooks.removeRuntimeIpc();
      endIsolationOnce();
    }
    throw error;
  }
}
