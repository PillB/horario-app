/* eslint-disable import/first */
// CHG-138: the /admin health card shows alerts first, in words with every placeholder filled,
// and says plainly when the read failed. The translation stub uses the real English strings, so a
// placeholder the card forgets to pass shows up as "{name}" and fails here.
import { en } from '@/locales/en';

function lookup(key: string): string {
  const value = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en);
  return typeof value === 'string' ? value : key;
}
const mockT = (key: string, params?: Record<string, string>) =>
  lookup(key).replace(/\{(\w+)\}/g, (whole, name: string) => params?.[name] ?? whole);

jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/contexts/LocaleContext', () => ({ useT: () => ({ t: mockT }) }));
jest.mock('@/services/subscriptionService', () => ({ adminOpsHealth: jest.fn() }));

import React from 'react';

import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { OpsHealthCard } from '@/components/admin/OpsHealthCard';
import type { OpsHealth } from '@/server/opsHealth';
import { adminOpsHealth } from '@/services/subscriptionService';
import { PressableType } from '@/hooks/testUtils/hostTypes';

const mockLoad = adminOpsHealth as jest.Mock;

const health: OpsHealth = {
  days: 7,
  generated_at: '2026-12-12T00:00:00Z',
  events: { total: 120, businesses: 4, from_phones: 30 },
  solver: { runs: 25, failures: 3, failure_rate: 0.12, p95_wall_ms: 1800, by_reason: {} },
  forecast: { checks: 6, businesses: 2, planned_hit: 0.8333, mase: 0.91, naive_mase: 1.2 },
  crashes: { reports: 3, groups: [{ name: 'TypeError', message: 'x is undefined', frame: 'entry.js:10:4', platform: 'web', reports: 3, businesses: 2, last_seen: '2026-12-11T00:00:00Z' }] },
  activation: { accounts_started: 5, accounts_published: 3, within_15_min: 2, median_minutes: 11 },
};

async function mount(): Promise<ReactTestRenderer> {
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    tree = renderer.create(<OpsHealthCard />);
  });
  return tree as ReactTestRenderer;
}
const text = (tree: ReactTestRenderer) => JSON.stringify(tree.toJSON());

describe('OpsHealthCard', () => {
  beforeEach(() => mockLoad.mockReset());

  it('puts the alert first, as a percentage, and fills every placeholder', async () => {
    mockLoad.mockResolvedValue({ success: true, health, alerts: [{ code: 'solver_failures', value: 0.12, threshold: 0.05, sample: 25 }] });
    const tree = await mount();
    const out = text(tree);
    expect(mockLoad).toHaveBeenCalledWith(7);
    expect(out).toContain('The exact solver failed on 12 % of runs, above 5 %, over 25 runs.');
    expect(out).toContain('The plan covered 83.3 % of days');
    expect(out).toContain('2 businesses · 3 reports · web · entry.js:10:4');
    expect(out).not.toMatch(/\{[a-z]+\}/);
    expect(out.indexOf('The exact solver failed')).toBeLessThan(out.indexOf('Auto-schedule:'));
  });

  it('says nothing is above its threshold and shows a dash for missing numbers', async () => {
    mockLoad.mockResolvedValue({ success: true, health: { ...health, activation: { ...health.activation, median_minutes: null } }, alerts: [] });
    const out = text(await mount());
    expect(out).toContain('Nothing is above its threshold.');
    expect(out).toContain('Median — minutes');
  });

  it('shows the error from the server and reads again on Refresh', async () => {
    mockLoad.mockResolvedValueOnce({ success: false, error: 'Platform admins only' });
    const tree = await mount();
    expect(tree.root.findByProps({ testID: 'ops-health-error' }).props.children).toBe('Platform admins only');
    mockLoad.mockResolvedValueOnce({ success: true, health, alerts: [] });
    const button = tree.root.findByType(PressableType);
    expect(button.props.accessibilityLabel).toBe('Refresh');
    expect(button.props.accessibilityHint).toBeTruthy();
    await act(async () => {
      button.props.onPress();
    });
    expect(mockLoad).toHaveBeenCalledTimes(2);
    expect(text(tree)).toContain('Nothing is above its threshold.');
  });
});
