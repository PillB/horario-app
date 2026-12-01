/**
 * Click sweep (CHG-110): every page of the app is opened and every visible
 * button, link, tab, checkbox, radio and switch on it is pressed, one at a
 * time from a fresh load of the page. After each press it records what went
 * wrong: an uncaught page error, a console error, a proxy answer of 500 or
 * more, the error boundary, or a press that changed nothing on the screen.
 *
 * Opt-in (HORARIO_SWEEP=1) with a fresh HORARIO_DEV_ACCOUNT_ID: it seeds its
 * own rows through the real proxy and its presses delete and publish them.
 * The report goes to SWEEP_OUT (JSON), default test-results/sweep.json.
 */
import * as fs from 'fs';
import * as path from 'path';

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import { dateIn, open } from './helpers';

test.skip(process.env.HORARIO_SWEEP !== '1', 'Set HORARIO_SWEEP=1 with a fresh HORARIO_DEV_ACCOUNT_ID to run the click sweep');
// 16 pages and about 400 controls, each pressed from a fresh load: well over an hour.
test.setTimeout(150 * 60_000);

const OUT = process.env.SWEEP_OUT ?? path.join('test-results', 'sweep.json');

const ALL_PAGES = [
  '/',
  '/scheduler?section=workers',
  '/scheduler?section=templates',
  '/scheduler?section=forecast',
  '/scheduler?section=shifts',
  '/explore',
  '/profile',
  '/diagnostics',
  '/welcome',
  '/terms',
  '/privacy',
  '/admin',
  '/pay',
  '/sign-in',
  '/sign-up',
  '/no-such-page',
];
/** SWEEP_PAGES=/terms,/privacy sweeps only those pages (e.g. to re-check after a fix). */
const PAGES = process.env.SWEEP_PAGES ? process.env.SWEEP_PAGES.split(',') : ALL_PAGES;

/** Presses that would end the session or leave the app; listed, never pressed. */
const SKIP = /sign out|log out|cerrar sesi/i;

const CONTROLS =
  '[role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"], a[href], button';

type Problem = { page: string; control: string; kind: string; detail: string };
type Press = { page: string; control: string; effect: 'url' | 'screen' | 'state' | 'none' | 'skipped' | 'gone' | 'disabled' | 'error' };

const proxy = async (request: APIRequestContext, body: Record<string, unknown>) => {
  const res = await request.post('/api/secure-proxy', { data: body });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  expect(res.status(), `seed ${String(body.action)}: ${JSON.stringify(json).slice(0, 200)}`).toBeLessThan(300);
  return json;
};

/** A small account: one location, three people with availability, two templates, a week of shifts, one override. */
const seed = async (request: APIRequestContext) => {
  const loc = (await proxy(request, {
    action: 'upsertLocation',
    location: { name: 'Sweep Lima', countryCode: 'PE', jurisdictionCode: 'PE', timeZone: 'America/Lima', industry: 'food_service', employerHeadcount: 3 },
  })).location as { id: string };
  const people: string[] = [];
  for (const name of ['Sweep Ana', 'Sweep Ben', 'Sweep Cris']) {
    const w = (await proxy(request, { action: 'upsertWorker', worker: { id: crypto.randomUUID(), name, role: 'Cook', skills: ['Grill'] } })).worker as { id: string };
    people.push(w.id);
    await proxy(request, {
      action: 'addAvailabilitySlots',
      availability: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => ({ id: crypto.randomUUID(), workerId: w.id, dayOfWeek: day, fromTime: '00:00', toTime: '23:59' })),
    });
  }
  const templates: string[] = [];
  for (const [name, start, end] of [['Sweep AM', '08:00', '16:00'], ['Sweep PM', '16:00', '23:00']]) {
    const t = (await proxy(request, { action: 'upsertShiftTemplate', template: { id: crypto.randomUUID(), name, role: 'Cook', startTime: start, endTime: end, coverage: 1 } })).template as { id: string };
    templates.push(t.id);
  }
  await proxy(request, {
    action: 'addRosterShifts',
    shifts: [1, 2, 3].map((d, i) => ({ id: crypto.randomUUID(), date: dateIn(d), workerId: people[i], templateId: templates[i % 2], location: loc.id, status: 'Draft' })),
  });
  await proxy(request, { action: 'upsertTargets', targets: [{ date: dateIn(1), role: 'Cook', required: 2, source: 'override' }] });
  await proxy(request, { action: 'upsertTimeOff', timeOff: { workerId: people[2], date: dateIn(5), reason: 'Sweep' } });
};

const label = async (page: Page, i: number) =>
  page.locator(CONTROLS).nth(i).evaluate((el) => {
    const e = el as HTMLElement;
    const name = e.getAttribute('aria-label') || e.innerText || e.getAttribute('title') || '';
    const id = e.getAttribute('data-testid');
    return `${name.replace(/\s+/g, ' ').trim().slice(0, 80)}${id ? ` [${id}]` : ''}`;
  });

const visibleControls = async (page: Page) => {
  const all = page.locator(CONTROLS);
  const out: number[] = [];
  const n = await all.count();
  for (let i = 0; i < n; i += 1) if (await all.nth(i).isVisible().catch(() => false)) out.push(i);
  return out;
};

const settle = async (page: Page) => {
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(1500);
};

type Note = (kind: string, detail: string) => void;
type Effect = Press['effect'];

const boundaryShown = (page: Page) => page.getByText(/Something went wrong/i).first().isVisible().catch(() => false);

/** The visible control with this label after a fresh load of the page, or -1. */
const findControl = async (page: Page, name: string) => {
  for (const i of await visibleControls(page)) if ((await label(page, i).catch(() => '')) === name) return i;
  return -1;
};

const snapshot = async (page: Page, stateOf: () => Promise<string>) => ({
  url: page.url(),
  text: await page.locator('body').innerText().catch(() => ''),
  state: await stateOf(),
});

/** Opens the page again, presses one control and says what it did. */
const pressOne = async (page: Page, route: string, name: string, note: Note): Promise<Effect> => {
  if (SKIP.test(name)) return 'skipped';
  await open(page, route);
  await settle(page);
  const target = await findControl(page, name);
  if (target === -1) return 'gone';
  const el = page.locator(CONTROLS).nth(target);
  if (await el.isDisabled().catch(() => false)) return 'disabled';
  const href = await el.getAttribute('href').catch(() => null);
  if (href && /^https?:/.test(href) && !href.includes('localhost')) return 'skipped';
  // Switches, checkboxes, tabs and collapsibles change only their state attributes.
  // A press that navigates away leaves no element: without a timeout, evaluate waits for it forever
  // (the sweep stalled on Profile's "Terms of Service" link, which opens /terms).
  const stateOf = () =>
    el
      .evaluate((e) => ['aria-checked', 'aria-expanded', 'aria-selected', 'aria-pressed'].map((a) => e.getAttribute(a)).join('|'), undefined, { timeout: 2000 })
      .catch(() => 'gone');
  const before = await snapshot(page, stateOf);
  try {
    await el.click({ timeout: 5000 });
  } catch (e) {
    note('not pressable', (e as Error).message.split('\n')[0]);
    return 'error';
  }
  await page.waitForTimeout(1200);
  if (await boundaryShown(page)) note('error boundary', 'after press');
  const after = await snapshot(page, stateOf);
  if (after.url !== before.url) return 'url';
  if (after.text !== before.text) return 'screen';
  return after.state !== before.state ? 'state' : 'none';
};

const writeReport = (problems: Problem[], presses: Press[]) => {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ problems, silent: presses.filter((p) => p.effect === 'none'), presses }, null, 2));
};

test('every control on every page responds without an error', async ({ page, request }) => {
  await seed(request);
  const problems: Problem[] = [];
  const presses: Press[] = [];
  let current = { page: '', control: '' };
  const note: Note = (kind, detail) => problems.push({ ...current, kind, detail: detail.slice(0, 300) });

  page.on('pageerror', (e) => note('page error', e.message));
  page.on('console', (m) => {
    // The not-found page answers 404 on purpose.
    const expected404 = current.page === '/no-such-page' && /status of 404/.test(m.text());
    if (m.type() === 'error' && !expected404 && !/Download the React DevTools|favicon|net::ERR_ABORTED/.test(m.text())) note('console error', m.text());
  });
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 500) note('server error', `${r.status()} ${r.request().postData()?.slice(0, 120) ?? r.url()}`);
  });

  for (const route of PAGES) {
    current = { page: route, control: '(load)' };
    await open(page, route);
    await settle(page);
    if (await boundaryShown(page)) note('error boundary', 'on load');
    const names: string[] = [];
    for (const i of await visibleControls(page)) names.push(await label(page, i).catch(() => `#${i}`));
    for (const name of names) {
      current = { page: route, control: name };
      if (process.env.SWEEP_VERBOSE) console.log(`press ${route} :: ${name}`);
      presses.push({ page: route, control: name, effect: await pressOne(page, route, name, note) });
    }
    // Written after every page, so a run that stops early still leaves what it found.
    writeReport(problems, presses);
  }

  // A tab or filter that is already selected rightly does nothing; everything else that did nothing is listed.
  const silent = presses.filter((p) => p.effect === 'none');
  // A switch that changes nothing a screen reader can read is a problem (CLAUDE.md: pass aria-checked).
  for (const p of silent) if (/switch\]$/.test(p.control)) problems.push({ page: p.page, control: p.control, kind: 'no state', detail: 'pressed, but aria-checked did not change' });
  writeReport(problems, presses);
  console.log(`sweep: ${presses.length} controls, ${problems.length} problems, ${silent.length} with no visible effect → ${OUT}`);
  expect(problems, JSON.stringify(problems.slice(0, 20), null, 2)).toEqual([]);
});
