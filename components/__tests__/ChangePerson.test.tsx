/* eslint-disable import/first */
/**
 * "Change person" under a shift (CHG-158). The list comes from `onLoad` (the rules are
 * tested in services/__tests__/replacements.test.ts); here: what the manager sees and
 * what a press saves.
 */
jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/contexts/LocaleContext', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { en } = require('@/locales/en');
  const resolve = (obj: unknown, path: string): unknown =>
    path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown> | undefined)?.[k], obj);
  const t = (key: string, params?: Record<string, string>) => {
    const out = resolve(en, key);
    let text = typeof out === 'string' ? out : `MISSING:${key}`;
    if (params) Object.entries(params).forEach(([k, v]) => { text = text.replace(`{${k}}`, v); });
    return text;
  };
  return { useT: () => ({ t, langCode: 'en', locale: en, setLanguage: () => {}, isLoading: false }) };
});

import React from 'react';
import renderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

import { ChangePerson, ChangePersonSlot } from '@/components/scheduler/ChangePerson';
import type { ReplacementOption } from '@/services/replacements';
import type { Worker } from '@/types/scheduler';
import type { Shift } from '@/utils/schedulerMetrics';

const person = (id: string, name: string): Worker => ({ id, displayId: id, name, role: 'Barista', skills: [], availability: [] });
const shift: Shift & { worker: { name: string }; template: { role: string } } = {
  id: 's1', date: '2027-01-04', workerId: 'ana', templateId: 'am', location: '', status: 'Published',
  worker: { name: 'Ana' }, template: { role: 'Barista' },
};
const options: ReplacementOption[] = [
  { worker: person('cruz', 'Cruz'), reason: null, weekHours: 0 },
  { worker: person('ben', 'Ben'), reason: null, weekHours: 7.5 },
  { worker: person('dora', 'Dora'), reason: 'min_rest', weekHours: 16 },
];

const textOf = (node: ReactTestInstance | string): string => (typeof node === 'string' ? node : node.children.map(textOf).join(''));
const press = (tree: ReactTestRenderer, id: string) =>
  tree.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === 'function')[0].props.onPress();
const has = (tree: ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props.testID === id).length > 0;

async function open(onChange = jest.fn().mockResolvedValue({ success: true }), load = jest.fn().mockResolvedValue({ ok: true, options })) {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = renderer.create(<ChangePerson shift={shift} onLoad={load} onChange={onChange} />); });
  await act(async () => { press(tree, 'change-person-s1'); });
  return { tree, onChange, load };
}

describe('ChangePerson', () => {
  it('lists who can take it with their hours, and who cannot with the reason', async () => {
    const { tree, load } = await open();
    expect(load).toHaveBeenCalledWith(shift);
    const text = textOf(tree.root);
    expect(text).toContain('Who can take this shift?');
    expect(text).toContain('CruzCan take it · 0 h this week');
    expect(text).toContain('BenCan take it · 7.5 h this week');
    expect(text).toContain('DoraWould not get the minimum rest between shifts');
    expect(text).toContain('both people get a message');
    expect(text).not.toContain('MISSING');
    // Dora cannot be pressed.
    expect(has(tree, 'change-person-off-dora')).toBe(true);
    expect(tree.root.findAll((n) => n.props.testID === 'change-person-pick-dora')).toHaveLength(0);
  });

  it('saves the person pressed and closes the list', async () => {
    const { tree, onChange } = await open();
    await act(async () => { press(tree, 'change-person-pick-ben'); });
    expect(onChange.mock.calls).toEqual([['s1', 'ben']]);
    expect(has(tree, 'change-person-list-s1')).toBe(false);
  });

  it('checks again on the press: a person who can no longer take it is not saved, and the list says why (Codex review, PR 104)', async () => {
    const after = options.map((o) => (o.worker.id === 'ben' ? { ...o, reason: 'min_rest' as const } : o));
    const load = jest.fn().mockResolvedValueOnce({ ok: true, options }).mockResolvedValue({ ok: true, options: after });
    const { tree, onChange } = await open(undefined, load);
    await act(async () => { press(tree, 'change-person-pick-ben'); });
    expect(onChange).not.toHaveBeenCalled();
    expect(textOf(tree.root)).toContain('Ben can no longer take this shift. The list is up to date now.');
    expect(has(tree, 'change-person-off-ben')).toBe(true);
    await act(async () => { press(tree, 'change-person-pick-cruz'); });
    expect(onChange.mock.calls).toEqual([['s1', 'cruz']]);
  });

  it('keeps the list open when the save is refused', async () => {
    const { tree } = await open(jest.fn().mockResolvedValue({ success: false }));
    await act(async () => { press(tree, 'change-person-pick-ben'); });
    expect(has(tree, 'change-person-list-s1')).toBe(true);
  });

  it('says nobody can take it, with the role', async () => {
    const { tree } = await open(undefined, jest.fn().mockResolvedValue({ ok: true, options: [options[2]] }));
    expect(textOf(tree.root)).toContain('Nobody else with the role "Barista" can take it');
  });

  it('shows the error when the days off could not be read', async () => {
    const { tree } = await open(undefined, jest.fn().mockResolvedValue({ ok: false, error: 'offline' }));
    expect(textOf(tree.root)).toContain('Could not check who can take it: offline');
  });
});

describe('ChangePersonSlot', () => {
  const render = (canManage: boolean | undefined) => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = renderer.create(<ChangePersonSlot canManage={canManage} shift={shift} onLoad={jest.fn()} onChange={jest.fn()} />);
    });
    return tree;
  };
  it('shows the button to a manager only (also while the role is unknown it stays hidden)', () => {
    expect(has(render(true), 'change-person-s1')).toBe(true);
    expect(has(render(false), 'change-person-s1')).toBe(false);
    expect(has(render(undefined), 'change-person-s1')).toBe(false);
  });
});
