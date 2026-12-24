// Ticket 11 真机验收隔离资源清理：关闭 Electron 进程，真实删除隔离临时目录并用文件系统断言确认结果。
// 成功路径（收尾阶段）与失败兜底路径共用同一实现，禁止硬编码 tempRemoved。
import { access, stat } from 'node:fs/promises';
import { errorMessage } from '../electron-harness.mjs';
import { cleanupRuntime } from '../digest-verify/runtime.mjs';

function isMissingPathError(error) {
  return Boolean(error && typeof error === 'object' && error.code === 'ENOENT');
}

async function directoryExists(target) {
  try {
    const info = await stat(target);
    return info.isDirectory();
  } catch (error) {
    if (isMissingPathError(error)) return false;
    throw error;
  }
}

async function pathAbsent(target) {
  try {
    await access(target);
    return false;
  } catch (error) {
    if (isMissingPathError(error)) return true;
    throw error;
  }
}

async function runCleanupRuntime(state, options = {}) {
  try {
    return await cleanupRuntime(state, options);
  } catch (error) {
    return [{ stage: 'shutdown', message: errorMessage(error) }];
  }
}

/**
 * 清理隔离 Electron 进程与临时目录。
 * - 删除前用 stat 断言隔离目录真实存在且为目录；
 * - 把 tempRoot 交给 cleanupRuntime 真实递归删除（keepData 时保留）；
 * - 删除后用 access 断言 ENOENT/不存在，才允许 tempRemoved 为 true；
 * - 任何清理或校验失败都进入 errors，由收尾检查失败并写入 evidence.cleanup/diagnostics。
 */
export async function cleanupIsolatedTemp(
  ctx,
  { cleanupRuntimeFn = runCleanupRuntime } = {}
) {
  const errors = [];
  const keepData = Boolean(ctx.options?.keepData);
  const tempRoot = ctx.tempRoot;
  const record = (stage, message) => {
    errors.push({ stage, message });
  };

  if (typeof tempRoot !== 'string' || tempRoot.trim().length === 0) {
    record('temp-root-missing', '未创建隔离临时目录，无法执行清理校验');
    return { keptData: keepData, tempRemoved: false, errors };
  }

  let existedBefore = false;
  try {
    existedBefore = await directoryExists(tempRoot);
  } catch (error) {
    record('check-temp-root', `检查隔离临时目录失败（${tempRoot}）：${errorMessage(error)}`);
  }
  if (!existedBefore && errors.length === 0) {
    record('temp-root-not-found', `删除前隔离临时目录不存在或不是目录：${tempRoot}`);
  }

  // 把临时目录显式交给 cleanupRuntime 清理；startSession 也会完成交接，这里再兜底避免遗漏。
  ctx.state.tempRoot = tempRoot;
  ctx.state.keepData = keepData;
  const cleanupErrors = await cleanupRuntimeFn(ctx.state, { log: ctx.log });
  for (const item of cleanupErrors) {
    errors.push({
      stage: item?.stage ?? 'cleanup',
      message: item?.message ?? '未知清理错误'
    });
  }

  let absentAfter = false;
  let existsAfter = false;
  try {
    absentAfter = await pathAbsent(tempRoot);
    existsAfter = !absentAfter;
  } catch (error) {
    existsAfter = true;
    record('verify-temp-removed', `校验隔离临时目录删除结果失败（${tempRoot}）：${errorMessage(error)}`);
  }

  if (keepData) {
    if (existedBefore && !existsAfter) {
      record('keep-temp', `--keep-data 要求保留隔离临时目录，但目录已不存在：${tempRoot}`);
    }
    return { keptData: true, tempRemoved: false, errors };
  }

  if (existsAfter) {
    record('remove-temp', `隔离临时目录清理后仍然存在：${tempRoot}`);
  }
  const tempRemoved =
    existedBefore &&
    absentAfter &&
    cleanupErrors.length === 0 &&
    errors.length === 0;
  return { keptData: false, tempRemoved, errors };
}
