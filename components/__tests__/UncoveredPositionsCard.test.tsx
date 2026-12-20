/* eslint-disable import/first */
// CHG-147: the manager's form for the value of one open position.
jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/contexts/LocaleContext', () => {
  const { en } = jest.requireActual('@/locales/en');
  const lookup = (key: string, params?: Record<string, string>): string => {
    let val = key.split('.').reduce<unknown>((n, k) => (n as Record<string, unknown> | undefined)?.[k], en) as string;
    if (params) Object.entries(params).forEach(([k, v]) => { val = val.replace(`{${k}}`, v); });
    return val;
  };
  return { useT: () => ({ t: lookup, langCode: 'en' }) };
});

import React from 'react';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { UncoveredPositionsCard } from '@/components/analytics/UncoveredPositionsCard';
import type { UseUncoveredValue } from '@/hooks/useUncoveredValue';

const byTestID = (tree: ReactTestRenderer, id: string) =>
  tree.root.findAll((n) => n.props.testID === id && typeof n.type !== 'string')[0];
const hostText = (tree: ReactTestRenderer, id: string) =>
  tree.root.findAll((n) => n.props.testID === id && typeof n.type === 'string')[0]?.children.join('');

const valueHook = (over: Partial<UseUncoveredValue> = {}): UseUncoveredValue => ({
  setting: { value: null, currency: null },
  currency: 'PEN',
  loaded: true,
  error: null,
  saving: false,
  save: jest.fn(async () => null),
  ...over,
});

const mount = (value: UseUncoveredValue) => {
  let tree: ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(<UncoveredPositionsCard positions={4} hasDemand publishedShifts={6} value={value} canManage />);
  });
  return tree!;
};

const typeAndSave = async (tree: ReactTestRenderer, text: string) => {
  act(() => byTestID(tree, 'uncovered-value-edit').props.onPress());
  act(() => byTestID(tree, 'uncovered-value-input').props.onChangeText(text));
  await act(async () => { byTestID(tree, 'uncovered-value-save').props.onPress(); });
};

describe('UncoveredPositionsCard value form', () => {
  it('saves what the manager typed, read with either decimal mark, and closes', async () => {
    const value = valueHook();
    const tree = mount(value);
    await typeAndSave(tree, '1.250,5');
    expect(value.save).toHaveBeenCalledWith(1250.5);
    expect(byTestID(tree, 'uncovered-value-input')).toBeUndefined();
  });

  it('says what is wrong with an amount it cannot read, and saves nothing', async () => {
    const value = valueHook();
    const tree = mount(value);
    await typeAndSave(tree, 'S/ 100');
    expect(value.save).not.toHaveBeenCalled();
    expect(hostText(tree, 'uncovered-value-error')).toBe('Enter an amount above 0 and up to 1,000,000, with at most 2 decimals.');
  });

  it('keeps the form open with the server\'s sentence when the save is refused', async () => {
    const value = valueHook({ save: jest.fn(async () => 'currency must be PEN') });
    const tree = mount(value);
    await typeAndSave(tree, '150');
    expect(hostText(tree, 'uncovered-value-error')).toBe('currency must be PEN');
  });

  it('names the currency in the field, and offers Remove only once a value is set', () => {
    const tree = mount(valueHook({ setting: { value: 150, currency: 'PEN' } }));
    act(() => byTestID(tree, 'uncovered-value-edit').props.onPress());
    expect(byTestID(tree, 'uncovered-value-input').props.label).toBe('What one open position costs you (PEN)');
    expect(byTestID(tree, 'uncovered-value-input').props.value).toBe('150');
    expect(byTestID(tree, 'uncovered-value-clear')).toBeDefined();
    const fresh = mount(valueHook());
    act(() => byTestID(fresh, 'uncovered-value-edit').props.onPress());
    expect(byTestID(fresh, 'uncovered-value-clear')).toBeUndefined();
  });

  it('explains instead of offering the form when there is no single currency', () => {
    const tree = mount(valueHook({ currency: null }));
    expect(byTestID(tree, 'uncovered-value-edit')).toBeUndefined();
    expect(hostText(tree, 'uncovered-value-no-currency')).toContain('Add a location');
  });
});

describe('UncoveredPositionsCard count text', () => {
  const desc = (publishedShifts: number) => {
    let tree: ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<UncoveredPositionsCard positions={1} hasDemand publishedShifts={publishedShifts} value={valueHook()} canManage={false} />);
    });
    return hostText(tree!, 'analytics-uncovered-desc');
  };
  // The daily walk of 2026-12-20 showed "(1 published shifts)".
  it('says "1 published shift" for one, and the plural otherwise', () => {
    expect(desc(1)).toBe('Demand positions with nobody published on them (1 published shift).');
    expect(desc(0)).toBe('Demand positions with nobody published on them (0 published shifts).');
    expect(desc(6)).toBe('Demand positions with nobody published on them (6 published shifts).');
  });
});
