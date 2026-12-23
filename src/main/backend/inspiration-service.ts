import path from 'node:path';
import {
  DAILY_INSPIRATION_MAX_ITEMS,
  DAILY_INSPIRATION_MIN_ITEMS,
  DAILY_INSPIRATION_SOURCE_KINDS,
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
    if (typeof label !== 'string' || !label.trim()) return null;
    labels.push(label.trim());
  }
  if (value.detail !== undefined && typeof value.detail !== 'string') return null;
  const source: InspirationSource = {
    kind: value.kind as InspirationSource['kind'],
    labels
  };
  if (typeof value.detail === 'string' && value.detail.trim()) {
    source.detail = value.detail.trim();
  }
  return source;
}

function parseCachedSnapshot(value: unknown): InspirationSnapshot | null {
  if (!isRecord(value) || value.version !== CACHE_VERSION) return null;
  if (typeof value.dateKey !== 'string' || !DATE_KEY_PATTERN.test(value.dateKey)) return null;
  if (typeof value.generatedAt !== 'string' || !value.generatedAt.trim()) return null;
  if (typeof value.modelName !== 'string' || !value.modelName.trim()) return null;
  if (!Array.isArray(value.items)) return null;
  if (
    value.items.length < DAILY_INSPIRATION_MIN_ITEMS ||
    value.items.length > DAILY_INSPIRATION_MAX_ITEMS
  ) {
    return null;
  }
  const items: InspirationItem[] = [];
  for (const item of value.items) {
    if (!isRecord(item)) return null;
    if (typeof item.term !== 'string' || !item.term.trim()) return null;
    if (typeof item.explanation !== 'string' || !item.explanation.trim()) return null;
    items.push({ term: item.term.trim(), explanation: item.explanation.trim() });
  }
  const source = parseSource(value.source);
  if (!source) return null;
  return {
    dateKey: value.dateKey,
    items,
    source,
    generatedAt: value.generatedAt,
    modelName: value.modelName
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
  let inFlight: { controller: AbortController; promise: Promise<InspirationResponse> } | null =
    null;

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

  const startGeneration = (dateKey: string): Promise<InspirationResponse> => {
    const existingToday = todaySnapshot(dateKey);
    const controller = new AbortController();
    const promise = (async (): Promise<InspirationResponse> => {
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
      } finally {
        if (inFlight?.controller === controller) inFlight = null;
      }
    })();
    inFlight = { controller, promise };
    return promise;
  };

  const ensureActive = (dateKey: string): InspirationResponse | null =>
    disposed
      ? errorResponse(todaySnapshot(dateKey), 'unknown', '应用正在退出，无法生成每日灵感')
      : null;

  return {
    async getDailyInspiration() {
      const dateKey = toLocalDateKey(now());
      const inactive = ensureActive(dateKey);
      if (inactive) return inactive;
      const cached = todaySnapshot(dateKey);
      if (cached) return { status: 'ready', snapshot: cloneSnapshot(cached) };
      if (inFlight) return inFlight.promise;
      return startGeneration(dateKey);
    },

    async refreshDailyInspiration() {
      const dateKey = toLocalDateKey(now());
      const inactive = ensureActive(dateKey);
      if (inactive) return inactive;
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
