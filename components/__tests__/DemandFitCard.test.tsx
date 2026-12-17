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

/** CHG-142: staffing against demand on the roster step, in the words a manager reads. */
import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { DemandFitCard } from '@/components/scheduler/DemandFitCard';
import type { ShiftTemplate } from '@/utils/schedulerMetrics';

const MON = '2026-12-14';
const templates: ShiftTemplate[] = [
  { id: 'short', name: 'Short', role: 'Cook', start: '11:00', end: '15:30', coverage: 1 },
];

const textOf = (tree: renderer.ReactTestRenderer, testID: string): string | null => {
  const found = tree.root.findAll((n) => n.props.testID === testID && typeof n.type !== 'string');
  if (found.length === 0) return null;
  const children = found[0].props.children;
  return Array.isArray(children) ? children.join('') : String(children);
};

const render = (props: Partial<React.ComponentProps<typeof DemandFitCard>>) => {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <DemandFitCard visible targets={[]} shifts={[]} templates={templates} weekStart={MON} {...props} />,
    );
  });
  return tree;
};

describe('DemandFitCard', () => {
  it('says how many shifts are above the demand and the least hours they take', () => {
    const tree = render({
      targets: [{ date: MON, role: 'Cook', required: 1 }, { date: '2026-12-15', role: 'Cook', required: 1 }],
      shifts: [{ date: MON, templateId: 'short' }, { date: MON, templateId: 'short' }],
    });
    expect(textOf(tree, 'demand-fit-above')).toBe('Shifts above the demand: 1 (at least 4.5 h of work)');
    expect(textOf(tree, 'demand-fit-below')).toBe('Positions of the demand still open: 1');
    expect(textOf(tree, 'demand-fit-match')).toBeNull();
  });

  it('says the roster matches when nothing is above or below', () => {
    const tree = render({ targets: [{ date: MON, role: 'Cook', required: 1 }], shifts: [{ date: MON, templateId: 'short' }] });
    expect(textOf(tree, 'demand-fit-match')).toBe('The roster matches the demand on every day and role that has demand stored.');
  });

  it('asks for demand when the week has shifts and none is stored, instead of calling it a match', () => {
    const tree = render({ shifts: [{ date: MON, templateId: 'short' }] });
    expect(textOf(tree, 'demand-fit-no-demand')).toContain('Add it in the Demand step');
    expect(textOf(tree, 'demand-fit-match')).toBeNull();
  });

  it('renders nothing for a member or an empty week', () => {
    const member = render({ visible: false, targets: [{ date: MON, role: 'Cook', required: 1 }] });
    expect(member.toJSON()).toBeNull();
    const empty = render({});
    expect(empty.toJSON()).toBeNull();
  });
});
