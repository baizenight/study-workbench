import path from 'node:path';
import {
  DAILY_INSPIRATION_EXPLANATION_MAX_LENGTH,
  DAILY_INSPIRATION_MAX_ITEMS,
  DAILY_INSPIRATION_MIN_ITEMS,
  DAILY_INSPIRATION_SOURCE_KINDS,
  DAILY_INSPIRATION_TERM_MAX_LENGTH,
  createEmptyInspirationSnapshot,
  type InspirationErrorCode,
  type InspirationItem,
  type InspirationResponse,
  type InspirationSnapshot,
  type InspirationSource
} from '../../shared/inspiration';
import { toLocalDateKey } from '../../shared/timer';
import { readJsonFile, writeJsonAtomic, type AtomicWriteHooks } from './fs-store';
import { InspirationError } from './inspiration-errors';
import { buildInspirationPrompt } from './inspiration-prompt';
import { parseInspirationItems } from './inspiration-parser';
import type {
  InspirationModelClient,
  InspirationModelConfig
} from './inspiration-model-client';

export type InspirationModelResolution =
  | { status: 'model'; model: InspirationModelConfig }
  | { status: 'unavailable'; message: string };

export interface InspirationServiceHooks {
  beforeWrite?: AtomicWriteHooks['beforeWrite'];
}

export interface InspirationServiceOptions {
  dataRoot: string;
  now?: () => Date;
  resolveModel: () => Promise<InspirationModelResolution>;
  resolveSource: () => Promise<InspirationSource>;
  modelClient: InspirationModelClient;
  onWarning?: (warning: string) => void;
  hooks?: InspirationServiceHooks;
}

export interface InspirationService {
  getDailyInspiration(): Promise<InspirationResponse>;
  refreshDailyInspiration(): Promise<InspirationResponse>;
  cancelGeneration(): Promise<void>;
  dispose(): Promise<void>;
}

const CACHE_VERSION = 1;
const CACHE_FILE_NAME = 'inspiration.json';
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidDateKey(value: string): boolean {
  if (!DATE_KEY_PATTERN.test(value)) return false;
  const [yearText, monthText, dayText] = value.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  const date = new Date(year, month - 1, day, 12);
  return (
    date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
  );
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function parseSource(value: unknown): InspirationSource | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.kind !== 'string' ||
    !(DAILY_INSPIRATION_SOURCE_KINDS as readonly string[]).includes(value.kind)
  ) {
    return null;
  }
  if (!Array.isArray(value.labels) || value.labels.length === 0) return null;
  const labels: string[] = [];
  for (const label of value.labels) {
    if (typeof label !== 'string') return null;
    const trimmed = label.trim();
    if (!trimmed || codePointLength(trimmed) > 200) return null;
    labels.push(trimmed);
  }
  if (value.detail !== undefined && typeof value.detail !== 'string') return null;
  const source: InspirationSource = {
    kind: value.kind as InspirationSource['kind'],
    labels
  };
  if (typeof value.detail === 'string') {
    const detail = value.detail.trim();
    if (detail) {
      if (codePointLength(detail) > 500) return null;
      source.detail = detail;
    }
  }
  return source;
}

function parseCachedSnapshot(value: unknown): InspirationSnapshot | null {
  if (!isRecord(value) || value.version !== CACHE_VERSION) return null;
  if (typeof value.dateKey !== 'string' || !isValidDateKey(value.dateKey)) return null;
  if (
    typeof value.generatedAt !== 'string' ||
    !value.generatedAt.trim() ||
    !Number.isFinite(Date.parse(value.generatedAt))
  ) {
    return null;
  }
  if (
    typeof value.modelName !== 'string' ||
    !value.modelName.trim() ||
    codePointLength(value.modelName.trim()) > 200
  ) {
    return null;
  }
  if (!Array.isArray(value.items)) return null;
  if (
    value.items.length < DAILY_INSPIRATION_MIN_ITEMS ||
    value.items.length > DAILY_INSPIRATION_MAX_ITEMS
  ) {
    return null;
  }
  const seenTerms = new Set<string>();
  const items: InspirationItem[] = [];
  for (const item of value.items) {
    if (!isRecord(item)) return null;
    if (typeof item.term !== 'string' || typeof item.explanation !== 'string') return null;
    const term = item.term.trim();
    const explanation = item.explanation.trim();
    if (!term || !explanation) return null;
    if (codePointLength(term) > DAILY_INSPIRATION_TERM_MAX_LENGTH) return null;
    if (codePointLength(explanation) > DAILY_INSPIRATION_EXPLANATION_MAX_LENGTH) return null;
    const termKey = term.toLocaleLowerCase();
    if (seenTerms.has(termKey)) return null;
    seenTerms.add(termKey);
    items.push({ term, explanation });
  }
  const source = parseSource(value.source);
  if (!source) return null;
  return {
    dateKey: value.dateKey,
    items,
    source,
    generatedAt: value.generatedAt,
    modelName: value.modelName.trim()
  };
}

function cloneSnapshot(snapshot: InspirationSnapshot): InspirationSnapshot {
  const source = snapshot.source
    ? {
        kind: snapshot.source.kind,
        labels: [...snapshot.source.labels],
        ...(snapshot.source.detail !== undefined ? { detail: snapshot.source.detail } : {})
      }
    : null;
  return {
    dateKey: snapshot.dateKey,
    items: snapshot.items.map((item) => ({ ...item })),
    source,
    generatedAt: snapshot.generatedAt,
    modelName: snapshot.modelName
  };
}

function raceWithCancellation<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new InspirationError('cancelled', '生成已取消，请重试'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new InspirationError('cancelled', '生成已取消，请重试'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

function errorResponse(
  snapshot: InspirationSnapshot | null,
  code: InspirationErrorCode,
  message: string
): InspirationResponse {
  return { status: 'error', snapshot: snapshot ? cloneSnapshot(snapshot) : null, code, message };
}

/**
 * 每日灵感服务：按本地日历日期缓存生成结果；只有显式调用 get/refresh 才触发模型请求，
 * 没有后台定时任务或通知。并发调用共享同一次进行中的生成，取消只中止当前生成且不污染缓存。
 */
export async function openInspirationService(
  options: InspirationServiceOptions
): Promise<InspirationService> {
  const now = options.now ?? (() => new Date());
  const cachePath = path.join(options.dataRoot, CACHE_FILE_NAME);
  let cache: InspirationSnapshot | null = null;
  let disposed = false;
  let inFlight: {
    controller: AbortController;
    promise: Promise<InspirationResponse>;
    dateKey: string;
  } | null = null;

  try {
    const loaded = await readJsonFile(cachePath);
    if (loaded.status === 'ok') {
      const parsed = parseCachedSnapshot(loaded.value);
      if (parsed) {
        cache = parsed;
      } else {
        options.onWarning?.('每日灵感缓存格式无效，已忽略并将在下次打开时重新生成');
      }
    } else if (loaded.status === 'invalid') {
      options.onWarning?.('每日灵感缓存文件损坏，已忽略并将在下次打开时重新生成');
    }
  } catch (error) {
    options.onWarning?.(
      `读取每日灵感缓存失败：${error instanceof Error ? error.message : String(error)}`
    );
  }

  const todaySnapshot = (dateKey: string): InspirationSnapshot | null =>
    cache && cache.dateKey === dateKey ? cache : null;

  const generateItems = async (
    dateKey: string,
    existingToday: InspirationSnapshot | null,
    controller: AbortController
  ): Promise<InspirationResponse> => {
    try {
      const modelResolution = await options.resolveModel();
      if (controller.signal.aborted) {
        return errorResponse(existingToday, 'cancelled', '生成已取消，请重试');
      }
      if (modelResolution.status === 'unavailable') {
        return {
          status: 'needs-model',
          snapshot: cloneSnapshot(existingToday ?? createEmptyInspirationSnapshot(dateKey)),
          message: modelResolution.message
        };
      }
      const source = await options.resolveSource();
      if (controller.signal.aborted) {
        return errorResponse(existingToday, 'cancelled', '生成已取消，请重试');
      }
      const prompt = buildInspirationPrompt(source);
      const rawText = await raceWithCancellation(
        options.modelClient.generate({
          config: modelResolution.model,
          systemPrompt: prompt.system,
          userPrompt: prompt.user,
          signal: controller.signal
        }),
        controller.signal
      );
      if (controller.signal.aborted) {
        return errorResponse(existingToday, 'cancelled', '生成已取消，请重试');
      }
      const items = parseInspirationItems(rawText);
      const snapshot: InspirationSnapshot = {
        dateKey,
        items,
        source,
        generatedAt: now().toISOString(),
        modelName: modelResolution.model.name
      };
      try {
        await writeJsonAtomic(
          cachePath,
          { version: CACHE_VERSION, ...snapshot },
          options.hooks?.beforeWrite ? { beforeWrite: options.hooks.beforeWrite } : {}
        );
      } catch (error) {
        options.onWarning?.(
          `写入每日灵感缓存失败：${error instanceof Error ? error.message : String(error)}`
        );
        return errorResponse(
          existingToday,
          'write-failed',
          '每日灵感已生成，但写入本地缓存失败，请检查磁盘权限后重试'
        );
      }
      // 写盘期间即使收到取消也不回滚已提交的缓存，避免返回「已取消」但文件已更新。
      cache = snapshot;
      return { status: 'ready', snapshot: cloneSnapshot(snapshot) };
    } catch (error) {
      if (controller.signal.aborted) {
        return errorResponse(existingToday, 'cancelled', '生成已取消，请重试');
      }
      if (error instanceof InspirationError) {
        return errorResponse(existingToday, error.code, error.message);
      }
      return errorResponse(existingToday, 'unknown', '生成每日灵感失败，请重试');
    }
  };

  const startGeneration = (dateKey: string): Promise<InspirationResponse> => {
    const existingToday = todaySnapshot(dateKey);
    const controller = new AbortController();
    let resolveEntry: ((response: InspirationResponse) => void) | null = null;
    const promise = new Promise<InspirationResponse>((resolve) => {
      resolveEntry = resolve;
    });
    const entry = { controller, promise, dateKey };
    // 先登记 inFlight 再启动异步任务，避免解析器同步抛出时残留失败的 inFlight。
    inFlight = entry;
    const finish = (response: InspirationResponse): void => {
      if (inFlight === entry) inFlight = null;
      resolveEntry?.(response);
    };
    void generateItems(dateKey, existingToday, controller).then(finish, (error: unknown) => {
      options.onWarning?.(
        `生成每日灵感时出现未预期错误：${error instanceof Error ? error.message : String(error)}`
      );
      finish(errorResponse(existingToday, 'unknown', '生成每日灵感失败，请重试'));
    });
    return promise;
  };

  const ensureActive = (dateKey: string): InspirationResponse | null =>
    disposed
      ? errorResponse(todaySnapshot(dateKey), 'unknown', '应用正在退出，无法生成每日灵感')
      : null;

  /** 跨午夜时中止并等待上一个日期的在途生成，避免旧日期结果阻塞当天内容。 */
  const waitForStaleFlight = async (dateKey: string): Promise<void> => {
    while (inFlight && inFlight.dateKey !== dateKey) {
      const stale = inFlight;
      stale.controller.abort();
      await stale.promise.catch(() => undefined);
    }
  };

  return {
    async getDailyInspiration() {
      const dateKey = toLocalDateKey(now());
      const inactiveBefore = ensureActive(dateKey);
      if (inactiveBefore) return inactiveBefore;
      await waitForStaleFlight(dateKey);
      const inactiveAfter = ensureActive(dateKey);
      if (inactiveAfter) return inactiveAfter;
      const cached = todaySnapshot(dateKey);
      if (cached) return { status: 'ready', snapshot: cloneSnapshot(cached) };
      if (inFlight) return inFlight.promise;
      return startGeneration(dateKey);
    },

    async refreshDailyInspiration() {
      const dateKey = toLocalDateKey(now());
      const inactiveBefore = ensureActive(dateKey);
      if (inactiveBefore) return inactiveBefore;
      await waitForStaleFlight(dateKey);
      const inactiveAfter = ensureActive(dateKey);
      if (inactiveAfter) return inactiveAfter;
      if (inFlight) return inFlight.promise;
      return startGeneration(dateKey);
    },

    async cancelGeneration() {
      const current = inFlight;
      if (!current) return;
      current.controller.abort();
      await current.promise.catch(() => undefined);
    },

    async dispose() {
      disposed = true;
      const current = inFlight;
      if (current) {
        current.controller.abort();
        await current.promise.catch(() => undefined);
      }
      cache = null;
    }
  };
}
