/* eslint-disable import/first */
jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/contexts/LocaleContext', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { en } = require('@/locales/en');
  const resolve = (obj: unknown, path: string): unknown =>
    path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown> | undefined)?.[k], obj);
  const t = (key: string, params?: Record<string, string>) => {
    let out = resolve(en, key);
    if (typeof out !== 'string') out = key;
    let text = out as string;
    if (params) Object.entries(params).forEach(([k, v]) => { text = text.replace(`{${k}}`, v); });
    return text;
  };
  return { useT: () => ({ t, langCode: 'en', locale: en, setLanguage: () => {}, isLoading: false }) };
});

/**
 * CHG-124: the week's labor cost card on the roster step. What a manager reads:
 * the total, the base, each premium, and what is left out, never a silent gap.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { LaborCostCard, premiumLabel } from '@/components/scheduler/LaborCostCard';
import type { CostShift } from '@/services/labor/laborCost';
import type { Worker } from '@/types/scheduler';
import type { BusinessLocation } from '@/utils/locationValidation';

const MIAMI: BusinessLocation = {
  id: '00000000-0000-0000-0000-0000000000e1', name: 'Miami', countryCode: 'US', regionCode: null, cityCode: null,
  jurisdictionCode: 'US', timeZone: 'America/New_York', industry: 'retail', employerHeadcount: null, locationsCount: null,
  detectedHint: null, overrides: [], confirmedBy: 'u', confirmedAt: '2026-10-20T00:00:00Z',
};
const LIMA: BusinessLocation = { ...MIAMI, name: 'Lima', countryCode: 'PE', jurisdictionCode: 'PE', timeZone: 'America/Lima' };

const person = (id: string, name: string, hourlyRate: number | null): Worker => ({ id, displayId: id, name, role: 'Clerk', skills: [], availability: [], hourlyRate });
const shift = (id: string, date: string, w: Worker, start = '09:00', end = '17:00'): CostShift => ({
  id, date, workerId: w.id, templateId: `t-${start}`, location: '', status: 'Draft', worker: w,
  template: { id: `t-${start}`, name: 'T', role: 'Clerk', start, end, coverage: 1 },
});
const DAYS = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'];

const allText = (tree: renderer.ReactTestRenderer): string =>
  tree.root
    .findAll((n) => typeof n.type === 'string' && typeof n.props.children === 'string')
    .map((n) => n.props.children as string)
    .join('\n');

const render = (shifts: CostShift[], locations: BusinessLocation[] = [MIAMI]) => {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(<LaborCostCard visible shifts={shifts} locations={locations} locationsLoaded weekStart="2026-12-07" />);
  });
  return tree;
};

describe('LaborCostCard', () => {
  it('shows nothing with no shifts this week', () => {
    expect(render([]).toJSON()).toBeNull();
  });

  it('shows nothing to a member, even with shifts', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<LaborCostCard shifts={[shift('s', DAYS[0], person('a', 'Ana', 20))]} locations={[MIAMI]} locationsLoaded weekStart="2026-12-07" />);
    });
    expect(tree.toJSON()).toBeNull();
  });

  it('asks for hourly pay when nobody has it, and names who is missing', () => {
    const text = allText(render([shift('s', DAYS[0], person('l', 'Luis', null))]));
    expect(text).toContain("Add each person's hourly pay in the Team step");
    expect(text).toContain('Not in the total, no hourly pay yet: Luis (8 h).');
  });

  it('shows 48 h at $20 as $1,040: base $960 and overtime at 1.5× $80', () => {
    const ana = person('a', 'Ana', 20);
    const text = allText(render(DAYS.map((d, i) => shift(`s${i}`, d, ana))));
    expect(text).toContain('$1,040.00');
    expect(text).toContain('Base pay: $960.00 for 48 h');
    expect(text).toContain('Overtime at 1.5×: $80.00 (8 h)');
    expect(text).toContain('Employer contributions, bonuses and benefits are not included.');
  });

  it('prices Peru in soles and lists the unpriced overtime hours', () => {
    const rosa = person('r', 'Rosa', 7.5);
    const text = allText(render([shift('s', DAYS[0], rosa, '08:00', '18:00')], [LIMA]));
    expect(text).toMatch(/S\/\s?75\.00/);
    expect(text).toContain('Not priced: 2 h of daily overtime.');
  });

  it('labels every rule the cost can show, with the rule id as the last resort', () => {
    const t = (key: string, params?: Record<string, string>) => `${key}${params ? JSON.stringify(params) : ''}`;
    expect(premiumLabel('pay.overtime.1.5', t)).toBe('laborCost.rule.overtimeAt{"m":"1.5"}');
    expect(premiumLabel('night.premium', t)).toBe('laborCost.rule.night');
    expect(premiumLabel('something.new', t)).toBe('something.new');
  });
});
