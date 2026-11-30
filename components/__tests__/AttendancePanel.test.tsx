/**
 * Attendance on the roster step (CHG-111): the clock buttons show on today's
 * and yesterday's shifts only, a person on the clock elsewhere gets no second
 * clock in, and a correction is checked (and sent) in the business zone.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { AttendancePanel, ShiftClock } from '@/components/scheduler/AttendancePanel';
import type { AttendanceItem } from '@/hooks/useAttendance';
import { addDaysToKey, todayKey } from '@/utils/dateKeys';

jest.mock('@/contexts/LocaleContext', () => {
  const { en } = jest.requireActual('@/locales/en');
  const resolve = (path: string): unknown =>
    path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], en);
  return {
    useT: () => ({
      t: (path: string, params?: Record<string, string>) => {
        const value = resolve(path);
        if (typeof value !== 'string') return path;
        return params ? value.replace(/\{(\w+)\}/g, (whole, name: string) => params[name] ?? whole) : value;
      },
    }),
  };
});

const LIMA = 'America/Lima';
const W1 = '11111111-1111-4111-8111-111111111111';
const E1 = '44444444-4444-4444-8444-444444444444';

const entry = (over: Partial<AttendanceItem>): AttendanceItem => ({
  id: E1, accountId: 'acc', workerId: W1, rosterId: 's1', clockIn: '2026-11-02T13:04:00+00:00', clockOut: null, source: 'manager',
  correctedAt: null, createdBy: 'u', updatedBy: 'u', createdAt: '', updatedAt: '2026-11-02T13:04:00.5+00:00', ...over,
});

const attendanceWith = (entries: AttendanceItem[]) => ({
  entries,
  loading: false,
  loaded: true,
  error: null,
  truncated: false,
  refresh: jest.fn(async () => true),
  clockIn: jest.fn(async () => ({ success: true as const, entry: entries[0] })),
  clockOut: jest.fn(async () => ({ success: true as const, entry: entries[0] })),
  correct: jest.fn(async () => ({ success: true as const, entry: entries[0] })),
});

const render = (node: React.ReactElement) => {
  let tree: renderer.ReactTestRenderer | null = null;
  act(() => { tree = renderer.create(node); });
  return tree!;
};
const byId = (tree: renderer.ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props.testID === id && typeof n.type !== 'string');
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAllByType('Text' as never).map((n) => [n.props.children].flat().join(''));

describe('ShiftClock', () => {
  it.each([
    ['today', 0, true],
    ['yesterday (an overnight shift)', -1, true],
    ['two days ago', -2, false],
    ['tomorrow', 1, false],
  ])('shows Clock in on a shift of %s: %s', (_name, offset, shown) => {
    const date = addDaysToKey(todayKey(LIMA), offset as number);
    const tree = render(<ShiftClock shift={{ id: 's1', workerId: W1, date }} workerName="Ana" attendance={attendanceWith([])} timeZone={LIMA} />);
    expect(byId(tree, 'clock-in-s1').length > 0).toBe(shown);
  });

  it('offers Clock out (not Clock in) while the person is on this shift\'s clock, and says since when in the business zone', () => {
    const attendance = attendanceWith([entry({})]);
    const tree = render(<ShiftClock shift={{ id: 's1', workerId: W1, date: todayKey(LIMA) }} workerName="Ana" attendance={attendance} timeZone={LIMA} />);
    expect(byId(tree, 'clock-in-s1')).toEqual([]);
    act(() => { byId(tree, 'clock-out-s1')[0].props.onPress(); });
    expect(attendance.clockOut).toHaveBeenCalledWith(E1);
    // 13:04Z is 08:04 in Lima.
    expect(texts(tree)).toContain('On the clock since 08:04');
  });

  it('offers no clock in while the person is on the clock for another shift', () => {
    const attendance = attendanceWith([entry({ rosterId: 'other' })]);
    const tree = render(<ShiftClock shift={{ id: 's1', workerId: W1, date: todayKey(LIMA) }} workerName="Ana" attendance={attendance} timeZone={LIMA} />);
    expect(byId(tree, 'clock-in-s1')).toEqual([]);
    expect(byId(tree, 'clock-out-s1')).toEqual([]);
  });
});

describe('AttendancePanel correction', () => {
  const open = (attendance: ReturnType<typeof attendanceWith>) => {
    const tree = render(<AttendancePanel attendance={attendance} workers={[{ id: W1, name: 'Ana' }]} names={new Map([[W1, 'Ana']])} timeZone={LIMA} />);
    act(() => { byId(tree, `attendance-correct-${E1}`)[0].props.onPress(); });
    return tree;
  };
  const type = (tree: renderer.ReactTestRenderer, id: string, text: string) =>
    act(() => { tree.root.findAll((n) => n.props.testID === id && typeof n.props.onChangeText === 'function')[0].props.onChangeText(text); });
  const save = async (tree: renderer.ReactTestRenderer) => {
    await act(async () => { await byId(tree, `correct-save-${E1}`)[0].props.onPress(); });
  };

  it('starts from the stored times in the business zone and sends the typed ones as instants, keeping an untouched entry time as stored', async () => {
    const attendance = attendanceWith([entry({})]);
    const tree = open(attendance);
    const inField = tree.root.findAll((n) => n.props.testID === `correct-in-${E1}` && typeof n.props.onChangeText === 'function')[0];
    expect(inField.props.value).toBe('2026-11-02 08:04');
    type(tree, `correct-out-${E1}`, '2026-11-02 16:30');
    type(tree, `correct-reason-${E1}`, 'forgot to clock out');
    await save(tree);
    // 16:30 in Lima is 21:30Z; the entry time keeps its stored text (with its seconds).
    expect(attendance.correct).toHaveBeenCalledWith(E1, { clockIn: '2026-11-02T13:04:00+00:00', clockOut: '2026-11-02T21:30:00.000Z' }, 'forgot to clock out');
  });

  it.each([
    ['a time that is not YYYY-MM-DD HH:MM', '2026-11-02 4pm', 'x', 'Write each time as YYYY-MM-DD HH:MM.'],
    ['no reason', '2026-11-02 16:30', ' ', 'Write a reason, up to 200 characters.'],
    ['an exit before the entry', '2026-11-02 08:00', 'x', 'The exit must be after the entry.'],
  ])('refuses %s without sending it', async (_name, out, reason, message) => {
    const attendance = attendanceWith([entry({})]);
    const tree = open(attendance);
    type(tree, `correct-out-${E1}`, out);
    type(tree, `correct-reason-${E1}`, reason);
    await save(tree);
    expect(attendance.correct).not.toHaveBeenCalled();
    expect(byId(tree, `correct-error-${E1}`).map((n) => [n.props.children].flat().join('')).slice(0, 1)).toEqual([message]);
  });
});
