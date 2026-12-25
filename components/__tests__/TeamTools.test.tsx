/**
 * TeamTools' Days off list after an approved time-off request (CHG-111 red-team
 * fix): the approval writes days off on the server, and the list on the same
 * step must show them without a page reload. The scheduler bumps `reloadSignal`
 * after an approval; TeamTools then loads the days off again from the proxy.
 */
import React from 'react';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { TeamTools } from '../scheduler/TeamTools';

const mockFetchTimeOff = jest.fn();
const mockUpsertTimeOff = jest.fn();
jest.mock('@/services/rosterService', () => ({
  ...jest.requireActual('@/services/rosterService'),
  fetchTimeOff: (...args: unknown[]) => mockFetchTimeOff(...args),
  upsertTimeOff: (...args: unknown[]) => mockUpsertTimeOff(...args),
}));
jest.mock('@/hooks/useTeamSetup', () => ({ useTeamSetup: () => ({ bulkImportWorkers: jest.fn(), exportWorkersCSV: jest.fn() }) }));
jest.mock('@/hooks/useAvailabilityGrid', () => ({ readStoredExceptions: async () => [], clearStoredExceptions: async () => {} }));
jest.mock('@/contexts/LocaleContext', () => ({
  useT: () => ({ t: (key: string, params?: Record<string, string>) => (params ? `${key} ${JSON.stringify(params)}` : key) }),
}));

const ANA = { id: 'w_ana', name: 'Ana' };
const dayOff = (date: string) => ({ id: `off-${date}`, accountId: 'acct', workerId: 'w_ana', date, reason: '' });

const textOf = (tree: ReactTestRenderer): string =>
  tree.root.findAll((n) => typeof n.props.children === 'string').map((n) => n.props.children as string).join(' | ');

it('loads the days off again when an approval elsewhere bumps reloadSignal', async () => {
  mockFetchTimeOff.mockResolvedValue({ ok: true, data: [dayOff('2027-02-01')], truncated: false });
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<TeamTools accountId="acct" workers={[ANA]} onImported={() => {}} reloadSignal={0} />);
  });
  expect(textOf(tree)).toContain('2027-02-01');
  expect(textOf(tree)).not.toContain('2027-02-02');

  // A manager approves Ana's request for 2 Feb in the requests panel.
  mockFetchTimeOff.mockResolvedValue({ ok: true, data: [dayOff('2027-02-01'), dayOff('2027-02-02')], truncated: false });
  await act(async () => {
    tree.update(<TeamTools accountId="acct" workers={[ANA]} onImported={() => {}} reloadSignal={1} />);
  });
  // Before: the list kept what it loaded on mount until the page was reloaded.
  expect(textOf(tree)).toContain('2027-02-02');
});

/**
 * CHG-154: Diego called in sick for Wednesday; the manager saved the day off and his published
 * Wednesday shift stayed with no word anywhere (UX walkthrough 2026-12-20, problem 3). Now the
 * step names the shifts still on that day, each with its own Remove, and Keep closes the notice.
 */
describe('a day off on a day with shifts', () => {
  beforeEach(() => {
    mockFetchTimeOff.mockResolvedValue({ ok: true, data: [], truncated: false });
    mockUpsertTimeOff.mockImplementation(async (row: { id: string; workerId: string; date: string; reason: string }) => ({
      success: true, timeOff: { accountId: 'acct', ...row },
    }));
  });

  const shifts = [
    { id: 's-pm', workerId: 'w_ana', date: '2027-02-03', template: 'Tarde barra', start: '14:00', end: '21:00', published: true },
    { id: 's-am', workerId: 'w_ana', date: '2027-02-03', template: 'Mañana barra', start: '07:00', end: '14:00', published: false },
    { id: 's-other', workerId: 'w_ana', date: '2027-02-04', template: 'Mañana barra', start: '07:00', end: '14:00', published: true },
  ];

  const saveDayOff = async (props: Partial<React.ComponentProps<typeof TeamTools>>) => {
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<TeamTools accountId="acct" workers={[ANA]} onImported={() => {}} {...props} />);
    });
    const dateInput = tree.root.findByProps({ testID: 'day-off-date' });
    await act(async () => { dateInput.props.onChangeText('2027-02-03'); });
    await act(async () => { tree.root.findByProps({ testID: 'day-off-add' }).props.onPress(); });
    return tree;
  };

  it('lists the day’s shifts, earliest first, with Remove for each; Keep closes it', async () => {
    const removed: string[] = [];
    const tree = await saveDayOff({ shifts, onRemoveShift: (id) => { removed.push(id); } });
    const notice = tree.root.findByProps({ testID: 'day-off-clash' });
    const lines = [...new Set(notice.findAll((n) => typeof n.props.children === 'string').map((n) => n.props.children as string))];
    expect(lines.filter((l) => l.startsWith('teamTools.dayOffClashShift'))).toEqual([
      'teamTools.dayOffClashShift {"template":"Mañana barra","start":"07:00","end":"14:00","status":"common.draft"}',
      'teamTools.dayOffClashShift {"template":"Tarde barra","start":"14:00","end":"21:00","status":"common.published"}',
    ]);
    await act(async () => { tree.root.findByProps({ testID: 'day-off-clash-remove-s-pm' }).props.onPress(); });
    expect(removed).toEqual(['s-pm']);
    await act(async () => { tree.root.findByProps({ testID: 'day-off-clash-keep' }).props.onPress(); });
    expect(tree.root.findAllByProps({ testID: 'day-off-clash' })).toEqual([]);
  });

  it('says nothing when the person has no shift that day', async () => {
    const tree = await saveDayOff({ shifts: shifts.filter((s) => s.date !== '2027-02-03') });
    expect(tree.root.findAllByProps({ testID: 'day-off-clash' })).toEqual([]);
  });
});
