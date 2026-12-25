/**
 * The roster step's week and the shift form's date stay together (CHG-157).
 * The first version used two effects; when the default week arrived in the
 * same commit as the form's own default date they moved each other back and
 * forth for ever (found by the scheduler screen test, which then hung).
 */
import React, { useEffect, useState } from 'react';
import renderer, { act } from 'react-test-renderer';

import { usePlanningWeek } from '@/hooks/usePlanningWeek';

jest.mock('@/utils/dateKeys', () => ({
  ...jest.requireActual('@/utils/dateKeys'),
  todayKey: () => '2026-12-24', // a Thursday: the default looks at next week
}));

type Probe = { weekStart: string; date: string; chooseWeek: (w: string) => void; setDate: (d: string) => void; renders: number };

// `fillOnMount`: the form fills its own date in an effect on mount, as the
// scheduler's handlers do (date in two days), in the same commit as the hook.
function setup(rosterLoaded: boolean, initialDate: string, fillOnMount?: string) {
  const probe: Probe = { weekStart: '', date: '', chooseWeek: () => {}, setDate: () => {}, renders: 0 };
  function Host({ loaded }: { loaded: boolean }) {
    const [date, setDate] = useState(initialDate);
    const week = usePlanningWeek([], loaded, { date, setDate });
    useEffect(() => { if (fillOnMount) setDate((prev) => prev || fillOnMount); }, []);
    probe.renders += 1;
    Object.assign(probe, { weekStart: week.weekStart, date, chooseWeek: week.chooseWeek, setDate });
    return null;
  }
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<Host loaded={rosterLoaded} />); });
  return { probe, load: () => act(() => { tree.update(<Host loaded />); }) };
}

describe('usePlanningWeek', () => {
  it('settles when the default week arrives while the form fills a date of this week', () => {
    const { probe } = setup(true, '', '2026-12-26');
    expect({ weekStart: probe.weekStart, date: probe.date }).toEqual({ weekStart: '2026-12-28', date: '2026-12-28' });
    expect(probe.renders).toBeLessThan(10);
  });

  it('moves the date to the Monday of a week picked later', () => {
    const { probe, load } = setup(true, '');
    load();
    act(() => { probe.chooseWeek('2027-01-13'); });
    expect({ weekStart: probe.weekStart, date: probe.date }).toEqual({ weekStart: '2027-01-11', date: '2027-01-11' });
  });

  it('follows a full date typed into another week, and ignores a half-typed one', () => {
    const { probe, load } = setup(true, '');
    load();
    act(() => { probe.setDate('2027-0'); });
    expect({ weekStart: probe.weekStart, date: probe.date }).toEqual({ weekStart: '2026-12-28', date: '2027-0' });
    act(() => { probe.setDate('2027-01-20'); });
    expect({ weekStart: probe.weekStart, date: probe.date }).toEqual({ weekStart: '2027-01-18', date: '2027-01-20' });
  });

  it('comes back to today when this week is picked', () => {
    const { probe, load } = setup(true, '');
    load();
    act(() => { probe.chooseWeek('2026-12-21'); });
    expect(probe.date).toBe('2026-12-24');
  });
});
