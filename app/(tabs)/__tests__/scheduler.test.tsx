import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { TextInput } from 'react-native';

import SchedulerScreen, { findCoveringAvailability, getWeekdayFromDate, ShiftTemplate, Worker } from '../scheduler';
import { getSupabaseClient } from '@/services/supabaseClient';
import { addDaysToKey, todayKey, weekdayOfKey } from '@/utils/dateKeys';
import { PressableType } from '@/hooks/testUtils/hostTypes';

// The scheduler shows one step at a time; each test names the step it needs.
let mockSection: string | undefined;

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => children,
  useLocalSearchParams: () => ({ section: mockSection }),
  useRouter: () => ({ setParams: jest.fn(), push: jest.fn() }),
  useFocusEffect: () => {},
}));

jest.mock('@/hooks/useSessionWellness', () => ({
  useSessionWellness: () => ({
    acknowledgeBreak: jest.fn(),
    dismissPrompt: jest.fn(),
    minutesActive: 0,
    promptVisible: false,
    recordInteraction: jest.fn(),
  }),
}));

jest.mock('@/services/supabaseClient', () => ({
  getSupabaseClient: jest.fn(),
}));

jest.mock('@/services/onboardingProgress', () => ({
  fetchOnboardingProgress: jest.fn().mockResolvedValue(null),
  upsertOnboardingProgress: jest.fn().mockResolvedValue(null),
}));

jest.mock('@/hooks/useColorScheme', () => ({
  useColorScheme: () => 'light',
}));

// A guide the user just finished. Before CHG-155 this wrote three sample people,
// two templates and four shifts (two published) into the real account.
let mockGuideJustFinished = false;
jest.mock('@/contexts/WelcomeTourContext', () => ({
  useWelcomeTour: () => ({
    registerTarget: jest.fn(),
    recordTourAction: jest.fn(),
    // Taken once, as the real context does.
    takeSampleDataOffer: () => {
      const offered = mockGuideJustFinished;
      mockGuideJustFinished = false;
      return offered;
    },
    sampleDataOffered: mockGuideJustFinished,
  }),
}));

jest.mock('@/contexts/LocaleContext', () => {
  // jest.mock factories cannot reference imports, so require is needed here.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { en } = require('@/locales/en');
  function resolve(obj: Record<string, unknown>, path: string): string {
    const val = path.split('.').reduce((a: unknown, k) => (a as Record<string, unknown>)?.[k], obj);
    return typeof val === 'string' ? val : path;
  }
  return {
    useT: () => ({
      t: (key: string, params?: Record<string, string>) => {
        let val = resolve(en, key);
        if (params) Object.entries(params).forEach(([k, v]) => { val = val.replace(`{${k}}`, v); });
        return val;
      },
      locale: en,
      langCode: 'en',
      setLanguage: () => {},
      isLoading: false,
    }),
    LocaleProvider: ({ children }: { children: React.ReactNode }) => children,
  };
});

const mockAddWorker = jest.fn().mockResolvedValue({ success: true, worker: { id: 'w-new' } });
const mockAddTemplate = jest.fn().mockResolvedValue({ success: true, template: { id: 't-new' } });
jest.mock('@/hooks/useWorkers', () => ({
  useWorkers: () => ({
    workers: [],
    formerWorkers: [],
    loading: false,
    loaded: true,
    error: null,
    addWorker: mockAddWorker,
    addAvailability: jest.fn().mockResolvedValue({ success: true, availability: {} }),
    refresh: jest.fn(),
  }),
}));

jest.mock('@/hooks/useShiftTemplates', () => ({
  useShiftTemplates: () => ({
    shiftTemplates: [],
    loading: false,
    loaded: true,
    error: null,
    addShiftTemplate: mockAddTemplate,
    refresh: jest.fn(),
  }),
}));

jest.mock('@/hooks/useRoster', () => ({
  useRoster: () => ({
    roster: [],
    loading: false,
    loaded: true,
    error: null,
    addShift: jest.fn().mockResolvedValue({ success: true, shift: {} }),
    setShiftStatus: jest.fn().mockResolvedValue({ success: true }),
    notifyShift: jest.fn().mockResolvedValue({ success: true }),
    removeShift: jest.fn().mockResolvedValue({ success: true }),
    refresh: jest.fn(),
  }),
}));

// Who is reading: null until a test says so, as when the server has not answered.
let mockViewer: { canManage: boolean } | null = null;
jest.mock('@/hooks/useViewer', () => ({
  useViewer: () => mockViewer,
  useViewerState: () => ({ viewer: mockViewer, reload: jest.fn(async () => undefined) }),
}));
jest.mock('@/components/staff/StaffSchedule', () => {
  const { View } = jest.requireActual('react-native');
  return { StaffSchedule: () => <View testID="staff-schedule" /> };
});

describe('getWeekdayFromDate', () => {
  it('returns the calendar weekday of a business-local date regardless of offset', () => {
    const backwardTimezoneOffsetMinutes = -720; // UTC-12
    expect(getWeekdayFromDate('2024-06-01', backwardTimezoneOffsetMinutes)).toBe('Sat');
  });
});

describe('findCoveringAvailability', () => {
  const template: ShiftTemplate = {
    id: 'morning',
    name: 'Morning Coverage',
    role: 'Support',
    start: '08:00',
    end: '12:00',
    coverage: 1,
  };

  const worker: Worker = {
    id: 'W-UTC12',
    name: 'Pacific Ops',
    role: 'Support',
    skills: [],
    availability: [{ day: 'Fri', from: '07:00', to: '16:00' }],
  };

  it('uses the calendar weekday of the business-local date, not an offset-shifted one', () => {
    // 2024-05-31 is a Friday; the shift date is already business-local, so a
    // UTC-12 offset must not shift it to another weekday.
    const friday = findCoveringAvailability(worker, template, '2024-05-31', 'Etc/GMT+12');
    expect(friday.weekdayLabel).toBe('Fri');
    expect(friday.covered).toBe(true);

    const saturday = findCoveringAvailability(worker, template, '2024-06-01', 'Etc/GMT+12');
    expect(saturday.weekdayLabel).toBe('Sat');
    expect(saturday.covered).toBe(false);
  });
});

describe('scheduler fallback quick setup', () => {
  const mockGetClient = getSupabaseClient as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shows an error when seeding baseline targets fails', async () => {
    const seedError = 'Insert failed';
    const failingResponse = {
      ok: false,
      status: 500,
      json: jest.fn().mockResolvedValue({ error: seedError }),
    } as unknown as Response;

    (global as any).fetch = jest.fn().mockResolvedValue(failingResponse);
    mockGetClient.mockReturnValue(null);

    let tree: renderer.ReactTestRenderer | null = null;
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    mockSection = 'forecast';
    await act(async () => {
      tree = renderer.create(<SchedulerScreen />);
    });

    if (!tree) {
      throw new Error('Failed to render SchedulerScreen');
    }

    const saveButton = tree.root
      .findAllByType(PressableType)
      .find((node) =>
        node
          .findAll(
            (child) => typeof child.props?.children === 'string' && child.props.children.includes('Save baseline targets')
          )
          .length > 0
      );

    if (!saveButton) {
      throw new Error('Save baseline button not found');
    }

    // Fill in the role field so form validation passes and seedBaselineTargets is called
    const roleInput = tree.root
      .findAllByType(TextInput)
      .find((node) => node.props?.placeholder === 'e.g. Cook');
    const perDayInput = tree.root
      .findAllByType(TextInput)
      .find((node) => node.props?.accessibilityLabel === 'People per day');
    // The team and templates are empty, so nothing is filled in for the manager (CHG-161).
    expect([roleInput?.props.value, perDayInput?.props.value]).toEqual(['', '']);
    await act(async () => {
      roleInput!.props.onChangeText('Support');
      perDayInput!.props.onChangeText('4');
    });

    await act(async () => {
      await saveButton.props.onPress();
    });

    const errorNodes = tree.root.findAll((node) => node.props?.children === seedError);
    expect(errorNodes.length).toBeGreaterThan(0);

    const successNodes = tree.root.findAll(
      (node) => typeof node.props?.children === 'string' && node.props.children.includes('Baseline demand targets saved')
    );
    expect(successNodes.length).toBe(0);

    // Unmount to clear the setInterval inside useSessionWellness and prevent
    // the "worker process has failed to exit gracefully" force-exit warning.
    act(() => { tree!.unmount(); });
    warnSpy.mockRestore();
  });
});

describe('scheduler onboarding checklist (QA 2026-10-28)', () => {
  it('does not mark or store the forecast step while targets are still loading', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    // Every proxy call stays pending, so the demand hook is loading the whole test.
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn(() => new Promise(() => {}));
    (getSupabaseClient as jest.Mock).mockReturnValue(null);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { upsertOnboardingProgress } = require('@/services/onboardingProgress');
    (upsertOnboardingProgress as jest.Mock).mockClear();

    let tree: renderer.ReactTestRenderer | null = null;
    await act(async () => {
      tree = renderer.create(<SchedulerScreen />);
    });

    expect(upsertOnboardingProgress).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ forecast: true }),
      expect.anything()
    );
    act(() => { tree!.unmount(); });
    warnSpy.mockRestore();
  });
});

describe('scheduler accessibility (QA spot check 2026-10-20)', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    (global as unknown as { fetch: jest.Mock }).fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    (getSupabaseClient as jest.Mock).mockReturnValue(null);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  async function renderScheduler(section: string): Promise<renderer.ReactTestRenderer> {
    mockSection = section;
    let tree: renderer.ReactTestRenderer | null = null;
    await act(async () => {
      tree = renderer.create(<SchedulerScreen />);
    });
    if (!tree) throw new Error('Failed to render SchedulerScreen');
    return tree;
  }

  const radiosOf = (tree: renderer.ReactTestRenderer) =>
    tree.root.findAllByType(PressableType).filter((node) => node.props.accessibilityRole === 'radio');

  // U5: role="radio" needs aria-checked; accessibilityState never reaches the DOM on web.
  it('gives every radio a name, a hint and a boolean aria-checked', async () => {
    let count = 0;
    for (const section of ['workers', 'templates', 'shifts']) {
      const other = await renderScheduler(section);
      for (const radio of radiosOf(other)) {
        count += 1;
        expect(typeof radio.props['aria-checked']).toBe('boolean');
        expect(radio.props.accessibilityLabel).toBeTruthy();
        expect(radio.props.accessibilityHint).toBeTruthy();
      }
      act(() => { other.unmount(); });
    }
    const tree = await renderScheduler('forecast');
    const radios = radiosOf(tree);
    for (const radio of radios) {
      expect(typeof radio.props['aria-checked']).toBe('boolean');
      expect(radio.props.accessibilityLabel).toBeTruthy();
      expect(radio.props.accessibilityHint).toBeTruthy();
    }
    expect(count + radios.length).toBeGreaterThanOrEqual(5);
    const modes = ['Same number every day', 'Manual worker/shift counts', 'POS Import'];
    const checkedModes = radios
      .filter((r) => modes.includes(r.props.accessibilityLabel) && r.props['aria-checked'])
      .map((r) => r.props.accessibilityLabel);
    expect(checkedModes).toEqual(['Same number every day']);
    act(() => { tree.unmount(); });
  });

  // U6: the roster view toggle rendered two buttons with empty text.
  it('names the roster view toggle and moves the checked state', async () => {
    const tree = await renderScheduler('shifts');
    const toggles = () =>
      radiosOf(tree).filter((n) => String(n.props.testID ?? '').startsWith('roster-view-'));
    const before = toggles();
    expect(before.map((n) => n.props.accessibilityLabel)).toEqual(['List', 'Calendar']);
    const checked = before.map((n) => n.props['aria-checked'] as boolean);
    expect(checked.filter(Boolean)).toHaveLength(1);
    const unchecked = before.find((n) => !n.props['aria-checked']);
    await act(async () => {
      unchecked?.props.onPress();
    });
    expect(toggles().map((n) => n.props['aria-checked'])).toEqual(checked.map((c) => !c));
    act(() => { tree.unmount(); });
  });

  // U3: date defaults come from the client clock after mount, not the build.
  // CHG-161: from Thursday on, the week being planned is the next one (it was always today).
  it('fills the quick-setup start date after mount: today, or next Monday from Thursday on', async () => {
    const today = todayKey();
    const weekday = weekdayOfKey(today);
    const lateInWeek = weekday === 0 || weekday >= 4;
    const nextMonday = addDaysToKey(today, weekday === 0 ? 1 : 8 - weekday);
    const tree = await renderScheduler('forecast');
    const startDate = tree.root
      .findAllByType(TextInput)
      .find((node) => node.props.accessibilityLabel === 'Start date');
    expect(startDate?.props.value).toBe(lateInWeek ? nextMonday : today);
    act(() => { tree.unmount(); });
  });
});

describe('finishing a guide (UX walkthrough 2026-12-20, CHG-155)', () => {
  beforeEach(() => {
    (global as unknown as { fetch: jest.Mock }).fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    (getSupabaseClient as jest.Mock).mockReturnValue(null);
  });
  afterEach(() => { mockGuideJustFinished = false; });

  it('writes no sample people or templates into an empty account', async () => {
    mockGuideJustFinished = true;
    mockAddWorker.mockClear();
    mockAddTemplate.mockClear();
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<SchedulerScreen />); });
    await act(async () => { await Promise.resolve(); });
    expect(mockAddWorker.mock.calls).toEqual([]);
    expect(mockAddTemplate.mock.calls).toEqual([]);
    tree.unmount();
  });
});

describe('scheduler steps', () => {
  beforeEach(() => {
    (global as unknown as { fetch: jest.Mock }).fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    (getSupabaseClient as jest.Mock).mockReturnValue(null);
  });

  const labels = (tree: renderer.ReactTestRenderer) =>
    tree.root.findAllByType(PressableType).map((node) => node.props.accessibilityLabel);
  const tab = (tree: renderer.ReactTestRenderer, key: string) =>
    tree.root.findAllByType(PressableType).find((node) => node.props.testID === `section-tab-${key}`)!;

  it('opens a new account on the team step and shows one step at a time', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockSection = undefined;
    let tree: renderer.ReactTestRenderer | null = null;
    await act(async () => { tree = renderer.create(<SchedulerScreen />); });
    expect(tab(tree!, 'workers').props['aria-selected']).toBe(true);
    expect(labels(tree!)).toContain('Add worker');
    expect(labels(tree!)).not.toContain('Add template');
    expect(labels(tree!)).not.toContain('Save as draft');

    await act(async () => { tab(tree!, 'templates').props.onPress(); });
    expect(tab(tree!, 'templates').props['aria-selected']).toBe(true);
    expect(labels(tree!)).toContain('Add template');
    expect(labels(tree!)).not.toContain('Add worker');

    await act(async () => { tab(tree!, 'shifts').props.onPress(); });
    expect(labels(tree!)).toContain('Save as draft');
    expect(labels(tree!)).not.toContain('Add template');
    act(() => { tree!.unmount(); });
    warnSpy.mockRestore();
  });

  it('opens the step named in the link', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockSection = 'forecast';
    let tree: renderer.ReactTestRenderer | null = null;
    await act(async () => { tree = renderer.create(<SchedulerScreen />); });
    expect(tab(tree!, 'forecast').props['aria-selected']).toBe(true);
    act(() => { tree!.unmount(); });
    warnSpy.mockRestore();
  });

  it('gives a member the staff schedule and none of the manager’s steps; a manager and an unknown role get the steps (CHG-164)', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    for (const [viewer, staff] of [[{ canManage: false }, true], [{ canManage: true }, false], [null, false]] as const) {
      mockViewer = viewer;
      let tree: renderer.ReactTestRenderer | null = null;
      await act(async () => { tree = renderer.create(<SchedulerScreen />); });
      expect(tree!.root.findAll((n) => n.props.testID === 'staff-schedule').length > 0).toBe(staff);
      expect(tab(tree!, 'workers') === undefined).toBe(staff);
      act(() => { tree!.unmount(); });
    }
    mockViewer = null;
    warnSpy.mockRestore();
  });
});
