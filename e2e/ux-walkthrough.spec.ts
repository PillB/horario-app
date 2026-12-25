/**
 * The UX walkthrough of 2026-12-20, step by step in a browser (CHG-161). Each test
 * repeats what the report did and measures what it saw go wrong. It runs last, on the
 * account the other specs share, so it asserts on its own rows and on layout only.
 * Pictures go to e2e-pictures/ (CI keeps them as "ux-pictures"): a check can measure
 * an overflow, a person still has to look at the page.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

import { addDaysToKey, todayKey } from '../utils/dateKeys';
import { weekStartOf } from '../utils/planningWeek';

import { addTemplate, addWorker, open, openStep, proxyResponse, unique } from './helpers';

const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 860 };
const ROLE = unique('Cocina');
const JOSE = unique('José');
const ROSA = unique('Rosa');
const TEMPLATE = unique('Mañana');
/**
 * Next Monday where the business is (UX-6 puts it in Lima): the shift that UX-4 gives to Rosa,
 * which UX-8 publishes and reads as Rosa under "Next week". The roster step opens on next week
 * from Thursday on, so "one click on Next" was the week after next when CI ran on a Friday.
 */
const ROSA_DATE = addDaysToKey(weekStartOf(todayKey('America/Lima')), 7);

/** Moves the roster step's week picker until the form's date is in the week that starts on `monday`. */
const showWeek = async (page: Page, monday: string) => {
  const form = page.getByLabel('Date', { exact: true });
  await expect(async () => {
    const shown = weekStartOf(await form.inputValue());
    if (shown !== monday) await page.getByTestId(shown < monday ? 'week-picker-next' : 'week-picker-prev').click();
    expect(weekStartOf(await form.inputValue())).toBe(monday);
  }).toPass({ timeout: 30_000 });
};

test.describe.configure({ mode: 'serial' });

const picture = (page: Page, name: string) => page.screenshot({ path: `e2e-pictures/${name}.png`, fullPage: true });

/** Text lines an element takes: its height over its line height. */
const linesOf = (locator: Locator) =>
  locator.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));

const allWeek = async (page: Page, name: string) => {
  await page.getByRole('button', { name: `Select worker ${name}` }).first().click();
  for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) {
    const chip = page.getByTestId(`availability-day-${day}`);
    if ((await chip.getAttribute('aria-checked')) !== 'true') await chip.click();
  }
  const saved = proxyResponse(page, 'addAvailabilitySlots');
  await page.getByRole('button', { name: 'Add availability', exact: true }).click();
  expect((await saved).status()).toBe(200);
};

test('UX-1 the scheduler header reads as whole phrases on a phone', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await openStep(page, 'workers');
  // Before: four texts of two or three lines each, side by side.
  expect({ zone: await linesOf(page.getByTestId('timezone-bar-zone')), now: await linesOf(page.getByTestId('timezone-bar-now')) })
    .toEqual({ zone: 1, now: 1 });
  await picture(page, '1-scheduler-phone');
});

test('UX-2 the setup introduction stays inside its card, at desk and phone width', async ({ page }) => {
  // Setup is not finished yet: the account has no demand.
  for (const size of [DESK, PHONE]) {
    await page.setViewportSize(size);
    await open(page, '/');
    const intro = page.getByTestId('setup-intro');
    await expect(intro).toBeVisible({ timeout: 60_000 });
    const past = await intro.evaluate((el) => {
      const card = el.parentElement!.parentElement!.getBoundingClientRect();
      return Math.max(...[...el.querySelectorAll('*')].map((child) => child.getBoundingClientRect().right)) - card.right;
    });
    expect(past, `pixels past the card's right edge at ${size.width} px`).toBeLessThanOrEqual(0);
    await expect(page.getByText('Say how many people you need')).toBeVisible();
    await picture(page, `2-home-setup-${size.width}`);
  }
});

test('UX-3 demand starts from the templates, not from made-up numbers', async ({ page }) => {
  await openStep(page, 'workers');
  for (const name of [JOSE, ROSA]) {
    await addWorker(page, name, ROLE);
    await allWeek(page, name);
  }
  await openStep(page, 'templates');
  await addTemplate(page, TEMPLATE, ROLE);
  await openStep(page, 'forecast');
  await page.getByLabel('Role', { exact: true }).first().fill(ROLE);
  // The one template of this role needs one person.
  await expect(page.getByLabel('People per day')).toHaveValue('1');
  await expect(page.getByLabel('Notes', { exact: true }).first()).toHaveValue('');
  const saved = proxyResponse(page, 'upsertTargets');
  await page.getByRole('button', { name: 'Save baseline targets' }).click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByTestId('open-positions-now')).toBeVisible();
  await picture(page, '3-demand');
});

test('UX-4 a shift goes to another person in the week being planned', async ({ page }) => {
  await openStep(page, 'shifts');
  await page.getByTestId('week-picker-next').click();
  await showWeek(page, ROSA_DATE);
  const range = await page.getByTestId('week-picker-range').innerText();
  const date = ROSA_DATE;
  await expect(page.getByLabel('Date', { exact: true })).toHaveValue(date);
  await page.getByRole('button', { name: `Select worker ${JOSE}` }).first().click();
  await page.getByRole('button', { name: `Select template ${TEMPLATE}` }).first().click();
  const added = proxyResponse(page, 'upsertRosterShift');
  await page.getByRole('button', { name: 'Save as draft' }).click();
  expect((await added).status()).toBe(200);
  // Saving keeps the week on screen.
  await expect(page.getByTestId('week-picker-range')).toHaveText(range);

  await page.getByRole('button', { name: `Change the person on the shift of ${JOSE}, ${date}` }).click();
  await expect(page.getByRole('button', { name: `Give the shift to ${ROSA}` })).toBeVisible();
  await picture(page, '4-change-person');
  const changed = proxyResponse(page, 'upsertRosterShift');
  await page.getByRole('button', { name: `Give the shift to ${ROSA}` }).click();
  expect((await changed).status()).toBe(200);
  await expect(page.getByRole('button', { name: `Change the person on the shift of ${ROSA}, ${date}` })).toBeVisible();
  await expect(page.getByRole('button', { name: `Change the person on the shift of ${JOSE}, ${date}` })).toHaveCount(0);
});

test('UX-5 Home shows the size of the team once there is one', async ({ page }) => {
  await open(page, '/');
  await expect(page.getByTestId('home-team-title')).toHaveText(/^Your team: \d+ people$/, { timeout: 60_000 });
  await picture(page, '5-home');
});

test('UX-6 a business in Peru sees its public holidays in the calendar', async ({ page }) => {
  await open(page, '/');
  await expect(page.getByTestId('home-team-title')).toHaveText(/people$/, { timeout: 60_000 });
  const card = page.getByTestId('location-setup-card');
  // A second run on the same account already has the location.
  if (await card.isVisible()) {
    // The list of countries shows until the detected country arrives and folds it, so a step can meet either.
    const search = card.getByTestId('location-country-search');
    await expect(async () => {
      if ((await search.count()) === 0) await card.getByTestId('location-change-country').click({ timeout: 1_000 });
      await search.fill('Peru', { timeout: 1_000 });
      await card.getByTestId('country-option-PE').click({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    const other = card.getByTestId('region-option-other');
    if (await other.count()) await other.click();
    await card.getByTestId('location-name').fill('Café Miraflores');
    await card.getByTestId('location-timezone').fill('America/Lima');
    await card.getByTestId('industry-option-food_service').click();
    await card.getByTestId('location-headcount').fill('6');
    const saved = proxyResponse(page, 'upsertLocation');
    await card.getByTestId('location-save').click();
    expect((await saved).status()).toBe(200);
  }
  await openStep(page, 'shifts');
  await page.getByTestId('roster-view-calendar').click();
  const holiday = page.locator('[data-testid^="calendar-holiday-"]').filter({ visible: true });
  // The longest stretch without a national holiday, New Year to Holy Week, is under 17 weeks.
  for (let week = 0; week < 17 && (await holiday.count()) === 0; week += 1) await page.getByTestId('week-picker-next').click();
  await expect(holiday.first()).toHaveText(/^Holiday: \S+/);
  await picture(page, '6-calendar-holiday');
});

test('UX-7 the same pages in Spanish, for the pictures', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('@horario:language', 'es'));
  for (const size of [DESK, PHONE]) {
    await page.setViewportSize(size);
    await open(page, '/');
    await expect(page.getByTestId('home-team-title')).toHaveText(/^Tu equipo: \d+ personas$/, { timeout: 60_000 });
    await picture(page, `7-inicio-${size.width}`);
    for (const step of ['workers', 'forecast', 'shifts'] as const) {
      await openStep(page, step);
      await picture(page, `7-planificador-${step}-${size.width}`);
    }
  }
});

test('UX-8 a person on the team reads the published week and their own shifts, with nothing to edit', async ({ page }) => {
  // As the manager: Rosa's shift is published, and her id on the team is read.
  const listed = proxyResponse(page, 'listWorkers');
  await openStep(page, 'shifts');
  const { workers } = (await (await listed).json()) as { workers: { id: string; name: string }[] };
  const rosa = workers.find((w) => w.name === ROSA);
  expect(rosa, `${ROSA} on the team`).toBeDefined();
  await showWeek(page, ROSA_DATE);
  const published = proxyResponse(page, 'updateShiftStatus');
  await page.getByRole('button', { name: `Publish this shift: ${ROSA}, ${ROSA_DATE}` }).click();
  // The app asks first when the labor rules have something to say about the week.
  const anyway = page.getByRole('button', { name: 'Publish anyway' });
  await Promise.race([published, anyway.waitFor({ timeout: 30_000 }).catch(() => undefined)]);
  if (await anyway.isVisible()) await anyway.click();
  expect((await published).status()).toBe(200);

  // As Rosa: the dev server signs every request in as the manager, so only the answer to "who am I" is hers.
  await page.route('**/api/secure-proxy', async (route) => {
    const body = route.request().postDataJSON() as { action?: string } | null;
    if (body?.action !== 'whoAmI') return route.continue();
    return route.fulfill({ json: { userId: 'rosa', canManage: false, worker: { id: rosa!.id, name: ROSA, role: ROLE, archived: false }, claim: null } });
  });
  for (const size of [DESK, PHONE]) {
    await page.setViewportSize(size);
    await open(page, '/');
    await expect(page.getByTestId('my-next-week')).toContainText(TEMPLATE, { timeout: 60_000 });
    await expect(page.getByTestId('home-add-people')).toHaveCount(0);
    await picture(page, `8-staff-home-${size.width}`);
    await open(page, '/scheduler');
    await expect(page.getByTestId('staff-schedule')).toBeVisible({ timeout: 60_000 });
    await page.getByTestId('week-picker-next').click();
    await expect(page.getByTestId(`staff-day-${ROSA_DATE}`)).toContainText(`${ROSA} · you`);
    await expect(page.getByTestId('section-tab-workers')).toHaveCount(0);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(wide, `pixels of sideways scrolling at ${size.width} px`).toBeLessThanOrEqual(0);
    await picture(page, `8-staff-week-${size.width}`);
  }
});
