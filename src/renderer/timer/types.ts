import type { ActiveTimerSession, PomodoroPhase, Subject, TimerMode, TimerRecord, TimerSettings, TimerStatus } from '../../shared/timer';

export type TimerNoticeKind = 'countdown-finished' | 'pomodoro-focus-finished' | 'pomodoro-rest-finished';

/** 应用内提示（运行中切到其它页面也要可见，由 App 顶层的 TimerNoticeBanner 渲染）。 */
export interface TimerNotice {
  id: string;
  kind: TimerNoticeKind;
  title: string;
  message: string;
}

export type ReloadTimerController = () => Promise<void>;

/**
 * 计时器页与主页计时器卡共用的可复用状态/操作接口，由 `TimerProvider` 提供。
 * 组件通过 `useTimerController()` 读取；任何页面拿到的是同一个计时实例。
 */
export interface TimerControllerValue {
  ready: boolean;
  loadError: string | null;
  reload(): Promise<void>;

  subjects: Subject[];
  records: TimerRecord[];
  settings: TimerSettings;
  activeSession: ActiveTimerSession | null;

  /** `idle` 表示当前没有进行中的会话；否则取 `activeSession.status`。 */
  status: TimerStatus;
  /** 当前生效模式：计时进行中为会话模式，空闲时为设置里选中的模式。 */
  mode: TimerMode;
  selectedSubjectId: string | null;

  /**
   * 表盘显示秒数：
   * - 正计时：已累积有效学习秒数（向下取整）；
   * - 倒计时：剩余秒数（向上取整，起始显示完整时长）；
   * - 番茄钟：当前阶段剩余秒数（向上取整）。
   */
  displaySeconds: number;
  /** `formatClockFromSeconds(displaySeconds)`；若秒数超过 1 小时则为 `H:MM:SS`。 */
  displayClock: string;
  /** 番茄钟当前阶段；非番茄钟为 null。 */
  phase: PomodoroPhase | null;
  /** 番茄钟当前轮次（1 起）；非番茄钟为 0。 */
  round: number;

  /** 已选科目存在且当前空闲。 */
  canStart: boolean;
  /** 当前空闲（允许切模式 / 改时长 / 选科目 / 改科目表）。 */
  canChangeMode: boolean;

  /** 最近一次计时操作（开始/暂停/继续/结束/切换设置/科目选择）的错误信息；科目增删改的错误由调用方 catch 自行展示。 */
  actionError: string | null;
  clearActionError(): void;

  /** 最近一条应用内提示（阶段结束/倒计时结束）；跨页面常驻直到手动关闭或被新提示替换。 */
  notice: TimerNotice | null;
  dismissNotice(): void;

  selectSubject(subjectId: string | null): Promise<void>;
  setMode(mode: TimerMode): Promise<void>;
  setCountdownMinutes(minutes: number): Promise<void>;
  setPomodoroConfig(focusMinutes: number, restMinutes: number): Promise<void>;

  /** 空闲时开始计时；未选科目会 reject（`请先选择学习科目`）。 */
  start(): Promise<void>;
  /** 仅 running 时可暂停，否则 reject。 */
  pause(): Promise<void>;
  /** 仅 paused 时可继续，否则 reject。 */
  resume(): Promise<void>;
  /** 空闲→start；running→pause；paused→resume。 */
  toggle(): Promise<void>;
  /** 仅进行中（running/paused）可结束；结束会写入记录并清空会话。 */
  end(): Promise<void>;

  /** 新增科目；若此前未选科目，会自动选中新增的科目。失败时 reject（不写入 actionError）。 */
  addSubject(name: string): Promise<void>;
  renameSubject(id: string, name: string): Promise<void>;
  deleteSubject(id: string): Promise<void>;
}
