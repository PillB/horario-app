/**
 * The staff Home and Scheduler (CHG-164), rendered with stored data answered by
 * the services. 2026-12-25 is a Friday. What must hold: a member sees their own
 * published shifts, the team's published week, their own recorded times, and no
 * button that writes the schedule or finding about a coworker.
 */
import React from 'react';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { StaffHome } from '../staff/StaffHome';
import { StaffSchedule } from '../staff/StaffSchedule';
import { es } from '@/locales/es';
import type { Viewer } from '@/utils/staffRequests';

const mockPush = jest.fn();
let mockFocus: (() => void)[] = [];
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useFocusEffect: (cb: () => void) => { mockFocus.push(cb); },
}));
jest.mock('@/components/PageTitle', () => ({ PageTitle: () => null }));
jest.mock('@/components/TourStep', () => ({ TourStep: ({ children }: { children: React.ReactNode }) => children }));
jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/hooks/useLocations', () => ({ useLocations: () => ({ locations: [], loading: false, loaded: true }) }));
jest.mock('@/utils/businessTimeZone', () => ({ getBusinessTimeZone: () => 'America/Lima' }));
jest.mock('@/contexts/LocaleContext', () => {
  const { es: spanish } = jest.requireActual('@/locales/es');
  const find = (path: string): unknown => path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], spanish);
  return {
    useT: () => ({
      langCode: 'es',
      t: (path: string, params?: Record<string, string>) => {
        const value = find(path);
        return typeof value === 'string' ? value.replace(/\{(\w+)\}/g, (_: string, k: string) => params?.[k] ?? `{${k}}`) : `MISSING:${path}`;
      },
    }),
  };
});

const shift = (id: string, date: string, workerId: string, templateId: string, status = 'Published') =>
  ({ id, date, workerId, templateId, status, location: '', accountId: 'acc', notified: false });
const ROSTER = [
  shift('ana-fri', '2026-12-25', 'ana', 'am'),
  shift('luis-fri', '2026-12-25', 'luis', 'pm'),
  shift('ana-draft', '2026-12-26', 'ana', 'pm', 'Draft'),
  shift('ana-next', '2026-12-29', 'ana', 'pm'),
];
const mockRoster = jest.fn();
const mockAttendance = jest.fn();
jest.mock('@/services/rosterService', () => ({
  fetchWorkers: async () => ({ ok: true, truncated: false, data: [{ id: 'ana', name: 'Ana', role: 'Barista' }, { id: 'luis', name: 'Luis', role: 'Barista' }] }),
  fetchShiftTemplates: async () => ({ ok: true, truncated: false, data: [
    { id: 'am', name: 'Mañana', role: 'Barista', startTime: '07:00', endTime: '14:00', coverage: 1 },
    { id: 'pm', name: 'Tarde', role: 'Barista', startTime: '14:00', endTime: '21:00', coverage: 1 },
  ] }),
  fetchRoster: (range: { fromDate: string; toDate: string }) => mockRoster(range),
  fetchAttendance: (range: unknown) => mockAttendance(range),
}));

const LINKED: Viewer = { userId: 'u', canManage: false, worker: { id: 'ana', name: 'Ana', role: 'Barista', archived: false }, claim: null };

/** Every text on the page, in order, as the reader sees it. */
const texts = (tree: ReactTestRenderer): string[] =>
  tree.root.findAll((n) => typeof n.type === 'string' && typeof n.props.children === 'string').map((n) => n.props.children as string);
const has = (tree: ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props.testID === id).length > 0;
const within = (tree: ReactTestRenderer, id: string) => {
  const [node] = tree.root.findAll((n) => n.props.testID === id && typeof n.type === 'string');
  if (!node) throw new Error(`No ${id} on the page: ${texts(tree).join(' | ')}`);
  return node.findAll((n) => typeof n.type === 'string' && typeof n.props.children === 'string').map((n) => n.props.children as string);
};
const press = async (tree: ReactTestRenderer, id: string) => {
  const [node] = tree.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === 'function');
  if (!node) throw new Error(`Nothing to press at ${id}: ${texts(tree).join(' | ')}`);
  await act(async () => { node.props.onPress(); });
};
const render = async (element: React.ReactElement) => {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = renderer.create(element); });
  return tree;
};

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-25T15:00:00Z'), doNotFake: ['queueMicrotask', 'nextTick'] });
  mockPush.mockClear();
  mockFocus = [];
  // As the server: only the dates asked for.
  mockRoster.mockReset().mockImplementation(async ({ fromDate, toDate }) => ({ ok: true, truncated: false, data: ROSTER.filter((s) => s.date >= fromDate && s.date <= toDate) }));
  mockAttendance.mockReset().mockResolvedValue({ ok: true, truncated: false, data: [] });
});
afterEach(() => jest.useRealTimers());

describe('StaffHome', () => {
  it('shows the person their own published shifts of this week and next, and no draft or coworker', async () => {
    const tree = await render(<StaffHome accountId="acc" viewer={LINKED} />);
    expect(within(tree, 'my-this-week')).toEqual(['Esta semana', 'Hoy, viernes, 25 dic', '07:00 a 14:00', 'Mañana']);
    expect(within(tree, 'my-next-week')).toEqual(['Próxima semana', 'martes, 29 dic', '14:00 a 21:00', 'Tarde']);
    expect(texts(tree)).not.toContain('Luis');
    act(() => tree.unmount());
  });

  it('has none of the manager’s Home: gaps, setup, team card', async () => {
    const tree = await render(<StaffHome accountId="acc" viewer={LINKED} />);
    for (const text of [es.home.staffingGaps.title, es.home.invite.title, es.home.quickActions.title]) expect(texts(tree)).not.toContain(text);
    expect(has(tree, 'home-add-people')).toBe(false);
    act(() => tree.unmount());
  });

  it('asks an unlinked person to choose their name, and says when a manager still has to confirm it', async () => {
    const unlinked = await render(<StaffHome accountId="acc" viewer={{ ...LINKED, worker: null }} />);
    await press(unlinked, 'staff-link-me');
    expect(mockPush).toHaveBeenCalledWith('/profile');
    expect(mockRoster).not.toHaveBeenCalled();
    act(() => unlinked.unmount());
    const claim = { id: 'c', workerId: 'ana', userId: 'u', status: 'pending' } as unknown as Viewer['claim'];
    const waiting = await render(<StaffHome accountId="acc" viewer={{ ...LINKED, worker: null, claim }} />);
    expect(texts(waiting)).toContain(es.staff.home.waiting);
    expect(has(waiting, 'staff-link-me')).toBe(false);
    act(() => waiting.unmount());
  });

  it('says a failed load failed, and a retry shows the shifts', async () => {
    mockRoster.mockResolvedValueOnce({ ok: false, error: 'Sin conexión' });
    const tree = await render(<StaffHome accountId="acc" viewer={LINKED} />);
    expect(texts(tree).join(' ')).toContain('Sin conexión');
    expect(has(tree, 'my-this-week')).toBe(false); // not "no shifts for you"
    await press(tree, 'staff-retry');
    expect(within(tree, 'my-this-week')).toContain('07:00 a 14:00');
    act(() => tree.unmount());
  });
});

describe('the business’s day and full lists (review of PR 105)', () => {
  // Sunday 27 December 20:00 in Lima is Monday 28 December in UTC, where this suite's device is.
  const sundayNight = new Date('2026-12-28T01:00:00Z');

  it('keeps Sunday’s shift while it is still Sunday at the business, on Home and in the week', async () => {
    jest.setSystemTime(sundayNight);
    mockRoster.mockImplementation(async ({ fromDate, toDate }) => ({
      ok: true, truncated: false, data: [shift('ana-sun', '2026-12-27', 'ana', 'pm')].filter((s) => s.date >= fromDate && s.date <= toDate),
    }));
    const home = await render(<StaffHome accountId="acc" viewer={LINKED} />);
    expect(within(home, 'my-this-week')).toContain('Hoy, domingo, 27 dic');
    act(() => home.unmount());
    const week = await render(<StaffSchedule accountId="acc" viewer={LINKED} />);
    expect(within(week, 'staff-day-2026-12-27')).toContain('Ana · tú');
    act(() => week.unmount());
  });

  it('says when a list was cut at the page limit', async () => {
    mockRoster.mockResolvedValue({ ok: true, truncated: true, data: [ROSTER[0]] });
    const home = await render(<StaffHome accountId="acc" viewer={LINKED} />);
    expect(texts(home)).toContain(es.scheduler.sync.truncated);
    act(() => home.unmount());
  });
});

describe('StaffSchedule', () => {
  it('shows the team’s published week with the reader’s own shift marked in words', async () => {
    const tree = await render(<StaffSchedule accountId="acc" viewer={LINKED} />);
    expect(within(tree, 'staff-day-2026-12-25')).toEqual(['viernes, 25 dic', 'Ana · tú', '07:00 a 14:00', 'Mañana', 'Luis', '14:00 a 21:00', 'Tarde']);
    expect(within(tree, 'staff-day-2026-12-26')).toEqual(['sábado, 26 dic', 'Sin turnos']); // Ana's draft stays the manager's
    act(() => tree.unmount());
  });

  it('offers nothing that writes: its only buttons are the week arrows', async () => {
    const tree = await render(<StaffSchedule accountId="acc" viewer={LINKED} />);
    const buttons = new Set(tree.root.findAll((n) => typeof n.props.onPress === 'function').map((n) => n.props.testID));
    expect([...buttons].sort()).toEqual(['week-picker-next', 'week-picker-prev']);
    act(() => tree.unmount());
  });

  it('never shows one week’s shifts under another week, whichever answer comes last', async () => {
    const tree = await render(<StaffSchedule accountId="acc" viewer={LINKED} />);
    const answers: ((value: unknown) => void)[] = [];
    mockRoster.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    await press(tree, 'week-picker-next');
    expect(texts(tree)).not.toContain(es.staff.schedule.dayEmpty); // still loading: not "no shifts" on each day of the new week
    await press(tree, 'week-picker-next');
    await act(async () => { answers[1]({ ok: true, truncated: false, data: [] }); });
    await act(async () => { answers[0]({ ok: true, truncated: false, data: [ROSTER[3]] }); });
    expect(texts(tree)).toContain(es.staff.schedule.empty);
    expect(has(tree, 'staff-shift-ana-next')).toBe(false);
    act(() => tree.unmount());
  });

  it('lists the recorded times of the shown week only, by the business’s clock', async () => {
    const entry = (id: string, clockIn: string, clockOut: string) => ({ id, workerId: 'ana', rosterId: null, clockIn, clockOut, correctedAt: null });
    mockAttendance.mockResolvedValue({ ok: true, truncated: false, data: [
      entry('sunday-before', '2026-12-21T03:00:00Z', '2026-12-21T04:00:00Z'), // Sunday 22:00 in Lima
      entry('friday', '2026-12-25T12:00:00Z', '2026-12-25T19:00:00Z'), // 07:00 to 14:00
    ] });
    const tree = await render(<StaffSchedule accountId="acc" viewer={LINKED} />);
    expect(has(tree, 'staff-time-friday')).toBe(true);
    expect(within(tree, 'staff-time-friday').join(' ')).toMatch(/viernes, 25 dic.*07:00.*14:00/);
    expect(has(tree, 'staff-time-sunday-before')).toBe(false);
    act(() => tree.unmount());
  });

  it('reloads when the reader comes back to the tab', async () => {
    const tree = await render(<StaffSchedule accountId="acc" viewer={LINKED} />);
    const before = mockRoster.mock.calls.length;
    const focus = mockFocus[0];
    await act(async () => { focus(); }); // the mount's own focus loads nothing more
    expect(mockRoster).toHaveBeenCalledTimes(before);
    await act(async () => { focus(); });
    expect(mockRoster).toHaveBeenCalledTimes(before + 1);
    act(() => tree.unmount());
  });
});
