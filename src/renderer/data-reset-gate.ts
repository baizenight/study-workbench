/**
 * 渲染层数据重置门控：发起重置前同步挂起自动写盘型 Provider（计时心跳/阶段推进等）。
 * 成功路径下旧 Provider 持有的旧 gate 永久保持挂起直至整树重挂载，避免主进程重开并重新注册 IPC 后、
 * React 卸载旧树前的短暂窗口把旧状态写入新 store；失败路径由 App 恢复同一 gate 让旧树继续工作。
 */
export interface DataResetGate {
  isSuspended(): boolean;
  suspend(): void;
  resume(): void;
}

export function createDataResetGate(): DataResetGate {
  let suspended = false;
  return {
    isSuspended: () => suspended,
    suspend: () => {
      suspended = true;
    },
    resume: () => {
      suspended = false;
    }
  };
}
