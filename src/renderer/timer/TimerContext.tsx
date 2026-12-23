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
import type { WorkbenchApi } from '../../shared/contract';
import {
  createDefaultTimerSettings,
  findSubject,
  formatClockFromSeconds,
  isTimerMode,
  recoverInterruptedSession,
  validateMinuteSetting,
  type ActiveTimerSession,
  type PomodoroPhase,
  type Subject,
  type TimerMode,
  type TimerRecord,
  type TimerSettings,
  type TimerSnapshot,
  type TimerStatus
} from '../../shared/timer';
import {
  advanceTimerSession,
  createTimerSession,
  currentPhaseElapsedMs,
  endTimerSession,
  pauseTimerSession,
  phaseDurationMs,
  resumeTimerSession,
  type TimerAlert
} from '../../shared/timer-engine';
import { getUserFacingErrorMessage } from '../error-message';
import type { UnsavedCloseGuard } from '../unsaved-guard';
import { playChime } from './chime';
import type { TimerControllerValue, TimerNotice, TimerNoticeKind } from './types';

export interface TimerProviderProps {
  api: WorkbenchApi;
  children: ReactNode;
  /** 可注入时钟（毫秒），默认 `Date.now`，测试里用于加速时间。 */
  now?: () => number;
  createRecordId?: () => string;
  createNoticeId?: () => string;
  /** 阶段结束/倒计时结束的响铃；默认使用 Web Audio 合成提示音。 */
  chime?: () => void;
  /** 运行中表盘刷新与推进会话的间隔（毫秒），默认 250。 */
  tickMs?: number;
  /** 关窗前询问未保存修改保护（编辑器注册）；未提供或未激活时按原流程直接暂停确认。 */
  closeGuard?: UnsavedCloseGuard;
}

const DEFAULT_TICK_MS = 250;

/**
 * 运行中心跳保存“最后活跃时间”的间隔（毫秒）。
 * 异常退出（崩溃/强杀）后，最多保留到最近一次心跳时刻的有效时长，关闭期间不计入。
 */
export const TIMER_HEARTBEAT_INTERVAL_MS = 15_000;

const FALLBACK_SETTINGS: TimerSettings = createDefaultTimerSettings();
const EMPTY_SUBJECTS: Subject[] = [];
const EMPTY_RECORDS: TimerRecord[] = [];

let fallbackIdSequence = 0;

function createPrefixedId(prefix: string): string {
  const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return `${prefix}${cryptoApi.randomUUID()}`;
  }
  fallbackIdSequence += 1;
  return `${prefix}${Date.now().toString(36)}_${fallbackIdSequence.toString(36)}`;
}

function defaultCreateRecordId(): string {
  return createPrefixedId('rec_');
}

function defaultCreateNoticeId(): string {
  return createPrefixedId('notice_');
}

function defaultNow(): number {
  return Date.now();
}

function mapAlertToNotice(alert: TimerAlert, id: string): TimerNotice {
  const kind: TimerNoticeKind = alert.kind;
  if (alert.kind === 'countdown-finished') {
    return {
      id,
      kind,
      title: '倒计时结束',
      message: '本次倒计时结束，已记录学习时长。'
    };
  }
  if (alert.kind === 'pomodoro-focus-finished') {
    return {
      id,
      kind,
      title: '专注结束',
      message: `专注完成，休息 ${alert.restMinutes} 分钟。`
    };
  }
  return {
    id,
    kind,
    title: '休息结束',
    message: `休息结束，开始第 ${alert.nextRound} 轮专注。`
  };
}

const TimerContext = createContext<TimerControllerValue | null>(null);

/**
 * 应用级计时控制器：所有计时操作与后端写入都经过同一串行队列，
 * 以主进程返回的快照为唯一事实来源；运行中的表盘由定时器驱动重绘并推进会话。
 */
export function TimerProvider({
  api,
  children,
  now = defaultNow,
  createRecordId = defaultCreateRecordId,
  createNoticeId = defaultCreateNoticeId,
  chime = playChime,
  tickMs = DEFAULT_TICK_MS,
  closeGuard
}: TimerProviderProps): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<TimerSnapshot | null>(null);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<TimerNotice | null>(null);
  const [, setClockTick] = useState(0);

  const snapshotRef = useRef<TimerSnapshot | null>(null);
  const mountedRef = useRef(true);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const loadRequestIdRef = useRef(0);
  /** 已收到主进程关窗请求：停止运行中的周期 tick/心跳，只允许关窗收尾落盘。 */
  const closingRef = useRef(false);

  // 通过 ref 读取最新的注入函数，避免包装组件每次渲染传入新函数导致副作用重跑。
  const nowRef = useRef(now);
  nowRef.current = now;
  const createRecordIdRef = useRef(createRecordId);
  createRecordIdRef.current = createRecordId;
  const createNoticeIdRef = useRef(createNoticeId);
  createNoticeIdRef.current = createNoticeId;
  const chimeRef = useRef(chime);
  chimeRef.current = chime;
  const closeGuardRef = useRef<UnsavedCloseGuard | undefined>(closeGuard);
  closeGuardRef.current = closeGuard;

  const applySnapshot = useCallback((next: TimerSnapshot): void => {
    snapshotRef.current = next;
    if (mountedRef.current) {
      setSnapshot(next);
    }
  }, []);

  /** 串行队列：所有后端写操作按调用顺序依次执行；单个任务失败不会毒化队列。 */
  const enqueue = useCallback(function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queueRef.current.then(() => task());
    queueRef.current = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }, []);

  const emitAlerts = useCallback((alerts: readonly TimerAlert[]): void => {
    if (!mountedRef.current || alerts.length === 0) {
      return;
    }
    // 大跳跃一次推进多个阶段时合并为一次应用内提示 + 一次响铃（记录仍由引擎按上限保留）。
    const latestAlert = alerts[alerts.length - 1]!;
    setNotice(mapAlertToNotice(latestAlert, createNoticeIdRef.current()));
    try {
      chimeRef.current();
    } catch {
      // 提示音失败不应影响计时与提示
    }
  }, []);

  const performLoad = useCallback(
    async (requestId: number): Promise<void> => {
      const isCurrent = (): boolean => mountedRef.current && loadRequestIdRef.current === requestId;
      if (!isCurrent()) {
        return;
      }

      let loaded: TimerSnapshot;
      try {
        loaded = await api.getTimerSnapshot();
      } catch (error) {
        if (isCurrent()) {
          setLoadError(getUserFacingErrorMessage(error, '计时数据加载失败'));
        }
        return;
      }
      if (!isCurrent()) {
        return;
      }

      const session = loaded.activeSession;
      if (!session || session.status !== 'running') {
        applySnapshot(loaded);
        setReady(true);
        return;
      }

      // 异常退出后残留的 running 会话：只按已持久化进度（lastActiveAtMs 兜底 runAnchorMs）
      // 折算为 paused，绝不按当前时间补齐关闭期间，也不补写记录/推进阶段/发出提示。
      const recoveredPaused = recoverInterruptedSession(session, nowRef.current());
      try {
        const saved = await api.saveTimerSession({ session: recoveredPaused });
        if (!isCurrent()) {
          return;
        }
        applySnapshot(saved);
        setReady(true);
      } catch (error) {
        if (!isCurrent()) {
          return;
        }
        // 落盘失败也先以恢复后的暂停态展示（避免界面显示仍在运行），并提示保存失败。
        applySnapshot({ ...loaded, activeSession: recoveredPaused });
        setReady(true);
        setActionError(getUserFacingErrorMessage(error, '保存计时状态失败'));
      }
    },
    [api, applySnapshot]
  );

  const reload = useCallback((): Promise<void> => {
    const requestId = ++loadRequestIdRef.current;
    if (mountedRef.current) {
      setLoadError(null);
    }
    return enqueue(() => performLoad(requestId));
  }, [enqueue, performLoad]);

  // 启动时加载计时快照；卸载/StrictMode 重跑时使进行中的加载失效。
  useEffect(() => {
    mountedRef.current = true;
    void reload().catch(() => undefined);
    return () => {
      mountedRef.current = false;
      loadRequestIdRef.current += 1;
    };
  }, [reload]);

  /** 计时操作包装：失败写入 actionError 并继续抛出；成功清空 actionError。 */
  const runTimerAction = useCallback(
    (task: () => Promise<void>): Promise<void> => {
      return enqueue(async () => {
        try {
          await task();
          if (mountedRef.current) {
            setActionError(null);
          }
        } catch (error) {
          if (mountedRef.current) {
            setActionError(getUserFacingErrorMessage(error, '操作失败'));
          }
          throw error;
        }
      });
    },
    [enqueue]
  );

  const requireSnapshot = useCallback((): TimerSnapshot => {
    const current = snapshotRef.current;
    if (!current) {
      throw new Error('计时数据尚未加载');
    }
    return current;
  }, []);

  // #region 计时操作内部实现（必须在队列任务内调用，不可再次 enqueue）

  const startInternal = useCallback(async (): Promise<void> => {
    const current = requireSnapshot();
    if (current.activeSession !== null) {
      throw new Error('已有进行中的计时，无法重复开始');
    }
    const subject = findSubject(current.subjects, current.settings.selectedSubjectId);
    if (!subject) {
      throw new Error('请先选择学习科目');
    }
    const session = createTimerSession({
      mode: current.settings.mode,
      subject,
      settings: current.settings,
      nowMs: nowRef.current()
    });
    const next = await api.saveTimerSession({ session });
    applySnapshot(next);
  }, [api, applySnapshot, requireSnapshot]);

  /**
   * 暂停当前运行中的会话（暂停按钮与关窗握手共用，必须在队列任务内调用）：
   * 先 `advanceTimerSession` 补齐到 `now`（消除到点与下一次 tick 之间的竞态）：
   * - 倒计时已自然完成（`advanced.session === null`）：按完成提交记录/清空会话并提示响铃；
   * - 番茄钟越过阶段边界：提交阶段记录与“推进后阶段的暂停会话”，并提示响铃；
   * - 未越过边界：仅保存暂停会话，不产生记录/提示。
   */
  const persistPausedSession = useCallback(
    async (session: ActiveTimerSession): Promise<void> => {
      const nowMs = nowRef.current();
      const advanced = advanceTimerSession(session, nowMs, createRecordIdRef.current);
      if (advanced.session === null) {
        const next = await api.commitTimerRecords({ records: advanced.records, session: null });
        applySnapshot(next);
        emitAlerts(advanced.alerts);
        return;
      }
      const paused = pauseTimerSession(advanced.session, nowMs);
      if (advanced.session !== session || advanced.records.length > 0) {
        const next = await api.commitTimerRecords({ records: advanced.records, session: paused });
        applySnapshot(next);
        emitAlerts(advanced.alerts);
      } else {
        const next = await api.saveTimerSession({ session: paused });
        applySnapshot(next);
      }
    },
    [api, applySnapshot, emitAlerts]
  );

  const pauseInternal = useCallback(async (): Promise<void> => {
    const current = requireSnapshot();
    const session = current.activeSession;
    if (!session) {
      throw new Error('当前没有正在进行的计时');
    }
    if (session.status === 'paused') {
      throw new Error('计时已暂停');
    }
    await persistPausedSession(session);
  }, [persistPausedSession, requireSnapshot]);

  const resumeInternal = useCallback(async (): Promise<void> => {
    const current = requireSnapshot();
    const session = current.activeSession;
    if (!session || session.status !== 'paused') {
      throw new Error('计时未暂停');
    }
    const resumed = resumeTimerSession(session, nowRef.current());
    const next = await api.saveTimerSession({ session: resumed });
    applySnapshot(next);
  }, [api, applySnapshot, requireSnapshot]);

  const endInternal = useCallback(async (): Promise<void> => {
    const current = requireSnapshot();
    const session = current.activeSession;
    if (!session) {
      throw new Error('当前没有进行中的计时');
    }
    const nowMs = nowRef.current();
    const advanced = advanceTimerSession(session, nowMs, createRecordIdRef.current);

    let records: TimerRecord[];
    if (advanced.session === null) {
      // 推进过程中已自然完成（倒计时到点）：直接提交推进产生的记录。
      records = advanced.records;
    } else {
      const ended = endTimerSession(advanced.session, nowMs, createRecordIdRef.current);
      records = [...advanced.records, ...ended.records];
    }

    const next = await api.commitTimerRecords({ records, session: null });
    applySnapshot(next);
    emitAlerts(advanced.alerts);
  }, [api, applySnapshot, emitAlerts, requireSnapshot]);

  // #endregion

  const runTick = useCallback(async (): Promise<void> => {
    if (closingRef.current) {
      return;
    }
    try {
      const current = snapshotRef.current;
      const session = current?.activeSession ?? null;
      if (!session || session.status !== 'running') {
        return;
      }
      const nowMs = nowRef.current();
      const advanced = advanceTimerSession(session, nowMs, createRecordIdRef.current);
      if (advanced.session !== session || advanced.records.length > 0) {
        const next = await api.commitTimerRecords({
          records: advanced.records,
          session: advanced.session
        });
        applySnapshot(next);
        emitAlerts(advanced.alerts);
        return;
      }
      if (closingRef.current) {
        return;
      }
      // 运行中心跳：定期持久化最后活跃时间，供异常退出后恢复时按最后保存时刻折算为暂停。
      const lastActiveAtMs = session.lastActiveAtMs ?? session.runAnchorMs ?? nowMs;
      if (nowMs - lastActiveAtMs >= TIMER_HEARTBEAT_INTERVAL_MS) {
        const heartbeat: ActiveTimerSession = { ...session, lastActiveAtMs: nowMs };
        const next = await api.saveTimerSession({ session: heartbeat });
        applySnapshot(next);
      }
    } catch (error) {
      if (mountedRef.current) {
        setActionError(getUserFacingErrorMessage(error, '保存计时状态失败'));
      }
    }
  }, [api, applySnapshot, emitAlerts]);

  /**
   * 主进程关窗握手：收到请求后立即发送 hold（不等待串行队列，避免被计时写盘拖延到
   * 主进程 1500ms 兜底关窗），随后在串行队列中询问未保存修改守卫、暂停落盘并确认。
   * hold 失败或 hold 后任一步失败都显式取消握手并恢复窗口，绝不把用户留在无兜底
   * 也未关闭的半开状态。
   */
  const handleAppCloseRequest = useCallback((): void => {
    closingRef.current = true;
    const guard = closeGuardRef.current;
    const needsGuard = Boolean(guard && guard.isActive());
    let holdFailed = false;
    let holdPromise: Promise<void> | null = null;
    if (needsGuard) {
      if (typeof api.holdAppClose === 'function') {
        try {
          holdPromise = Promise.resolve(api.holdAppClose()).then(
            () => undefined,
            () => {
              holdFailed = true;
            }
          );
        } catch {
          holdFailed = true;
        }
      } else {
        holdFailed = true;
      }
    }

    void enqueue(async () => {
      let held = false;
      const cancelHeldHandshake = async (): Promise<void> => {
        closingRef.current = false;
        try {
          if (typeof api.cancelAppClose === 'function') await api.cancelAppClose();
        } catch {
          // 取消失败时窗口保留（若 hold 成功则无兜底销毁风险）；下次关闭仍可重新握手。
        }
      };

      if (needsGuard && guard) {
        if (holdPromise) await holdPromise;
        if (holdFailed) {
          if (mountedRef.current) {
            setActionError('无法保护未保存的修改，已取消关闭窗口');
          }
          await cancelHeldHandshake();
          return;
        }
        held = true;
        let allowed = false;
        try {
          allowed = await guard.confirmLeave('close-app');
        } catch {
          allowed = false;
        }
        if (!allowed) {
          await cancelHeldHandshake();
          return;
        }
      }

      try {
        const current = snapshotRef.current;
        const session = current?.activeSession ?? null;
        if (session && session.status === 'running') {
          await persistPausedSession(session);
        }
      } catch (error) {
        if (mountedRef.current) {
          setActionError(getUserFacingErrorMessage(error, '保存计时状态失败'));
        }
        if (held) {
          await cancelHeldHandshake();
        }
        return;
      }

      try {
        await api.confirmAppClose();
      } catch {
        if (held) {
          await cancelHeldHandshake();
        }
      }
    }).catch(() => undefined);
  }, [api, enqueue, persistPausedSession]);

  // 主进程关窗请求订阅：卸载时取消订阅。
  useEffect(() => {
    const unsubscribe = api.onAppCloseRequest(handleAppCloseRequest);
    return () => {
      unsubscribe();
    };
  }, [api, handleAppCloseRequest]);

  // 运行中：按 tickMs 重绘表盘并推进会话；暂停/结束/卸载时自动清理。
  const isRunning = snapshot?.activeSession?.status === 'running';

  useEffect(() => {
    if (!ready || !isRunning) {
      return;
    }
    const intervalId = setInterval(() => {
      if (closingRef.current) {
        return;
      }
      if (mountedRef.current) {
        setClockTick((tick) => tick + 1);
      }
      void enqueue(runTick).catch(() => undefined);
    }, tickMs);
    return () => {
      clearInterval(intervalId);
    };
  }, [ready, isRunning, tickMs, enqueue, runTick]);

  // #region 对外操作

  const start = useCallback((): Promise<void> => runTimerAction(startInternal), [runTimerAction, startInternal]);
  const pause = useCallback((): Promise<void> => runTimerAction(pauseInternal), [runTimerAction, pauseInternal]);
  const resume = useCallback((): Promise<void> => runTimerAction(resumeInternal), [runTimerAction, resumeInternal]);
  const end = useCallback((): Promise<void> => runTimerAction(endInternal), [runTimerAction, endInternal]);

  const toggle = useCallback((): Promise<void> => {
    return runTimerAction(async () => {
      const session = requireSnapshot().activeSession;
      if (session === null) {
        await startInternal();
      } else if (session.status === 'running') {
        await pauseInternal();
      } else {
        await resumeInternal();
      }
    });
  }, [runTimerAction, requireSnapshot, startInternal, pauseInternal, resumeInternal]);

  const setMode = useCallback(
    (mode: TimerMode): Promise<void> => {
      return runTimerAction(async () => {
        if (!isTimerMode(mode)) {
          throw new Error('计时模式无效');
        }
        const current = requireSnapshot();
        if (current.activeSession !== null) {
          throw new Error('计时进行中，无法切换模式');
        }
        const next = await api.updateTimerSettings({ mode });
        applySnapshot(next);
      });
    },
    [api, applySnapshot, requireSnapshot, runTimerAction]
  );

  const setCountdownMinutes = useCallback(
    (minutes: number): Promise<void> => {
      return runTimerAction(async () => {
        const validated = validateMinuteSetting(minutes, '倒计时时长');
        const current = requireSnapshot();
        if (current.activeSession !== null) {
          throw new Error('计时进行中，无法修改时长设置');
        }
        const next = await api.updateTimerSettings({ countdownMinutes: validated });
        applySnapshot(next);
      });
    },
    [api, applySnapshot, requireSnapshot, runTimerAction]
  );

  const setPomodoroConfig = useCallback(
    (focusMinutes: number, restMinutes: number): Promise<void> => {
      return runTimerAction(async () => {
        const validatedFocus = validateMinuteSetting(focusMinutes, '专注时长');
        const validatedRest = validateMinuteSetting(restMinutes, '休息时长');
        const current = requireSnapshot();
        if (current.activeSession !== null) {
          throw new Error('计时进行中，无法修改时长设置');
        }
        const next = await api.updateTimerSettings({
          pomodoroFocusMinutes: validatedFocus,
          pomodoroRestMinutes: validatedRest
        });
        applySnapshot(next);
      });
    },
    [api, applySnapshot, requireSnapshot, runTimerAction]
  );

  const selectSubject = useCallback(
    (subjectId: string | null): Promise<void> => {
      return runTimerAction(async () => {
        const current = requireSnapshot();
        if (current.activeSession !== null) {
          throw new Error('计时进行中，无法更换科目');
        }
        if (subjectId !== null && !findSubject(current.subjects, subjectId)) {
          throw new Error('科目不存在');
        }
        const next = await api.updateTimerSettings({ selectedSubjectId: subjectId });
        applySnapshot(next);
      });
    },
    [api, applySnapshot, requireSnapshot, runTimerAction]
  );

  // 科目增删改：错误由调用方 catch 展示，不写入 actionError。
  const addSubject = useCallback(
    (name: string): Promise<void> => {
      return enqueue(async () => {
        const current = snapshotRef.current;
        const wasNone = (current?.settings.selectedSubjectId ?? null) === null;
        const previousIds = new Set((current?.subjects ?? []).map((subject) => subject.id));
        const added = await api.addSubject({ name });
        applySnapshot(added);
        const newSubject = added.subjects.find((subject) => !previousIds.has(subject.id));
        if (wasNone && newSubject) {
          try {
            const selected = await api.updateTimerSettings({ selectedSubjectId: newSubject.id });
            applySnapshot(selected);
          } catch (error) {
            if (mountedRef.current) {
              setActionError(getUserFacingErrorMessage(error, '操作失败'));
            }
          }
        }
      });
    },
    [api, applySnapshot, enqueue]
  );

  const renameSubject = useCallback(
    (id: string, name: string): Promise<void> => {
      return enqueue(async () => {
        const next = await api.renameSubject({ id, name });
        applySnapshot(next);
      });
    },
    [api, applySnapshot, enqueue]
  );

  const deleteSubject = useCallback(
    (id: string): Promise<void> => {
      return enqueue(async () => {
        const next = await api.deleteSubject({ id });
        applySnapshot(next);
      });
    },
    [api, applySnapshot, enqueue]
  );

  const clearActionError = useCallback((): void => {
    if (mountedRef.current) {
      setActionError(null);
    }
  }, []);

  const dismissNotice = useCallback((): void => {
    if (mountedRef.current) {
      setNotice(null);
    }
  }, []);

  // #endregion

  // #region 渲染期派生值

  const subjects = snapshot?.subjects ?? EMPTY_SUBJECTS;
  const records = snapshot?.records ?? EMPTY_RECORDS;
  const settings = snapshot?.settings ?? FALLBACK_SETTINGS;
  const activeSession: ActiveTimerSession | null = snapshot?.activeSession ?? null;

  const status: TimerStatus = activeSession?.status ?? 'idle';
  const mode: TimerMode = activeSession?.mode ?? settings.mode;
  const selectedSubjectId = settings.selectedSubjectId;

  // 每次渲染读取注入时钟；运行中由 clockTick 定时触发重绘。
  const renderNowMs = nowRef.current();

  const phase: PomodoroPhase | null = activeSession
    ? mode === 'pomodoro'
      ? activeSession.phase
      : null
    : settings.mode === 'pomodoro'
      ? 'focus'
      : null;
  const round = activeSession
    ? mode === 'pomodoro'
      ? activeSession.round
      : 0
    : settings.mode === 'pomodoro'
      ? 1
      : 0;

  let displaySeconds: number;
  if (!activeSession) {
    if (settings.mode === 'countdown') {
      displaySeconds = settings.countdownMinutes * 60;
    } else if (settings.mode === 'pomodoro') {
      displaySeconds = settings.pomodoroFocusMinutes * 60;
    } else {
      displaySeconds = 0;
    }
  } else {
    const elapsedMs = currentPhaseElapsedMs(activeSession, renderNowMs);
    if (activeSession.mode === 'stopwatch') {
      displaySeconds = Math.floor(elapsedMs / 1000);
    } else if (activeSession.mode === 'countdown') {
      displaySeconds = Math.ceil(Math.max(0, activeSession.countdownMs - elapsedMs) / 1000);
    } else {
      displaySeconds = Math.ceil(Math.max(0, phaseDurationMs(activeSession) - elapsedMs) / 1000);
    }
  }
  const displayClock = formatClockFromSeconds(displaySeconds);

  const canStart = status === 'idle' && Boolean(findSubject(subjects, settings.selectedSubjectId));
  const canChangeMode = status === 'idle';

  const value = useMemo<TimerControllerValue>(
    () => ({
      ready,
      loadError,
      reload,
      subjects,
      records,
      settings,
      activeSession,
      status,
      mode,
      selectedSubjectId,
      displaySeconds,
      displayClock,
      phase,
      round,
      canStart,
      canChangeMode,
      actionError,
      clearActionError,
      notice,
      dismissNotice,
      selectSubject,
      setMode,
      setCountdownMinutes,
      setPomodoroConfig,
      start,
      pause,
      resume,
      toggle,
      end,
      addSubject,
      renameSubject,
      deleteSubject
    }),
    [
      ready,
      loadError,
      reload,
      subjects,
      records,
      settings,
      activeSession,
      status,
      mode,
      selectedSubjectId,
      displaySeconds,
      displayClock,
      phase,
      round,
      canStart,
      canChangeMode,
      actionError,
      clearActionError,
      notice,
      dismissNotice,
      selectSubject,
      setMode,
      setCountdownMinutes,
      setPomodoroConfig,
      start,
      pause,
      resume,
      toggle,
      end,
      addSubject,
      renameSubject,
      deleteSubject
    ]
  );

  return <TimerContext.Provider value={value}>{children}</TimerContext.Provider>;
}

export function useTimerController(): TimerControllerValue {
  const value = useContext(TimerContext);
  if (value === null) {
    throw new Error('useTimerController 必须在 TimerProvider 内使用');
  }
  return value;
}
