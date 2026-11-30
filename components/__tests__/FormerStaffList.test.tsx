/**
 * FormerStaffList (CHG-110): people removed after they had worked, folded under
 * the team with Restore. Folded until opened; nothing at all when there are none.
 */
import React from 'react';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { FormerStaffList } from '../scheduler/FormerStaffList';

jest.mock('@/contexts/LocaleContext', () => {
  const { en } = jest.requireActual('@/locales/en');
  const resolve = (path: string): unknown =>
    path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], en);
  return {
    useT: () => ({
      t: (path: string, params?: Record<string, string>) => {
        const value = resolve(path);
        if (typeof value !== 'string') return path;
        return value.replace(/\{(\w+)\}/g, (_: string, k: string) => params?.[k] ?? `{${k}}`);
      },
    }),
  };
});

const textOf = (tree: ReactTestRenderer): string =>
  tree.root.findAll((n) => typeof n.props.children === 'string').map((n) => n.props.children as string).join(' | ');

const ZOE = { id: 'w3', name: 'Zoe', role: 'Cook', archivedAt: '2026-11-01T10:00:00.000Z' };
const ABE = { id: 'w4', name: 'Abe', role: 'Server', archivedAt: '2026-10-15T08:00:00.000Z' };

const mount = (formerWorkers: (typeof ZOE)[] | undefined, onRestore: ((id: string) => void) | undefined) => {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = renderer.create(<FormerStaffList formerWorkers={formerWorkers} onRestore={onRestore} />);
  });
  return tree;
};

describe('FormerStaffList', () => {
  it('shows a folded count, then each person with Restore when opened', () => {
    const onRestore = jest.fn();
    const tree = mount([ABE, ZOE], onRestore);
    expect(textOf(tree)).toContain('Former staff (2)');
    expect(tree.root.findAllByProps({ testID: 'restore-worker-w3' })).toHaveLength(0);
    const toggle = tree.root.findByProps({ testID: 'former-staff-toggle' });
    expect(toggle.props['aria-expanded']).toBe(false);

    act(() => toggle.props.onPress());
    expect(tree.root.findByProps({ testID: 'former-staff-toggle' }).props['aria-expanded']).toBe(true);
    const text = textOf(tree);
    expect(text).toContain('Zoe');
    expect(text).toContain('Cook · former staff since 2026-11-01');
    expect(text).toContain('Their past shifts stay in the history');
    const restore = tree.root.findByProps({ testID: 'restore-worker-w3' });
    expect(restore.props.accessibilityLabel).toBe('Restore Zoe to the team');
    act(() => restore.props.onPress());
    expect(onRestore).toHaveBeenCalledWith('w3');
  });

  it('shows nothing without former staff, or where restoring is not offered', () => {
    expect(mount([], jest.fn()).toJSON()).toBeNull();
    expect(mount(undefined, jest.fn()).toJSON()).toBeNull();
    expect(mount([ZOE], undefined).toJSON()).toBeNull();
  });
});
