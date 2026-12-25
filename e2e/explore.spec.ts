/**
 * Seeded explorer (CHG-153): the browser half of the six-hourly QA round. In a time budget
 * it opens pages at desk and phone width, types hostile values into fields and presses
 * controls in sequence, choosing what earlier rounds touched least (scripts/qa/explore.ts).
 * After every step it checks the page: uncaught errors, console errors, proxy answers of
 * 500 or more, the error boundary, text that leaked a raw value (NaN, undefined, a
 * translation key), and content wider than the screen.
 *
 * Opt-in: HORARIO_EXPLORE=1 with a fresh HORARIO_DEV_ACCOUNT_ID (it seeds and then
 * changes that account). EXPLORE_SEED (default: the time), EXPLORE_MINUTES (default 12),
 * EXPLORE_OUT (report JSON) and EXPLORE_COVERAGE (JSON of touches per control, read and
 * updated, so coverage grows across rounds).
 */
import * as fs from 'fs';
import * as path from 'path';

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { AXE_TAGS, axeFindings, controlKey, HOSTILE_INPUTS, NEVER_PRESS, pickControl, seededRandom, textProblems, type Control } from '../scripts/qa/explore';
import { readIfPresent } from '../scripts/qa/files';
import { open } from './helpers';
import { seedAccount } from './seedAccount';

test.skip(process.env.HORARIO_EXPLORE !== '1', 'Set HORARIO_EXPLORE=1 with a fresh HORARIO_DEV_ACCOUNT_ID to run the explorer');

const MINUTES = Number(process.env.EXPLORE_MINUTES ?? 12);
const SEED = Number(process.env.EXPLORE_SEED ?? Date.now() % 1_000_000);
const OUT = process.env.EXPLORE_OUT ?? path.join('test-results', 'explore.json');
const COVERAGE = process.env.EXPLORE_COVERAGE ?? path.join('test-results', 'explore-coverage.json');
test.setTimeout((MINUTES + 6) * 60_000);

const PAGES = [
  '/',
  '/scheduler?section=workers',
  '/scheduler?section=templates',
  '/scheduler?section=forecast',
  '/scheduler?section=shifts',
  '/explore',
  '/profile',
  '/welcome',
];
const WIDTHS = [1280, 390];
const STEPS_PER_VISIT = 8;
const PRESSABLE = '[role="button"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], button';
const TYPABLE = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), textarea';

type Finding = { seed: number; page: string; width: number; kind: string; detail: string; trail: string[] };

const nameOf = (page: Page, selector: string, i: number) =>
  page.locator(selector).nth(i).evaluate((el) => {
    const e = el as HTMLElement & { placeholder?: string };
    const id = e.getAttribute('id');
    const byFor = id ? document.querySelector(`label[for="${id}"]`)?.textContent : '';
    const name = e.getAttribute('aria-label') || byFor || e.placeholder || e.innerText || e.getAttribute('title') || '';
    const testId = e.getAttribute('data-testid');
    return `${name.replace(/\s+/g, ' ').trim().slice(0, 60)}${testId ? ` [${testId}]` : ''}`;
  }, undefined, { timeout: 2000 });

/** Visible controls of the page, with the index that finds each again. */
const controlsOn = async (page: Page, route: string) => {
  const found: (Control & { selector: string; index: number })[] = [];
  for (const [selector, kind] of [[PRESSABLE, 'press'], [TYPABLE, 'input']] as const) {
    const all = page.locator(selector);
    const n = Math.min(await all.count(), 200);
    for (let i = 0; i < n; i += 1) {
      const el = all.nth(i);
      if (!(await el.isVisible().catch(() => false)) || (await el.isDisabled().catch(() => true))) continue;
      const name = await nameOf(page, selector, i).catch(() => '');
      if (kind === 'press' && NEVER_PRESS.test(name)) continue;
      found.push({ page: route, name: name || `${kind} #${i}`, kind, selector, index: i });
    }
  }
  return found;
};

const boundaryShown = (page: Page) => page.getByText(/Something went wrong/i).first().isVisible().catch(() => false);

test('explore the app with hostile input and check every step', async ({ page, request }) => {
  await seedAccount(request);
  const random = seededRandom(SEED);
  const touched: Record<string, number> = JSON.parse(readIfPresent(COVERAGE) ?? '{}');
  const before = Object.keys(touched).length;
  const findings: Finding[] = [];
  const typed: string[] = [];
  let trail: string[] = [];
  let where = { page: '', width: 0 };
  const note = (kind: string, detail: string) => {
    // One finding per kind and text on a page: a repeated console error is one problem.
    if (findings.some((f) => f.page === where.page && f.kind === kind && f.detail === detail.slice(0, 600))) return;
    findings.push({ seed: SEED, ...where, kind, detail: detail.slice(0, 600), trail: trail.slice(-6) });
  };
  page.on('pageerror', (e) => note('page error', e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Download the React DevTools|favicon|net::ERR_ABORTED/.test(m.text())) note('console error', m.text());
  });
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 500) note('server error', `${r.status()} ${r.request().postData()?.slice(0, 160) ?? r.url()}`);
  });
  page.on('dialog', (d) => {
    note('browser dialog', `${d.type()}: ${d.message().slice(0, 120)}`);
    void d.dismiss().catch(() => undefined);
  });

  const check = async () => {
    if (await boundaryShown(page)) note('error boundary', 'the error screen is showing');
    const text = await page.locator('body').innerText({ timeout: 5000 }).catch(() => '');
    for (const p of textProblems(text, typed)) note(p.kind, p.excerpt);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).catch(() => 0);
    if (overflow > 1) note('wider than the screen', `${overflow} px of horizontal scroll`);
  };
  const scan = async () => {
    // Scan a settled page: on the first paint the dev server's page has no title yet and a
    // half-hydrated tree (round 5's canary saw document-title, button-name and nested-interactive
    // 300 ms after load and none 3 s later, CHG-163). The title is set on mount by PageTitle.
    await page.waitForFunction(() => document.title !== '', null, { timeout: 10_000 }).catch(() => undefined);
    await page.waitForTimeout(1000);
    // A scan that fails is a finding: an unscanned page must not pass as a clean one (Codex review, PR 101).
    const result = await new AxeBuilder({ page })
      .withTags(AXE_TAGS)
      .analyze()
      .catch((e: unknown) => {
        // A press that navigated away mid-scan is the app moving, not a broken scan.
        if (!page.url().startsWith('http://localhost')) return null;
        note('accessibility scan failed', e instanceof Error ? e.message : String(e));
        return null;
      });
    if (!result) return;
    for (const f of axeFindings(result.violations)) note(f.kind, f.detail);
  };

  // Canary: plant one leaked value and one console error, and require that both are caught,
  // so a round with zero findings means the checks ran, not that they were blind.
  where = { page: '(canary)', width: 1280 };
  await open(page, '/welcome');
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => {
    const d = document.createElement('div');
    d.id = 'qa-canary';
    d.textContent = 'Total: NaN h';
    document.body.appendChild(d);
    const img = document.createElement('img');
    img.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
    document.body.appendChild(img);
    console.error('qa-canary console error');
  });
  await page.waitForTimeout(300);
  await check();
  await scan();
  const canary = findings.filter((f) => f.page === '(canary)').map((f) => f.kind).sort();
  // The planted problems must all be seen; anything else on /welcome is reported by the visits.
  expect(canary, 'the explorer failed to see its own planted problems').toEqual(expect.arrayContaining(['NaN shown', 'accessibility: image-alt', 'console error']));
  findings.length = 0;

  const log: string[][] = [];
  const deadline = Date.now() + MINUTES * 60_000;
  let steps = 0;
  let visits = 0;
  while (Date.now() < deadline) {
    const route = PAGES[Math.floor(random() * PAGES.length)];
    const width = WIDTHS[visits % WIDTHS.length];
    visits += 1;
    where = { page: route, width };
    trail = [`open ${route} at ${width} px`];
    // Echoes are judged per visit: a value typed on another page cannot excuse text here.
    typed.length = 0;
    log.push(trail);
    await page.setViewportSize({ width, height: width > 600 ? 900 : 844 });
    await open(page, route);
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(2500);
    await check();
    for (let s = 0; s < STEPS_PER_VISIT && Date.now() < deadline; s += 1) {
      const controls = await controlsOn(page, route);
      const choice = pickControl(controls, touched, random);
      if (!choice) break;
      const target = controls.find((c) => c === choice)!;
      const el = page.locator(target.selector).nth(target.index);
      touched[controlKey(choice)] = (touched[controlKey(choice)] ?? 0) + 1;
      try {
        if (choice.kind === 'input') {
          const value = HOSTILE_INPUTS[Math.floor(random() * HOSTILE_INPUTS.length)];
          typed.push(value);
          trail.push(`type ${JSON.stringify(value.slice(0, 40))} into "${choice.name}"`);
          await el.fill(value, { timeout: 4000 });
          if (random() < 0.4) await el.press('Enter', { timeout: 2000 });
        } else {
          trail.push(`press "${choice.name}"`);
          await el.click({ timeout: 4000 });
        }
      } catch {
        // Covered by another element or gone after an earlier step: that is the app moving, not a finding.
        trail.push('(could not act)');
      }
      steps += 1;
      await page.waitForTimeout(900);
      // A press that left the app's origin (a mail link, a store page) ends this visit.
      if (!page.url().startsWith('http://localhost')) break;
      await check();
    }
    if (page.url().startsWith('http://localhost')) await scan();
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ seed: SEED, minutes: MINUTES, visits, steps, newControls: Object.keys(touched).length - before, controlsKnown: Object.keys(touched).length, findings, visitsLog: log }, null, 2));
  fs.mkdirSync(path.dirname(COVERAGE), { recursive: true });
  fs.writeFileSync(COVERAGE, JSON.stringify(touched, null, 1));
  console.log(`explore seed ${SEED}: ${visits} visits, ${steps} steps, ${Object.keys(touched).length - before} controls never touched before, ${findings.length} findings → ${OUT}`);
  expect(findings, JSON.stringify(findings.slice(0, 15), null, 2)).toEqual([]);
});
