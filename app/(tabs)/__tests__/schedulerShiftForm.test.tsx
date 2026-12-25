import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { TextInput } from 'react-native';

import SchedulerScreen from '../scheduler';
import { getSupabaseClient } from '@/services/supabaseClient';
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

jest.mock('@/contexts/WelcomeTourContext', () => ({
  useWelcomeTour: () => ({ registerTarget: jest.fn(), recordTourAction: jest.fn(), takeSampleDataOffer: () => false, sampleDataOffered: false }),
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

const WORKER_ID = '00000000-0000-4000-8000-0000000000a1';
const mockAddShift = jest.fn().mockResolvedValue({ success: true, shift: {} });
const mockAddAvailabilityDays = jest.fn();
const BEA_ID = '00000000-0000-4000-8000-0000000000b2';
const ALL_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

jest.mock('@/hooks/useWorkers', () => ({
  useWorkers: () => ({
    formerWorkers: [],
    workers: [{
      id: '00000000-0000-4000-8000-0000000000a1', displayId: 'W-1', name: 'Ana', role: 'Support', skills: [],
      availability: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => ({ id: `av-${day}`, day, from: '00:00', to: '23:59' })),
    }, {
      id: '00000000-0000-4000-8000-0000000000b2', displayId: 'W-2', name: 'Bea', role: 'Support', skills: [], availability: [],
    }],
    loading: false,
    error: null,
    addAvailabilityDays: (...args: unknown[]) => mockAddAvailabilityDays(...args),
    refresh: jest.fn(),
  }),
}));

jest.mock('@/hooks/useShiftTemplates', () => ({
  useShiftTemplates: () => ({
    shiftTemplates: [{ id: 't-day', name: 'Day', role: 'Support', start: '09:00', end: '17:00', coverage: 1 }],
    loading: false,
    error: null,
    refresh: jest.fn(),
  }),
}));

jest.mock('@/hooks/useRoster', () => ({
  useRoster: () => ({
    roster: [],
    loading: false,
    error: null,
    addShift: (...args: unknown[]) => mockAddShift(...args),
    setShiftStatus: jest.fn(),
    notifyShift: jest.fn(),
    removeShift: jest.fn(),
    refresh: jest.fn(),
  }),
}));

describe('scheduler shift form (QA 2026-10-28)', () => {
  it('saves a shift for the worker picked from the chips (short id W-1)', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    (getSupabaseClient as jest.Mock).mockReturnValue(null);
    expect(ALL_DAYS).toHaveLength(7);

    mockSection = 'shifts';
    let tree: renderer.ReactTestRenderer | null = null;
    await act(async () => {
      tree = renderer.create(<SchedulerScreen />);
    });
    const root = tree!.root;
    const pressables = () => root.findAllByType(PressableType);

    // The shift form starts empty instead of a made-up "W-01" / "morning".
    expect(root.findAllByType(TextInput).some((input) => input.props.value === 'W-01' || input.props.value === 'morning')).toBe(false);

    // The roster step shows the shift form only (availability is on the team step).
    const anaChips = pressables().filter((p) => typeof p.props.accessibilityLabel === 'string' && /^Select worker Ana\b/.test(p.props.accessibilityLabel));
    const templateChips = pressables().filter((p) => typeof p.props.accessibilityLabel === 'string' && /^Select template Day\b/.test(p.props.accessibilityLabel));
    expect(anaChips.length).toBeGreaterThanOrEqual(1);
    expect(templateChips.length).toBeGreaterThanOrEqual(1);
    await act(async () => { anaChips[anaChips.length - 1].props.onPress(); });
    await act(async () => { templateChips[templateChips.length - 1].props.onPress(); });

    const dateInputs = root.findAllByType(TextInput).filter((input) => input.props.placeholder === 'YYYY-MM-DD');
    await act(async () => { dateInputs[dateInputs.length - 1].props.onChangeText('2026-11-02'); });

    const save = pressables().find((p) => p.props.accessibilityLabel === 'Save as draft');
    await act(async () => { await save!.props.onPress(); });

    expect(mockAddShift).toHaveBeenCalledWith(expect.objectContaining({ workerId: WORKER_ID, templateId: 't-day', date: '2026-11-02' }));
    act(() => { tree!.unmount(); });
    warnSpy.mockRestore();
  });

  // F-5 (CHG-109): all the picked days are one request, all or nothing.
  const pickDaysAndAdd = async (answer: { success: boolean; error?: string }) => {
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    (getSupabaseClient as jest.Mock).mockReturnValue(null);
    mockAddAvailabilityDays.mockReset();
    mockAddAvailabilityDays.mockResolvedValue(answer);
    mockSection = 'workers';
    let tree: renderer.ReactTestRenderer | null = null;
    await act(async () => { tree = renderer.create(<SchedulerScreen />); });
    const root = tree!.root;
    const byTestId = (id: string) => root.findAllByType(PressableType).find((p) => p.props.testID === id)!;
    const pick = root.findAllByType(PressableType).find((p) => String(p.props.accessibilityLabel).startsWith('Select worker Bea'))!;
    await act(async () => { pick.props.onPress(); });
    for (const day of ['Mon', 'Tue', 'Wed']) {
      await act(async () => { byTestId(`availability-day-${day}`).props.onPress(); });
    }
    expect(byTestId('availability-day-Tue').props['aria-checked']).toBe(true);
    const add = root.findAllByType(PressableType).find((p) => p.props.accessibilityLabel === 'Add availability')!;
    await act(async () => { await add.props.onPress(); });
    const checked = ['Mon', 'Tue', 'Wed'].map((d) => byTestId(`availability-day-${d}`).props['aria-checked']);
    return { root, checked, unmount: () => act(() => { tree!.unmount(); }) };
  };

  it('adds availability for every picked day in one request and clears the days once saved', async () => {
    const { checked, unmount } = await pickDaysAndAdd({ success: true });
    expect(mockAddAvailabilityDays.mock.calls.map((call) => call.slice(0, 4))).toEqual([
      [BEA_ID, ['Mon', 'Tue', 'Wed'], '09:00', '17:00'],
    ]);
    expect(checked).toEqual([false, false, false]);
    unmount();
  });

  it('keeps every picked day selected, with the server\'s reason, when the request is refused (nothing saved)', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { root, checked, unmount } = await pickDaysAndAdd({ success: false, error: 'Overlaps another slot' });
    expect(mockAddAvailabilityDays).toHaveBeenCalledTimes(1);
    expect(checked).toEqual([true, true, true]);
    expect(root.findAll((n) => typeof n.type === 'string' && n.props.children === 'Overlaps another slot').length).toBeGreaterThan(0);
    unmount();
    warnSpy.mockRestore();
  });
});
