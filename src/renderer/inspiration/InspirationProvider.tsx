import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import type {
  InspirationResponse,
  InspirationSnapshot
} from '../../shared/inspiration';
import { toLocalDateKey } from '../../shared/timer';
import { getUserFacingErrorMessage } from '../error-message';

export type InspirationPhase = 'idle' | 'loading' | 'ready' | 'needs-model' | 'error';

export interface InspirationContextValue {
  snapshot: InspirationSnapshot | null;
  phase: InspirationPhase;
  /** 配置引导或错误原因；ready/loading 时为 null。 */
  message: string | null;
  busy: boolean;
  /** 仅在页面/卡片挂载时显式调用；不挂后台定时器或轮询。 */
  ensureLoaded: () => void;
  /** 手动「换一批」重新生成。 */
  refresh: () => Promise<void>;
  /** 失败重试或重新检查模型配置。 */
  retry: () => Promise<void>;
  /** 取消进行中的生成。 */
  cancel: () => Promise<void>;
}

const InspirationContext = createContext<InspirationContextValue | null>(null);

export function InspirationProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<InspirationSnapshot | null>(null);
  const [phase, setPhase] = useState<InspirationPhase>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const loadedDateKeyRef = useRef<string | null>(null);
  const snapshotRef = useRef<InspirationSnapshot | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyResponse = useCallback((response: InspirationResponse): void => {
    snapshotRef.current = response.snapshot;
    setSnapshot(response.snapshot);
    if (response.status === 'ready') {
      loadedDateKeyRef.current = response.snapshot.dateKey;
      setPhase('ready');
      setMessage(null);
    } else if (response.status === 'needs-model') {
      loadedDateKeyRef.current = null;
      setPhase('needs-model');
      setMessage(response.message);
    } else {
      loadedDateKeyRef.current = null;
      setPhase('error');
      setMessage(response.message);
    }
  }, []);

  const run = useCallback(
    async (operation: () => Promise<InspirationResponse>): Promise<void> => {
      if (busyRef.current) return;
      busyRef.current = true;
      if (mountedRef.current) {
        setBusy(true);
        setPhase('loading');
        setMessage(null);
      }
      try {
        const response = await operation();
        if (!mountedRef.current) return;
        applyResponse(response);
      } catch (error) {
        if (!mountedRef.current) return;
        loadedDateKeyRef.current = null;
        setPhase('error');
        setMessage(getUserFacingErrorMessage(error, '生成每日灵感失败，请重试'));
      } finally {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    },
    [applyResponse]
  );

  const ensureLoaded = useCallback((): void => {
    if (busyRef.current) return;
    const today = toLocalDateKey(new Date());
    if (loadedDateKeyRef.current === today) return;
    void run(() => window.workbench.getDailyInspiration());
  }, [run]);

  const refresh = useCallback((): Promise<void> => {
    return run(() => window.workbench.refreshDailyInspiration());
  }, [run]);

  const retry = refresh;

  const cancel = useCallback(async (): Promise<void> => {
    try {
      await window.workbench.cancelInspirationGeneration();
    } catch {
      // 取消失败时保留进行中的请求，等待其自然返回结果。
    }
  }, []);

  const value = useMemo<InspirationContextValue>(
    () => ({ snapshot, phase, message, busy, ensureLoaded, refresh, retry, cancel }),
    [snapshot, phase, message, busy, ensureLoaded, refresh, retry, cancel]
  );

  return <InspirationContext.Provider value={value}>{children}</InspirationContext.Provider>;
}

export function useInspiration(): InspirationContextValue {
  const context = useContext(InspirationContext);
  if (!context) {
    throw new Error('useInspiration 必须在 InspirationProvider 内使用');
  }
  return context;
}
