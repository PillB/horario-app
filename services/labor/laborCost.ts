/**
 * The week's labor cost (CHG-124): what the visible roster week costs in pay,
 * in the currency of each location's labor pack (soles in Peru).
 *
 * For each person with an hourly rate:
 *   base pay     = hours worked × rate
 *   premium pay  = extra pay the labor engine prices for that week:
 *     - overtime bands of the pack (US, Canada: `pay.overtime`), hours × rate × (multiplier − 1);
 *     - every other premium finding that carries a multiplier (night premium,
 *       clopening hours, Mexico's hours above the weekly overtime cap, paid
 *       weekly rest, work on a public holiday in Peru at 2×, CHG-160), hours × rate × (multiplier − 1), except a premium the law
 *       bases on something other than the person's pay (Poland's night premium,
 *       on the minimum wage), which is listed as not priced;
 *     - every premium finding with a fixed amount in the pack's currency
 *       (fair-workweek clopening premium), that amount.
 * The base already pays each hour once, so a premium adds only the part above 1×.
 *
 * Shown, never hidden, when the estimate leaves something out:
 *   - hours of people without an hourly rate (`unrated`), counted in the hours
 *     but not in the money;
 *   - premium hours the engine flags without a rate it can price (`unpriced`):
 *     Peru and Mexico daily overtime (the surcharge, 25 % / 35 % in Peru,
 *     2× in Mexico, is not in the packs as a multiplier yet), the spread-of-hours
 *     hour, pay by the clock across a DST change, a missed meal's premium hour;
 *   - shifts that belong to no location (several locations, none named) and
 *     shifts without a template (`notCosted`).
 *
 * Scope: Monday to Sunday of the visible week only, the workweek the engine
 * uses (weekStartsOn 1). A premium caused by a shift before Monday (a short
 * rest after Sunday night) is not counted; the compliance panel still shows it.
 * Employer contributions (EsSalud 9 % in Peru), CTS, gratificaciones and
 * vacation accruals are not included: this is the pay for hours on the roster.
 */
import { evaluateShifts, resolvePack } from '@/services/labor/engine';
import { parseStoredOverrides } from '@/services/labor/overrides';
import type { Finding, LaborShift, LaborWorker } from '@/services/labor/types';
import type { Worker } from '@/types/scheduler';
import { addDaysToKey } from '@/utils/dateKeys';
import type { BusinessLocation } from '@/utils/locationValidation';
import { resolveShiftLocation } from '@/utils/scheduleLocation';
import type { Shift, ShiftTemplate } from '@/utils/schedulerMetrics';
import { templateLaborShift } from '@/utils/shiftBreak';
import { isValidTimeZone } from '@/utils/zonedTime';

export type CostShift = Shift & { template?: ShiftTemplate; worker?: Worker };

/** One premium line: a rule and what it adds in money. */
export type PremiumLine = { rule: string; hours: number; amount: number };

export type CurrencyTotals = {
  currency: string;
  /** Hours worked on costed shifts, rated or not. */
  hours: number;
  /** Hours of people with a rate (the ones the money covers). */
  ratedHours: number;
  base: number;
  premium: number;
  total: number;
  premiums: PremiumLine[];
};

export type LaborCostResult = {
  status: 'loading' | 'no-location' | 'ready';
  /** One entry per currency, largest total first. */
  totals: CurrencyTotals[];
  /** People with shifts this week and no hourly rate. */
  unrated: { workerId: string; name: string; hours: number }[];
  /** Premium hours flagged by the engine without a price, per rule. */
  unpriced: { rule: string; hours: number }[];
  /** Shifts of the week that could not be costed (no location, no template, bad zone). */
  notCosted: number;
};

export type LaborCostInput = {
  shifts: readonly CostShift[];
  locations: readonly BusinessLocation[];
  locationsLoaded: boolean;
  /** Monday of the visible week, 'YYYY-MM-DD'. */
  weekStart: string;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

const EMPTY = (status: LaborCostResult['status']): LaborCostResult => ({ status, totals: [], unrated: [], unpriced: [], notCosted: 0 });

const toLaborWorker = (id: string, worker: Worker | undefined): LaborWorker => ({
  id,
  birthDate: worker?.birthDate ?? undefined,
  nightWorker: worker?.nightWorker ?? false,
  weeklyLimitOptOut: worker?.weeklyLimitOptOut ?? false,
  noFixedHours: worker?.noFixedHours ?? false,
});

type Group = { location: BusinessLocation; shifts: Map<string, LaborShift[]>; workers: Map<string, Worker | undefined> };

/** Shifts of the week by location and person; the count of shifts that cannot be costed. */
function groupShifts(input: LaborCostInput): { groups: Map<string, Group>; notCosted: number } {
  const last = addDaysToKey(input.weekStart, 6);
  const groups = new Map<string, Group>();
  let notCosted = 0;
  for (const shift of input.shifts) {
    if (shift.date < input.weekStart || shift.date > last) continue;
    const location = resolveShiftLocation(input.locations, shift.location);
    if (!location || !shift.template || !isValidTimeZone(location.timeZone)) {
      notCosted += 1;
      continue;
    }
    const group = groups.get(location.id) ?? { location, shifts: new Map(), workers: new Map() };
    groups.set(location.id, group);
    const laborShift = templateLaborShift(shift.id, shift.date, shift.template, location.timeZone);
    group.shifts.set(shift.workerId, [...(group.shifts.get(shift.workerId) ?? []), laborShift]);
    if (!group.workers.has(shift.workerId) || shift.worker) group.workers.set(shift.workerId, shift.worker);
  }
  return { groups, notCosted };
}

type Accumulator = {
  totals: Map<string, CurrencyTotals>;
  premiumLines: Map<string, Map<string, PremiumLine>>;
  unrated: Map<string, { workerId: string; name: string; hours: number }>;
  unpriced: Map<string, number>;
};

const totalsFor = (acc: Accumulator, currency: string): CurrencyTotals => {
  const existing = acc.totals.get(currency);
  if (existing) return existing;
  const fresh: CurrencyTotals = { currency, hours: 0, ratedHours: 0, base: 0, premium: 0, total: 0, premiums: [] };
  acc.totals.set(currency, fresh);
  return fresh;
};

const addPremium = (acc: Accumulator, currency: string, rule: string, hours: number, amount: number) => {
  if (amount <= 0) return;
  const lines = acc.premiumLines.get(currency) ?? new Map<string, PremiumLine>();
  acc.premiumLines.set(currency, lines);
  const line = lines.get(rule) ?? { rule, hours: 0, amount: 0 };
  line.hours += hours;
  line.amount += amount;
  lines.set(rule, line);
  totalsFor(acc, currency).premium += amount;
};

/**
 * Premiums whose legal basis is not the person's own pay, so the person's rate
 * cannot price them. Poland: 20 % of the minimum wage's hourly rate per night
 * hour (Kodeks pracy art. 151^8 §1), not 20 % of the worker's rate.
 */
const NOT_ON_OWN_RATE: Readonly<Record<string, readonly string[]>> = { PL: ['night.premium'] };

/** Prices one premium finding at `rate`; a finding without a price goes to `unpriced`. */
function priceFinding(acc: Accumulator, f: Finding, currency: string, rate: number) {
  if (f.verdict !== 'premium' || f.rule === 'pay.overtime') return;
  if (NOT_ON_OWN_RATE[f.jurisdiction]?.includes(f.rule)) {
    if (f.hours) acc.unpriced.set(f.rule, (acc.unpriced.get(f.rule) ?? 0) + f.hours);
  } else if (f.amount && f.amount.currency === currency) {
    addPremium(acc, currency, f.rule, f.hours ?? 0, f.amount.value);
  } else if (f.multiplier !== undefined && f.hours !== undefined) {
    addPremium(acc, currency, f.rule, f.hours, f.hours * rate * Math.max(0, f.multiplier - 1));
  } else if (f.hours !== undefined && f.hours > 0) {
    acc.unpriced.set(f.rule, (acc.unpriced.get(f.rule) ?? 0) + f.hours);
  }
}

function costWorker(acc: Accumulator, group: Group, workerId: string, laborShifts: LaborShift[]) {
  const { location } = group;
  const currency = resolvePack(location.jurisdictionCode).currency;
  const worker = group.workers.get(workerId);
  const { findings, pay } = evaluateShifts(
    { jurisdiction: location.jurisdictionCode, timeZone: location.timeZone, industry: location.industry, overrides: parseStoredOverrides(location.overrides) },
    toLaborWorker(workerId, worker),
    laborShifts,
  );
  const hours = pay.regularHours + pay.overtime.reduce((n, b) => n + b.hours, 0);
  const totals = totalsFor(acc, currency);
  totals.hours += hours;
  const rate = worker?.hourlyRate;
  if (rate === null || rate === undefined) {
    const entry = acc.unrated.get(workerId) ?? { workerId, name: worker?.name ?? workerId, hours: 0 };
    entry.hours += hours;
    acc.unrated.set(workerId, entry);
    return;
  }
  totals.ratedHours += hours;
  totals.base += hours * rate;
  for (const band of pay.overtime) addPremium(acc, currency, `pay.overtime.${band.multiplier}`, band.hours, band.hours * rate * (band.multiplier - 1));
  for (const f of findings) priceFinding(acc, f, currency, rate);
}

/** Pure computation behind the roster step's labor cost card. */
export function weekLaborCost(input: LaborCostInput): LaborCostResult {
  if (!input.locationsLoaded) return EMPTY('loading');
  if (input.locations.length === 0) return EMPTY('no-location');
  const { groups, notCosted } = groupShifts(input);
  const acc: Accumulator = { totals: new Map(), premiumLines: new Map(), unrated: new Map(), unpriced: new Map() };
  for (const group of groups.values()) {
    for (const [workerId, laborShifts] of group.shifts) costWorker(acc, group, workerId, laborShifts);
  }
  const totals = [...acc.totals.values()].map((t) => {
    const premiums = [...(acc.premiumLines.get(t.currency)?.values() ?? [])]
      .map((l) => ({ rule: l.rule, hours: round2(l.hours), amount: round2(l.amount) }))
      .sort((a, b) => b.amount - a.amount || a.rule.localeCompare(b.rule));
    const base = round2(t.base);
    const premium = round2(t.premium);
    return { ...t, hours: round2(t.hours), ratedHours: round2(t.ratedHours), base, premium, total: round2(base + premium), premiums };
  }).sort((a, b) => b.total - a.total || a.currency.localeCompare(b.currency));
  return {
    status: 'ready',
    totals,
    unrated: [...acc.unrated.values()].map((u) => ({ ...u, hours: round2(u.hours) })).sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name)),
    unpriced: [...acc.unpriced.entries()].map(([rule, hours]) => ({ rule, hours: round2(hours) })).sort((a, b) => a.rule.localeCompare(b.rule)),
    notCosted,
  };
}
