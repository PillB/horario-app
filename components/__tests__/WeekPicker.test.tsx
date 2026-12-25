/* eslint-disable import/first */
/**
 * One week for the roster step (CHG-157, UX walkthrough 2026-12-20): the picker
 * moves a week at a time and back to this week, and the list shows the chosen
 * week by day and start time. Before, the list showed the next shifts from
 * today whatever week the cards above it showed.
 */
jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/hooks/useHasMounted', () => ({ useHasMounted: () => true }));
jest.mock('@/contexts/LocaleContext', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { en } = require('@/locales/en');
  const resolve = (obj: unknown, path: string): unknown =>
    path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown> | undefined)?.[k], obj);
  const t = (key: string, params?: Record<string, string>) => {
    const out = resolve(en, key);
    let text = typeof out === 'string' ? out : key;
    if (params) Object.entries(params).forEach(([k, v]) => { text = text.replace(`{${k}}`, v); });
    return text;
  };
  return { useT: () => ({ t, langCode: 'en', locale: en, setLanguage: () => {}, isLoading: false }) };
});
jest.mock('@/services/rosterService', () => ({
  fetchPendingMessages: jest.fn().mockResolvedValue({ messages: [], error: null }),
  confirmMessageSent: jest.fn(),
  dismissMessage: jest.fn(),
}));

import React from 'react';
import renderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

import { RosterSection } from '@/components/scheduler/RosterSection';
import { WeekPicker, weekRangeLabel } from '@/components/scheduler/WeekPicker';
import type { Worker } from '@/types/scheduler';
import type { Shift, ShiftTemplate } from '@/utils/schedulerMetrics';

const textOf = (node: ReactTestInstance | string): string => (typeof node === 'string' ? node : node.children.map(textOf).join(''));
const byTestId = (tree: ReactTestRenderer, id: string) =>
  tree.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === 'function')[0];

describe('WeekPicker', () => {
  const render = (weekStart: string, today: string, onChange: jest.Mock) => {
    let tree!: ReactTestRenderer;
    act(() => { tree = renderer.create(<WeekPicker weekStart={weekStart} today={today} onChange={onChange} />); });
    return tree;
  };

  it('moves one week back and forward across the year end', () => {
    const onChange = jest.fn();
    const tree = render('2026-12-28', '2026-12-24', onChange);
    act(() => { byTestId(tree, 'week-picker-next').props.onPress(); });
    act(() => { byTestId(tree, 'week-picker-prev').props.onPress(); });
    expect(onChange.mock.calls).toEqual([['2027-01-04'], ['2026-12-21']]);
  });

  it('names next week and offers to go back to this week', () => {
    const onChange = jest.fn();
    const tree = render('2026-12-28', '2026-12-24', onChange);
    expect(textOf(tree.root)).toContain('Next week');
    act(() => { byTestId(tree, 'week-picker-current').props.onPress(); });
    expect(onChange.mock.calls).toEqual([['2026-12-21']]);
  });

  it('shows no "This week" button on this week', () => {
    const tree = render('2026-12-21', '2026-12-24', jest.fn());
    expect(byTestId(tree, 'week-picker-current')).toBeUndefined();
    expect(textOf(tree.root)).toContain('This week');
  });

  it('writes the range Monday to Sunday with the year once', () => {
    expect(weekRangeLabel('2026-12-28', 'en-US')).toBe('Dec 28 – Jan 3, 2027');
  });
});

describe('RosterSection list follows the chosen week', () => {
  const ana: Worker = { id: 'w-ana', displayId: 'W-1', name: 'Ana', role: 'Cook', skills: [], availability: [], phone: null };
  const ben: Worker = { id: 'w-ben', displayId: 'W-2', name: 'Ben', role: 'Cook', skills: [], availability: [], phone: null };
  const am: ShiftTemplate = { id: 't-am', name: 'AM', role: 'Cook', start: '07:00', end: '15:00', coverage: 1 };
  const pm: ShiftTemplate = { id: 't-pm', name: 'PM', role: 'Cook', start: '13:00', end: '21:00', coverage: 1 };
  type RosterShift = Shift & { template?: ShiftTemplate; worker?: Worker };
  const shift = (id: string, date: string, worker: Worker, template: ShiftTemplate): RosterShift => ({
    id, date, workerId: worker.id, templateId: template.id, location: '', status: 'Draft', notified: false, template, worker,
  });
  // Stored out of order; week of 2027-01-04 and the week after.
  const shifts = [
    shift('s-tue-am', '2027-01-05', ana, am),
    shift('s-mon-pm', '2027-01-04', ben, pm),
    shift('s-next', '2027-01-11', ana, am),
    shift('s-mon-am', '2027-01-04', ana, am),
  ];
  const listed = (tree: ReactTestRenderer) => [...new Set(
    tree.root.findAll((n) => typeof n.props.testID === 'string' && n.props.testID.startsWith('publish-shift-') && typeof n.props.onPress === 'function')
      .map((n) => n.props.testID.replace('publish-shift-', '') as string))];

  it('lists only that week, by day and start time', async () => {
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        <RosterSection
          publishCelebration={{ badgeVisible: false, confettiBurst: false }}
          rosterByDate={shifts.reduce<Record<string, RosterShift[]>>((acc, s) => ({ ...acc, [s.date]: [...(acc[s.date] ?? []), s] }), {})}
          handlePublishShift={jest.fn()}
          handleUnpublishShift={jest.fn()}
          handleNotifyShift={jest.fn()}
          weekStart="2027-01-04"
          staffingGaps={[]}
          workers={[ana, ben]}
        />,
      );
    });
    expect(listed(tree)).toEqual(['s-mon-am', 's-mon-pm', 's-tue-am']);
  });
});
