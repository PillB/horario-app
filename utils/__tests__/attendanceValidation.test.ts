/**
 * Attendance input checks and wall-clock times (CHG-111). Times are worked out
 * by hand: Lima is UTC-5; New York springs forward on 2026-03-08 at 02:00 and
 * falls back on 2026-11-01 at 02:00.
 */
import { localClock, localDateTime, parseLocalDateTime } from '@/utils/attendanceTime';
import { isInstant, validateClockIn, validateCorrection } from '@/utils/attendanceValidation';

const ID = '44444444-4444-4444-8444-444444444444';
const W = '11111111-1111-4111-8111-111111111111';
const NOW = Date.parse('2026-11-30T17:00:00Z');

describe('validateClockIn', () => {
  it('takes an id, a worker and an optional shift; nothing else', () => {
    expect(validateClockIn({ id: ID, workerId: W, clockIn: '2020-01-01T00:00:00Z' })).toEqual({ ok: true, value: { id: ID, workerId: W, rosterId: null } });
    expect(validateClockIn({ id: ID, workerId: W, rosterId: ID })).toEqual({ ok: true, value: { id: ID, workerId: W, rosterId: ID } });
  });
  it.each([[null], [{ id: 'x', workerId: W }], [{ id: ID, workerId: 'w' }], [{ id: ID, workerId: W, rosterId: 5 }]])('refuses %j', (input) => {
    expect(validateClockIn(input).ok).toBe(false);
  });
});

describe('validateCorrection', () => {
  const base = { id: ID, clockIn: '2026-11-30T13:00:00Z', clockOut: '2026-11-30T16:00:00Z', reason: ' forgot to clock out ' };

  it('accepts times in order, in the past, with a reason (trimmed)', () => {
    expect(validateCorrection(base, NOW)).toEqual({ ok: true, value: { ...base, reason: 'forgot to clock out' } });
  });
  it('accepts an exit at exactly now and an open entry (no exit)', () => {
    expect(validateCorrection({ ...base, clockOut: '2026-11-30T17:00:00Z' }, NOW).ok).toBe(true);
    expect(validateCorrection({ ...base, clockOut: null }, NOW)).toMatchObject({ ok: true, value: { clockOut: null } });
  });
  it.each([
    ['an exit one second in the future', { clockOut: '2026-11-30T17:00:01Z' }, 'future'],
    ['an entry in the future', { clockIn: '2026-12-01T00:00:00Z', clockOut: null }, 'future'],
    ['an exit at the entry time', { clockOut: '2026-11-30T13:00:00Z' }, 'order'],
    ['an exit before the entry', { clockOut: '2026-11-30T12:59:59Z' }, 'order'],
    ['a time without an offset', { clockIn: '2026-11-30T13:00:00' }, 'format'],
    ['an impossible date', { clockIn: '2026-02-30T13:00:00Z' }, 'format'],
    ['an empty reason', { reason: '   ' }, 'reason'],
    ['a reason of 201 characters', { reason: 'x'.repeat(201) }, 'reason'],
  ])('refuses %s (%s)', (_name, change, problem) => {
    expect(validateCorrection({ ...base, ...change }, NOW)).toMatchObject({ ok: false, problem });
  });
  it('accepts a reason of exactly 200 characters', () => {
    expect(validateCorrection({ ...base, reason: 'x'.repeat(200) }, NOW).ok).toBe(true);
  });
});

describe('isInstant', () => {
  it.each([
    ['2026-11-30T13:00:00Z', true],
    ['2026-11-30T13:00:00.123456+00:00', true],
    ['2026-11-30T08:00-05:00', true],
    ['2026-11-30 13:00', false],
    ['2026-13-01T00:00:00Z', false],
  ])('%s → %s', (text, expected) => {
    expect(isInstant(text)).toBe(expected);
  });
});

describe('attendance wall-clock times', () => {
  it('shows an instant in the business zone, not the device zone', () => {
    const ms = Date.parse('2026-11-04T03:06:00Z');
    expect(localClock(ms, 'America/Lima')).toBe('22:06');
    expect(localDateTime(ms, 'America/Lima')).toBe('2026-11-03 22:06');
    expect(localDateTime(ms, 'Asia/Tokyo')).toBe('2026-11-04 12:06');
  });

  it('reads a typed local time back to the instant', () => {
    expect(parseLocalDateTime('2026-11-03 22:06', 'America/Lima')).toBe('2026-11-04T03:06:00.000Z');
    expect(parseLocalDateTime('2026-11-03T22:06', 'America/Lima')).toBe('2026-11-04T03:06:00.000Z');
  });

  it('reads a time in the spring-forward gap as just after it, and a repeated time as the earlier one', () => {
    // 02:30 does not happen on 2026-03-08 in New York: 03:30 EDT = 07:30Z.
    expect(parseLocalDateTime('2026-03-08 02:30', 'America/New_York')).toBe('2026-03-08T07:30:00.000Z');
    // 01:30 happens twice on 2026-11-01: first in EDT (05:30Z).
    expect(parseLocalDateTime('2026-11-01 01:30', 'America/New_York')).toBe('2026-11-01T05:30:00.000Z');
  });

  it.each(['2026-02-30 10:00', '2026-11-03 24:00', '22:06', '2026-11-03 9:05', ''])('refuses %j', (text) => {
    expect(parseLocalDateTime(text, 'America/Lima')).toBeNull();
  });
});
