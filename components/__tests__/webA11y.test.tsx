/**
 * @jest-environment ./scripts/testing/rnWebJsdomEnvironment.js
 *
 * Accessibility of the web build (CHG-162). The components are rendered through
 * react-native-web, as the web app renders them, and checked with axe-core, the engine the
 * six-hourly QA round found the problems with. Before CHG-162 every form field rendered as
 * role="presentation" (InputField passed accessibilityRole="none"), so a screen reader was
 * told the field was not a text box.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import axe from 'axe-core';

import { computePostingHabit } from '@/utils/postingHabit';

import { PersonalizedFeed } from '../PersonalizedFeed';
import { ProfileAchievements } from '../ProfileAchievements';
import { SectionNav } from '../scheduler/SectionNav';
import { StreakCounter } from '../StreakCounter';
import { InputField } from '../scheduler/InputField';
import { TemplateBreakFields } from '../scheduler/TemplateBreakFields';
import { DiagnosticsPanel } from '../DiagnosticsPanel';
import { SyncStatusBar } from '../SyncStatusBar';
import { TemplateIdPicker } from '../scheduler/TemplateIdPicker';
import { TextActionButton } from '../scheduler/TextActionButton';
import { WorkerIdPicker } from '../scheduler/WorkerIdPicker';
import { WorkerLaborFields } from '../scheduler/WorkerLaborFields';

jest.mock('react-native', () => jest.requireActual('react-native-web'));
// SectionNav imports a type and a constant from the scheduler hook, which pulls in the router.
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }), useLocalSearchParams: () => ({}) }));

jest.mock('@/contexts/LocaleContext', () => {
  const { en } = jest.requireActual('@/locales/en');
  const resolve = (path: string): unknown =>
    path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], en);
  const fill = (text: string, params?: Record<string, string | number>) =>
    text.replace(/\{(\w+)\}/g, (whole, key: string) => (params && key in params ? String(params[key]) : whole));
  return {
    useT: () => ({ t: (path: string, params?: Record<string, string | number>) => (typeof resolve(path) === 'string' ? fill(resolve(path) as string, params) : path) }),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RULES = ['aria-prohibited-attr', 'nested-interactive', 'aria-required-children', 'aria-progressbar-name', 'label', 'aria-allowed-role', 'button-name', 'aria-toggle-field-name'];

async function rendered(node: React.ReactElement, inspect: (host: HTMLElement) => Promise<string[]> | string[]): Promise<string[]> {
  const host = document.createElement('main');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  try {
    return await inspect(host);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
}

const violations = (node: React.ReactElement) =>
  rendered(node, async (host) => {
    const result = await axe.run(host, { runOnly: { type: 'rule', values: RULES } });
    return result.violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.html.slice(0, 140)}`));
  });

/** Each switch as a screen reader gets it: role, name and checked state of the element that has the role. */
const switches = (node: React.ReactElement) =>
  rendered(node, (host) =>
    [...host.querySelectorAll('[role="switch"]')].map((el) => `${el.tagName.toLowerCase()} ${el.getAttribute('aria-label')} ${(el as HTMLInputElement).checked}`),
  );

/**
 * WCAG 2.5.3 Label in Name, checked directly: axe's rule needs layout, which jsdom does not
 * have (it reports the case as incomplete, so it would pass whatever the label). For every
 * control with an aria-label, its visible words must appear in it, in order. Symbols (✓, ·)
 * are not words; letters and digits are compared, case ignored, as axe does.
 */
const words = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/**
 * Text a sighted user reads, as axe computes it: aria-hidden text is still on screen, so it
 * counts (a step number in its marker did, round 5, CHG-163). Joined with no separator, as axe joins text nodes: two block texts "Ana" and "Cook" read
 * "AnaCook", which no label contains (round 4 found this in the browser, CHG-163).
 */
const visibleText = (el: Element): string =>
  [...el.childNodes]
    .map((n) => (n.nodeType === 3 ? n.textContent ?? '' : n instanceof Element ? visibleText(n) : ''))
    .join('');
const labelNotInName = (node: React.ReactElement) =>
  rendered(node, (host) =>
    [...host.querySelectorAll('[aria-label]')]
      .filter((el) => /^(button|tab|link|switch|checkbox|radio)$/.test(el.getAttribute('role') ?? el.tagName.toLowerCase()))
      .map((el) => ({ name: words(el.getAttribute('aria-label') ?? ''), visible: words(visibleText(el)) }))
      .filter(({ name, visible }) => visible && !name.includes(visible))
      .map(({ name, visible }) => `name "${name}" does not contain the visible "${visible}"`),
  );

const laborForm = { name: '', role: '', skills: '', birthDate: '', nightWorker: true, weeklyLimitOptOut: false, noFixedHours: false };
const breakForm = { breakMinutes: '30', breakStart: '12:00', breakPaid: 'true', start: '09:00', end: '17:00' };

describe('web accessibility (react-native-web + axe-core)', () => {
  it('a form field is a named text box', async () => {
    expect(await violations(<InputField label="Worker name" value="" onChangeText={() => undefined} placeholder="e.g. Alice" />)).toEqual([]);
  });

  it('the worker id field is a named text box too', async () => {
    expect(await violations(<WorkerIdPicker label="Worker" value="" onChangeText={() => undefined} workers={[]} />)).toEqual([]);
  });

  it('a switch is one control with its own name and state, not a switch inside a switch', async () => {
    const labor = <WorkerLaborFields workerForm={laborForm as any} updateWorkerField={() => () => undefined} />;
    expect(await violations(labor)).toEqual([]);
    expect(await switches(labor)).toEqual(['input Night worker true', 'input Opted out of the weekly limit false', 'input No fixed hours false']);
    const breaks = <TemplateBreakFields form={breakForm} update={() => () => undefined} />;
    expect(await violations(breaks)).toEqual([]);
    expect(await switches(breaks)).toEqual(['input Paid break (counts as time worked) true']);
  });

  it('the posting habit is a list of list items', async () => {
    const habit = computePostingHabit(
      [{ date: '2026-11-09', status: 'Published', publishedAt: '2026-11-01T12:00:00.000Z' }],
      { today: '2026-11-18', noticeDays: 7, timeZone: 'UTC' },
    );
    expect(await violations(<StreakCounter habit={habit} goal={{ days: 7, lawDays: null, ifCoveredDays: null }} />)).toEqual([]);
  });

  it('a milestone progress bar has a name', async () => {
    expect(await violations(<ProfileAchievements items={[{ id: 'a', title: 'First week published', description: 'Publish a week', progress: 1, goal: 4 }]} />)).toEqual([]);
  });

  it('the scheduler steps say what they show, count included (WCAG 2.5.3)', async () => {
    const nav = <SectionNav active="workers" onSelect={() => undefined} done={{ workers: true }} counts={{ workers: 4, templates: 2 }} />;
    expect(await violations(nav)).toEqual([]);
    expect(await labelNotInName(nav)).toEqual([]);
  });

  it('a suggested action is named by its visible title and summary (WCAG 2.5.3)', async () => {
    const items = [{ id: 'gaps', title: 'Fill 1 staffing gap(s)', summary: 'Published shifts do not cover the demand yet.', score: 0.9, kind: 'gaps' }];
    const feed = <PersonalizedFeed items={items as any} />;
    expect(await violations(feed)).toEqual([]);
    expect(await labelNotInName(feed)).toEqual([]);
  });
  it('a worker or template chip is named by all of its visible text (WCAG 2.5.3)', async () => {
    const workers = [{ id: 'w1', displayId: 'W-1', name: 'Ana', role: 'Cook' }, { id: 'w2', displayId: 'W-2', name: 'Ben', role: '' }];
    const templates = [{ id: 't1', name: 'Closing', role: 'Sales', start: '16:00', end: '20:00' }];
    const people = <WorkerIdPicker label="Worker" value="" onChangeText={() => undefined} workers={workers as any} />;
    const shifts = <TemplateIdPicker label="Template" value="" onChangeText={() => undefined} templates={templates as any} />;
    expect(await labelNotInName(people)).toEqual([]);
    expect(await labelNotInName(shifts)).toEqual([]);
  });
  it('a text button keeps its visible words in its spoken name when a translation drops them (WCAG 2.5.3)', async () => {
    const button = <TextActionButton label="Marcar entrada" accessibilityLabel="Marcar la entrada de Ana" onPress={() => undefined} />;
    expect(await labelNotInName(button)).toEqual([]);
  });
  it('a spinner is a named progress bar (round 5 found an unnamed one while saving, CHG-163)', async () => {
    expect(await violations(<SyncStatusBar status="saving" />)).toEqual([]);
  });

  it('a step tab is named with the number drawn in its marker (round 5, CHG-163)', async () => {
    const fresh = <SectionNav active="workers" onSelect={() => undefined} done={{ workers: false, templates: false, forecast: false, shifts: false }} counts={{}} />;
    expect(await labelNotInName(fresh)).toEqual([]);
  });
  it('the diagnostics buttons say their visible words (QA round 5, CHG-163)', async () => {
    expect(await labelNotInName(<DiagnosticsPanel />)).toEqual([]);
  });
});
