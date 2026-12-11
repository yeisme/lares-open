import { describe, expect, test } from 'bun:test';
import { CronError, nextFires, parseCron, validateSchedulable } from '../src/routines/cron.js';

const cron = (expr: string, timezone = 'UTC') => ({ kind: 'cron' as const, expr, timezone });
const fires = (expr: string, from: string, n: number, tz = 'UTC') => nextFires(cron(expr, tz), Date.parse(from), n);

describe('cron parsing', () => {
  test('lists, ranges, steps, names and dow 7', () => {
    const f = parseCron('0,30 9-11 1-5/2 jan-mar 7');
    expect(f.minutes).toEqual([0, 30]);
    expect(f.hours).toEqual([9, 10, 11]);
    expect([...f.doms]).toEqual([1, 3, 5]);
    expect([...f.months]).toEqual([1, 2, 3]);
    expect([...f.dows]).toEqual([0]);
    expect(parseCron('5/20 * * * *').minutes).toEqual([5, 25, 45]);
    expect(parseCron('*/15 * * * *').minutes).toEqual([0, 15, 30, 45]);
    expect(parseCron('0 0 * * sun,mon').dows.size).toBe(2);
  });

  test.each([
    '61 * * * *', '* * * *', '* * * * * *', '', '*/0 * * * *', '5-1 * * * *', 'a * * * *', '* 24 * * *', '0 0 32 * *', '0 0 0 * *',
    '* * * 13 *', '* * * * 8', '1,,2 * * * *', '1-2-3 * * * *', '*/5/2 * * * *', '-1 * * * *',
  ])('rejects %p with a clear error', (expr) => {
    expect(() => parseCron(expr)).toThrow(CronError);
  });

  test('never-matching calendar date and unknown time zone are rejected by validateSchedulable', () => {
    expect(() => validateSchedulable(cron('0 0 31 2 *'))).toThrow(/never matches/);
    expect(() => validateSchedulable(cron('0 0 * * *', 'Mars/Olympus'))).toThrow(/time zone/);
    expect(() => validateSchedulable({ kind: 'once', at: 'not-a-date' })).toThrow(CronError);
  });
});

describe('next fires', () => {
  test('steps and strictly-after semantics', () => {
    expect(fires('*/15 * * * *', '2026-11-26T10:07:00Z', 3)).toEqual(['2026-11-26T10:15:00.000Z', '2026-11-26T10:30:00.000Z', '2026-11-26T10:45:00.000Z']);
    // exactly on a fire time -> the next one, not the same instant
    expect(fires('*/15 * * * *', '2026-11-26T10:15:00Z', 1)).toEqual(['2026-11-26T10:30:00.000Z']);
    // sub-minute after a fire time must not re-fire it
    expect(fires('*/15 * * * *', '2026-11-26T10:15:30Z', 1)).toEqual(['2026-11-26T10:30:00.000Z']);
  });

  test('day-of-month OR day-of-week when both restricted (Nov 1 2026 is a Sunday)', () => {
    expect(fires('0 0 1,15 * 1', '2026-11-01T00:00:00Z', 4)).toEqual([
      '2026-11-02T00:00:00.000Z', '2026-11-09T00:00:00.000Z', '2026-11-15T00:00:00.000Z', '2026-11-16T00:00:00.000Z',
    ]);
  });

  test('day-of-month AND day-of-week when either starts with *', () => {
    // odd days that are also Mondays
    expect(fires('0 0 */2 * 1', '2026-11-01T00:00:00Z', 2)).toEqual(['2026-11-09T00:00:00.000Z', '2026-11-23T00:00:00.000Z']);
  });

  test('dow 7 equals dow 0 (Sunday)', () => {
    expect(fires('0 0 * * 7', '2026-11-26T00:00:00Z', 1)).toEqual(fires('0 0 * * 0', '2026-11-26T00:00:00Z', 1));
    expect(fires('0 0 * * 7', '2026-11-26T00:00:00Z', 1)).toEqual(['2026-11-29T00:00:00.000Z']);
  });

  test('month end: day 31 skips short months; Feb 29 waits for the leap year', () => {
    expect(fires('0 0 31 * *', '2026-01-15T00:00:00Z', 3)).toEqual(['2026-01-31T00:00:00.000Z', '2026-03-31T00:00:00.000Z', '2026-05-31T00:00:00.000Z']);
    expect(fires('0 0 29 2 *', '2026-01-01T00:00:00Z', 1)).toEqual(['2028-02-29T00:00:00.000Z']);
    expect(fires('59 23 28-31 2 *', '2027-02-01T00:00:00Z', 2)).toEqual(['2027-02-28T23:59:00.000Z', '2028-02-28T23:59:00.000Z']);
  });

  test('year rollover', () => {
    expect(fires('0 0 1 1 *', '2026-12-31T23:59:30Z', 1)).toEqual(['2027-01-01T00:00:00.000Z']);
  });
});

describe('time zones', () => {
  test('Asia/Shanghai (UTC+8, no DST)', () => {
    expect(fires('0 9 * * *', '2026-11-26T00:00:00Z', 2, 'Asia/Shanghai')).toEqual(['2026-11-26T01:00:00.000Z', '2026-11-27T01:00:00.000Z']);
    // 15:30Z is 23:30 CST, so the next 09:00 CST is tomorrow
    expect(fires('0 9 * * *', '2026-11-26T15:30:00Z', 1, 'Asia/Shanghai')).toEqual(['2026-11-27T01:00:00.000Z']);
    // weekday in local time: 2026-11-28 is a Saturday in Shanghai, so 1-5 skips to Monday the 30th
    expect(fires('0 9 * * 1-5', '2026-11-27T02:00:00Z', 1, 'Asia/Shanghai')).toEqual(['2026-11-30T01:00:00.000Z']);
  });

  test('America/New_York spring forward: a nonexistent local time is skipped that day', () => {
    // 2026-03-08 02:00 EST -> 03:00 EDT, so 02:30 does not exist on the 8th
    expect(fires('30 2 * * *', '2026-03-07T12:00:00Z', 3, 'America/New_York')).toEqual([
      '2026-03-09T06:30:00.000Z', // 02:30 EDT (UTC-4)
      '2026-03-10T06:30:00.000Z',
      '2026-03-11T06:30:00.000Z',
    ]);
    // an unaffected time on the transition day still fires, in the new offset
    expect(fires('30 3 * * *', '2026-03-07T12:00:00Z', 2, 'America/New_York')).toEqual(['2026-03-08T07:30:00.000Z', '2026-03-09T07:30:00.000Z']);
  });

  test('America/New_York fall back: the repeated hour fires once (first occurrence only)', () => {
    // 2026-11-01 02:00 EDT -> 01:00 EST, so 01:30 occurs twice (05:30Z and 06:30Z)
    expect(fires('30 1 * * *', '2026-10-31T12:00:00Z', 3, 'America/New_York')).toEqual([
      '2026-11-01T05:30:00.000Z', // first 01:30 (EDT)
      '2026-11-02T06:30:00.000Z', // next day 01:30 EST; the second 01:30 on Nov 1 was NOT fired
      '2026-11-03T06:30:00.000Z',
    ]);
  });

  test('Europe/London offsets across the year', () => {
    expect(fires('0 12 * * *', '2026-07-01T00:00:00Z', 1, 'Europe/London')).toEqual(['2026-07-01T11:00:00.000Z']);
    expect(fires('0 12 * * *', '2026-12-01T00:00:00Z', 1, 'Europe/London')).toEqual(['2026-12-01T12:00:00.000Z']);
  });
});

describe('once triggers', () => {
  test('future once yields one fire; past once yields none', () => {
    const t = { kind: 'once' as const, at: '2026-12-01T09:00:00Z' };
    expect(nextFires(t, Date.parse('2026-11-26T00:00:00Z'), 5)).toEqual(['2026-12-01T09:00:00.000Z']);
    expect(nextFires(t, Date.parse('2026-12-02T00:00:00Z'), 5)).toEqual([]);
    expect(nextFires(t, Date.parse('2026-12-01T09:00:00Z'), 5)).toEqual([]);
  });
});
