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
