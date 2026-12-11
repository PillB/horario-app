/**
 * The scheduling flow, end to end: team, templates, days off, auto-assign,
 * publish, analytics. One serial run that builds on its own rows.
 */
import { expect, test, type Page } from '@playwright/test';

import { addTemplate, addWorker, dateIn, open, openStep, proxyResponse, unique } from './helpers';

const ROLE = unique('Barista');
const ANA = unique('Ana');
const LUIS = unique('Luis');
const TEMPLATE = unique('Morning');
// A date no other run of the day reuses is not needed: the role is unique.
const DATE = dateIn(9);

test.describe.configure({ mode: 'serial' });

/** The list starts with the next few shifts; a shared tenant can hold more. */
const showAllShifts = async (page: Page) => {
  const more = page.getByTestId('roster-show-all');
  if ((await more.count()) > 0 && (await more.innerText()).startsWith('Show all')) await more.click();
};

test('SC-1 adds two workers and they survive a reload', async ({ page }) => {
  await openStep(page, 'workers');
  await addWorker(page, ANA, ROLE);
  await addWorker(page, LUIS, ROLE);
  await page.reload();
  await expect(page.getByText(ANA, { exact: true }).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(LUIS, { exact: true }).first()).toBeVisible();
});

test('SC-2 edits a worker through the form', async ({ page }) => {
  await openStep(page, 'workers');
  await page.getByRole('button', { name: `Edit worker ${LUIS}` }).click();
  await expect(page.getByLabel('Worker name')).toHaveValue(LUIS);
  await page.getByLabel('Worker skills').fill('Latte art');
  const saved = proxyResponse(page, 'upsertWorker');
  await page.getByTestId('add-worker-btn').click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByTestId('scheduler-action-banner')).toContainText(`${LUIS} updated`);
  await expect(page.getByLabel('Worker name')).toHaveValue('');
  await page.reload();
  await expect(page.getByText('Latte art').first()).toBeVisible({ timeout: 60_000 });
});

test('SC-3 gives both workers availability on every weekday', async ({ page }) => {
  await openStep(page, 'workers');
  for (const name of [ANA, LUIS]) {
    await page.getByRole('button', { name: `Select worker ${name}` }).first().click();
    for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) {
      const chip = page.getByTestId(`availability-day-${day}`);
      if ((await chip.getAttribute('aria-checked')) !== 'true') await chip.click();
    }
    // Several days are one all-or-nothing request (CHG-109, F-5).
    const saved = proxyResponse(page, 'addAvailabilitySlots');
    await page.getByRole('button', { name: 'Add availability', exact: true }).click();
    expect((await saved).status()).toBe(200);
    await expect(page.getByRole('button', { name: 'Assign now' }).or(page.getByText('Availability saved')).first()).toBeVisible();
  }
});

test('SC-4 adds a shift template, then edits its coverage', async ({ page }) => {
  await openStep(page, 'templates');
  await addTemplate(page, TEMPLATE, ROLE);
  await page.getByRole('button', { name: `Edit template ${TEMPLATE}` }).click();
  await expect(page.getByLabel('Template name')).toHaveValue(TEMPLATE);
  await page.getByLabel('Required coverage').fill('2');
  const saved = proxyResponse(page, 'upsertShiftTemplate');
  await page.getByTestId('add-template-btn').click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByTestId('scheduler-action-banner')).toContainText(`${TEMPLATE} updated`);
});

test('SC-5 a day off is saved on the server and keeps the worker out of auto-assign', async ({ page }) => {
  await openStep(page, 'workers');
  const daysOff = page.getByTestId('team-days-off');
  await daysOff.getByRole('radio', { name: LUIS, exact: true }).click();
  await page.getByTestId('day-off-date').fill(DATE);
  await page.getByTestId('day-off-reason').fill('Family');
  const saved = proxyResponse(page, 'upsertTimeOff');
  await page.getByTestId('day-off-add').click();
  expect((await saved).status()).toBe(200);
  await page.reload();
  const reloaded = page.getByTestId('team-days-off');
  await reloaded.getByRole('radio', { name: LUIS, exact: true }).click({ timeout: 60_000 });
  try {
    await expect(reloaded.getByText(DATE)).toBeVisible();
  } catch (error) {
    // Said apart: the list failed to load (its card shows the proxy's error) or loaded without the row.
    const loadError = reloaded.getByTestId('days-off-load-error');
    const shown = (await loadError.count()) > 0 ? await loadError.innerText() : 'none';
    const listed = await reloaded.getByTestId(/^day-off-\d{4}-\d{2}-\d{2}$/).allInnerTexts();
    throw new Error(`Day off ${DATE} for ${LUIS} is not listed after the reload. Load error on the card: ${shown}. Days listed: ${listed.length > 0 ? listed.join(' | ') : 'none'}. ${String(error)}`);
  }

  await openStep(page, 'shifts');
  await page.getByLabel('Date', { exact: true }).fill(DATE);
  await page.getByRole('button', { name: /^Auto-assign workers/ }).click();
  await expect(page.getByTestId('apply-auto-assign')).toBeVisible({ timeout: 60_000 });
  // The run fills the week of DATE. Coverage is 2 and Luis is off on DATE: on that day Ana is
  // suggested and one position stays open; on the other days of the week both are suggested.
  await expect(page.getByText(`${ANA} → ${TEMPLATE} on ${DATE}`)).toBeVisible();
  await expect(page.getByText(`${LUIS} → ${TEMPLATE} on ${DATE}`)).toHaveCount(0);
  await expect(page.getByText(new RegExp(`^${LUIS} → ${TEMPLATE} on `)).first()).toBeVisible();
  // CHG-119: the exact solver ran in this real browser (Web Worker + HiGHS WebAssembly), not the
  // greedy fallback, within its 2 s budget; the whole run (worker start and WASM load included)
  // within the client's budget + grace of 10 s.
  const solve = await page.evaluate(() => (globalThis as { __horarioLastSolve?: Record<string, unknown> }).__horarioLastSolve);
  console.log(`[solver in browser] ${JSON.stringify(solve)}`);
  expect(solve).toMatchObject({ engine: 'ilp' });
  expect(solve?.fallbackReason).toBeUndefined();
  expect(Number(solve?.solveMs)).toBeLessThanOrEqual(2500);
  expect(Number(solve?.wallMs)).toBeLessThan(10_000);
  const stored = proxyResponse(page, 'addRosterShifts');
  await page.getByTestId('apply-auto-assign').click();
  expect((await stored).status()).toBe(200);
  // One request saves every suggestion; then the suggestions go away.
  await expect(page.getByTestId('apply-auto-assign')).toHaveCount(0, { timeout: 30_000 });
  await showAllShifts(page);
  await expect(page.getByRole('button', { name: `Publish this shift: ${ANA}, ${DATE}` })).toBeVisible();
});

test('SC-6 publishes the shift and marks the worker as told', async ({ page }) => {
  await openStep(page, 'shifts');
  await expect(page.locator('[data-testid^="remove-shift-"]').first()).toBeVisible({ timeout: 60_000 });
  await showAllShifts(page);
  const publish = page.getByRole('button', { name: `Publish this shift: ${ANA}, ${DATE}` });
  await expect(publish).toBeVisible({ timeout: 60_000 });
  const published = proxyResponse(page, 'updateShiftStatus');
  await publish.click();
  // This account has no location, so the labor rules cannot be checked: the app says so and asks first.
  await expect(page.getByText(/could not be checked: they have no location with labor rules/)).toBeVisible();
  await page.getByRole('button', { name: 'Publish anyway' }).click();
  expect((await published).status()).toBe(200);
  const told = proxyResponse(page, 'markShiftNotified');
  await page.getByRole('button', { name: `Mark this shift as told to the worker: ${ANA}, ${DATE}` }).click();
  expect((await told).status()).toBe(200);
  await expect(page.getByTestId('scheduler-action-banner')).toContainText('No message was sent');
});

test('SC-7 analytics shows the worker and filters by period', async ({ page }) => {
  await open(page, '/explore');
  await expect(page.getByTestId('analytics-coverage-rate')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(ANA).first()).toBeVisible();
  await page.getByTestId('analytics-period-month').click();
  await expect(page.getByTestId('analytics-period-month')).toHaveAttribute('aria-checked', 'true');
  // The shift is nine days ahead: outside "last 4 weeks".
  await expect(page.getByText(ANA)).toHaveCount(0);
  await page.getByTestId('analytics-period-all').click();
  await expect(page.getByText(ANA).first()).toBeVisible();
});
