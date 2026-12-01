/* eslint-disable import/first */
/** The line under the auto-assign gaps that says what the solver proved (CHG-113). */
jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));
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
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { ShortfallProofNote } from '@/components/scheduler/ShortfallProofNote';
import { en } from '@/locales/en';

const textOf = (tree: renderer.ReactTestRenderer) =>
  tree.root.findAllByProps({ testID: 'auto-assign-proof' }).map((n) => [n.props.children].flat().join(''))[0] ?? null;

describe('ShortfallProofNote (CHG-113)', () => {
  it('says the gaps are unavoidable when proven, and how many more may fit when open', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<ShortfallProofNote proof={{ kind: 'proven' }} />); });
    expect(textOf(tree)).toMatch(/^Checked: no schedule that keeps to the rules/);
    expect(textOf(tree)).toBe(en.scheduler.shifts.shortfallProven);
    act(() => { tree.update(<ShortfallProofNote proof={{ kind: 'open', more: 3 }} />); });
    expect(textOf(tree)).toContain('up to 3 more position(s)');
  });

  it('renders nothing when the solver proved nothing', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<ShortfallProofNote proof={null} />); });
    expect(tree.toJSON()).toBeNull();
  });
});
