import { useTimerController } from '../../timer/TimerContext';
import { Icon } from '../Icon';

/**
 * 应用内计时提示（倒计时结束 / 番茄钟阶段结束）。
 * 由 App 在 TimerProvider 内全局渲染，因此切换到其它页面时仍然可见；没有提示时返回 null。
 */
export function TimerNoticeBanner(): React.JSX.Element | null {
  const controller = useTimerController();
  const { ready, notice } = controller;
  if (!ready || !notice) return null;

  return (
    <div
      className="timer-notice-banner"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <span className="timer-notice-icon" aria-hidden="true">
        <Icon name="timer" size={18} />
      </span>
      <div className="timer-notice-body">
        <strong className="timer-notice-title">{notice.title}</strong>
        <p className="timer-notice-message">{notice.message}</p>
      </div>
      <button
        type="button"
        className="button button-primary button-small timer-notice-dismiss"
        onClick={controller.dismissNotice}
      >
        知道了
      </button>
    </div>
  );
}
