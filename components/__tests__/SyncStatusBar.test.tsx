/* eslint-disable import/first */
// QA 2026-12-15: the scheduler's bar is driven only by loading the stored lists, yet it said
// "Saving…", then "✓ Saved" and "Last saved 12:05" on every page load with nothing saved.

jest.mock('@/contexts/LocaleContext', () => {
  const { en } = jest.requireActual('@/locales/en');
  const lookup = (key: string): string =>
    key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en) as string;
  return { useT: () => ({ t: lookup }) };
});

import React from 'react';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { SyncStatusBar, type SyncStatus } from '@/components/SyncStatusBar';

function texts(status: SyncStatus, lastSyncedAt: number | null): string {
  let tree: ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(<SyncStatusBar status={status} lastSyncedAt={lastSyncedAt} />);
  });
  const json = JSON.stringify(tree?.toJSON());
  act(() => tree?.unmount());
  return json;
}

describe('SyncStatusBar wording', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('calls a load in progress loading, never saving', () => {
    const out = texts('saving', null);
    expect(out).toContain('Loading…');
    expect(out).not.toMatch(/sav/i);
  });

  it('calls a finished load up to date and the time last loaded, never saved', () => {
    const at = new Date(2026, 11, 15, 12, 5).getTime();
    const out = texts('saved', at);
    expect(out).toContain('Up to date');
    expect(out).toContain('Last loaded 12:05');
    expect(out).not.toMatch(/sav/i);
  });

  it('shows nothing before the first load finishes', () => {
    expect(texts('idle', null)).toBe('null');
  });
});

/**
 * Contrast of every text on its bar (CHG-154, found by the axe scan of the six-hourly round:
 * "Last loaded" was #6B7280 on #E5E7EB, 3.9:1, and "Loading…" white on the teal fill, 3.74:1).
 * The ratio is computed here with the WCAG 2.2 formula, independently of the component.
 */
describe('SyncStatusBar contrast (WCAG 1.4.3, 4.5:1 for 13 px text)', () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const flat = (style: unknown): Record<string, unknown> =>
    Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean).map(flat)) : ((style as Record<string, unknown>) ?? {});

  it.each(['idle', 'saving', 'saved', 'error'] as SyncStatus[])('every text in the %s bar is at least 4.5:1', (status) => {
    jest.useFakeTimers();
    let tree: ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<SyncStatusBar status={status} lastSyncedAt={new Date(2026, 11, 15, 12, 5).getTime()} errorMessage="x" />);
    });
    const root = tree!.toJSON() as renderer.ReactTestRendererJSON;
    const background = String(flat(root.props.style).backgroundColor).toUpperCase();
    const failing: string[] = [];
    const walk = (node: renderer.ReactTestRendererJSON | string) => {
      if (typeof node === 'string') return;
      const color = flat(node.props.style).color;
      if (node.type === 'Text' && typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) && ratio(color.toUpperCase(), background) < 4.5) {
        failing.push(`${[].concat(node.children as never).join('')}: ${color} on ${background} = ${ratio(color.toUpperCase(), background).toFixed(2)}:1`);
      }
      (node.children ?? []).forEach(walk);
    };
    walk(root);
    act(() => tree?.unmount());
    jest.useRealTimers();
    expect(background).toMatch(/^#[0-9A-F]{6}$/);
    expect(failing).toEqual([]);
  });
});
