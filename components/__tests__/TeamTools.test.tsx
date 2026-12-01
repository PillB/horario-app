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
jest.mock('@/services/rosterService', () => ({
  ...jest.requireActual('@/services/rosterService'),
  fetchTimeOff: (...args: unknown[]) => mockFetchTimeOff(...args),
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
