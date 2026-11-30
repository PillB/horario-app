/**
 * WorkerRemovalConfirm (F-11, CHG-109; CHG-110): the question asked before a person
 * with shifts is removed. Past shifts stay in history and the person becomes former
 * staff; upcoming shifts are removed. Shown under one row only.
 */
import React from 'react';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { WorkerRemovalConfirm } from '../scheduler/WorkerRemovalConfirm';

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

const mount = (pending: { workerId: string; name: string; upcoming: number; past: number } | null, workerId = 'w1') => {
  const onConfirm = jest.fn();
  const onCancel = jest.fn();
  let tree!: ReactTestRenderer;
  act(() => {
    tree = renderer.create(<WorkerRemovalConfirm pending={pending} workerId={workerId} onConfirm={onConfirm} onCancel={onCancel} />);
  });
  return { tree, onConfirm, onCancel };
};

describe('WorkerRemovalConfirm', () => {
  // CHG-110: a person who has worked is kept as former staff; only their upcoming shifts go.
  it('says the past shifts stay in history and the upcoming ones are removed', () => {
    const { tree, onConfirm, onCancel } = mount({ workerId: 'w1', name: 'Ana', upcoming: 3, past: 2 });
    const text = textOf(tree);
    expect(text).toContain('Remove Ana from the team?');
    expect(text).toContain('Ana has 2 past shift(s), they stay in history.');
    expect(text).toContain('Their 3 upcoming shift(s) will be removed.');
    expect(text).toContain('Ana moves to Former staff');
    expect(text).toContain('Move Ana to former staff');
    expect(text).not.toContain('cannot be undone');
    act(() => tree.root.findByProps({ testID: 'confirm-remove-worker-w1' }).props.onPress());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    act(() => tree.root.findByProps({ testID: 'cancel-remove-worker-w1' }).props.onPress());
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('leaves out the upcoming sentence when nothing upcoming goes', () => {
    const text = textOf(mount({ workerId: 'w1', name: 'Ana', upcoming: 0, past: 4 }).tree);
    expect(text).toContain('Ana has 4 past shift(s), they stay in history.');
    expect(text).not.toContain('upcoming shift(s) will be removed');
  });

  it('a person with upcoming shifts only is removed with them, and the button says so', () => {
    const { tree } = mount({ workerId: 'w1', name: 'Ana', upcoming: 2, past: 0 });
    const text = textOf(tree);
    expect(text).toContain('Ana has 2 upcoming shift(s) and no past ones. They are removed together with Ana.');
    expect(text).not.toContain('Former staff');
    expect(tree.root.findByProps({ testID: 'confirm-remove-worker-w1' }).props.accessibilityLabel).toBe('Remove Ana and 2 shift(s)');
  });

  it('shows nothing under another person\'s row, or with nothing pending', () => {
    expect(mount({ workerId: 'w1', name: 'Ana', upcoming: 1, past: 0 }, 'w2').tree.toJSON()).toBeNull();
    expect(mount(null).tree.toJSON()).toBeNull();
  });
});
