import { describe, expect, it } from 'vitest';
import {
  STATS_RANGE_DAYS,
  buildDailyStudySeries,
  buildSubjectShares,
  buildStudyOverview,
  formatSharePercentage,
  formatStatsDateLabel,
  formatStatsShortDate,
  isDateKey,
  shiftDateKey,
  type StatsRangeDays
} from '../../src/shared/stats';
import { DELETED_SUBJECT_SUFFIX, type Subject, type TimerRecord } from '../../src/shared/timer';

const math: Subject = {
  id: 'sub_math',
  name: '高等数学',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z'
};

const english: Subject = {
  id: 'sub_en',
  name: '英语',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z'
};

function makeRecord(
  overrides: Partial<TimerRecord> & Pick<TimerRecord, 'id' | 'subjectId' | 'effectiveSeconds'>
): TimerRecord {
  return {
    subjectName: '高等数学',
    mode: 'stopwatch',
    startedAt: '2026-12-22T06:00:00.000Z',
    endedAt: '2026-12-22T06:10:00.000Z',
    date: '2026-12-22',
    ...overrides
  };
}

describe('shared stats date helpers', () => {
  it('exposes the supported range lengths', () => {
    expect(STATS_RANGE_DAYS).toEqual([7, 30]);
    const ranges: readonly StatsRangeDays[] = STATS_RANGE_DAYS;
    expect(ranges).toHaveLength(2);
  });

  it('strictly validates YYYY-MM-DD real calendar dates', () => {
    expect(isDateKey('2026-12-22')).toBe(true);
    expect(isDateKey('2027-01-01')).toBe(true);
    expect(isDateKey('2024-02-29')).toBe(true);
    expect(isDateKey('2000-02-29')).toBe(true);

    expect(isDateKey('2026-02-29')).toBe(false);
    expect(isDateKey('1900-02-29')).toBe(false);
    expect(isDateKey('2026-02-30')).toBe(false);
    expect(isDateKey('2026-04-31')).toBe(false);
    expect(isDateKey('2026-13-01')).toBe(false);
    expect(isDateKey('2026-00-10')).toBe(false);
    expect(isDateKey('2026-12-00')).toBe(false);
    expect(isDateKey('2026-2-3')).toBe(false);
    expect(isDateKey('2026/12/22')).toBe(false);
    expect(isDateKey('2026-12-22T00:00:00.000Z')).toBe(false);
    expect(isDateKey(' 2026-12-22')).toBe(false);
    expect(isDateKey('')).toBe(false);
  });

  it('shifts date keys using calendar arithmetic across months, years, and leap days', () => {
    expect(shiftDateKey('2026-12-22', 0)).toBe('2026-12-22');
    expect(shiftDateKey('2026-01-31', 1)).toBe('2026-02-01');
    expect(shiftDateKey('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftDateKey('2024-02-28', 1)).toBe('2024-02-29');
    expect(shiftDateKey('2024-02-29', 1)).toBe('2024-03-01');
    expect(shiftDateKey('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDateKey('2027-01-01', -1)).toBe('2026-12-31');
    expect(shiftDateKey('2026-12-22', 30)).toBe('2027-01-21');
    expect(shiftDateKey('2026-12-22', -29)).toBe('2026-11-23');
    expect(shiftDateKey('2026-12-22', -365)).toBe('2025-12-22');
    expect(() => shiftDateKey('2026-02-30', 1)).toThrow();
    expect(() => shiftDateKey('2026-12-22', 1.5)).toThrow();
  });

  it('formats stats date labels and short dates', () => {
    expect(formatStatsDateLabel('2026-12-22')).toBe('12月22日');
    expect(formatStatsDateLabel('2026-01-05')).toBe('1月5日');
    expect(formatStatsDateLabel('2024-02-29')).toBe('2月29日');
    expect(formatStatsShortDate('2026-12-22')).toBe('12/22');
    expect(formatStatsShortDate('2026-01-05')).toBe('1/5');
    expect(formatStatsShortDate('2027-01-01')).toBe('1/1');
    expect(() => formatStatsDateLabel('2026-02-30')).toThrow();
    expect(() => formatStatsShortDate('bad')).toThrow();
  });

  it('formats share percentages with at most one decimal place', () => {
    expect(formatSharePercentage(100)).toBe('100%');
    expect(formatSharePercentage(50)).toBe('50%');
    expect(formatSharePercentage(0)).toBe('0%');
    expect(formatSharePercentage(33.333)).toBe('33.3%');
    expect(formatSharePercentage(66.666)).toBe('66.7%');
    expect(formatSharePercentage(12.5)).toBe('12.5%');
    expect(formatSharePercentage(99.96)).toBe('100%');
    expect(formatSharePercentage(0.04)).toBe('0%');
  });
});

describe('buildDailyStudySeries', () => {
  it('returns zero-filled consecutive days for 7 and 30 days without records', () => {
    const weekly = buildDailyStudySeries([], '2026-12-22', 7);
    expect(weekly).toEqual([
      { date: '2026-12-16', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-17', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-18', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-19', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-20', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-21', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-22', totalSeconds: 0, recordCount: 0 }
    ]);

    const monthly = buildDailyStudySeries([], '2026-12-22', 30);
    expect(monthly).toHaveLength(30);
    expect(monthly[0]).toEqual({ date: '2026-11-23', totalSeconds: 0, recordCount: 0 });
    expect(monthly[monthly.length - 1]).toEqual({
      date: '2026-12-22',
      totalSeconds: 0,
      recordCount: 0
    });
    expect(monthly.every((entry) => entry.totalSeconds === 0 && entry.recordCount === 0)).toBe(true);
    for (let index = 1; index < monthly.length; index += 1) {
      expect(monthly[index]!.date).toBe(shiftDateKey(monthly[index - 1]!.date, 1));
    }
  });

  it('accumulates multiple records per day with record counts', () => {
    const records: TimerRecord[] = [
      makeRecord({ id: 'a', subjectId: 'sub_math', effectiveSeconds: 60, date: '2026-12-20' }),
      makeRecord({
        id: 'b',
        subjectId: 'sub_en',
        subjectName: '英语',
        effectiveSeconds: 30,
        date: '2026-12-20'
      }),
      makeRecord({ id: 'c', subjectId: 'sub_math', effectiveSeconds: 120, date: '2026-12-21' }),
      makeRecord({ id: 'd', subjectId: 'sub_math', effectiveSeconds: 45, date: '2026-12-22' }),
      makeRecord({
        id: 'e',
        subjectId: 'sub_en',
        subjectName: '英语',
        effectiveSeconds: 15,
        date: '2026-12-22'
      })
    ];

    expect(buildDailyStudySeries(records, '2026-12-22', 7)).toEqual([
      { date: '2026-12-16', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-17', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-18', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-19', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-20', totalSeconds: 90, recordCount: 2 },
      { date: '2026-12-21', totalSeconds: 120, recordCount: 1 },
      { date: '2026-12-22', totalSeconds: 60, recordCount: 2 }
    ]);
  });

  it('crosses month, year, and leap-day boundaries with zero-filled gaps', () => {
    const records: TimerRecord[] = [
      makeRecord({ id: 'old-year', subjectId: 'sub_math', effectiveSeconds: 100, date: '2026-12-31' }),
      makeRecord({ id: 'new-year', subjectId: 'sub_math', effectiveSeconds: 200, date: '2027-01-01' }),
      makeRecord({ id: 'end', subjectId: 'sub_math', effectiveSeconds: 50, date: '2027-01-02' })
    ];

    expect(buildDailyStudySeries(records, '2027-01-02', 7)).toEqual([
      { date: '2026-12-27', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-28', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-29', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-30', totalSeconds: 0, recordCount: 0 },
      { date: '2026-12-31', totalSeconds: 100, recordCount: 1 },
      { date: '2027-01-01', totalSeconds: 200, recordCount: 1 },
      { date: '2027-01-02', totalSeconds: 50, recordCount: 1 }
    ]);

    const leapSeries = buildDailyStudySeries(
      [
        makeRecord({
          id: 'leap',
          subjectId: 'sub_math',
          effectiveSeconds: 30,
          date: '2024-02-29'
        })
      ],
      '2024-03-02',
      7
    );
    expect(leapSeries.map((entry) => entry.date)).toEqual([
      '2024-02-25',
      '2024-02-26',
      '2024-02-27',
      '2024-02-28',
      '2024-02-29',
      '2024-03-01',
      '2024-03-02'
    ]);
    expect(leapSeries[4]).toEqual({ date: '2024-02-29', totalSeconds: 30, recordCount: 1 });
    expect(leapSeries[5]).toEqual({ date: '2024-03-01', totalSeconds: 0, recordCount: 0 });
  });

  it('ignores records outside the range while keeping both range boundaries inclusive', () => {
    const records: TimerRecord[] = [
      makeRecord({ id: 'before', subjectId: 'sub_math', effectiveSeconds: 500, date: '2026-11-22' }),
      makeRecord({ id: 'start', subjectId: 'sub_math', effectiveSeconds: 40, date: '2026-11-23' }),
      makeRecord({ id: 'in-range', subjectId: 'sub_math', effectiveSeconds: 25, date: '2026-12-22' }),
      makeRecord({ id: 'after', subjectId: 'sub_math', effectiveSeconds: 600, date: '2026-12-23' })
    ];

    const monthly = buildDailyStudySeries(records, '2026-12-22', 30);
    expect(monthly).toHaveLength(30);
    expect(monthly[0]).toEqual({ date: '2026-11-23', totalSeconds: 40, recordCount: 1 });
    expect(monthly.some((entry) => entry.date === '2026-11-22')).toBe(false);
    expect(monthly[monthly.length - 1]).toEqual({
      date: '2026-12-22',
      totalSeconds: 25,
      recordCount: 1
    });

    const weekly = buildDailyStudySeries(records, '2026-12-22', 7);
    expect(weekly.map((entry) => entry.date)).toEqual([
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
      '2026-12-21',
      '2026-12-22'
    ]);
    expect(weekly.find((entry) => entry.date === '2026-12-22')).toEqual({
      date: '2026-12-22',
      totalSeconds: 25,
      recordCount: 1
    });
    expect(weekly.every((entry) => entry.totalSeconds === 0 || entry.date === '2026-12-22')).toBe(
      true
    );
  });

  it('counts zero-second records on their date without adding time', () => {
    const series = buildDailyStudySeries(
      [makeRecord({ id: 'zero', subjectId: 'sub_math', effectiveSeconds: 0, date: '2026-12-22' })],
      '2026-12-22',
      7
    );
    expect(series[series.length - 1]).toEqual({
      date: '2026-12-22',
      totalSeconds: 0,
      recordCount: 1
    });
  });

  it('rejects invalid end date keys', () => {
    expect(() => buildDailyStudySeries([], '2026-02-30', 7)).toThrow();
  });
});

describe('buildSubjectShares', () => {
  it('returns an empty list without records or without records on the selected date', () => {
    expect(buildSubjectShares([], [math, english], '2026-12-22')).toEqual([]);

    const records = [
      makeRecord({ id: 'other-day', subjectId: 'sub_math', effectiveSeconds: 60, date: '2026-12-21' })
    ];
    expect(buildSubjectShares(records, [math, english], '2026-12-22')).toEqual([]);
  });

  it('filters by selected date, aggregates by subject, and computes exact percentages', () => {
    const records: TimerRecord[] = [
      makeRecord({
        id: 'r1',
        subjectId: 'sub_math',
        effectiveSeconds: 120,
        date: '2026-12-22',
        endedAt: '2026-12-22T06:02:00.000Z'
      }),
      makeRecord({
        id: 'r2',
        subjectId: 'sub_en',
        subjectName: '英语',
        effectiveSeconds: 100,
        date: '2026-12-22',
        endedAt: '2026-12-22T06:05:00.000Z'
      }),
      makeRecord({
        id: 'r3',
        subjectId: 'sub_math',
        effectiveSeconds: 180,
        date: '2026-12-22',
        endedAt: '2026-12-22T06:07:00.000Z'
      }),
      makeRecord({
        id: 'other-day',
        subjectId: 'sub_en',
        subjectName: '英语',
        effectiveSeconds: 999,
        date: '2026-12-21'
      })
    ];

    expect(buildSubjectShares(records, [math, english], '2026-12-22')).toEqual([
      {
        subjectId: 'sub_math',
        label: '高等数学',
        deleted: false,
        effectiveSeconds: 300,
        recordCount: 2,
        percentage: 75
      },
      {
        subjectId: 'sub_en',
        label: '英语',
        deleted: false,
        effectiveSeconds: 100,
        recordCount: 1,
        percentage: 25
      }
    ]);
  });

  it('keeps raw fractional percentages that the shared formatter rounds to one decimal', () => {
    const records: TimerRecord[] = [
      makeRecord({ id: 'r1', subjectId: 'sub_math', effectiveSeconds: 100, date: '2026-12-22' }),
      makeRecord({
        id: 'r2',
        subjectId: 'sub_en',
        subjectName: '英语',
        effectiveSeconds: 200,
        date: '2026-12-22'
      })
    ];

    const shares = buildSubjectShares(records, [math, english], '2026-12-22');
    expect(shares.map((share) => share.subjectId)).toEqual(['sub_en', 'sub_math']);
    expect(shares[0]!.percentage).toBeCloseTo(66.6666667, 6);
    expect(shares[1]!.percentage).toBeCloseTo(33.3333333, 6);
    expect(formatSharePercentage(shares[0]!.percentage)).toBe('66.7%');
    expect(formatSharePercentage(shares[1]!.percentage)).toBe('33.3%');
  });

  it('merges deleted subjects through the shared policy with suffix and latest snapshot', () => {
    const records: TimerRecord[] = [
      makeRecord({
        id: 'gone-old',
        subjectId: 'sub_gone',
        subjectName: '旧物理名',
        effectiveSeconds: 200,
        date: '2026-12-22',
        endedAt: '2026-12-22T07:00:00.000Z'
      }),
      makeRecord({
        id: 'gone-new',
        subjectId: 'sub_gone',
        subjectName: '新物理名',
        effectiveSeconds: 100,
        date: '2026-12-22',
        endedAt: '2026-12-22T08:00:00.000Z'
      }),
      makeRecord({
        id: 'gone-other-day',
        subjectId: 'sub_gone',
        subjectName: '其它日期物理',
        effectiveSeconds: 500,
        date: '2026-12-21',
        endedAt: '2026-12-21T09:00:00.000Z'
      }),
      makeRecord({ id: 'math', subjectId: 'sub_math', effectiveSeconds: 100, date: '2026-12-22' })
    ];

    expect(buildSubjectShares(records, [math, english], '2026-12-22')).toEqual([
      {
        subjectId: 'sub_gone',
        label: `新物理名${DELETED_SUBJECT_SUFFIX}`,
        deleted: true,
        effectiveSeconds: 300,
        recordCount: 2,
        percentage: 75
      },
      {
        subjectId: 'sub_math',
        label: '高等数学',
        deleted: false,
        effectiveSeconds: 100,
        recordCount: 1,
        percentage: 25
      }
    ]);
  });

  it('keeps re-created same-name subjects as separate groups using shared grouping rules', () => {
    const recreated: Subject = { ...math, id: 'sub_math_new', name: '高等数学' };
    const records: TimerRecord[] = [
      makeRecord({
        id: 'old',
        subjectId: 'sub_math',
        subjectName: '高等数学',
        effectiveSeconds: 40,
        date: '2026-12-22'
      }),
      makeRecord({
        id: 'new',
        subjectId: 'sub_math_new',
        subjectName: '高等数学',
        effectiveSeconds: 120,
        date: '2026-12-22'
      })
    ];

    expect(buildSubjectShares(records, [recreated, english], '2026-12-22')).toEqual([
      {
        subjectId: 'sub_math_new',
        label: '高等数学',
        deleted: false,
        effectiveSeconds: 120,
        recordCount: 1,
        percentage: 75
      },
      {
        subjectId: 'sub_math',
        label: `高等数学${DELETED_SUBJECT_SUFFIX}`,
        deleted: true,
        effectiveSeconds: 40,
        recordCount: 1,
        percentage: 25
      }
    ]);
  });

  it('uses the current name after a live subject is renamed', () => {
    const renamed: Subject = { ...math, name: '微积分（上）' };
    const records: TimerRecord[] = [
      makeRecord({
        id: 'r1',
        subjectId: 'sub_math',
        subjectName: '高等数学',
        effectiveSeconds: 60,
        date: '2026-12-22'
      }),
      makeRecord({
        id: 'r2',
        subjectId: 'sub_math',
        subjectName: '旧称',
        effectiveSeconds: 40,
        date: '2026-12-22'
      })
    ];

    const shares = buildSubjectShares(records, [renamed], '2026-12-22');
    expect(shares).toEqual([
      {
        subjectId: 'sub_math',
        label: '微积分（上）',
        deleted: false,
        effectiveSeconds: 100,
        recordCount: 2,
        percentage: 100
      }
    ]);
  });

  it('filters out subjects with non-positive effective seconds', () => {
    const records: TimerRecord[] = [
      makeRecord({ id: 'r1', subjectId: 'sub_math', effectiveSeconds: 80, date: '2026-12-22' }),
      makeRecord({
        id: 'r2',
        subjectId: 'sub_en',
        subjectName: '英语',
        effectiveSeconds: 0,
        date: '2026-12-22'
      })
    ];

    expect(buildSubjectShares(records, [math, english], '2026-12-22')).toEqual([
      {
        subjectId: 'sub_math',
        label: '高等数学',
        deleted: false,
        effectiveSeconds: 80,
        recordCount: 1,
        percentage: 100
      }
    ]);

    const onlyZero = [
      makeRecord({ id: 'zero', subjectId: 'sub_math', effectiveSeconds: 0, date: '2026-12-22' })
    ];
    expect(buildSubjectShares(onlyZero, [math, english], '2026-12-22')).toEqual([]);
  });
});

describe('buildStudyOverview', () => {
  it('returns zero values without records', () => {
    expect(buildStudyOverview([], '2026-12-22')).toEqual({
      totalSeconds: 0,
      todaySeconds: 0,
      studyDays: 0,
      recordCount: 0
    });
  });

  it('totals all records, sums today, and counts distinct positive study days', () => {
    const records: TimerRecord[] = [
      makeRecord({ id: 'r1', subjectId: 'sub_math', effectiveSeconds: 300, date: '2026-12-20' }),
      makeRecord({
        id: 'r2',
        subjectId: 'sub_en',
        subjectName: '英语',
        effectiveSeconds: 200,
        date: '2026-12-20'
      }),
      makeRecord({ id: 'r3', subjectId: 'sub_math', effectiveSeconds: 100, date: '2026-12-21' }),
      makeRecord({ id: 'r4', subjectId: 'sub_math', effectiveSeconds: 60, date: '2026-12-22' }),
      makeRecord({
        id: 'r5',
        subjectId: 'sub_en',
        subjectName: '英语',
        effectiveSeconds: 40,
        date: '2026-12-22'
      }),
      makeRecord({ id: 'r6', subjectId: 'sub_math', effectiveSeconds: 0, date: '2026-12-18' })
    ];

    expect(buildStudyOverview(records, '2026-12-22')).toEqual({
      totalSeconds: 700,
      todaySeconds: 100,
      studyDays: 3,
      recordCount: 6
    });
  });

  it('reports zero study days when every record has zero duration', () => {
    const records: TimerRecord[] = [
      makeRecord({ id: 'z1', subjectId: 'sub_math', effectiveSeconds: 0, date: '2026-12-22' }),
      makeRecord({ id: 'z2', subjectId: 'sub_math', effectiveSeconds: 0, date: '2026-12-21' })
    ];

    expect(buildStudyOverview(records, '2026-12-22')).toEqual({
      totalSeconds: 0,
      todaySeconds: 0,
      studyDays: 0,
      recordCount: 2
    });
  });
});
