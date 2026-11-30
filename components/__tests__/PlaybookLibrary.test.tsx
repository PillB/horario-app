/**
 * PlaybookLibrary (CHG-110, red team): "Import all" sends the playbook's templates
 * in one call, and every import button is disabled until that call settles, so a
 * double tap cannot send the set twice. Before, each template was its own write.
 */
import React from 'react';
import renderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

import { PlaybookLibrary } from '../scheduler/PlaybookLibrary';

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

const importAllButtons = (tree: ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.accessibilityRole === 'button' && typeof n.props.accessibilityLabel === 'string'
    && n.props.accessibilityLabel.startsWith('Import all') && typeof n.props.onPress === 'function' && n.props.disabled !== undefined);
const importOneButtons = (tree: ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.accessibilityRole === 'button' && typeof n.props.accessibilityLabel === 'string'
    && n.props.accessibilityLabel.startsWith('Import this template') && n.props.disabled !== undefined);

describe('PlaybookLibrary', () => {
  it('sends a whole playbook in one call and ignores a second tap while it saves', async () => {
    let finish!: () => void;
    const onImportTemplates = jest.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    let tree!: ReactTestRenderer;
    act(() => { tree = renderer.create(<PlaybookLibrary onImportTemplates={onImportTemplates} />); });

    const first = importAllButtons(tree)[0];
    act(() => { first.props.onPress(); first.props.onPress(); });
    expect(onImportTemplates).toHaveBeenCalledTimes(1);
    // The restaurant opening playbook, as listed in the library.
    expect((onImportTemplates.mock.calls[0] as unknown[])[0]).toEqual([
      { name: 'Morning Prep', role: 'Kitchen', start: '06:00', end: '09:00', coverage: 2 },
      { name: 'Floor Open', role: 'Server', start: '09:00', end: '14:00', coverage: 3 },
      { name: 'Lunch Rush', role: 'Server', start: '11:00', end: '15:00', coverage: 4 },
    ]);

    // While it saves, every import button is disabled and says so to a screen reader.
    for (const button of [...importAllButtons(tree), ...importOneButtons(tree)]) {
      expect(button.props.disabled).toBe(true);
      expect(button.props.accessibilityState).toMatchObject({ disabled: true });
    }
    act(() => { importOneButtons(tree)[0].props.onPress(); });
    expect(onImportTemplates).toHaveBeenCalledTimes(1);

    await act(async () => { finish(); });
    expect(importAllButtons(tree).every((b) => b.props.disabled === false)).toBe(true);
    act(() => { importOneButtons(tree)[0].props.onPress(); });
    expect(onImportTemplates).toHaveBeenCalledTimes(2);
    expect((onImportTemplates.mock.calls[1] as unknown[])[0]).toEqual([{ name: 'Morning Prep', role: 'Kitchen', start: '06:00', end: '09:00', coverage: 2 }]);
  });
});
