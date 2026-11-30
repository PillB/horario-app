/**
 * Honest UI (CHG-110, red team H3, H4, M1, M4, M9): what a screen says must be
 * what the code does. Each block failed against the code before the change.
 */
/* eslint-disable import/first */
jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => 'ABC123'),
  setItem: jest.fn(async () => undefined),
}));
jest.mock('@/contexts/LocaleContext', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { en } = require('@/locales/en');
  const resolve = (obj: unknown, path: string): unknown =>
    path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown> | undefined)?.[k], obj);
  const t = (key: string, params?: Record<string, string>) => {
    const val = resolve(en, key);
    let out = typeof val === 'string' ? val : `MISSING:${key}`;
    if (params) Object.entries(params).forEach(([k, v]) => { out = out.split(`{${k}}`).join(v); });
    return out;
  };
  return { useT: () => ({ t, langCode: 'en' }) };
});
jest.mock('@/components/PricingModal', () => ({ PricingModal: () => null }));

const mockSubscription = {
  tier: 'gratis' as 'gratis' | 'esencial' | 'pro',
  usage: null as null | { workers: number; locations: number; autoSchedulesThisMonth: number; lockedLocationIds?: string[] | null },
};
jest.mock('@/hooks/useSubscription', () => ({
  useSubscription: () => ({ ...mockSubscription, limits: { maxWorkers: 10, maxLocations: 1, maxAutoSchedulesPerMonth: 1 }, refresh: () => {} }),
}));

const mockSaveShiftMessage = jest.fn();
jest.mock('@/services/rosterService', () => ({
  ...jest.requireActual('@/services/rosterService'),
  saveShiftMessage: (...args: unknown[]) => mockSaveShiftMessage(...args),
}));

import fs from 'fs';
import path from 'path';
import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { buildCapabilityRows, CapabilityMatrix } from '@/components/CapabilityMatrix';
import ShiftMessageActions from '@/components/ShiftMessageActions';
import { TeamInviteModal } from '@/components/TeamInviteModal';
import { LocationPicker } from '@/components/scheduler/LocationPicker';
import { ForecastRunButton } from '@/components/scheduler/DemandSection';
import PosUploadSection from '@/components/scheduler/PosUploadSection';
import { LocationsManager } from '@/components/locations/LocationsManager';
import { generateStrategicRecommendations, generateTacticalRecommendations, type InsightText } from '@/hooks/useLeaderInsights';
import { proLocksFor } from '@/hooks/useProLocks';
import { en } from '@/locales/en';
import { es } from '@/locales/es';
import * as shiftMessaging from '@/services/shiftMessaging';

const ROOT = path.resolve(__dirname, '..', '..');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const resolve = (obj: unknown, keyPath: string): unknown =>
  keyPath.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown> | undefined)?.[k], obj);

const texts = (tree: renderer.ReactTestRenderer): string[] =>
  tree.root
    .findAll((node) => typeof node.type === 'string' && typeof node.props.children === 'string')
    .map((node) => node.props.children as string);

const byTestId = (tree: renderer.ReactTestRenderer, id: string) =>
  tree.root.findAll((node) => node.props.testID === id && typeof node.type !== 'string');

const pressables = (tree: renderer.ReactTestRenderer) =>
  tree.root.findAll((node) => node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function' && typeof node.type !== 'string');

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
};

// ─── H4: the plan table ──────────────────────────────────────────────────────

describe('CapabilityMatrix (H4)', () => {
  // Oracle: the product research's "Proposed plans" (Gratis 10 people, 1 location, 1 auto-filled
  // week a month; Esencial 40 people, unlimited auto-schedule; Pro unlimited people, forecast and
  // sales upload), not the constants the component reads.
  const rows = Object.fromEntries(buildCapabilityRows().map((row) => [row.key, row.cells]));

  it('has the three plans with the limits of the research', () => {
    expect(rows.people).toEqual({ gratis: { kind: 'count', n: 10 }, esencial: { kind: 'count', n: 40 }, pro: { kind: 'unlimited' } });
    expect(rows.autoSchedule).toEqual({ gratis: { kind: 'count', n: 1 }, esencial: { kind: 'unlimited' }, pro: { kind: 'unlimited' } });
    expect(rows.locations).toEqual({ gratis: { kind: 'count', n: 1 }, esencial: { kind: 'perPaidLocation' }, pro: { kind: 'perPaidLocation' } });
    expect(rows.demand_forecast).toEqual({ gratis: { kind: 'notIncluded' }, esencial: { kind: 'notIncluded' }, pro: { kind: 'included' } });
    expect(rows['integrations.pos']).toEqual({ gratis: { kind: 'notIncluded' }, esencial: { kind: 'notIncluded' }, pro: { kind: 'included' } });
    expect(rows['labor_law.warnings']).toEqual({ gratis: { kind: 'included' }, esencial: { kind: 'included' }, pro: { kind: 'included' } });
  });

  it('lists only features that exist (no messaging, advanced analytics or priority support)', () => {
    expect(Object.keys(rows).sort()).toEqual(
      ['people', 'locations', 'autoSchedule', 'scheduling.manual_assign', 'availability', 'labor_law.warnings', 'uncovered_loss_metric', 'demand_forecast', 'integrations.pos'].sort(),
    );
  });

  it('renders Gratis, Esencial and Pro, every label translated in en and es, no "cancel anytime"', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<CapabilityMatrix onUpgradePress={() => {}} />); });
    const shown = texts(tree);
    expect(shown).toEqual(expect.arrayContaining(['Gratis', 'Esencial', 'Pro', '40', 'Unlimited']));
    expect(shown.filter((text) => text.startsWith('MISSING:'))).toEqual([]);
    const missing = buildCapabilityRows()
      .map((row) => `capability.row.${row.key.replace(/\./g, '_')}`)
      .flatMap((key) => [en, es].filter((locale) => typeof resolve(locale, key) !== 'string').map(() => key));
    expect(missing).toEqual([]);
    expect(JSON.stringify([en.capability, es.capability])).not.toMatch(/cancel anytime|cancela cuando quieras/i);
  });
});

// ─── H3: the team code joins no one ──────────────────────────────────────────

describe('TeamInviteModal (H3)', () => {
  it('shows the code, says joining is not built, and has no join path', async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<TeamInviteModal visible onClose={() => {}} />); });
    await flush();
    const shown = texts(tree).join('\n');
    expect(shown).toContain('ABC123');
    expect(shown).toContain(en.teamInvite.notBuilt);
    expect(shown).not.toMatch(/join team|joined the team|welcome to the team/i);
    const labels = pressables(tree).map((node) => String(node.props.accessibilityLabel));
    expect(labels.filter((label) => /join/i.test(label))).toEqual([]);
  });
});

// ─── M1: shift message buttons say what they do ──────────────────────────────

describe('ShiftMessageActions (M1)', () => {
  beforeEach(() => {
    mockSaveShiftMessage.mockReset();
    mockSaveShiftMessage.mockResolvedValue({ success: true, message: { id: 'm1', createdAt: '2026-11-30T10:00:00Z' } });
  });

  const render = () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<ShiftMessageActions shiftId="s1" date="2026-12-01" role="Cook" startTime="08:00" endTime="16:00" />);
    });
    return tree;
  };

  it('labels every button as saving, never notifying or confirming', () => {
    const labels = pressables(render()).map((node) => String(node.props.accessibilityLabel));
    expect(labels.filter((label) => /notify|confirm|send/i.test(label))).toEqual([]);
    for (const node of pressables(render())) expect(node.props.accessibilityHint).toBeTruthy();
  });

  it('"replacement found" saves the replacement text, not the schedule-change notice', async () => {
    const tree = render();
    await act(async () => { byTestId(tree, 'shift-message-replacement-found')[0].props.onPress(); });
    expect(mockSaveShiftMessage).toHaveBeenCalledWith('s1', en.shiftMessages.template.replacementConfirmed.body, expect.stringMatching(UUID));
    expect(mockSaveShiftMessage.mock.calls[0][1]).not.toBe(en.shiftMessages.template.scheduleChange.body);
  });

  // CHG-111: a note carries its client id until it is saved, so a retry after a lost answer is the same note.
  it('retries a refused note with the same id, and uses a new id for the next note', async () => {
    mockSaveShiftMessage.mockResolvedValueOnce({ success: false, error: 'Network error' });
    const tree = render();
    const press = async () => act(async () => { byTestId(tree, 'shift-message-replacement-found')[0].props.onPress(); });
    await press();
    await press();
    await press();
    const ids = mockSaveShiftMessage.mock.calls.map((call) => call[2]);
    expect(ids[0]).toMatch(UUID);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it('has no anon-key REST read and no claim call left in the service', () => {
    expect(Object.keys(shiftMessaging).sort()).toEqual(['PRESET_TEMPLATES', 'sendShiftMessage', 'templateById']);
    const source = ['services/shiftMessaging.ts', 'components/ShiftMessageActions.tsx']
      .map((file) => fs.readFileSync(path.join(ROOT, file), 'utf8'))
      .join('\n');
    expect(source).not.toMatch(/EXPO_PUBLIC_SUPABASE_ANON_KEY|rest\/v1|\/claim/);
  });

  it('every template has a label and body in en and es', () => {
    const missing = shiftMessaging.PRESET_TEMPLATES.flatMap((tpl) => [tpl.labelKey, tpl.bodyKey])
      .flatMap((key) => [['en', en], ['es', es]].filter(([, locale]) => typeof resolve(locale, key) !== 'string').map(([code]) => `${code}:${key}`));
    expect(missing).toEqual([]);
  });
});

// ─── M4: plan limits shown before the refusal ────────────────────────────────

describe('plan limits up front (M4)', () => {
  afterEach(() => {
    mockSubscription.tier = 'gratis';
    mockSubscription.usage = null;
  });

  const locations = [
    { id: 'loc-old', name: 'Lima', timeZone: 'America/Lima' },
    { id: 'loc-new', name: 'Cusco', timeZone: 'America/Lima' },
  ];

  it('LocationPicker marks the location beyond the plan and says its shifts are read-only', () => {
    mockSubscription.usage = { workers: 2, locations: 2, autoSchedulesThisMonth: 0, lockedLocationIds: ['loc-new'] };
    let tree!: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<LocationPicker locations={locations} selectedId="loc-new" onSelect={() => {}} />); });
    expect(byTestId(tree, 'location-locked-notice')).toHaveLength(1);
    expect(texts(tree).join('\n')).toContain('Cusco is not covered by your Gratis plan');
    expect(byTestId(tree, 'location-option-loc-new')[0].props.accessibilityLabel).toBe('Cusco (not covered by your plan)');
    expect(byTestId(tree, 'location-option-loc-old')[0].props.accessibilityLabel).toBe('Lima');

    act(() => { tree.update(<LocationPicker locations={locations} selectedId="loc-old" onSelect={() => {}} />); });
    expect(byTestId(tree, 'location-locked-notice')).toHaveLength(0);
  });

  it('LocationPicker locks nothing while the plan is unknown', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<LocationPicker locations={locations} selectedId="loc-new" onSelect={() => {}} />); });
    expect(byTestId(tree, 'location-locked-notice')).toHaveLength(0);
  });

  it('proLocksFor locks the forecast and sales upload below Pro, only once the plan is loaded', () => {
    expect(proLocksFor(true, 'gratis')).toEqual({ forecast: { planLabel: 'Gratis' }, pos: { planLabel: 'Gratis' } });
    expect(proLocksFor(true, 'esencial')).toEqual({ forecast: { planLabel: 'Esencial' }, pos: { planLabel: 'Esencial' } });
    expect(proLocksFor(true, 'pro')).toEqual({ forecast: null, pos: null });
    expect(proLocksFor(false, 'gratis')).toEqual({ forecast: null, pos: null });
  });

  it('"Run forecast" is disabled with the reason and a plans button on Gratis', () => {
    const onRun = jest.fn();
    const local = { secondaryButton: {}, secondaryButtonText: {}, disabledButton: {} } as never;
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <ForecastRunButton label="Run forecast" helperText="" disabled={false} locked={{ planLabel: 'Gratis' }} onRun={onRun} local={local} />,
      );
    });
    const button = byTestId(tree, 'run-forecast')[0];
    expect(button.props.disabled).toBe(true);
    button.props.onPress();
    expect(onRun).not.toHaveBeenCalled();
    expect(texts(tree).join('\n')).toContain('The demand forecast is part of the Pro plan. You are on Gratis.');

    act(() => {
      tree.update(<ForecastRunButton label="Run forecast" helperText="" disabled={false} locked={null} onRun={onRun} local={local} />);
    });
    expect(byTestId(tree, 'run-forecast')[0].props.disabled).toBe(false);
    expect(byTestId(tree, 'forecast-pro-only')).toHaveLength(0);
  });

  it('the sales upload shows the Pro notice instead of the input on Gratis', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<PosUploadSection locked={{ planLabel: 'Gratis' }} />); });
    expect(byTestId(tree, 'pos-pro-only').length).toBeGreaterThan(0);
    expect(byTestId(tree, 'pos-preview-pasted')).toHaveLength(0);
  });
});

// ─── Sales upload: labels and the shared proxy helper ────────────────────────

describe('PosUploadSection', () => {
  afterEach(() => jest.restoreAllMocks());

  it('the paste button says it previews the pasted rows, with a label and hint', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<PosUploadSection />); });
    const button = byTestId(tree, 'pos-preview-pasted')[0];
    expect(button.props.accessibilityLabel).toBe('Preview pasted rows');
    expect(button.props.accessibilityHint).toBeTruthy();
    expect(texts(tree)).toContain('Preview pasted rows');
    expect(es.scheduler.pos.previewPasted).toBeTruthy();
  });

  it('uploads through the shared proxy helper and shows the refusal message, not raw JSON', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ error: 'The demand forecast and sales upload are part of the Pro plan' }), { status: 402 }),
    );
    let tree!: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<PosUploadSection />); });
    const input = tree.root.findAll((node) => node.props.multiline === true && typeof node.props.onChangeText === 'function')[0];
    act(() => input.props.onChangeText('date,revenue\n2026-11-01,1200'));
    await act(async () => { byTestId(tree, 'pos-preview-pasted')[0].props.onPress(); });
    const uploadButton = byTestId(tree, 'pos-upload-rows')[0];
    await act(async () => { await uploadButton.props.onPress(); });
    await flush();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/secure-proxy');
    expect(JSON.parse(String(init.body))).toMatchObject({ action: 'uploadPosSales', rows: [expect.objectContaining({ date: '2026-11-01', revenue: 1200 })] });
    const shown = texts(tree).join('\n');
    expect(shown).toContain('part of the Pro plan');
    expect(shown).not.toContain('{"error"');
  });
});

// ─── M4: Profile marks the location beyond the plan ──────────────────────────

describe('LocationsManager (M4)', () => {
  afterEach(() => jest.restoreAllMocks());

  const place = (id: string, name: string) => ({
    id, name, countryCode: 'PE', regionCode: null, cityCode: null, jurisdictionCode: 'PE', timeZone: 'America/Lima', industry: 'retail',
    employerHeadcount: null, locationsCount: null, detectedHint: null, overrides: [], confirmedBy: 'user_a', confirmedAt: '2026-10-20T00:00:00Z',
  });

  it('says which location is not covered by the plan, from the ids the server sent', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(global, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ locations: [place('loc-a', 'Lima'), place('loc-b', 'Cusco')] }), { status: 200 }),
    );
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<LocationsManager accountId="acc" lockedLocationIds={['loc-b']} planLabel="Gratis" />);
    });
    await flush();
    expect(byTestId(tree, 'location-locked-loc-b').length).toBeGreaterThan(0);
    expect(byTestId(tree, 'location-locked-loc-a')).toHaveLength(0);
    expect(texts(tree).join('\n')).toContain('Not covered by your Gratis plan');
  });
});

// ─── M8: recommendations name real actions ───────────────────────────────────

describe('analytics recommendations (M8)', () => {
  const gap = (risk: 'critical' | 'warning') => ({ date: '2026-12-01', role: 'Cook', required: 3, available: 1, gap: 2, risk, isProjected: false });
  const load = (id: string, risk: 'high' | 'medium') => ({ workerId: id, workerName: `W${id}`, assignedHours: 38, availableHours: 40, utilizationPct: 95, risk });
  const insight = (id: string, value?: number) => ({
    id, severity: 'warning' as const, title: '', body: '', action: { label: '', href: '/(tabs)/scheduler' as const }, impactEstimate: 'high' as const, impactPct: 30, value,
  });
  const tactical = generateTacticalRecommendations(
    [gap('critical'), gap('warning')],
    [load('1', 'high'), load('2', 'high'), load('3', 'medium'), load('4', 'medium'), load('5', 'medium')],
    [insight('no-workers'), insight('low-coverage', 42)],
    5000,
  );
  const strategic = generateStrategicRecommendations(
    [{ role: 'Cook', direction: 'degrading', projectedGapIn14Days: 3, confidence: 0.8 }],
    [load('1', 'high'), load('2', 'high')],
  );
  const all: InsightText[] = [
    ...tactical.flatMap((rec) => [rec.title, rec.description, rec.action]),
    ...strategic.flatMap((rec) => [rec.title, rec.insight, ...rec.evidence, rec.recommendedAction]),
  ];

  it('covers every rule and every text is a key that exists in en and es', () => {
    expect(tactical.map((rec) => rec.id)).toEqual(
      expect.arrayContaining(['tac-burnout-medium-group', 'tac-auto-assign-high-revenue', 'tac-add-workers', 'tac-fill-low-coverage']),
    );
    const keys = all.filter((text): text is { key: string } => typeof text !== 'string').map((text) => text.key);
    expect(keys).toHaveLength(all.length);
    const missing = keys.flatMap((key) =>
      ([['en', en], ['es', es]] as const).filter(([, locale]) => typeof resolve(locale, key) !== 'string').map(([code]) => `${code}:${key}`),
    );
    expect(missing).toEqual([]);
  });

  it('points to features that exist, with no invented figures', () => {
    const shown = all.map((text) => (typeof text === 'string' ? text : String(resolve(en, text.key)))).join('\n');
    expect(shown).not.toMatch(/voluntary shift swaps|post open roles|\$|burnout|missed shifts/i);
    expect(shown).not.toMatch(/Scheduler → Auto-Assign/);
    expect(tactical.find((rec) => rec.id === 'tac-fill-low-coverage')?.description).toEqual({ key: 'analytics.recs.lowCoverage.desc', params: { rate: '42' } });
  });
});
