import '../styles/timer.css';
import {
  TIMER_MODE_LABELS,
  findSubject,
  resolveSubjectDisplayName
} from '../../shared/timer';
import { PageShell } from '../components/PageShell';
import { SubjectPanel } from '../components/timer/SubjectPanel';
import { TimerDial } from '../components/timer/TimerDial';
import { TimerRecords } from '../components/timer/TimerRecords';
import { useTimerController } from '../timer/TimerContext';

export function TimerPage(): React.JSX.Element {
  const controller = useTimerController();

  if (controller.loadError) {
    return (
      <PageShell title="计时">
        <div className="timer-load-error" role="alert">
          <p className="timer-load-error-message">{controller.loadError}</p>
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              void controller.reload().catch(() => undefined);
            }}
          >
            重试
          </button>
        </div>
      </PageShell>
    );
  }

  if (!controller.ready) {
    return (
      <PageShell title="计时">
        <p className="timer-loading" role="status">
          正在载入计时数据…
        </p>
      </PageShell>
    );
  }

  const subjectLabel = controller.activeSession
    ? resolveSubjectDisplayName(
        controller.activeSession.subjectId,
        controller.activeSession.subjectName,
        controller.subjects
      )
    : (findSubject(controller.subjects, controller.selectedSubjectId)?.name ?? null);

  const metaText = controller.activeSession
    ? `${TIMER_MODE_LABELS[controller.mode]}进行中 · 切换页面不会中断计时`
    : `${TIMER_MODE_LABELS[controller.mode]} · 选择科目后开始学习`;

  return (
    <PageShell
      title="计时"
      meta={
        <span
          className={`context-line timer-page-meta${controller.activeSession ? ' timer-page-meta-active' : ''}`}
        >
          <span className="timer-page-meta-dot" aria-hidden="true" />
          {metaText}
        </span>
      }
    >
      <div className="timer-layout">
        <TimerDial controller={controller} subjectLabel={subjectLabel} />
        <SubjectPanel controller={controller} />
        <TimerRecords records={controller.records} subjects={controller.subjects} />
      </div>
    </PageShell>
  );
}
