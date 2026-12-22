import {
  TIMER_MODE_LABELS,
  formatEffectiveDuration,
  recordSubjectDisplayName,
  toLocalDateKey,
  type Subject,
  type TimerRecord
} from '../../../shared/timer';

const MAX_VISIBLE_RECORDS = 30;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatLocalTime(value: string): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 把记录的归档日期与起止时间格式化为本地可读区间，例如 `2026-12-22 14:05–14:30`。 */
export function formatRecordTimeRange(
  record: Pick<TimerRecord, 'date' | 'startedAt' | 'endedAt'>
): string {
  const startTime = formatLocalTime(record.startedAt);
  const endTime = formatLocalTime(record.endedAt);
  if (startTime === null) return record.date;
  if (endTime === null) return `${record.date} ${startTime}`;

  const startDate = new Date(record.startedAt);
  const endDate = new Date(record.endedAt);
  const sameDay =
    !Number.isNaN(startDate.getTime()) &&
    toLocalDateKey(startDate) === toLocalDateKey(endDate);
  if (!sameDay) {
    const endDateKey = toLocalDateKey(endDate);
    return `${record.date} ${startTime}–${endDateKey} ${endTime}`;
  }
  return `${record.date} ${startTime}–${endTime}`;
}

interface TimerRecordsProps {
  records: TimerRecord[];
  subjects: Subject[];
}

export function TimerRecords({ records, subjects }: TimerRecordsProps): React.JSX.Element {
  const visibleRecords = records.slice(0, MAX_VISIBLE_RECORDS);

  return (
    <section className="timer-card timer-records-card" aria-labelledby="timer-records-heading">
      <div className="timer-card-head">
        <h2 id="timer-records-heading" className="timer-card-title">
          最近记录
        </h2>
        {records.length > 0 ? (
          <span className="timer-card-note">共 {records.length} 条</span>
        ) : null}
      </div>

      {visibleRecords.length === 0 ? (
        <p className="timer-records-empty">暂无计时记录</p>
      ) : (
        <ul className="timer-records-list" aria-label="计时记录列表">
          {visibleRecords.map((record) => (
            <li key={record.id} className="timer-record-item">
              <div className="timer-record-main">
                <span className="timer-record-subject">
                  {recordSubjectDisplayName(record, subjects)}
                </span>
                <span className="timer-record-mode">{TIMER_MODE_LABELS[record.mode]}</span>
              </div>
              <div className="timer-record-meta">
                <span className="timer-record-duration">
                  {formatEffectiveDuration(record.effectiveSeconds)}
                </span>
                <span className="timer-record-range">{formatRecordTimeRange(record)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}

      {records.length > MAX_VISIBLE_RECORDS ? (
        <p className="timer-records-more">仅显示最近 {MAX_VISIBLE_RECORDS} 条记录</p>
      ) : null}
    </section>
  );
}
