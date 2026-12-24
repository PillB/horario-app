/**
 * Shared helpers for the browser tests (rewritten in CHG-098 for the
 * step-by-step scheduler of CHG-095).
 *
 * The tests run against a dev server with the local auth bypass
 * (HORARIO_INSECURE_DEV_AUTH) and a local Supabase, so every run shares one
 * tenant. Each test therefore creates rows under a name that is unique to the
 * run and asserts only on those rows.
 */
import { expect, type Page, type Response } from '@playwright/test';

/** A short suffix unique to this run, e.g. "k3f9". */
export const RUN = Math.random().toString(36).slice(2, 6);

export const unique = (name: string) => `${name} ${RUN}`;

/** A date `days` from today as YYYY-MM-DD (local time, like the app's forms). */
export const dateIn = (days: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** Opens a page with the first-visit tour picker suppressed. */
export const open = async (page: Page, path: string) => {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('horario.tourSeen', '1');
    } catch {
      /* storage blocked: the picker shows and the test closes it */
    }
  });
  await page.goto(path, { waitUntil: 'domcontentloaded' });
};

export const openStep = async (page: Page, step: 'workers' | 'templates' | 'forecast' | 'shifts') => {
  await open(page, `/scheduler?section=${step}`);
  await expect(page.getByTestId(`section-tab-${step}`)).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  // The stored team, templates and roster have loaded (auto-assign refuses to run before that).
  await expect(page.getByTestId('sync-notice-loading')).toHaveCount(0, { timeout: 60_000 });
};

export const addWorker = async (page: Page, name: string, role: string) => {
  await page.getByLabel('Worker name').fill(name);
  await page.getByLabel('Worker role').fill(role);
  await page.getByTestId('add-worker-btn').click();
  await expect(page.getByTestId('worker-success-msg')).toContainText(name);
};

/**
 * Adds a template and waits for the server's answer, not only the row: the list shows a new
 * template before the save returns (optimistic), so a test that went on at once could catch this
 * save's late answer while waiting for its own next upsertShiftTemplate (PR 97, SC-4).
 */
export const addTemplate = async (page: Page, name: string, role: string) => {
  await page.getByLabel('Template name').fill(name);
  await page.getByLabel('Template role').fill(role);
  const saved = proxyResponse(page, 'upsertShiftTemplate');
  await page.getByTestId('add-template-btn').click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
};

const proxyAction = (res: Response): string | null => {
  if (!res.url().includes('/api/secure-proxy')) return null;
  try {
    const action = (JSON.parse(res.request().postData() ?? '') as { action?: unknown }).action;
    return typeof action === 'string' ? action : '?';
  } catch {
    return '?';
  }
};

/**
 * The answer to the page's next proxy call with this action, so a test can assert on a write's
 * outcome. Gives up after `timeout` (default 30 s, well inside the test's 120 s) with the action it
 * waited for and the proxy answers that did arrive (action and status, e.g. a 429 or a 5xx), so a
 * failure names its cause instead of only "Test timeout of 120000ms exceeded" (CI audit, CHG-130).
 */
export const proxyResponse = async (page: Page, action: string, timeout = 30_000): Promise<Response> => {
  const seen: string[] = [];
  const record = (res: Response) => {
    const name = proxyAction(res);
    if (name) seen.push(`${name} ${res.status()}`);
  };
  page.on('response', record);
  try {
    return await page.waitForResponse((res) => proxyAction(res) === action, { timeout });
  } catch (error) {
    const answers = seen.length > 0 ? seen.slice(-20).join(', ') : 'none';
    throw new Error(`No proxy answer for "${action}" within ${timeout} ms. Proxy answers meanwhile (last 20): ${answers}. ${String(error)}`);
  } finally {
    page.off('response', record);
  }
};
