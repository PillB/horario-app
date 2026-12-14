import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { de } from '@/locales/de';
import { en } from '@/locales/en';
import { es } from '@/locales/es';
import { fr } from '@/locales/fr';
import { hi } from '@/locales/hi';
import { it as itLocale } from '@/locales/it';
import { sw } from '@/locales/sw';
import { tl } from '@/locales/tl';
import { zh } from '@/locales/zh';

const ALL_LOCALES: Record<string, unknown> = { en, es, de, fr, it: itLocale, zh, sw, tl, hi };

jest.mock('expo-router/head', () => ({ __esModule: true, default: () => null }));
jest.mock('expo-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => children,
}));
const mockRegion = { code: null as string | null };
jest.mock('expo-localization', () => ({
  getLocales: () => [{ regionCode: mockRegion.code }],
}));

function mockLookup(locale: unknown, key: string): string {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined),
    locale,
  );
  return typeof value === 'string' ? value : '';
}
jest.mock('@/contexts/LocaleContext', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, string>) =>
      Object.entries(params ?? {}).reduce(
        (text, [name, value]) => text.replace(`{${name}}`, value),
        mockLookup(jest.requireActual('@/locales/en').en, key),
      ),
  }),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const WelcomeScreen = require('../welcome').default as React.ComponentType;

function textOf(tree: renderer.ReactTestRenderer): string {
  return tree.root
    .findAll((node) => typeof node.props.children === 'string')
    .map((node) => node.props.children as string)
    .join('\n');
}

describe('welcome (public landing page)', () => {
  it('states what it does, for whom, and the free plan', () => {
    mockRegion.code = null;
    let tree!: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<WelcomeScreen />); });
    const text = textOf(tree);
    expect(text).toContain(en.landing.hero.title);
    expect(text).toContain(en.landing.hero.eyebrow);
    expect(text).toContain('Up to 10 people');
    expect(text).toContain('US$19 a month per location');
    expect(text).toContain(en.landing.notYet.title);
    // CHG-141: the last call to action says what the visitor ends up with.
    expect(text).toContain(en.landing.final.body);
  });

  it('shows soles to a visitor in Peru once mounted', () => {
    mockRegion.code = 'PE';
    let tree!: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<WelcomeScreen />); });
    expect(textOf(tree)).toContain('S/ 59 a month per location');
  });

  it('every link and button has a label and a hint', () => {
    mockRegion.code = null;
    let tree!: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<WelcomeScreen />); });
    const pressables = tree.root.findAll((node) => node.props.accessibilityRole === 'link' && typeof node.type !== 'string');
    expect(pressables.length).toBeGreaterThanOrEqual(3);
    for (const node of pressables) {
      expect(node.props.accessibilityLabel).toBeTruthy();
      expect(node.props.accessibilityHint).toBeTruthy();
    }
  });
});

/**
 * Marketing claims must be true today (Peru DL 1044 art. 8, US FTC Act §5,
 * FTC 16 CFR 465). These phrases promise something the product does not do,
 * or imply customers or rankings we do not have.
 */
describe('marketing copy makes no unbacked claims', () => {
  const BANNED = [
    /cancel anytime/i,
    /cancela cuando quieras/i,
    /most (popular|chosen)/i,
    /m[aá]s (popular|elegido)/i,
    /#\s?1\b/,
    /thousands of/i,
    /miles de/i,
    /guarantee/i,
    /garantiza/i,
    /notif(ies|ica) (your|a tu)/i,
  ];
  const surfaces = {
    'en.landing': en.landing,
    'es.landing': es.landing,
    'en.auth': en.auth,
    'es.auth': es.auth,
    'en.upgrade': en.upgrade,
    'es.upgrade': es.upgrade,
  };
  const strings = (node: unknown): string[] =>
    typeof node === 'string' ? [node] : node && typeof node === 'object' ? Object.values(node).flatMap(strings) : [];

  it.each(Object.entries(surfaces))('%s', (_name, surface) => {
    for (const text of strings(surface)) {
      for (const pattern of BANNED) expect(text).not.toMatch(pattern);
    }
  });

  it('Spanish has every landing key English has', () => {
    const keys = (node: unknown, prefix = ''): string[] =>
      node && typeof node === 'object'
        ? Object.entries(node).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k))
        : [prefix];
    expect(keys(es.landing).sort()).toEqual(keys(en.landing).sort());
  });
});

/**
 * In-app copy (CHG-110, red team H3, M1, M3, M8, M9): the same rule as the
 * landing page, for the screens that made claims the code does not back.
 */
describe('in-app copy makes no unbacked claims', () => {
  const strings = (node: unknown): string[] =>
    typeof node === 'string' ? [node] : node && typeof node === 'object' ? Object.values(node).flatMap(strings) : [];
  const at = (locale: unknown, keyPath: string): unknown =>
    keyPath.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), locale);

  const SURFACES = ['pricing', 'capability', 'teamInvite', 'home.invite', 'shiftMessages', 'tour', 'analytics', 'scheduler.salesAdjusted', 'scheduler.demand', 'upgrade', 'profile.subscription'];
  const BANNED = [
    /real[- ]time|tiempo real/i, // nothing updates live (no realtime subscriptions)
    /\bAI\b|\bIA\b|AI-powered/, // research: do not lead with "AI"; the forecaster is statistical
    /join(ed)? (your|the|my) (manager's )?team|te has unido|únete al equipo/i, // invite codes join no one
    /notify eligible|confirm replacement/i, // shift messages are saved, never delivered
    /voluntary shift swaps|post open roles|Auto-Assign and run/i, // features that do not exist
    /cancel anytime|cancela cuando quieras/i,
    /\d+\s?% (fewer|faster|higher|menos|más)/i, // unsourced statistics
  ];

  it.each([['en', en], ['es', es]] as const)('%s', (_code, locale) => {
    const offending = SURFACES.flatMap((surface) => strings(at(locale, surface)).filter((text) => BANNED.some((pattern) => pattern.test(text))));
    expect(offending).toEqual([]);
  });

  // "Keep your data" is true, but over the free limits the schedule is read-only and extra
  // locations are locked (server/plans.ts); a promise of the first must say the second.
  it.each([
    ['en', en, /keep (all )?your data/i, /read-only/i],
    ['es', es, /conservas (todos )?tus datos/i, /solo lectura/i],
  ] as const)('%s: every "keep your data" says what becomes read-only', (_code, locale, promise, limit) => {
    const all = strings(locale).filter((text) => promise.test(text));
    expect(all.length).toBeGreaterThan(0);
    expect(all.filter((text) => !limit.test(text))).toEqual([]);
  });

  // CHG-141: the Home checklist stays until demand is set, which can be long after the
  // first published week (app/(tabs)/index.tsx: the third step is done when targets
  // exist), so its title names no first week. Auto-assign fills each shift template's
  // coverage from the team (hooks/useSchedulerHandlers.ts runAutoAssignFor passes no
  // demand targets), so the subtitle says the fill comes from the shifts and that
  // demand is what the Home "Staffing gaps" card is measured against.
  it.each([
    ['en', en, /first week/i, /fill each shift/i],
    ['es', es, /primera semana/i, /llenar cada turno/i],
  ] as const)('%s: the checklist says what auto-assign reads and what demand is for', (_code, locale, firstWeek, fillsShifts) => {
    const { title, subtitle } = locale.scheduler.onboarding;
    expect(title).not.toMatch(firstWeek);
    expect(subtitle).toMatch(fillsShifts);
    expect(subtitle.toLowerCase()).toContain(locale.home.staffingGaps.title.toLowerCase());
    expect(subtitle).toContain(locale.nav.home);
    expect([title, subtitle].filter((text) => /(unlock|desbloque)/i.test(text))).toEqual([]);
  });

  // The empty Team step once said auto-assign needs "2–3 people"; no such minimum exists
  // in services/shiftAssigner.ts, which fills a slot with any one eligible person. Every
  // locale must drop the range ("2–3", "2-3", "2 à 3").
  it.each(Object.entries(ALL_LOCALES))('%s: the empty Team step states no headcount minimum', (_code, locale) => {
    const text = (locale as typeof en).scheduler.workers.emptyDesc;
    expect(text).toEqual(expect.any(String));
    expect(text).not.toMatch(/\d\s*(?:[–-]|à|a|to)\s*\d/);
  });

  it('the tour has no unrendered "why" / "action" fields and no unreachable guides', () => {
    for (const locale of [en, es]) {
      const tour = locale.tour as unknown as Record<string, unknown>;
      expect(Object.keys(tour).filter((key) => ['manager', 'worker', 'home'].includes(key))).toEqual([]);
      const extra = ['overview', 'scheduler', 'analytics'].flatMap((mode) =>
        Object.entries((tour[mode] ?? {}) as Record<string, Record<string, string>>).flatMap(([step, fields]) =>
          Object.keys(fields).filter((field) => field !== 'title' && field !== 'desc').map((field) => `${mode}.${step}.${field}`),
        ),
      );
      expect(extra).toEqual([]);
    }
  });
});
