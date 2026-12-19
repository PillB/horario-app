/**
 * useUncoveredValue (CHG-147 review): the value and currency belong to the account that loaded them,
 * and the hook reloads on its reload signal (the Scheduler passes its focus count).
 */
import React, { useEffect } from 'react';
import renderer, { act } from 'react-test-renderer';

import { useUncoveredValue, type UseUncoveredValue } from '../useUncoveredValue';

type Res<T> = { ok: true; data: T } | { ok: false; error: string };
const mockLocations = jest.fn<Promise<Res<{ jurisdictionCode: string }[]>>, []>();
const mockValue = jest.fn<Promise<Res<{ value: number | null; currency: string | null }>>, []>();

jest.mock('@/services/locationService', () => ({
  listLocations: () => mockLocations(),
  getUncoveredValue: () => mockValue(),
  setUncoveredValue: jest.fn(),
}));

let state: UseUncoveredValue | null = null;
const Probe = ({ id, signal }: { id: string; signal: number }) => {
  const hook = useUncoveredValue(id, signal);
  useEffect(() => {
    state = hook;
  }, [hook]);
  return null;
};

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  state = null;
  mockLocations.mockReset();
  mockValue.mockReset();
});

it('shows nothing of the previous account after a switch, also when the new load fails', async () => {
  mockLocations.mockResolvedValue({ ok: true, data: [{ jurisdictionCode: 'PE' }] });
  mockValue.mockResolvedValue({ ok: true, data: { value: 150, currency: 'PEN' } });
  let root!: renderer.ReactTestRenderer;
  await act(async () => { root = renderer.create(<Probe id="acc-a" signal={0} />); });
  await flush();
  expect(state).toMatchObject({ loaded: true, currency: 'PEN', setting: { value: 150, currency: 'PEN' } });

  mockValue.mockResolvedValue({ ok: false, error: 'network down' });
  await act(async () => { root.update(<Probe id="acc-b" signal={0} />); });
  await flush();
  expect(state).toMatchObject({ loaded: false, currency: null, setting: null, error: 'network down' });
});

it('reloads on each new reload signal, so a value removed elsewhere disappears', async () => {
  mockLocations.mockResolvedValue({ ok: true, data: [{ jurisdictionCode: 'PE' }] });
  mockValue.mockResolvedValue({ ok: true, data: { value: 150, currency: 'PEN' } });
  let root!: renderer.ReactTestRenderer;
  await act(async () => { root = renderer.create(<Probe id="acc-a" signal={0} />); });
  await flush();
  expect(state?.setting).toEqual({ value: 150, currency: 'PEN' });

  mockValue.mockResolvedValue({ ok: true, data: { value: null, currency: null } });
  await act(async () => { root.update(<Probe id="acc-a" signal={1} />); });
  await flush();
  expect(mockValue).toHaveBeenCalledTimes(2);
  expect(state?.setting).toEqual({ value: null, currency: null });
});
