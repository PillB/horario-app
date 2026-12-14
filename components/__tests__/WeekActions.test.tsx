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

import React from 'react';
import { Linking, Platform } from 'react-native';
import renderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

import { RosterSection } from '@/components/scheduler/RosterSection';
import { WeekActions, noticeDaysBefore } from '@/components/scheduler/WeekActions';
import { evaluateCompliance, type ComplianceShift } from '@/hooks/useCompliance';
import type { BusinessLocation } from '@/utils/locationValidation';

// Oracle for the labor check: Spain requires 12 h of rest between working days
// (Estatuto de los Trabajadores art. 34.3); 17:00–23:00 then 07:00 leaves 8 h.
const MADRID: BusinessLocation = {
  id: '00000000-0000-0000-0000-0000000000e1', name: 'Madrid Centro', countryCode: 'ES', regionCode: null, cityCode: null,
  jurisdictionCode: 'ES', timeZone: 'Europe/Madrid', industry: 'retail', employerHeadcount: null, locationsCount: null,
  detectedHint: null, overrides: [], confirmedBy: 'u', confirmedAt: '2026-10-20T00:00:00Z',
};
const ana = { id: 'w-ana', displayId: 'W-1', name: 'Ana', role: 'Clerk', skills: [], availability: [] };
const close = { id: 't-close', name: 'Close', role: 'Clerk', start: '17:00', end: '23:00', coverage: 1 };
const open = { id: 't-open', name: 'Open', role: 'Clerk', start: '07:00', end: '13:00', coverage: 1 };
const shift = (id: string, date: string, template: typeof open, status: 'Draft' | 'Published' = 'Draft'): ComplianceShift => ({
  id, date, workerId: ana.id, templateId: template.id, location: '', status, template, worker: ana,
});

// Monday 2026-11-02 to Sunday 2026-11-08 (CHG-111).
const WEEK = '2026-11-02';
const rested = [shift('s-mon', '2026-11-02', open), shift('s-wed', '2026-11-04', open), shift('s-fri', '2026-11-06', open, 'Published')];
const clopening = [shift('s-mon', '2026-11-02', close), shift('s-tue', '2026-11-03', open), shift('s-fri', '2026-11-06', open, 'Published')];

const byTestId = (tree: ReactTestRenderer, id: string): ReactTestInstance[] => tree.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === 'function');
const press = async (tree: ReactTestRenderer, id: string) => {
  const [node] = byTestId(tree, id);
  if (!node) throw new Error(`no pressable with testID ${id}`);
  await act(async () => {
    await node.props.onPress();
  });
};
const textOf = (tree: ReactTestRenderer, id: string): string => {
  const node = tree.root.findAll((n) => n.props.testID === id)[0];
  if (!node) return '';
  const collect = (n: ReactTestInstance | string): string => (typeof n === 'string' ? n : n.children.map(collect).join(''));
  return collect(node);
};

const render = (shifts: ComplianceShift[], onSetWeekStatus = jest.fn(async () => ({ success: true }))) => {
  const compliance = evaluateCompliance({ shifts, locations: [MADRID], locationsLoaded: true, weekStart: WEEK });
  let tree!: ReactTestRenderer;
  act(() => {
    tree = renderer.create(<WeekActions weekStart={WEEK} shifts={shifts} compliance={compliance} locations={[MADRID]} onSetWeekStatus={onSetWeekStatus} />);
  });
  return { tree, onSetWeekStatus };
};

describe('WeekActions: Publish week (CHG-110)', () => {
  it('names the count and publishes only the week\'s drafts in one call when the labor check is clean', async () => {
    const { tree, onSetWeekStatus } = render(rested);
    expect(textOf(tree, 'week-publish')).toBe('Publish 2 draft shifts');
    await press(tree, 'week-publish');
    expect(onSetWeekStatus.mock.calls).toEqual([[['s-mon', 's-wed'], 'Published', WEEK]]);
    expect(byTestId(tree, 'week-confirm-yes')).toEqual([]);
  });

  it('asks first when the week breaks a labor rule, naming the count, and publishes only on "Publish anyway"', async () => {
    const { tree, onSetWeekStatus } = render(clopening);
    await press(tree, 'week-publish');
    expect(onSetWeekStatus).not.toHaveBeenCalled();
    expect(textOf(tree, 'week-confirm')).toContain('Labor rule check: 1 violation(s). Publish anyway?');
    await press(tree, 'week-confirm-no');
    expect(onSetWeekStatus).not.toHaveBeenCalled();
    expect(byTestId(tree, 'week-confirm-yes')).toEqual([]);

    await press(tree, 'week-publish');
    await press(tree, 'week-confirm-yes');
    expect(onSetWeekStatus.mock.calls).toEqual([[['s-mon', 's-tue'], 'Published', WEEK]]);
  });

  it('says an empty week has no shifts, not that every shift is published', () => {
    const all = (tree: ReactTestRenderer): string => {
      const collect = (n: ReactTestInstance | string): string => (typeof n === 'string' ? n : n.children.map(collect).join(' '));
      return collect(tree.root);
    };
    const empty = all(render([]).tree);
    expect(empty).toContain('No shifts this week yet.');
    expect(empty).not.toContain('Every shift of this week is published.');
    expect(all(render([shift('s-fri', '2026-11-06', open, 'Published')]).tree)).toContain('Every shift of this week is published.');
  });

  it('shows why nothing was published when the request fails', async () => {
    const { tree } = render(rested, jest.fn(async () => ({ success: false, error: 'Nothing was changed: Not found' })));
    await press(tree, 'week-publish');
    expect(textOf(tree, 'week-error')).toBe('Nothing was changed: Not found');
  });

  it('unpublishes the published shifts of the week after a confirmation', async () => {
    const { tree, onSetWeekStatus } = render(rested);
    expect(textOf(tree, 'week-unpublish')).toBe('Unpublish week (1)');
    await press(tree, 'week-unpublish');
    expect(onSetWeekStatus).not.toHaveBeenCalled();
    await press(tree, 'week-confirm-yes');
    expect(onSetWeekStatus.mock.calls).toEqual([[['s-fri'], 'Draft', WEEK]]);
  });
});

describe('WeekActions: the notice the team gets after a publish (CHG-141)', () => {
  // WEEK is Monday 2026-11-02. Counted on a calendar: from Monday 2026-10-26 the
  // team has 7 days, from Sunday 2026-11-01 one day, and on 2026-11-02 the week
  // has started, so there is no notice to name.
  const renderOn = (today: string, onSetWeekStatus = jest.fn(async () => ({ success: true }))) => {
    const compliance = evaluateCompliance({ shifts: rested, locations: [MADRID], locationsLoaded: true, weekStart: WEEK });
    let tree!: ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <WeekActions weekStart={WEEK} shifts={rested} compliance={compliance} locations={[MADRID]} onSetWeekStatus={onSetWeekStatus} today={today} />,
      );
    });
    return { tree, compliance, onSetWeekStatus };
  };
  const notices = (tree: ReactTestRenderer) => tree.root.findAll((n) => n.props.testID === 'week-notice');

  it('names the days left before the week starts, in plural', async () => {
    const { tree } = renderOn('2026-10-26');
    expect(notices(tree)).toEqual([]);
    await press(tree, 'week-publish');
    expect(textOf(tree, 'week-notice')).toBe('Once you share it, your team has 7 days to plan childcare, classes and second jobs around these shifts.');
  });

  it('says "1 day" the day before the week starts', async () => {
    const { tree } = renderOn('2026-11-01');
    await press(tree, 'week-publish');
    expect(textOf(tree, 'week-notice')).toBe('Once you share it, your team has 1 day to plan childcare, classes and second jobs around these shifts.');
  });

  it('says nothing once the week has started', async () => {
    const { tree, onSetWeekStatus } = renderOn('2026-11-02');
    await press(tree, 'week-publish');
    expect(onSetWeekStatus).toHaveBeenCalledTimes(1);
    expect(notices(tree)).toEqual([]);
  });

  it('says nothing when the publish failed', async () => {
    const { tree } = renderOn('2026-10-26', jest.fn(async () => ({ success: false, error: 'Nothing was changed: Not found' })));
    await press(tree, 'week-publish');
    expect(textOf(tree, 'week-error')).toBe('Nothing was changed: Not found');
    expect(notices(tree)).toEqual([]);
  });

  it('goes away after an unpublish, and is not shown on another week', async () => {
    const { tree, compliance, onSetWeekStatus } = renderOn('2026-10-26');
    await press(tree, 'week-publish');
    expect(notices(tree).length).toBeGreaterThan(0);

    act(() => {
      tree.update(
        <WeekActions weekStart="2026-11-09" shifts={rested} compliance={compliance} locations={[MADRID]} onSetWeekStatus={onSetWeekStatus} today="2026-10-26" />,
      );
    });
    expect(notices(tree)).toEqual([]);

    act(() => {
      tree.update(
        <WeekActions weekStart={WEEK} shifts={rested} compliance={compliance} locations={[MADRID]} onSetWeekStatus={onSetWeekStatus} today="2026-10-26" />,
      );
    });
    expect(notices(tree).length).toBeGreaterThan(0);
    await press(tree, 'week-unpublish');
    await press(tree, 'week-confirm-yes');
    expect(notices(tree)).toEqual([]);
  });

  it.each([
    ['2026-10-26', '2026-11-02', 7],
    ['2026-11-01', '2026-11-02', 1],
    ['2026-11-02', '2026-11-02', null],
    ['2026-11-03', '2026-11-02', null],
    // Across the year end and a US clock change (keys are calendar days, not hours).
    ['2026-12-25', '2026-12-28', 3],
    ['2026-10-31', '2026-11-02', 2],
    ['2028-02-28', '2028-03-06', 7],
  ] as const)('noticeDaysBefore: today %s, week of %s -> %s', (today, weekStart, expected) => {
    expect(noticeDaysBefore(weekStart, today)).toBe(expected);
  });
});

describe('WeekActions: Share week (CHG-110)', () => {
  const originalOS = Platform.OS;
  const nav = globalThis as unknown as { navigator?: Record<string, unknown> };
  const savedNavigator = nav.navigator;
  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'web' });
  });
  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalOS });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: savedNavigator });
  });

  it('copies the published shifts\' text when the browser cannot share, says so, and offers WhatsApp', async () => {
    const writeText = jest.fn(async () => undefined);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText } } });
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const { tree } = render(rested);
    await press(tree, 'week-share');
    const text = textOf(tree, 'week-share-text');
    expect(text.split('\n')).toEqual([
      'Schedule for the week of Monday, November 2',
      'Madrid Centro',
      'Times in Europe/Madrid',
      '',
      'Friday, November 6',
      '• Ana · Open · 07:00–13:00',
    ]);
    expect(writeText.mock.calls).toEqual([[text]]);
    expect(textOf(tree, 'week-share-notice')).toBe('Copied. Paste it into WhatsApp or a message.');
    expect(textOf(tree, 'week-share-panel')).toContain('2 draft shift(s) are not included.');
    await press(tree, 'week-share-whatsapp');
    expect(openURL.mock.calls).toEqual([[`https://wa.me/?text=${encodeURIComponent(text)}`]]);
    openURL.mockRestore();
  });

  it('uses the browser\'s share sheet when there is one, and does not copy', async () => {
    const share = jest.fn(async () => undefined);
    const writeText = jest.fn(async () => undefined);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { share, clipboard: { writeText } } });
    const { tree } = render(rested);
    await press(tree, 'week-share');
    expect(share.mock.calls).toEqual([[{ text: textOf(tree, 'week-share-text') }]]);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('says the copy failed when the clipboard refuses', async () => {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: jest.fn(async () => { throw new Error('denied'); }) } } });
    const { tree } = render(rested);
    await press(tree, 'week-share');
    expect(textOf(tree, 'week-share-notice')).toBe('Could not copy. Select the text below and copy it.');
  });
});

describe('RosterSection: a single Publish asks when its shift breaks a labor rule (CHG-110)', () => {
  const renderRoster = (shifts: ComplianceShift[], handlePublishShift: jest.Mock) => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <RosterSection
          publishCelebration={{ badgeVisible: false, confettiBurst: false }}
          rosterByDate={shifts.reduce<Record<string, ComplianceShift[]>>((acc, s) => ({ ...acc, [s.date]: [...(acc[s.date] ?? []), s] }), {})}
          handlePublishShift={handlePublishShift}
          handleUnpublishShift={jest.fn()}
          handleNotifyShift={jest.fn()}
          upcomingShifts={shifts}
          staffingGaps={[]}
          scheduleLocations={{ locations: [MADRID], loaded: true }}
        />,
      );
    });
    return tree;
  };

  it('publishes a clean shift at once', async () => {
    const handlePublishShift = jest.fn();
    const tree = renderRoster(rested, handlePublishShift);
    await press(tree, 'publish-shift-s-mon');
    expect(handlePublishShift.mock.calls).toEqual([['s-mon']]);
  });

  it('asks before publishing the Tuesday open 8 h after Monday\'s close, then publishes on "Publish anyway"', async () => {
    const handlePublishShift = jest.fn();
    const tree = renderRoster(clopening, handlePublishShift);
    await press(tree, 'publish-shift-s-tue');
    expect(handlePublishShift).not.toHaveBeenCalled();
    expect(textOf(tree, 'publish-confirm-s-tue')).toContain('Labor rule check: 1 violation(s).');
    await press(tree, 'publish-confirm-s-tue-yes');
    expect(handlePublishShift.mock.calls).toEqual([['s-tue']]);
  });
});
