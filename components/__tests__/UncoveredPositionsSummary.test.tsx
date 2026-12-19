/* eslint-disable import/first */
// CHG-147 review: the Demand step's summary passes the Scheduler's focus count to the value hook,
// so a value set or removed in Analytics shows here after switching back.
jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/contexts/LocaleContext', () => ({ useT: () => ({ t: (k: string) => k, langCode: 'en' }) }));
jest.mock('@/contexts/IdentityContext', () => ({ useIdentity: () => ({ accountId: 'acc-a' }) }));
const mockHook = jest.fn();
jest.mock('@/hooks/useUncoveredValue', () => ({
  useUncoveredValue: (...args: unknown[]) => {
    mockHook(...args);
    return { setting: null, currency: null, loaded: false, error: null, saving: false, save: jest.fn() };
  },
}));

import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { UncoveredPositionsSummary } from '@/components/scheduler/UncoveredPositionsSummary';

const target = { date: '2026-12-21', role: 'Cook', required: 2 } as never;

it('reloads the stored value on each reload signal it is given', async () => {
  let root!: renderer.ReactTestRenderer;
  const el = (signal: number) => (
    <UncoveredPositionsSummary baselineTargets={[target]} currentTargets={[target]} roster={[]} shiftTemplates={[]} reloadSignal={signal} />
  );
  await act(async () => { root = renderer.create(el(0)); });
  await act(async () => { root.update(el(3)); });
  expect(mockHook).toHaveBeenLastCalledWith('acc-a', 3);
});
