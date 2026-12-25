/* eslint-disable import/first */
// QA U3: the web HTML is rendered at build time, so the bar's first render
// must not depend on the clock or the time zone (React hydration error #418).

jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/hooks/useHasMounted', () => ({ useHasMounted: jest.fn(() => true) }));
jest.mock('@/contexts/LocaleContext', () => ({
  useT: () => ({ t: (key: string) => (key === 'timezone.schedulingIn' ? 'Scheduling in:' : key) }),
}));

import React from 'react';
import { StyleSheet } from 'react-native';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { TimezoneBar, utcOffsetLabel } from '@/components/scheduler/TimezoneBar';
import { useHasMounted } from '@/hooks/useHasMounted';

const mockUseHasMounted = useHasMounted as jest.Mock;

function renderJson(timeZone?: string): string {
  let tree: ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(<TimezoneBar timeZone={timeZone} />);
  });
  const json = JSON.stringify(tree?.toJSON());
  act(() => tree?.unmount());
  return json;
}

describe('TimezoneBar', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    mockUseHasMounted.mockReset();
    mockUseHasMounted.mockReturnValue(true);
  });

  it('renders the same first (server) output at any time', () => {
    mockUseHasMounted.mockReturnValue(false);
    jest.setSystemTime(new Date('2026-10-20T16:28:00Z'));
    const first = renderJson();
    jest.setSystemTime(new Date('2026-12-31T23:59:00Z'));
    const second = renderJson();
    expect(first).toBe(second);
    expect(first).toContain('Scheduling in:');
    expect(first).not.toMatch(/\d{2}:\d{2}/);
  });

  it('shows the zone, date and time after mount', () => {
    jest.setSystemTime(new Date(2026, 9, 20, 16, 28));
    const json = renderJson();
    expect(json).toContain('16:28');
    expect(json).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  // CHG-144: the bar said "Scheduling in" the device's zone while the roster step and
  // auto-assign plan in the location's zone. Oracle: Lima is UTC-5 all year (no DST since
  // 1994); 2026-12-15T11:57Z is 06:57 on Tuesday 15 December there, and 2026-12-15T03:30Z
  // is still Monday 14 December, 22:30, in Lima.
  it("shows the business zone's name, offset, date and time, not the device's", () => {
    jest.setSystemTime(new Date('2026-12-15T11:57:00Z'));
    const json = renderJson('America/Lima');
    expect(json).toContain('America/Lima (UTC-5)');
    expect(json).toContain('06:57');
    jest.setSystemTime(new Date('2026-12-15T03:30:00Z'));
    const late = renderJson('America/Lima');
    expect(late).toContain('22:30');
    expect(late).toContain("Mon 14 Dec");
  });

  // CHG-161: on a phone the bar's six texts shrank into four narrow columns. It is now two whole
  // phrases that move to a second line; the browser test UX-1 measures it at 390 px.
  it('is two phrases, the zone and the time now, in a row that wraps', () => {
    jest.setSystemTime(new Date('2026-12-15T11:57:00Z'));
    let tree: ReactTestRenderer | undefined;
    act(() => { tree = renderer.create(<TimezoneBar timeZone="America/Lima" />); });
    const bar = tree!.toJSON() as unknown as { children: unknown[]; props: { style: object } };
    expect(bar.children).toHaveLength(2);
    expect(StyleSheet.flatten(bar.props.style)).toMatchObject({ flexWrap: 'wrap', minHeight: 44 });
    act(() => tree?.unmount());
  });

  it('labels half-hour offsets and daylight saving by the instant', () => {
    expect(utcOffsetLabel(Date.parse('2026-12-15T12:00:00Z'), 'Asia/Kolkata')).toBe('UTC+5:30');
    expect(utcOffsetLabel(Date.parse('2026-07-01T12:00:00Z'), 'America/New_York')).toBe('UTC-4');
    expect(utcOffsetLabel(Date.parse('2026-12-01T12:00:00Z'), 'America/New_York')).toBe('UTC-5');
    expect(utcOffsetLabel(Date.parse('2026-12-01T12:00:00Z'), 'UTC')).toBe('UTC+0');
  });

  it('falls back to the device zone for a zone the runtime does not know', () => {
    jest.setSystemTime(new Date(2026, 9, 20, 16, 28));
    expect(renderJson('Not/AZone')).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});
