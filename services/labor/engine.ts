/**
 * Labor-rule engine: checks one worker's shifts against a jurisdiction's rule
 * packs and returns findings (violations, premiums, warnings, refusable shifts,
 * items for review) plus an overtime pay breakdown.
 *
 * Conventions (from QA's golden file, qa/labor-rules-golden.md):
 * - Durations are elapsed time between instants; windows ("22:00–06:00") are
 *   read on the location's wall clock in its IANA zone.
 * - "More than N hours" and "at least N hours" are different triggers; each
 *   rule states which (`inclusive`).
 * - Coverage for fair-workweek laws is an input. When it is unknown the engine
 *   asks for review instead of guessing.
 */
import { addDaysToKey, daysBetweenKeys, weekdayOfKey } from '@/utils/dateKeys';
import { parseHHMM, wallClockAt, zonedToUtc } from '@/utils/zonedTime';
import { resolveDated } from './dated';
import { getJurisdiction, jurisdictionChain } from './jurisdictions';
import { holidayOn } from './holidays';
import { applyOverrides } from './overrides';
import { PACKS } from './packs';
import type {
  BreakTrigger,
  DateKey,
  EvaluationContext,
  EvaluationResult,
  Finding,
  Interval,
  LaborShift,
  LaborWorker,
  MinorRule,
  PayBreakdown,
  RulePack,
  ShiftKindLimits,
  TimeWindow,
  Verdict,
} from './types';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const EPS = 1e-9;

const round2 = (n: number) => Math.round(n * 100) / 100;

// ─── Packs ───────────────────────────────────────────────────────────────────

/** Rules for a jurisdiction: its chain merged, the most specific section winning. */
export const resolvePack = (code: string): RulePack => {
  const chain = jurisdictionChain(code);
  if (chain.length === 0) throw new RangeError(`Unknown jurisdiction "${code}"`);
  const merged = chain.reduce<Partial<RulePack>>((acc, c) => {
    const pack = PACKS[c];
    return pack ? { ...acc, ...pack } : acc;
  }, {});
  return { ...merged, code, currency: merged.currency ?? 'USD' } as RulePack;
};

export { resolveDated };

// ─── Time helpers ────────────────────────────────────────────────────────────

type Duty = {
  shifts: LaborShift[];
  start: number;
  end: number;
  /** Work intervals (shift spans minus breaks). */
  work: Interval[];
  workedMs: number;
  /** Breaks: declared breaks (clipped to their shift) plus gaps between merged shifts. */
  breaks: Interval[];
  overtimeHours: number;
  date: DateKey;
};

const overlap = (a: Interval, b: Interval) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

const subtract = (span: Interval, cuts: Interval[] = []): Interval[] => {
  let pieces: Interval[] = [span];
  for (const c of cuts) {
    pieces = pieces.flatMap((p) => {
      if (c.end <= p.start || c.start >= p.end) return [p];
      const out: Interval[] = [];
      if (c.start > p.start) out.push({ start: p.start, end: c.start });
      if (c.end < p.end) out.push({ start: c.end, end: p.end });
      return out;
    });
  }
  return pieces;
};

/** The local daily window [from, to) as instants on each local day touching the span. */
const windowInstances = (span: Interval, window: TimeWindow, tz: string): Interval[] => {
  const from = parseHHMM(window[0]);
  let to = parseHHMM(window[1]);
  if (to <= from) to += 1440;
  const firstDay = addDaysToKey(wallClockAt(span.start, tz).dateKey, -1);
  const lastDay = wallClockAt(span.end, tz).dateKey;
  const out: Interval[] = [];
  for (let d = firstDay; d <= lastDay; d = addDaysToKey(d, 1)) {
    out.push({ start: zonedToUtc(d, from, tz), end: zonedToUtc(d, to, tz) });
  }
  return out;
};

const msInWindow = (work: Interval[], window: TimeWindow, tz: string): number =>
  work.reduce((sum, w) => sum + windowInstances(w, window, tz).reduce((s, win) => s + overlap(w, win), 0), 0);

/**
 * Shifts closer together than this are one working day (a split shift, or a
 * "jornada partida"), so daily rest applies after the day, not between its
 * halves. Horario's default; the Netherlands defines it by law (8 h).
 */
export const DEFAULT_SPLIT_SHIFT_GAP_HOURS = 6;
/**
 * A merged working day must leave room for daily rest in 24 h: its span (first
 * start to last end) is at most 24 h minus the rest minimum, capped at the EU's
 * 11 h. Packs that define their own merge gap are exempt. Without this, short overnight rests (16:00–23:00 then 04:00) and chains
 * of short shifts would merge into one long "day" and never be checked as rest.
 */
export const DAILY_REST_CAP_HOURS = 11;

const MAX_SHIFT_MS = 24 * HOUR;

/** Drops shifts that can't be evaluated, reporting each one, and flags overlaps. */
const validShifts = (shifts: LaborShift[], emit: Emit): LaborShift[] => {
  const valid: LaborShift[] = [];
  for (const s of shifts) {
    const ok = Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start && s.end - s.start <= MAX_SHIFT_MS;
    if (ok) valid.push(s);
    else emit({ rule: 'input.invalid', verdict: 'violation', shiftIds: [s.id], message: 'This shift has an invalid start or end time (or lasts more than 24 h) and was not checked.', text: { key: 'invalidShift', params: {} } });
  }
  valid.sort((a, b) => a.start - b.start);
  for (let i = 1; i < valid.length; i++) {
    for (let j = i - 1; j >= 0 && valid[j].end > valid[i].start; j--) {
      emit({ rule: 'shift.overlap', verdict: 'violation', shiftIds: [valid[j].id, valid[i].id], message: 'These shifts overlap: one worker can\'t work both.', text: { key: 'overlap', params: {} } });
    }
  }
  return valid;
};

const buildDuties = (sorted: LaborShift[], tz: string, mergeGapHours: number, maxSpanHoursOn: (date: DateKey) => number): Duty[] => {
  const duties: Duty[] = [];
  for (const s of sorted) {
    // Only the part of a declared break inside its shift counts.
    const breaks = (s.breaks ?? [])
      .filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end))
      .map((b) => ({ start: Math.max(b.start, s.start), end: Math.min(b.end, s.end), paid: b.paid === true }))
      .filter((b) => b.end > b.start);
    // A paid break is time worked (CHG-128); it still counts as a break below.
    const work = subtract({ start: s.start, end: s.end }, breaks.filter((b) => !b.paid));
    const workedMs = work.reduce((n, w) => n + (w.end - w.start), 0);
    const last = duties[duties.length - 1];
    const maxSpanMs = last ? maxSpanHoursOn(last.date) * HOUR : 0;
    if (last && s.start - last.end < mergeGapHours * HOUR && Math.max(last.end, s.end) - last.start <= maxSpanMs) {
      if (s.start > last.end) last.breaks.push({ start: last.end, end: s.start });
      last.breaks.push(...breaks);
      last.shifts.push(s);
      last.end = Math.max(last.end, s.end);
      last.work.push(...work);
      last.workedMs += workedMs;
      last.overtimeHours += s.overtimeHours ?? 0;
      continue;
    }
    duties.push({
      shifts: [s],
      start: s.start,
      end: s.end,
      work,
      workedMs,
      breaks,
      overtimeHours: s.overtimeHours ?? 0,
      date: wallClockAt(s.start, tz).dateKey,
    });
  }
  return duties;
};

const weekStartOf = (date: DateKey, startsOn: number): DateKey =>
  addDaysToKey(date, -((weekdayOfKey(date) - startsOn + 7) % 7));

const ageOn = (birth: DateKey, date: DateKey): number => {
  const [by, bm, bd] = birth.split('-').map(Number);
  const [y, m, d] = date.split('-').map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
};

/** June 1 through the first Monday of September (US Labor Day). */
const isUsSummer = (date: DateKey): boolean => {
  const year = date.slice(0, 4);
  const sept1 = `${year}-09-01`;
  const laborDay = addDaysToKey(sept1, (8 - weekdayOfKey(sept1)) % 7);
  return date >= `${year}-06-01` && date <= laborDay;
};

const breakTriggerMinutes = (triggers: BreakTrigger[], workedHours: number): number =>
  triggers.reduce((req, t) => {
    const hit = t.inclusive ? workedHours >= t.afterHours - EPS : workedHours > t.afterHours + EPS;
    return hit ? Math.max(req, t.minMinutes) : req;
  }, 0);

// ─── Evaluation ──────────────────────────────────────────────────────────────

type Emit = (f: Omit<Finding, 'jurisdiction' | 'workerId'>) => void;

// Translation keys of findings (Finding.text, CHG-156). Mexico's per-kind wording has no key yet.
const dailyOvertimeText = (kind: string, excess: number, limit: number): Pick<Finding, 'text'> =>
  kind ? {} : { text: { key: 'dailyOvertime', params: { hours: String(round2(excess)), limit: String(limit) } } };
const restUnverifiedText = (verdict: Verdict | undefined, gapH: number): Pick<Finding, 'text'> =>
  verdict === 'warning' ? { text: { key: 'restUnverified', params: { hours: String(round2(gapH)) } } } : {};
const breakText = (span: boolean, measured: number, worked: number, required: number, taken: number): Finding['text'] => ({
  key: span ? 'breakSpan' : 'breakWorked',
  params: { hours: String(round2(span ? measured : worked)), required: String(required), taken: String(round2(taken)) },
});

export function evaluateShifts(ctx: EvaluationContext, worker: LaborWorker, shifts: LaborShift[]): EvaluationResult {
  // Location overrides can only tighten the pack (services/labor/overrides.ts, CHG-089).
  const pack = applyOverrides(resolvePack(ctx.jurisdiction), ctx.overrides);
  const tz = ctx.timeZone;
  const startsOn = ctx.weekStartsOn ?? 1;
  const findings: Finding[] = [];
  const emit: Emit = (f) => findings.push({ ...f, jurisdiction: pack.code, workerId: worker.id });

  if (pack.baselineOnly) {
    emit({ rule: 'jurisdiction.baseline', verdict: 'review', shiftIds: [], message: pack.baselineOnly });
  }

  const duties = buildDuties(
    validShifts(shifts, emit), tz, pack.dutyMergeGapHours ?? DEFAULT_SPLIT_SHIFT_GAP_HOURS,
    // A pack that defines its own merge gap (NL's dienst) follows the law's definition, with no span cap.
    (date) => (pack.dutyMergeGapHours !== undefined ? Infinity
      : 24 - Math.min(DAILY_REST_CAP_HOURS, pack.restBetweenShifts ? resolveDated(pack.restBetweenShifts.minHours, date) : DAILY_REST_CAP_HOURS)),
  );
  const ordinaryByDay = checkDaily(pack, ctx, worker, duties, emit);
  checkRest(pack, ctx, duties, emit);
  checkBreaks(pack, duties, emit);
  checkNight(pack, ctx, worker, duties, emit);
  checkWeekly(pack, ctx, worker, duties, ordinaryByDay, startsOn, emit);
  checkWeeklyRestDays(pack, ctx, duties, startsOn, emit);
  checkRestInConsecutiveDays(pack, ctx, duties, startsOn, emit);
  checkNotice(pack, ctx, worker, duties, emit);
  checkMinors(pack, ctx, worker, duties, startsOn, emit);
  const pay = computeOvertimePay(pack, duties, startsOn, emit);
  if (pack.payByClock) checkPayByClock(duties, tz, emit);
  checkHolidays(pack, tz, duties, emit);

  return { findings, pay };
}

/** Evaluates many workers; shifts are grouped by worker id. */
export function evaluateRoster(
  ctx: EvaluationContext,
  workers: LaborWorker[],
  shiftsByWorker: Record<string, LaborShift[]>,
): Finding[] {
  return workers.flatMap((w) => evaluateShifts(ctx, w, shiftsByWorker[w.id] ?? []).findings);
}

const ids = (d: Duty) => d.shifts.map((s) => s.id);
const workedH = (d: Duty) => d.workedMs / HOUR;

// ─── Daily limits ────────────────────────────────────────────────────────────

const classifyShift = (pack: RulePack, d: Duty, tz: string): keyof ShiftKindLimits => {
  const c = pack.shiftClassification;
  if (!c) return 'day';
  const night = msInWindow(d.work, c.night, tz) / HOUR;
  if (night <= EPS) return 'day';
  if (night >= workedH(d) - EPS) return 'night';
  return night < c.mixedIfNightHoursLt ? 'mixed' : 'night';
};

/** Brazil counts each night hour as 52.5 minutes, so the hours that count toward limits grow. */
const countedHours = (pack: RulePack, d: Duty, tz: string): number => {
  const n = pack.night;
  if (!n?.hourMinutes) return workedH(d);
  const nightMs = msInWindow(d.work, resolveDated(n.window, d.date), tz);
  return (d.workedMs - nightMs) / HOUR + nightMs / MINUTE / n.hourMinutes;
};

type DayHours = { ordinary: number; overtime: number };

/**
 * Daily limits apply to everything worked on one local day (a split shift's
 * two halves add up). Returns ordinary hours per day, for the weekly checks.
 */
function checkDaily(pack: RulePack, ctx: EvaluationContext, worker: LaborWorker, duties: Duty[], emit: Emit): Map<DateKey, DayHours> {
  const byDay = new Map<DateKey, Duty[]>();
  for (const d of duties) byDay.set(d.date, [...(byDay.get(d.date) ?? []), d]);
  const ordinaryByDay = new Map<DateKey, DayHours>();

  for (const [date, day] of byDay) {
    const shiftIds = day.flatMap(ids);
    const total = day.reduce((n, d) => n + countedHours(pack, d, ctx.timeZone), 0);
    const designatedOt = Math.min(day.reduce((n, d) => n + d.overtimeHours, 0), total);
    let ordinary = total - designatedOt;
    let overtime = designatedOt;

    const rule = pack.dailyOrdinaryMax;
    if (rule) {
      const raw = resolveDated(rule.hours, date);
      // Mexico: the limit depends on the shift kind; with several shifts, the strictest applies.
      const kinds = typeof raw === 'number' ? [] : day.map((d) => classifyShift(pack, d, ctx.timeZone));
      const limit = typeof raw === 'number' ? raw : Math.min(...kinds.map((k) => raw[k]));
      const kind = kinds.length === 1 && kinds[0] !== 'day' ? `${kinds[0]} shift ` : '';
      const excess = ordinary - limit;
      if (excess > EPS) {
        if (rule.excess === 'violation') {
          emit({
            rule: 'daily.ordinaryMax', verdict: 'violation', shiftIds, hours: round2(excess), cite: rule.cite,
            message: `${round2(ordinary)} h of ordinary time exceeds the ${limit} h daily maximum.`,
            text: { key: 'dailyMax', params: { hours: String(round2(ordinary)), limit: String(limit) } },
          });
        } else if (rule.excess === 'review') {
          emit({
            rule: 'daily.ordinaryMax', verdict: 'review', shiftIds, hours: round2(ordinary), cite: rule.cite,
            message: `${round2(ordinary)} h of ordinary time in one day: check it against the agreed daily distribution; hours beyond it are overtime.`,
          });
        } else {
          overtime += excess;
          ordinary = limit;
          emit({
            rule: 'daily.overtime', verdict: 'premium', shiftIds, hours: round2(excess), cite: rule.cite,
            message: `${round2(excess)} h above the ${limit} h ${kind}limit is overtime.`,
            ...dailyOvertimeText(kind, excess, limit),
          });
        }
      }
    }

    if (overtime > EPS && worker.nightWorker && pack.nightWorker?.noOvertime) {
      emit({
        rule: 'nightWorker.noOvertime', verdict: 'violation', shiftIds, hours: round2(overtime), cite: pack.nightWorker.cite,
        message: 'Night workers may not work overtime.',
      });
    }
    if (pack.dailyOvertimeMax && overtime > pack.dailyOvertimeMax.hours + EPS) {
      emit({
        rule: 'daily.overtimeMax', verdict: 'violation', shiftIds, hours: round2(overtime), cite: pack.dailyOvertimeMax.cite,
        message: `${round2(overtime)} h of overtime exceeds the ${pack.dailyOvertimeMax.hours} h daily overtime limit.`,
      });
    }
    if (pack.dailyTotalMax && total > pack.dailyTotalMax.hours + EPS) {
      emit({
        rule: 'daily.totalMax', verdict: pack.dailyTotalMax.verdict ?? 'violation', shiftIds, hours: round2(total),
        cite: pack.dailyTotalMax.cite,
        message: `${round2(total)} h in one day exceeds the ${pack.dailyTotalMax.hours} h absolute daily maximum.`,
      });
    }
    const strenuous = pack.nightWorkerStrenuousMax;
    const workedToday = day.reduce((n, d) => n + workedH(d), 0);
    if (strenuous && worker.nightWorker && workedToday > strenuous.dailyHours + EPS) {
      emit({
        rule: 'nightWorker.strenuousMax', verdict: 'review', shiftIds, hours: round2(workedToday), cite: strenuous.cite,
        message: `A night worker is scheduled for ${round2(workedToday)} h in one day. If the work is on the employer's list of particularly dangerous or strenuous work, the limit is ${strenuous.dailyHours} h.`,
      });
    }
    if (pack.spreadOfHours) checkSpread(pack.spreadOfHours, day, emit);
    if (pack.dailySpanMax) checkSpan(pack.dailySpanMax, day, emit);
    ordinaryByDay.set(date, { ordinary, overtime });
  }
  return ordinaryByDay;
}

function checkSpread(rule: NonNullable<RulePack['spreadOfHours']>, day: Duty[], emit: Emit) {
  // Spread is the first start to the last end of the day's shifts.
  const spread = (Math.max(...day.map((x) => x.end)) - Math.min(...day.map((x) => x.start))) / HOUR;
  if (spread > rule.overHours + EPS) {
    emit({
      rule: 'daily.spreadOfHours', verdict: 'premium', shiftIds: day.flatMap(ids), hours: rule.premiumHours, cite: rule.cite,
      message: `The workday spans ${round2(spread)} h (more than ${rule.overHours} h): ${rule.premiumHours} extra hour at minimum wage is due.`,
    });
  }
}

/** The day's work, first start to last end, must fit inside the rule's consecutive hours. */
function checkSpan(rule: NonNullable<RulePack['dailySpanMax']>, day: Duty[], emit: Emit) {
  const shiftCount = day.reduce((n, d) => n + d.shifts.length, 0);
  if (rule.splitShiftsOnly && shiftCount < 2) return;
  const span = (Math.max(...day.map((x) => x.end)) - Math.min(...day.map((x) => x.start))) / HOUR;
  if (span > rule.hours + EPS) {
    emit({
      rule: 'daily.spanMax', verdict: 'violation', shiftIds: day.flatMap(ids), hours: round2(span), cite: rule.cite,
      message: rule.splitShiftsOnly
        ? `This split shift takes ${round2(span)} h from its first start to its last end; it must be completed within ${rule.hours} h of starting.`
        : `The day's work takes ${round2(span)} h from its first start to its last end; it must fit inside ${rule.hours} consecutive hours.`,
    });
  }
}

// ─── Rest between shifts ─────────────────────────────────────────────────────

const isNightDuty = (pack: RulePack, d: Duty, tz: string): boolean =>
  !!pack.nightDuty && msInWindow(d.work, pack.nightDuty.window, tz) / HOUR > pack.nightDuty.moreThanHours + EPS;

function checkRest(pack: RulePack, ctx: EvaluationContext, duties: Duty[], emit: Emit) {
  const tz = ctx.timeZone;
  for (let i = 1; i < duties.length; i++) {
    const prev = duties[i - 1];
    const next = duties[i];
    const gapH = (next.start - prev.end) / HOUR;
    const pair = [...ids(prev), ...ids(next)];
    if (gapH < 0) continue; // reported as shift.overlap

    const rest = pack.restBetweenShifts;
    if (rest) {
      let min = resolveDated(rest.minHours, next.date);
      let why = `${min} h`;
      const after = rest.afterNightDuty;
      if (after && isNightDuty(pack, prev, tz) && wallClockAt(prev.end, tz).minuteOfDay > parseHHMM(after.endsAfter)) {
        min = Math.max(min, after.minHours);
        why = `${min} h after a night shift ending after ${after.endsAfter}`;
      }
      const exempt = rest.exemptIfPairTotalHoursLte !== undefined && workedH(prev) + workedH(next) <= rest.exemptIfPairTotalHoursLte + EPS;
      if (gapH < min - EPS && !exempt && rest.onlyOnShiftChange) {
        emit({
          rule: 'rest.betweenShifts', verdict: 'review', shiftIds: pair, hours: round2(gapH), cite: rest.cite,
          message: `Only ${round2(gapH)} h of rest between shifts. If this moves the employee from one shift to another, at least ${min} h of rest are required.`,
        });
      } else if (gapH < min - EPS && !exempt) {
        emit({
          rule: 'rest.betweenShifts', verdict: rest.verdict ?? 'violation', shiftIds: pair, hours: round2(gapH), cite: rest.cite,
          ...restUnverifiedText(rest.verdict, gapH),
          message: rest.verdict === 'warning'
            ? `Only ${round2(gapH)} h of rest between shifts. No statutory minimum is verified here; check the agreed schedule.`
            : gapH < (pack.dutyMergeGapHours ?? DEFAULT_SPLIT_SHIFT_GAP_HOURS)
              // A short gap that did not merge: the day would be too long (daily amplitude).
              ? `These shifts would make a ${round2((next.end - prev.start) / HOUR)} h working day from first start to last end, which leaves only ${round2(gapH)} h of rest; a working day can span at most ${round2(24 - Math.min(DAILY_REST_CAP_HOURS, min))} h to leave room for daily rest.`
              : `Only ${round2(gapH)} h of rest between shifts; at least ${why} is required.`,
        });
      }
      if (rest.dailyRestReviewHours !== undefined && gapH < rest.dailyRestReviewHours - EPS) {
        emit({
          rule: 'rest.daily', verdict: 'review', shiftIds: pair, hours: round2(gapH), cite: rest.cite,
          message: `Check the ${rest.dailyRestReviewHours} h daily rest against how you define the workday.`,
        });
      }
    }

    const fww = pack.fairWorkweek;
    const clop = fww?.clopening;
    if (clop && gapH < clop.minHours - EPS && (!clop.industries || (ctx.industry && clop.industries.includes(ctx.industry)))) {
      if (ctx.fairWorkweekCovered === false) continue;
      if (ctx.fairWorkweekCovered === undefined) {
        emit({ rule: 'fairWorkweek.coverage', verdict: 'review', shiftIds: pair, cite: clop.cite, message: `Confirm whether this location is covered: ${fww!.coverage}` });
        continue;
      }
      if (clop.consentRequired && !next.shifts[0].restConsent) {
        emit({
          rule: 'fairWorkweek.clopening', verdict: 'violation', shiftIds: pair, hours: round2(gapH), cite: clop.cite,
          message: `Only ${round2(gapH)} h between shifts; under ${clop.minHours} h needs the employee's ${clop.consentWritten === false ? '' : 'written '}consent.`,
        });
        continue;
      }
      const p = clop.premium;
      const base = { rule: 'fairWorkweek.clopening', verdict: 'premium' as Verdict, shiftIds: pair, cite: clop.cite };
      if (p.kind === 'flat') {
        emit({ ...base, amount: { value: p.amount, currency: pack.currency }, message: `Rest under ${clop.minHours} h: a ${pack.currency} ${p.amount} premium is due.` });
      } else if (p.kind === 'hoursInsideGap') {
        const inside = Math.min(clop.minHours - gapH, workedH(next));
        emit({ ...base, hours: round2(inside), multiplier: p.multiplier, message: `${round2(inside)} h worked inside the ${clop.minHours} h rest window are paid at ${p.multiplier}×.` });
      } else if (p.kind === 'wholeShift') {
        emit({ ...base, hours: round2(workedH(next)), multiplier: p.multiplier, message: `The shift after less than ${clop.minHours} h of rest is paid at ${p.multiplier}×.` });
      } else {
        emit({ ...base, verdict: 'review', message: `Rest under ${clop.minHours} h earns a premium; the amount is not verified.` });
      }
    }
  }
}

// ─── Breaks ──────────────────────────────────────────────────────────────────

function checkBreaks(pack: RulePack, duties: Duty[], emit: Emit) {
  for (const d of duties) {
    const worked = workedH(d);
    const rule = pack.breaks;
    let breaksMissing = false;
    if (rule) {
      const span = rule.measure === 'span';
      const measured = span ? (d.end - d.start) / HOUR : worked;
      const required = breakTriggerMinutes(rule.triggers, measured);
      const minBlock = (rule.minBlockMinutes ?? 0) * MINUTE;
      const taken = d.breaks.map((b) => b.end - b.start).filter((b) => b >= minBlock).reduce((n, b) => n + b, 0) / MINUTE;
      if (required > 0 && taken < required - EPS) {
        breaksMissing = true;
        emit({
          rule: 'breaks.minimum', verdict: rule.verdict ?? 'violation', shiftIds: ids(d), cite: rule.cite,
          text: breakText(span, measured, worked, required, taken),
          message: span
            ? `A ${round2(measured)} h shift needs at least ${required} min of break; ${round2(taken)} min scheduled.`
            : `${round2(worked)} h of work needs at least ${required} min of break; ${round2(taken)} min scheduled.`,
        });
      }
    }
    const meal = pack.mealDeadline;
    const mealOwed = meal && (meal.requiredFromWorkHours !== undefined
      ? worked >= meal.requiredFromWorkHours - EPS
      : worked > meal.byWorkHours + EPS);
    // A day already reported as short of break time is not reported again for the meal's timing,
    // unless the meal rule carries its own consequence (premium pay), which must still be shown.
    if (meal && mealOwed && (!breaksMissing || meal.premiumHours !== undefined)) {
      const waived = meal.waivableIfWorkHoursLte !== undefined && worked <= meal.waivableIfWorkHoursLte + EPS && d.shifts.every((s) => s.mealWaiver);
      // The meal must start before the worker has done `byWorkHours` of work (and not before `notBeforeWorkHours`).
      const timely = d.breaks.some((b) => {
        const before = workBefore(d, b.start);
        return b.end - b.start >= meal.minMinutes * MINUTE && before <= meal.byWorkHours * HOUR + 1 && before >= (meal.notBeforeWorkHours ?? 0) * HOUR - 1;
      });
      if (!waived && !timely) {
        const when = meal.notBeforeWorkHours !== undefined
          ? `between hour ${meal.notBeforeWorkHours} and hour ${meal.byWorkHours} of work`
          : `by the end of hour ${meal.byWorkHours}`;
        emit({
          rule: 'breaks.mealDeadline', verdict: 'violation', shiftIds: ids(d), hours: meal.premiumHours, cite: meal.cite,
          message: `A ${meal.minMinutes} min meal must start ${when}${meal.premiumHours !== undefined ? `; ${meal.premiumHours} h of premium pay is due` : ''}.`,
        });
      }
    }
  }
}

const workBefore = (d: Duty, t: number) => d.work.reduce((n, w) => n + Math.max(0, Math.min(w.end, t) - w.start), 0);

// ─── Public holidays (CHG-160) ───────────────────────────────────────────────

/**
 * Hours worked inside a public holiday's local day (00:00 to 24:00 in the location's
 * zone), one finding per duty and holiday: a night shift into a holiday counts only its
 * hours after midnight. Premium, not violation: work is allowed, and a substitute rest
 * day (which the schedule cannot know) replaces the surcharge.
 */
function checkHolidays(pack: RulePack, tz: string, duties: Duty[], emit: Emit) {
  const rule = pack.holidays;
  if (!rule) return;
  for (const d of duties) {
    for (const date of [addDaysToKey(d.date, -1), d.date, addDaysToKey(d.date, 1)]) {
      const holiday = holidayOn(rule, date);
      if (!holiday) continue;
      const day = { start: zonedToUtc(date, 0, tz), end: zonedToUtc(date, 1440, tz) };
      const h = d.work.reduce((n, w) => n + overlap(w, day), 0) / HOUR;
      if (h <= EPS) continue;
      emit({
        rule: 'holiday.work', verdict: 'premium', shiftIds: ids(d), hours: round2(h), multiplier: rule.premiumMultiplier, cite: rule.cite,
        message: `${round2(h)} h on ${holiday.name} (${date}), a public holiday: paid at ${rule.premiumMultiplier}× unless a substitute rest day is given.`,
        text: { key: 'holidayWork', params: { hours: String(round2(h)), holiday: holiday.name, date, multiplier: String(rule.premiumMultiplier) } },
      });
    }
  }
}

// ─── Night work ──────────────────────────────────────────────────────────────

function checkNight(pack: RulePack, ctx: EvaluationContext, worker: LaborWorker, duties: Duty[], emit: Emit) {
  const tz = ctx.timeZone;
  const night = pack.night;
  if (night?.premiumPct) {
    for (const d of duties) {
      const h = msInWindow(d.work, resolveDated(night.window, d.date), tz) / HOUR;
      if (h > EPS) {
        emit({
          rule: 'night.premium', verdict: 'premium', shiftIds: ids(d), hours: round2(h), multiplier: 1 + night.premiumPct / 100, cite: night.cite,
          message: `${round2(h)} h of night work earn a ${night.premiumPct}% premium.`,
        });
      }
    }
  }
  const bracket = night?.setByEmployerWithin;
  if (night && bracket) {
    // One finding per evaluation: the night hours above rest on an assumed window.
    const inBracket = duties.filter((d) => msInWindow(d.work, bracket, tz) > 0);
    if (inBracket.length) {
      const assumed = resolveDated(night.window, inBracket[0].date);
      emit({
        rule: 'night.window', verdict: 'review', shiftIds: inBracket.flatMap(ids), cite: night.cite,
        message: `The employer sets the night period inside ${bracket[0]}–${bracket[1]}. Equipara assumes ${assumed[0]}–${assumed[1]}; check the night hours against the period in your work rules.`,
      });
    }
  }
  const floor = night?.monthlyPayFloor;
  if (floor) {
    // One finding per calendar month with night work; the minimum wage in force at the month's last night shift applies.
    const byMonth = new Map<string, { duties: Duty[]; hours: number; date: DateKey }>();
    for (const d of duties) {
      const h = msInWindow(d.work, resolveDated(night.window, d.date), tz) / HOUR;
      if (h <= EPS) continue;
      const m = byMonth.get(d.date.slice(0, 7)) ?? { duties: [], hours: 0, date: d.date };
      m.duties.push(d);
      m.hours += h;
      if (d.date > m.date) m.date = d.date;
      byMonth.set(d.date.slice(0, 7), m);
    }
    for (const m of byMonth.values()) {
      const wage = resolveDated(floor.minimumMonthlyWage, m.date);
      const value = round2(wage * (1 + floor.pctOverMinimum / 100));
      emit({
        rule: 'night.payFloor', verdict: 'review', shiftIds: m.duties.flatMap(ids), hours: round2(m.hours),
        amount: { value, currency: pack.currency }, cite: night!.cite,
        message: `${round2(m.hours)} h of night work: a night worker's monthly pay must be at least ${pack.currency} ${value} (minimum wage ${wage} + ${floor.pctOverMinimum}%). Check the pay; this is a floor, not a surcharge.`,
      });
    }
  }
  const nd = pack.nightDuty;
  if (nd?.maxHours !== undefined) {
    for (const d of duties) {
      if (isNightDuty(pack, d, tz) && workedH(d) > nd.maxHours + EPS) {
        emit({ rule: 'night.dutyMax', verdict: 'violation', shiftIds: ids(d), hours: round2(workedH(d)), cite: nd.cite, message: `A night shift may last at most ${nd.maxHours} h.` });
      }
    }
  }
  const nw = pack.nightWorker;
  if (nw && worker.nightWorker && duties.length) {
    const first = duties[0].date;
    const last = duties[duties.length - 1].date;
    const span = daysBetweenKeys(first, last) + 1;
    const windows = Math.max(1, span - nw.referenceDays + 1);
    for (let w = 0; w < windows; w++) {
      const from = addDaysToKey(first, w);
      const to = addDaysToKey(from, nw.referenceDays - 1);
      const inWin = duties.filter((d) => d.date >= from && d.date <= to);
      const avg = inWin.reduce((n, d) => n + workedH(d), 0) / nw.referenceDays;
      if (avg > nw.averageDailyHours + EPS) {
        emit({
          rule: 'nightWorker.average', verdict: 'violation', shiftIds: inWin.flatMap(ids), hours: round2(avg), cite: nw.cite,
          message: `A night worker averages ${round2(avg)} h per day over ${nw.referenceDays} days; the limit is ${nw.averageDailyHours} h (no opt-out).`,
        });
        break;
      }
    }
  }
}

// ─── Weekly limits, averages, weekly rest ────────────────────────────────────

function checkWeekly(
  pack: RulePack, ctx: EvaluationContext, worker: LaborWorker, duties: Duty[], ordinaryByDay: Map<DateKey, DayHours>, startsOn: number, emit: Emit,
) {
  const weeks = new Map<DateKey, { duties: Duty[]; ordinary: number; total: number; overtimeDays: number; overtime: number }>();
  for (const d of duties) {
    const key = weekStartOf(d.date, startsOn);
    const w = weeks.get(key) ?? { duties: [], ordinary: 0, total: 0, overtimeDays: 0, overtime: 0 };
    w.duties.push(d);
    w.total += workedH(d);
    weeks.set(key, w);
  }
  for (const [date, day] of ordinaryByDay) {
    const w = weeks.get(weekStartOf(date, startsOn))!;
    w.ordinary += day.ordinary;
    w.overtime += day.overtime;
    if (day.overtime > EPS) w.overtimeDays += 1;
  }
  const weekKeys = [...weeks.keys()].sort();

  for (const key of weekKeys) {
    const w = weeks.get(key)!;
    const shiftIds = w.duties.flatMap(ids);
    const wom = pack.weeklyOrdinaryMax;
    // Overtime of the week: the days' overtime plus the ordinary hours above the weekly limit.
    let weekOvertime = w.overtime;
    if (wom) {
      const end = addDaysToKey(key, 6);
      const atStart = resolveDated(wom.hours, key);
      const atEnd = resolveDated(wom.hours, end);
      const limit = Math.min(atStart, atEnd);
      if (atStart !== atEnd) {
        emit({
          rule: 'weekly.limitChanges', verdict: 'review', shiftIds, cite: wom.cite,
          message: `The weekly limit changes from ${atStart} h to ${atEnd} h during this week; the stricter ${limit} h is applied.`,
        });
      }
      if (w.ordinary > limit + EPS) {
        weekOvertime += w.ordinary - limit;
        emit({
          rule: 'weekly.overtime', verdict: 'premium', shiftIds, hours: round2(w.ordinary - limit), cite: wom.cite,
          message: `${round2(w.ordinary - limit)} h above the ${limit} h weekly limit are overtime.`,
          text: { key: 'weeklyOvertime', params: { hours: String(round2(w.ordinary - limit)), limit: String(limit) } },
        });
      }
    }
    const otDays = pack.overtimeDaysPerWeekMax;
    if (otDays && w.overtimeDays > otDays.days) {
      emit({
        rule: 'weekly.overtimeDays', verdict: 'violation', shiftIds, cite: otDays.cite,
        message: `Overtime on ${w.overtimeDays} days this week; at most ${otDays.days} days are allowed.`,
      });
    }
    const otCap = pack.weeklyOvertimeMax;
    if (otCap) {
      // A week across a change of the cap uses the stricter value, as the weekly limit does.
      const cap = Math.min(resolveDated(otCap.hours, key), resolveDated(otCap.hours, addDaysToKey(key, 6)));
      const over = weekOvertime - cap;
      const allowed = otCap.beyond?.hours ?? 0;
      if (over > EPS && otCap.beyond && over <= allowed + EPS) {
        emit({
          rule: 'weekly.overtimeMax', verdict: 'premium', shiftIds, hours: round2(over), multiplier: otCap.beyond.multiplier, cite: otCap.cite,
          message: `${round2(weekOvertime)} h of overtime this week exceeds the ${cap} h weekly limit: the ${round2(over)} h above it are paid at ${otCap.beyond.multiplier}× and the worker may refuse them.`,
        });
      } else if (over > EPS) {
        emit({
          rule: 'weekly.overtimeMax', verdict: 'violation', shiftIds, hours: round2(weekOvertime), cite: otCap.cite,
          message: otCap.beyond
            ? `${round2(weekOvertime)} h of overtime this week exceeds the ${cap} h weekly limit by more than the ${allowed} h that may be worked at ${otCap.beyond.multiplier}×.`
            : `${round2(weekOvertime)} h of overtime this week exceeds the ${cap} h weekly limit.`,
        });
      }
    }
    if (pack.weeklyMax && w.total > pack.weeklyMax.hours + EPS) {
      emit({
        rule: 'weekly.max', verdict: pack.weeklyMax.verdict ?? 'violation', shiftIds, hours: round2(w.total), cite: pack.weeklyMax.cite,
        message: `${round2(w.total)} h in one week exceeds the ${pack.weeklyMax.hours} h maximum.`,
        text: { key: 'weeklyMax', params: { hours: String(round2(w.total)), limit: String(pack.weeklyMax.hours) } },
      });
    }
  }

  for (const avg of pack.averageWeeklyMax ?? []) {
    if (avg.optOutAllowed && worker.weeklyLimitOptOut) continue;
    if (!weekKeys.length) break;
    const first = weekKeys[0];
    const span = Math.floor(daysBetweenKeys(first, weekKeys[weekKeys.length - 1]) / 7) + 1;
    const totalOf = (from: DateKey, n: number) =>
      [...weeks.entries()].filter(([k]) => k >= from && k < addDaysToKey(from, n * 7)).reduce((s, [, v]) => s + v.total, 0);
    const optOut = avg.optOutAllowed ? ' without a signed opt-out' : '';
    if (span >= avg.weeks) {
      for (let i = 0; i + avg.weeks <= span; i++) {
        const from = addDaysToKey(first, i * 7);
        const mean = totalOf(from, avg.weeks) / avg.weeks;
        if (mean > avg.hours + EPS) {
          emit({
            rule: 'weekly.average', verdict: 'violation', shiftIds: [], hours: round2(mean), cite: avg.cite,
            message: `Average of ${round2(mean)} h/week over ${avg.weeks} weeks exceeds ${avg.hours} h${optOut}.`,
          });
          break;
        }
      }
    } else {
      // Fewer weeks than the reference period: only a total that no future
      // schedule can bring under the average is a violation.
      const total = totalOf(first, span);
      const mean = total / span;
      if (total > avg.hours * avg.weeks + EPS) {
        emit({ rule: 'weekly.average', verdict: 'violation', shiftIds: [], hours: round2(mean), cite: avg.cite, message: `These weeks alone exceed the ${avg.hours} h average over ${avg.weeks} weeks${optOut}.` });
      } else if (mean > avg.hours + EPS) {
        const left = avg.weeks - span;
        const budget = avg.hours * avg.weeks - total;
        emit({
          rule: 'weekly.average', verdict: 'warning', shiftIds: [], hours: round2(budget), cite: avg.cite,
          message: `On track to exceed the ${avg.hours} h average over ${avg.weeks} weeks${optOut}: ${round2(budget)} h left for the other ${left} weeks (${round2(budget / left)} h/week).`,
        });
      }
    }
  }

  const wr = pack.weeklyRest;
  if (wr && duties.length) {
    for (const key of weekKeys) {
      const winStart = zonedToUtc(key, 0, ctx.timeZone);
      const winEnd = zonedToUtc(addDaysToKey(key, 7), 0, ctx.timeZone);
      // Longest gap without work that overlaps this week. A gap reaching into
      // known shifts of the week before or after counts whole; a gap that runs
      // off the edge of the schedule counts only up to the week boundary,
      // because the engine can't see whether those days were worked.
      const sorted = [...duties].sort((a, b) => a.start - b.start);
      const week = { start: winStart, end: winEnd };
      const gaps: Interval[] = [];
      for (let i = 1; i < sorted.length; i++) gaps.push({ start: sorted[i - 1].end, end: sorted[i].start });
      const head = { start: Math.min(winStart, sorted[0].start), end: sorted[0].start };
      const tail = { start: sorted[sorted.length - 1].end, end: Math.max(winEnd, sorted[sorted.length - 1].end) };
      const longestOf = (list: Interval[]) =>
        list.reduce((m, f) => (overlap(f, week) > 0 ? Math.max(m, f.end - f.start) : m), 0);
      const longest = longestOf([head, ...gaps, tail]);
      if (longest < wr.minHours * HOUR - 1) {
        // If treating the unseen days as free would satisfy the rule, the
        // shortfall rests on an assumption, so it is only a warning.
        const assumed = longestOf([{ start: -Infinity, end: head.end }, ...gaps, { start: tail.start, end: Infinity }]) >= wr.minHours * HOUR - 1;
        const verdict = assumed ? 'warning' : wr.verdict ?? 'violation';
        const paid = verdict === 'premium' && wr.premiumMultiplier !== undefined;
        emit({
          rule: 'rest.weekly', verdict, shiftIds: weeks.get(key)!.duties.flatMap(ids),
          hours: round2(longest / HOUR), cite: wr.cite, ...(paid ? { multiplier: wr.premiumMultiplier } : {}),
          message: assumed
            ? `No weekly rest of ${wr.minHours} consecutive hours inside the week of ${key} unless the days just outside this schedule are free.`
            : `No weekly rest of ${wr.minHours} consecutive hours in the week of ${key}${paid ? `; time worked in that rest period is paid at ${wr.premiumMultiplier}×` : ''}.`,
        });
      }
    }
  }
}

/**
 * Whole local calendar days without work in each workweek (Brazil: 2 days).
 * A day touched by any work, including the tail of an overnight shift, is
 * worked. Days of the week outside the schedule count as free, because the
 * engine can't see them.
 */
function checkWeeklyRestDays(pack: RulePack, ctx: EvaluationContext, duties: Duty[], startsOn: number, emit: Emit) {
  const rule = pack.weeklyRestDays;
  if (!rule || !duties.length) return;
  const worked = new Set<DateKey>();
  for (const d of duties) {
    for (const w of d.work) {
      let day = wallClockAt(w.start, ctx.timeZone).dateKey;
      const last = wallClockAt(w.end - 1, ctx.timeZone).dateKey;
      while (day <= last) { worked.add(day); day = addDaysToKey(day, 1); }
    }
  }
  const byWeek = new Map<DateKey, Duty[]>();
  for (const d of duties) {
    const k = weekStartOf(d.date, startsOn);
    byWeek.set(k, [...(byWeek.get(k) ?? []), d]);
  }
  for (const [key, list] of byWeek) {
    // A week across a change uses the stricter (later) requirement, as the weekly hour limit does.
    const required = Math.max(resolveDated(rule.days, key), resolveDated(rule.days, addDaysToKey(key, 6)));
    const free = Array.from({ length: 7 }, (_, i) => addDaysToKey(key, i)).filter((k) => !worked.has(k)).length;
    if (free < required) {
      emit({
        rule: 'rest.weeklyDays', verdict: 'violation', shiftIds: list.flatMap(ids), cite: rule.cite,
        message: `Only ${free} of the required ${required} days of weekly rest in the week of ${key}.`,
        text: { key: 'weeklyRestDays', params: { free: String(free), required: String(required), week: key } },
      });
    }
  }
}

/**
 * Rest in every period of consecutive days (Illinois: 24 h in every 7 days).
 * A run is a chain of working days with no rest of `minHours` between them;
 * a run whose work touches `days` local calendar days in a row is reported.
 */
function checkRestInConsecutiveDays(pack: RulePack, ctx: EvaluationContext, duties: Duty[], startsOn: number, emit: Emit) {
  const rule = pack.restInConsecutiveDays;
  if (!rule || !duties.length) return;
  const weekHours = new Map<DateKey, number>();
  for (const d of duties) {
    const k = weekStartOf(d.date, startsOn);
    weekHours.set(k, (weekHours.get(k) ?? 0) + workedH(d));
  }
  const sorted = [...duties].sort((a, b) => a.start - b.start);
  let run: Duty[] = [];
  const close = () => {
    if (!run.length) return;
    const first = run[0].date;
    const last = wallClockAt(run[run.length - 1].end - 1, ctx.timeZone).dateKey;
    const days = daysBetweenKeys(first, last) + 1;
    const exempt = rule.exemptIfWeeklyHoursLte !== undefined
      && run.every((d) => (weekHours.get(weekStartOf(d.date, startsOn)) ?? 0) <= rule.exemptIfWeeklyHoursLte! + EPS);
    if (days >= rule.days && !exempt) {
      emit({
        rule: 'rest.consecutiveDays', verdict: 'violation', shiftIds: run.flatMap(ids), cite: rule.cite,
        message: `Work on ${days} days in a row from ${first} with no ${rule.minHours} consecutive hours of rest; ${rule.minHours} h of rest are required in every ${rule.days} consecutive days.`,
      });
    }
    run = [];
  };
  for (const d of sorted) {
    if (run.length && d.start - run[run.length - 1].end >= rule.minHours * HOUR - 1) close();
    run.push(d);
  }
  close();
}

// ─── Notice ──────────────────────────────────────────────────────────────────

function checkNotice(pack: RulePack, ctx: EvaluationContext, worker: LaborWorker, duties: Duty[], emit: Emit) {
  if (ctx.publishedAt === undefined) return;
  const rules = [pack.notice, ctx.fairWorkweekCovered ? pack.fairWorkweek?.notice : undefined];
  for (const rule of rules) {
    if (!rule) continue;
    if (rule.onlyNoFixedHours && !worker.noFixedHours) continue;
    if (rule.industries && (!ctx.industry || !rule.industries.includes(ctx.industry))) continue;
    for (const d of duties) {
      for (const s of d.shifts) {
        const lead = (s.start - ctx.publishedAt) / HOUR;
        if (lead < rule.hours - EPS) {
          emit({
            rule: 'notice.advance', verdict: rule.verdict, shiftIds: [s.id], hours: round2(lead), cite: rule.cite,
            message: rule.verdict === 'refusable'
              ? `Posted ${round2(lead)} h ahead (less than ${rule.hours} h): the employee may refuse this shift.`
              : `Posted ${round2(lead)} h ahead; at least ${rule.hours} h (${round2(rule.hours / 24)} days) of notice is required.`,
          });
        }
      }
    }
  }
}

// ─── Minors ──────────────────────────────────────────────────────────────────

const touchesWindow = (d: Duty, w: TimeWindow, tz: string) => msInWindow(d.work, w, tz) > 0;

/** True when all of the duty's work lies inside the daily window. */
const insideWindow = (d: Duty, w: TimeWindow, tz: string) => msInWindow(d.work, w, tz) >= d.workedMs - 1;

function checkMinors(pack: RulePack, ctx: EvaluationContext, worker: LaborWorker, duties: Duty[], startsOn: number, emit: Emit) {
  if (!pack.minors?.length || !worker.birthDate) return;
  const tz = ctx.timeZone;
  const school = new Set(ctx.schoolDays ?? []);
  const ruleFor = (date: DateKey): MinorRule | undefined => {
    const age = ageOn(worker.birthDate!, date);
    return pack.minors!.find((r) => age >= r.ageFrom && age <= r.ageTo && (!r.onlyInCompulsorySchooling || worker.inCompulsorySchooling));
  };
  const violation = (r: MinorRule, d: Duty[], message: string, hours?: number) =>
    emit({ rule: 'minors', verdict: 'violation', shiftIds: d.flatMap(ids), hours, cite: r.cite, message });

  for (const d of duties) {
    const r = ruleFor(d.date);
    if (!r) continue;
    const h = workedH(d);
    const isSchool = school.has(d.date);
    const dailyCap = isSchool ? r.schoolDayMaxHours ?? r.maxDailyHours : r.nonSchoolDayMaxHours ?? r.maxDailyHours;
    if (dailyCap !== undefined && h > dailyCap + EPS) violation(r, [d], `${round2(h)} h exceeds the ${dailyCap} h daily limit for this young worker${isSchool ? ' on a school day' : ''}.`, round2(h));

    let allowed = r.allowedWindow;
    if (r.summerAllowedWindow && isUsSummer(d.date)) allowed = r.summerAllowedWindow;
    const industryWin = r.industryAllowedWindows?.find((iw) => ctx.industry && iw.industries.includes(ctx.industry));
    if (industryWin) allowed = industryWin.window;
    if (allowed && !insideWindow(d, allowed, tz)) violation(r, [d], `Young workers may only work between ${allowed[0]} and ${allowed[1]}.`);

    const banned = [...(r.bannedWindows ?? [])];
    if (worker.minorAlternativeNightPeriod && r.alternativeBannedWindow && banned.length) banned[0] = r.alternativeBannedWindow;
    for (const b of banned) if (touchesWindow(d, b, tz)) violation(r, [d], `Young workers may not work between ${b[0]} and ${b[1]}.`);

    if (r.noOvertime && d.overtimeHours > 0) violation(r, [d], 'Young workers may not work overtime.');
    if (r.breaks) {
      const req = breakTriggerMinutes(r.breaks, h);
      const taken = d.breaks.reduce((n, b) => n + (b.end - b.start), 0) / MINUTE;
      if (req > 0 && taken < req - EPS) violation(r, [d], `A young worker needs at least ${req} min of break for ${round2(h)} h of work.`);
    }
  }

  for (let i = 1; i < duties.length; i++) {
    const r = ruleFor(duties[i].date);
    const gap = (duties[i].start - duties[i - 1].end) / HOUR;
    if (r?.minRestHours !== undefined && gap < r.minRestHours - EPS) {
      violation(r, [duties[i - 1], duties[i]], `Young workers need ${r.minRestHours} h of rest between shifts; ${round2(gap)} h scheduled.`, round2(gap));
    }
  }

  const byWeek = new Map<DateKey, Duty[]>();
  for (const d of duties) {
    const k = weekStartOf(d.date, startsOn);
    byWeek.set(k, [...(byWeek.get(k) ?? []), d]);
  }
  for (const [key, all] of byWeek) {
    // Only hours worked while still a minor count toward the young-worker caps.
    const list = all.filter((d) => ruleFor(d.date));
    if (!list.length) continue;
    const r = ruleFor(list[0].date)!;
    const total = list.reduce((n, d) => n + workedH(d), 0);
    const weekDays = Array.from({ length: 7 }, (_, i) => addDaysToKey(key, i));
    const schoolWeek = weekDays.some((k) => school.has(k));
    const cap = schoolWeek ? r.schoolWeekMaxHours ?? r.maxWeeklyHours : r.nonSchoolWeekMaxHours ?? r.maxWeeklyHours;
    if (cap !== undefined && total > cap + EPS) violation(r, list, `${round2(total)} h exceeds the ${cap} h weekly limit for this young worker.`, round2(total));
    if (r.weeklyRestHours !== undefined) {
      const winStart = zonedToUtc(key, 0, tz);
      const winEnd = zonedToUtc(addDaysToKey(key, 7), 0, tz);
      // Only gaps inside the week count; days outside the schedule are not assumed free.
      const bounds = [winStart, ...list.flatMap((d) => [d.start, d.end]), winEnd];
      let longest = 0;
      for (let i = 0; i < bounds.length; i += 2) longest = Math.max(longest, bounds[i + 1] - bounds[i]);
      if (longest < r.weeklyRestHours * HOUR - 1) violation(r, list, `Young workers need ${r.weeklyRestHours} consecutive hours off each week.`, round2(longest / HOUR));
    }
    if (schoolWeek && r.schoolWeekWeekdayMaxHours !== undefined) {
      const weekdays = list.filter((d) => { const wd = weekdayOfKey(d.date); return wd >= 1 && wd <= 5; });
      const h = weekdays.reduce((n, d) => n + workedH(d), 0);
      if (h > r.schoolWeekWeekdayMaxHours + EPS) violation(r, weekdays, `${round2(h)} h Monday to Friday exceeds the ${r.schoolWeekWeekdayMaxHours} h limit in a school week.`, round2(h));
    }
  }
}

// ─── Overtime pay (US, Canada) ───────────────────────────────────────────────

function computeOvertimePay(pack: RulePack, duties: Duty[], startsOn: number, emit: Emit): PayBreakdown {
  const totalHours = duties.reduce((n, d) => n + workedH(d), 0);
  const rule = pack.overtimePay;
  if (!rule) return { regularHours: round2(totalHours), overtime: [] };

  const bands = new Map<number, number>();
  const add = (mult: number, h: number) => { if (h > EPS) bands.set(mult, (bands.get(mult) ?? 0) + h); };
  let regularTotal = 0;

  const weeks = new Map<DateKey, Map<DateKey, Duty[]>>();
  for (const d of duties) {
    const wk = weekStartOf(d.date, startsOn);
    const days = weeks.get(wk) ?? new Map<DateKey, Duty[]>();
    days.set(d.date, [...(days.get(d.date) ?? []), d]);
    weeks.set(wk, days);
  }

  for (const [wk, days] of [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    let weekRegular = 0;
    const workedAll7 = days.size === 7;
    const dayKeys = [...days.keys()].sort();
    const weekBands: { mult: number; hours: number; date: DateKey }[] = [];
    dayKeys.forEach((date, i) => {
      const h = days.get(date)!.reduce((n, d) => n + workedH(d), 0);
      let regular = h;
      if (rule.seventhDay && workedAll7 && i === 6) {
        weekBands.push({ mult: rule.seventhDay.first8, hours: Math.min(h, 8), date }, { mult: rule.seventhDay.after8, hours: Math.max(0, h - 8), date });
        regular = 0;
      } else if (rule.daily?.length) {
        const sorted = [...rule.daily].sort((a, b) => a.after - b.after);
        regular = Math.min(h, sorted[0].after);
        sorted.forEach((band, j) => {
          const upper = sorted[j + 1]?.after ?? Infinity;
          weekBands.push({ mult: band.multiplier, hours: Math.max(0, Math.min(h, upper) - band.after), date });
        });
      }
      // Weekly overtime applies to regular hours only, so daily and weekly overtime never double count.
      if (rule.weekly) {
        const room = Math.max(0, rule.weekly.after - weekRegular);
        const weeklyOt = Math.max(0, regular - room);
        if (weeklyOt > 0) weekBands.push({ mult: rule.weekly.multiplier, hours: weeklyOt, date });
        regular -= weeklyOt;
      }
      weekRegular += regular;
    });
    regularTotal += weekRegular;
    for (const b of weekBands) add(b.mult, b.hours);
    const otHours = weekBands.reduce((n, b) => n + b.hours, 0);
    if (otHours > EPS) {
      const summary = [...new Set(weekBands.filter((b) => b.hours > EPS).map((b) => b.mult))]
        .map((m) => `${round2(weekBands.filter((b) => b.mult === m).reduce((n, b) => n + b.hours, 0))} h at ${m}×`)
        .join(', ');
      emit({
        rule: 'pay.overtime', verdict: 'premium', shiftIds: [...days.values()].flat().flatMap(ids), hours: round2(otHours), cite: rule.cite,
        message: `Overtime in the week of ${wk}: ${summary}.`,
      });
    }
  }
  return {
    regularHours: round2(regularTotal),
    overtime: [...bands.entries()].sort(([a], [b]) => a - b).map(([multiplier, hours]) => ({ multiplier, hours: round2(hours) })),
  };
}

function checkPayByClock(duties: Duty[], tz: string, emit: Emit) {
  for (const d of duties) {
    const a = wallClockAt(d.start, tz);
    const b = wallClockAt(d.end, tz);
    const clock = (daysBetweenKeys(a.dateKey, b.dateKey) * 1440 + b.minuteOfDay - a.minuteOfDay) / 60;
    const elapsed = (d.end - d.start) / HOUR;
    if (Math.abs(clock - elapsed) > EPS) {
      emit({
        rule: 'pay.byClock', verdict: 'premium', shiftIds: ids(d), hours: round2(clock), cite: { source: 'Fair Work Ombudsman, hours of work (daylight saving)', confidence: 'high' },
        message: `Daylight saving change: paid as ${round2(clock)} h by the clock (${round2(elapsed)} h elapsed) unless the award says otherwise.`,
      });
    }
  }
}

/** Human-readable name of the jurisdiction a pack applies. */
export const jurisdictionLabel = (code: string): string => {
  const chain = jurisdictionChain(code).map((c) => getJurisdiction(c)?.name ?? c);
  return chain.reverse().join(', ');
};
