import {
  defaultIssueDefinitions,
  eventPhaseRules,
  eventPhaseWindow,
  issueDefinitionsSchema,
  issueOverlapsCollection,
  issueRange,
  periodWindowRules,
} from '@app/shared/monitoring/contracts/issues';
import { describe, expect, it } from 'vitest';

const apl = defaultIssueDefinitions.series[0];
if (!apl) throw Error('default APL series missing');

describe('event phases from neighbouring occurrences', () => {
  it('reads the Winter Games phases from the prelims before it and leaves the after open', () => {
    const { previous, next, phases } = eventPhaseRules(apl, '2026-winter-games');
    expect(previous?.id).toBe('2026-winter-prelims-1');
    expect(next).toBeNull();
    expect(phases).toEqual({
      before: { key: 'before', from: '2026-10-26', to: '2026-12-22' },
      during: { key: 'during', from: '2026-12-23', to: '2026-12-27' },
      after: { key: 'after', from: '2026-12-28', to: null },
    });
  });
  it('gives the first occurrence an open before and closes its after at the next start', () => {
    const { previous, phases } = eventPhaseRules(apl, '2026-osaka');
    expect(previous).toBeNull();
    expect(phases.before).toEqual({ key: 'before', from: null, to: '2026-02-18' });
    expect(phases.after).toEqual({ key: 'after', from: '2026-02-24', to: '2026-04-02' });
  });
  it('orders occurrences by date whatever order they were saved in', () => {
    const shuffled = { occurrences: [...apl.occurrences].reverse() };
    expect(eventPhaseRules(shuffled, '2026-jeju').phases.before?.from).toBe('2026-04-13');
  });
  it('drops a phase that back-to-back occurrences squeeze to nothing', () => {
    const series = {
      occurrences: [
        { id: 'a', name: 'A', start: '2026-01-01', end: '2026-01-03' },
        { id: 'b', name: 'B', start: '2026-01-04', end: '2026-01-05' },
      ],
    };
    expect(eventPhaseRules(series, 'a').phases.after).toBeNull();
    expect(eventPhaseRules(series, 'b').phases.before).toBeNull();
  });
  it('rejects an unknown occurrence', () => {
    expect(() => eventPhaseRules(apl, 'nope')).toThrow('EVENT_OCCURRENCE_NOT_FOUND');
  });
});

describe('phase windows cut to today and to the collection start', () => {
  it('marks the days before collection as missing instead of counting them', () => {
    // Winter Games before: 10/26..12/22, Kakao from 11/03, read on 12/21.
    expect(
      eventPhaseWindow(
        { from: '2026-10-26', to: '2026-12-22' },
        { today: '2026-12-21', collectedFrom: '2026-11-03' },
      ),
    ).toEqual({
      from: '2026-10-26',
      to: '2026-12-21',
      status: 'ongoing',
      days: 57,
      dataFrom: '2026-11-03',
      dataDays: 49,
      missingDays: 8,
    });
  });
  it('keeps an open after phase growing until today', () => {
    expect(
      eventPhaseWindow(
        { from: '2026-12-28', to: null },
        { today: '2027-01-02', collectedFrom: '2026-11-03' },
      ),
    ).toMatchObject({
      from: '2026-12-28',
      to: '2027-01-02',
      status: 'ongoing',
      days: 6,
      dataDays: 6,
    });
  });
  it('has nothing for a phase that has not begun', () => {
    expect(
      eventPhaseWindow(
        { from: '2026-12-23', to: '2026-12-27' },
        { today: '2026-12-21', collectedFrom: '2026-11-03' },
      ),
    ).toMatchObject({ from: null, status: 'upcoming', days: 0, dataDays: 0, missingDays: 0 });
  });
  it('has no data at all for a phase that ended before collection', () => {
    expect(
      eventPhaseWindow(
        { from: '2026-08-17', to: '2026-10-22' },
        { today: '2026-12-21', collectedFrom: '2026-11-03' },
      ),
    ).toMatchObject({ status: 'past', days: 67, dataFrom: null, dataDays: 0, missingDays: 67 });
  });
  it('starts an open before phase at the collection start', () => {
    expect(
      eventPhaseWindow(
        { from: null, to: '2026-11-10' },
        { today: '2026-12-21', collectedFrom: '2026-11-03' },
      ),
    ).toMatchObject({ from: '2026-11-03', to: '2026-11-10', status: 'past', days: 8, dataDays: 8 });
  });
});

describe('period issue windows', () => {
  it('reads an open period until today without a comparison by default', () => {
    expect(
      periodWindowRules({ start: '2026-11-03', end: null, compare: false }, '2026-12-21'),
    ).toEqual([{ key: 'period', from: '2026-11-03', to: null }]);
  });
  it('puts a comparison period of the days so far right before the start', () => {
    // 12/10..today 12/21 is 12 days, so the comparison is 11/28..12/09.
    expect(
      periodWindowRules({ start: '2026-12-10', end: null, compare: true }, '2026-12-21'),
    ).toEqual([
      { key: 'baseline', from: '2026-11-28', to: '2026-12-09' },
      { key: 'period', from: '2026-12-10', to: null },
    ]);
    expect(
      periodWindowRules({ start: '2026-12-01', end: '2026-12-05', compare: true }, '2026-12-21')[0],
    ).toEqual({ key: 'baseline', from: '2026-11-26', to: '2026-11-30' });
  });
  it('has no comparison for a period that has not begun', () => {
    expect(
      periodWindowRules({ start: '2027-01-01', end: null, compare: true }, '2026-12-21'),
    ).toHaveLength(1);
  });
});

describe('which issues are listed', () => {
  const series = defaultIssueDefinitions.series;
  const collection = { collectedFrom: '2026-11-03', today: '2026-12-21' };
  const tournament = (occurrence: string) => ({
    id: occurrence,
    kind: 'tournament' as const,
    name: occurrence,
    targets: ['APL'],
    series: 'apl',
    occurrence,
  });
  it('spans a tournament issue from its before phase to its after phase', () => {
    expect(issueRange(tournament('2026-winter-games'), series)).toEqual({
      from: '2026-10-26',
      to: null,
    });
    expect(issueRange(tournament('2026-jeju'), series)).toEqual({
      from: '2026-04-13',
      to: '2026-08-11',
    });
  });
  it('hides an issue that ended before collection or starts after today', () => {
    expect(issueOverlapsCollection(issueRange(tournament('2026-jeju'), series), collection)).toBe(
      false,
    );
    expect(
      issueOverlapsCollection(issueRange(tournament('2026-winter-prelims-1'), series), collection),
    ).toBe(true);
    expect(issueOverlapsCollection({ from: '2027-01-01', to: null }, collection)).toBe(false);
    expect(issueOverlapsCollection({ from: '2026-11-03', to: null }, collection)).toBe(true);
    expect(issueOverlapsCollection({ from: '2026-10-01', to: '2026-11-02' }, collection)).toBe(
      false,
    );
  });
  it('lists only the registered default issues, both inside the collection', () => {
    expect(defaultIssueDefinitions.issues.map(({ id, kind }) => `${id}:${kind}`)).toEqual([
      'apl-winter-games-2026:tournament',
      'team-abuse:period',
    ]);
    for (const issue of defaultIssueDefinitions.issues)
      expect(issueOverlapsCollection(issueRange(issue, series), collection)).toBe(true);
  });
});

describe('issue definition validation', () => {
  it('accepts the default definition', () => {
    expect(issueDefinitionsSchema.parse(defaultIssueDefinitions)).toEqual(defaultIssueDefinitions);
  });
  it('rejects overlapping occurrences, duplicate ids and reversed dates', () => {
    const series = (occurrences: unknown[]) => ({
      issues: [],
      series: [{ id: 's', name: 'S', occurrences }],
      collectedFrom: defaultIssueDefinitions.collectedFrom,
    });
    const a = { id: 'a', name: 'A', start: '2026-01-01', end: '2026-01-05' };
    expect(
      issueDefinitionsSchema.safeParse(series([a, { ...a, id: 'b', start: '2026-01-05' }])).success,
    ).toBe(false);
    expect(
      issueDefinitionsSchema.safeParse(
        series([a, { ...a, start: '2026-02-01', end: '2026-02-02' }]),
      ).success,
    ).toBe(false);
    expect(issueDefinitionsSchema.safeParse(series([{ ...a, end: '2025-12-31' }])).success).toBe(
      false,
    );
  });
  it('rejects an issue pointing at a missing occurrence, a reversed period or a duplicate id', () => {
    const base = defaultIssueDefinitions;
    const [winter, abuse] = base.issues;
    if (winter?.kind !== 'tournament' || abuse?.kind !== 'period') throw Error('defaults changed');
    const parse = (issues: unknown[]) => issueDefinitionsSchema.safeParse({ ...base, issues });
    expect(parse([{ ...winter, occurrence: 'nope' }]).success).toBe(false);
    expect(parse([{ ...abuse, start: '2026-12-10', end: '2026-12-01' }]).success).toBe(false);
    expect(parse([abuse, { ...abuse, name: '복사' }]).success).toBe(false);
    expect(parse([{ ...abuse, targets: ['포커룰루', '포커룰루'] }]).success).toBe(false);
    expect(parse([{ ...abuse, end: '2026-12-31', compare: true }]).success).toBe(true);
  });
});
