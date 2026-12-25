/**
 * useChangePerson (CHG-158): the stored days off of the shift's date and its location's
 * rules reach the list; a failed days-off read is an error, never "nobody is off".
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { useChangePerson } from '@/hooks/useChangePerson';
import type { Worker } from '@/types/scheduler';
import type { Shift, ShiftTemplate } from '@/utils/schedulerMetrics';

const mockFetchDaysOffOn = jest.fn();
jest.mock('@/hooks/useTimeOff', () => ({ fetchDaysOffOn: (dates: string[]) => mockFetchDaysOffOn(dates) }));

const allWeek = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => ({ day, from: '00:00', to: '23:59' }));
const person = (id: string): Worker => ({ id, displayId: id, name: id, role: 'Cook', skills: [], availability: allWeek });
const am: ShiftTemplate = { id: 'am', name: 'AM', role: 'Cook', start: '07:00', end: '15:00', coverage: 1 };
const sick: Shift = { id: 's1', date: '2027-01-04', workerId: 'ana', templateId: 'am', location: '', status: 'Draft' };

function setup() {
  const updateShift = jest.fn().mockResolvedValue({ success: true, shift: {} });
  let api!: ReturnType<typeof useChangePerson>;
  function Host() {
    api = useChangePerson({
      getRoster: () => [sick], workers: [person('ana'), person('ben'), person('cruz')], templates: [am],
      locations: [], pickedLocation: null, updateShift,
    });
    return null;
  }
  act(() => { renderer.create(<Host />); });
  return { api: () => api, updateShift };
}

describe('useChangePerson', () => {
  beforeEach(() => mockFetchDaysOffOn.mockReset());

  it('reads the days off of the shift date and marks who is off', async () => {
    mockFetchDaysOffOn.mockResolvedValue({ ok: true, daysOff: [{ workerId: 'ben', date: '2027-01-04' }] });
    const { api } = setup();
    let loaded!: Awaited<ReturnType<ReturnType<typeof useChangePerson>['loadOptions']>>;
    await act(async () => { loaded = await api().loadOptions(sick); });
    expect(mockFetchDaysOffOn).toHaveBeenCalledWith(['2027-01-04']);
    expect(loaded.ok && loaded.options.map((o) => [o.worker.id, o.reason])).toEqual([['cruz', null], ['ben', 'no_availability']]);
  });

  it('returns the read error instead of a list', async () => {
    mockFetchDaysOffOn.mockResolvedValue({ ok: false, error: 'offline' });
    const { api } = setup();
    let loaded: unknown;
    await act(async () => { loaded = await api().loadOptions(sick); });
    expect(loaded).toEqual({ ok: false, error: 'offline' });
  });

  it('saves only the new person', async () => {
    const { api, updateShift } = setup();
    await act(async () => { await api().changePerson('s1', 'cruz'); });
    expect(updateShift.mock.calls).toEqual([['s1', { workerId: 'cruz' }]]);
  });
});
