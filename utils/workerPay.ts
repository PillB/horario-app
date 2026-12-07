/**
 * A worker's hourly pay (CHG-124), shared by the worker form, the secure proxy
 * and the week's labor cost. Stored in `workers.hourly_rate` (numeric(10,2),
 * checked by the table too: 20261207000122_worker_hourly_rate.sql).
 *
 * The amount is in the currency of the location the person works at (the
 * labor pack's currency: soles in Peru). Horario does not convert currencies;
 * a team that works at locations with different currencies gets one total per
 * currency.
 *
 * Hourly pay is personal data a coworker should not see: the proxy returns it
 * to managers only (listWorkers strips it for members).
 */

/**
 * Highest rate accepted. It must hold hourly pay in pesos (Colombia, Chile,
 * Argentina: tens of thousands an hour), so it cannot also catch a monthly
 * salary in soles typed as hourly; the cost card shows the rate per person
 * next to the total, where such a slip is visible.
 */
export const HOURLY_RATE_MAX = 1_000_000;

export type PayErrorCode = 'RATE_INVALID' | 'RATE_RANGE' | 'RATE_DECIMALS';

export const PAY_ERROR_MESSAGES: Record<PayErrorCode, string> = {
  RATE_INVALID: 'hourly pay must be a number, such as 7.50',
  RATE_RANGE: `hourly pay must be between 0 and ${HOURLY_RATE_MAX}`,
  RATE_DECIMALS: 'hourly pay takes at most 2 decimals',
};

export type RateResult = { ok: true; value: number | null } | { ok: false; code: PayErrorCode };

const checkNumber = (n: number): RateResult => {
  if (!Number.isFinite(n)) return { ok: false, code: 'RATE_INVALID' };
  if (n < 0 || n > HOURLY_RATE_MAX) return { ok: false, code: 'RATE_RANGE' };
  // Compared in cents so 7.1 (7.0999… in binary) is accepted and 7.125 is not.
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return { ok: false, code: 'RATE_DECIMALS' };
  return { ok: true, value: Math.round(n * 100) / 100 };
};

/**
 * Reads what a person typed: '' → null (no rate); a comma is read as the
 * decimal mark ("7,50"), as typed in Peru and Spain; a thousands separator is
 * refused rather than guessed.
 */
export const parseHourlyRate = (input: string): RateResult => {
  const raw = input.trim();
  if (raw === '') return { ok: true, value: null };
  if (!/^\d+([.,]\d+)?$/.test(raw)) return { ok: false, code: 'RATE_INVALID' };
  return checkNumber(Number(raw.replace(',', '.')));
};

/**
 * Reads `hourlyRate` from a worker payload. Absent stays absent (an update
 * keeps what is stored); null clears.
 */
export const validateWorkerPay = (
  worker: Record<string, unknown>,
): { ok: true; values: { hourlyRate?: number | null } } | { ok: false; code: PayErrorCode; error: string } => {
  if (worker.hourlyRate === undefined) return { ok: true, values: {} };
  if (worker.hourlyRate === null) return { ok: true, values: { hourlyRate: null } };
  if (typeof worker.hourlyRate !== 'number') return { ok: false, code: 'RATE_INVALID', error: PAY_ERROR_MESSAGES.RATE_INVALID };
  const checked = checkNumber(worker.hourlyRate);
  if (!checked.ok) return { ok: false, code: checked.code, error: PAY_ERROR_MESSAGES[checked.code] };
  return { ok: true, values: { hourlyRate: checked.value } };
};

/** A stored numeric column read by PostgREST (a string for numeric) → number or null. */
export const rateFromRow = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};
