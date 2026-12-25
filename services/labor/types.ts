/**
 * Types for the labor-rule engine.
 *
 * A rule pack is data: limits, premiums and windows for one jurisdiction, each
 * with its legal source and a confidence level. Packs chain from broad to
 * specific (US → US-CA → US-CA-BERKELEY); a child's sections replace the
 * parent's, so a child only states what it changes.
 *
 * Times inside packs are local wall-clock "HH:MM" in the location's IANA zone.
 * Shifts are absolute instants, so every duration is elapsed time (a night
 * shift across a DST change is 7 or 9 hours, not 8).
 */
import type { JurisdictionCode } from './jurisdictions';

/** 'YYYY-MM-DD' */
export type DateKey = string;
/** 'HH:MM' local wall clock */
export type HHMM = string;

export type Confidence = 'high' | 'medium' | 'low';

export type Cite = { source: string; url?: string; confidence: Confidence };

/** A value that changes on known dates; the last entry with from ≤ date applies. */
export type Dated<T> = T | { from: DateKey; value: T }[];

/**
 * - violation: the schedule breaks the rule; block or fix it.
 * - premium: allowed, but costs extra pay (overtime, night, clopening pay).
 * - warning: advisory (unverified or soft rule); show it, don't block.
 * - refusable: legal to post, but the employee may refuse the shift.
 * - review: the engine can't decide from the inputs; a person must check.
 */
export type Verdict = 'violation' | 'premium' | 'warning' | 'refusable' | 'review';

export type Industry =
  | 'retail' | 'food_service' | 'fast_food' | 'full_service_restaurant' | 'hospitality'
  | 'hotel' | 'warehouse' | 'manufacturing' | 'healthcare' | 'building_services' | 'other';

// ─── Rule sections ───────────────────────────────────────────────────────────

export type RestRule = {
  minHours: Dated<number>;
  /** Default 'violation'. Peru has no statutory minimum, so its rule is a warning. */
  verdict?: 'violation' | 'warning';
  /** Ontario: the 8 h rule does not apply when the two shifts total ≤ 13 h. */
  exemptIfPairTotalHoursLte?: number;
  /** Ontario: the separate 11 h-per-day rule depends on the employer's "day". */
  dailyRestReviewHours?: number;
  /** Netherlands: longer rest after a night duty that ends after a set time. */
  afterNightDuty?: { endsAfter: HHMM; minHours: number };
  /**
   * Alberta (ESC s.17(2)): the rest is owed when the employer changes the
   * employee from one shift to another. The engine can't see that, so a short
   * rest is a 'review' item, and it is not a constraint for auto-assign.
   */
  onlyOnShiftChange?: boolean;
  cite: Cite;
};

export type ClopeningPremium =
  | { kind: 'flat'; amount: number }
  | { kind: 'hoursInsideGap'; multiplier: number }
  | { kind: 'wholeShift'; multiplier: number }
  | { kind: 'unknown' };

/** Fair-workweek "right to rest" between a closing and the next opening shift. */
export type ClopeningRule = {
  minHours: number;
  /** Working inside the window needs the employee's consent. */
  consentRequired: boolean;
  /** The consent must be in writing. Default true; Philadelphia only asks for consent. */
  consentWritten?: boolean;
  premium: ClopeningPremium;
  industries?: Industry[];
  cite: Cite;
};

export type NoticeRule = {
  /** Minimum time between posting the schedule and a shift's start. */
  hours: number;
  verdict: 'violation' | 'refusable';
  /** Ireland: applies only to workers without fixed hours. */
  onlyNoFixedHours?: boolean;
  industries?: Industry[];
  cite: Cite;
};

export type ShiftKindLimits = { day: number; night: number; mixed: number };

export type DailyOrdinaryRule = {
  hours: Dated<number | ShiftKindLimits>;
  /**
   * What hours above the limit are when the employer did not mark them as
   * overtime: 'violation' (Spain, Chile: ordinary time may not exceed it) or
   * 'overtime' (they are paid as overtime and count toward overtime caps) or
   * 'review' (no statutory daily cap; the daily split is agreed, so a person
   * checks it: Colombia, Ley 2101).
   */
  excess: 'violation' | 'overtime' | 'review';
  cite: Cite;
};

/** Mexico (LFT 60): day / night / mixed shift by how much falls in the night window. */
export type ShiftClassification = {
  night: [HHMM, HHMM];
  /** A shift with both parts is "mixed" when its night part is under this many hours. */
  mixedIfNightHoursLt: number;
};

export type HoursCap = { hours: number; cite: Cite };

/**
 * Weekly cap on overtime hours (Mexico, LFT 66). Overtime is the hours marked
 * as overtime, the hours above the daily limit and the ordinary hours above
 * the weekly limit. A week across a change of the cap uses the stricter value.
 */
export type WeeklyOvertimeRule = {
  hours: Dated<number>;
  /**
   * Hours past the cap that may still be worked at a higher rate (LFT 68: up
   * to 4 h a week at 3×, and the worker may refuse them). More than that, or
   * any excess when this is absent, is a violation.
   */
  beyond?: { hours: number; multiplier: number };
  cite: Cite;
};

/**
 * All work of one local day must fit inside this many consecutive hours, from
 * the first start to the last end (Alberta, ESC s.16). `splitShiftsOnly`:
 * only days with two or more shifts (British Columbia, ESA s.33).
 */
export type DailySpanRule = { hours: number; splitShiftsOnly?: boolean; cite: Cite };

/**
 * Illinois (ODRISA s.2): `minHours` consecutive hours of rest in every period
 * of `days` consecutive days. Reported when work touches `days` calendar days
 * in a row with no such rest between them.
 */
export type RestInConsecutiveDaysRule = {
  minHours: number;
  days: number;
  /** Not owed to part-time employees: every calendar week of the run has at most this many hours. */
  exemptIfWeeklyHoursLte?: number;
  cite: Cite;
};

export type AverageRule = {
  hours: number;
  weeks: number;
  /** An individual written opt-out lifts the limit (UK, EU art. 22). */
  optOutAllowed?: boolean;
  cite: Cite;
};

export type NightRule = {
  window: Dated<[HHMM, HHMM]>;
  /** Premium shown on findings, e.g. 35 = +35%. */
  premiumPct?: number;
  /**
   * Peru: no surcharge on actual pay, but a night worker's monthly pay may not
   * be below the minimum wage plus `pctOverMinimum`%. The engine has no pay
   * data, so it shows the floor for review.
   */
  monthlyPayFloor?: { minimumMonthlyWage: Dated<number>; pctOverMinimum: number };
  /** Brazil: a legal night hour is 52.5 minutes, so night time counts for more. */
  hourMinutes?: number;
  /**
   * Poland (KP art. 151^7 §1): the employer sets the night period inside this
   * bracket; `window` is then only Horario's assumption, and work inside the
   * bracket gets a 'review' finding that says so.
   */
  setByEmployerWithin?: TimeWindow;
  cite: Cite;
};

/** Netherlands: a "nachtdienst" has more than N hours of work in the window. */
export type NightDutyRule = {
  window: [HHMM, HHMM];
  moreThanHours: number;
  maxHours?: number;
  cite: Cite;
};

export type NightWorkerRule = {
  /** Average hours per 24 h over the reference period. */
  averageDailyHours: number;
  referenceDays: number;
  /** Night limits cannot be opted out of (UK). */
  noOvertime?: boolean;
  cite: Cite;
};

export type BreakTrigger = {
  /** Required when worked hours exceed this (or reach it, when inclusive). */
  afterHours: number;
  inclusive?: boolean;
  minMinutes: number;
};

export type BreakRule = {
  triggers: BreakTrigger[];
  /**
   * What the triggers' hours measure. Default: hours worked. 'span': the
   * length of the shift from start to end, breaks included (Alberta, ESC s.18).
   */
  measure?: 'span';
  /** Pieces shorter than this don't count (Germany, Netherlands: 15 min). */
  minBlockMinutes?: number;
  verdict?: 'violation' | 'warning';
  cite: Cite;
};

/** California: a 30 min meal must start before the end of the 5th hour of work. */
export type MealDeadlineRule = {
  byWorkHours: number;
  minMinutes: number;
  /** The meal may not start before this many hours of work (Washington: 2). */
  notBeforeWorkHours?: number;
  /**
   * The meal is owed from this many hours of work (inclusive; Illinois: 7.5).
   * Default: when more than `byWorkHours` are worked.
   */
  requiredFromWorkHours?: number;
  /** A mutual waiver is valid only when the day is no longer than this. Absent: no waiver. */
  waivableIfWorkHoursLte?: number;
  /** Hours of premium pay owed for a missed meal (California: 1). */
  premiumHours?: number;
  cite: Cite;
};

export type OvertimeBand = { after: number; multiplier: number };

export type OvertimePayRule = {
  weekly?: OvertimeBand;
  daily?: OvertimeBand[];
  /** California: the 7th consecutive day worked in a workweek. */
  seventhDay?: { first8: number; after8: number };
  cite: Cite;
};

export type WeeklyRestRule = {
  minHours: number;
  /** 'premium': the rest may be worked if paid extra (British Columbia: 1.5×). */
  verdict?: 'violation' | 'warning' | 'premium';
  premiumMultiplier?: number;
  cite: Cite;
};

/** Brazil (CF art. 7 XV): whole calendar days without work in each workweek, consecutive or not. */
export type WeeklyRestDaysRule = { days: Dated<number>; cite: Cite };

export type SpreadOfHoursRule = { overHours: number; premiumHours: number; cite: Cite };

export type TimeWindow = [HHMM, HHMM];

/**
 * Poland (KP art. 151^7 §3): a night worker's day may not exceed this when the
 * work is particularly dangerous or strenuous. The engine does not know the
 * kind of work, so a longer day is a 'review' item.
 */
export type NightWorkerStrenuousRule = { dailyHours: number; cite: Cite };

export type MinorRule = {
  ageFrom: number;
  ageTo: number;
  /** Only workers still in compulsory schooling (Quebec). */
  onlyInCompulsorySchooling?: boolean;
  maxDailyHours?: number;
  maxWeeklyHours?: number;
  schoolDayMaxHours?: number;
  nonSchoolDayMaxHours?: number;
  schoolWeekMaxHours?: number;
  nonSchoolWeekMaxHours?: number;
  /** Quebec: hours Monday to Friday in a school week. */
  schoolWeekWeekdayMaxHours?: number;
  /** Work must fall inside this window. */
  allowedWindow?: TimeWindow;
  /** FLSA: a later end from June 1 to Labor Day. */
  summerAllowedWindow?: TimeWindow;
  /** A wider window for some industries (Germany: 16+ in hospitality until 22:00). */
  industryAllowedWindows?: { industries: Industry[]; window: TimeWindow }[];
  /** Work must not touch these windows. */
  bannedWindows?: TimeWindow[];
  /** Used instead of the first banned window when the contract moves it (UK 23:00–07:00). */
  alternativeBannedWindow?: TimeWindow;
  minRestHours?: number;
  /** Consecutive hours off within each workweek (Spain: 2 days). */
  weeklyRestHours?: number;
  breaks?: BreakTrigger[];
  noOvertime?: boolean;
  cite: Cite;
};

/**
 * Public holidays (CHG-160). Work on one is a premium: `premiumMultiplier` is the pay
 * for the hours worked including the base (Peru: the work plus a 100 % surcharge = 2×,
 * on top of the day's pay the monthly salary already holds), unless a substitute rest
 * day is given, which the schedule cannot know.
 */
export type HolidayRule = {
  /** 'MM-DD' and the official name. */
  fixed: { monthDay: string; name: string }[];
  /** Days from Easter Sunday (Maundy Thursday −3, Good Friday −2). */
  easter?: { offset: number; name: string }[];
  /** The list is known to be complete from and to these dates; outside them no holiday is reported. */
  knownFrom: DateKey;
  knownTo: DateKey;
  premiumMultiplier: number;
  cite: Cite;
};

export type RulePack = {
  code: JurisdictionCode;
  currency: string;
  /** Packs that are only a floor or a guess say so on every evaluation. */
  baselineOnly?: string;
  restBetweenShifts?: RestRule;
  /**
   * Shifts with a gap shorter than this form one working day (split shift),
   * so rest applies after the day. Default 6 h (Horario's); the Netherlands
   * defines a dienst by an 8 h gap; Peru uses 0 (no merging) because its
   * short-rest rule is advisory.
   */
  dutyMergeGapHours?: number;
  dailyOrdinaryMax?: DailyOrdinaryRule;
  shiftClassification?: ShiftClassification;
  dailyOvertimeMax?: HoursCap;
  /** Mexico (LFT 66): overtime on at most this many days per week. */
  overtimeDaysPerWeekMax?: { days: number; cite: Cite };
  /** Weekly cap on overtime hours (Mexico, LFT 66 and 68). */
  weeklyOvertimeMax?: WeeklyOvertimeRule;
  dailyTotalMax?: HoursCap & { verdict?: 'violation' | 'warning' };
  dailySpanMax?: DailySpanRule;
  weeklyOrdinaryMax?: { hours: Dated<number>; cite: Cite };
  weeklyMax?: HoursCap & { verdict?: 'violation' | 'warning' };
  averageWeeklyMax?: AverageRule[];
  weeklyRest?: WeeklyRestRule;
  weeklyRestDays?: WeeklyRestDaysRule;
  restInConsecutiveDays?: RestInConsecutiveDaysRule;
  night?: NightRule;
  nightDuty?: NightDutyRule;
  nightWorker?: NightWorkerRule;
  nightWorkerStrenuousMax?: NightWorkerStrenuousRule;
  breaks?: BreakRule;
  mealDeadline?: MealDeadlineRule;
  overtimePay?: OvertimePayRule;
  spreadOfHours?: SpreadOfHoursRule;
  notice?: NoticeRule;
  /** Gated on the location being covered (industry and size thresholds). */
  fairWorkweek?: { clopening?: ClopeningRule; notice?: NoticeRule; coverage: string };
  minors?: MinorRule[];
  /** Australia: overnight shifts across a DST change are paid by the clock. */
  payByClock?: boolean;
  holidays?: HolidayRule;
};

// ─── Engine inputs and outputs ───────────────────────────────────────────────

export type Interval = { start: number; end: number };

export type LaborShift = {
  id: string;
  /** Epoch ms (absolute instants). */
  start: number;
  end: number;
  /**
   * Breaks taken inside the shift. Unpaid unless `paid`: an unpaid break is not time
   * worked; a paid one is (CHG-128). Both count as breaks for the break rules.
   */
  breaks?: (Interval & { paid?: boolean })[];
  /** Hours the employer schedules as overtime rather than ordinary time. */
  overtimeHours?: number;
  /** The employee agreed (in writing where required) to a short rest before this shift. */
  restConsent?: boolean;
  /** Mutual meal waiver for this shift (California, Washington). */
  mealWaiver?: boolean;
};

export type LaborWorker = {
  id: string;
  birthDate?: DateKey;
  nightWorker?: boolean;
  /** Signed opt-out from the average weekly limit (UK / EU art. 22). */
  weeklyLimitOptOut?: boolean;
  /** No fixed hours in the contract (Ireland s.17 notice). */
  noFixedHours?: boolean;
  /** Contract moves the young-worker night period (UK 23:00–07:00). */
  minorAlternativeNightPeriod?: boolean;
  inCompulsorySchooling?: boolean;
};

export type EvaluationContext = {
  jurisdiction: JurisdictionCode;
  timeZone: string;
  industry?: Industry;
  /** Whether the location meets the fair-workweek coverage thresholds; undefined = unknown. */
  fairWorkweekCovered?: boolean;
  /** Local dates that are school days, for minors. */
  schoolDays?: DateKey[];
  /** When the schedule was posted to the employee (epoch ms). */
  publishedAt?: number;
  /** First day of the workweek: 0 = Sunday … 6 = Saturday. Default Monday. */
  weekStartsOn?: number;
  /** The location's own stricter limits (services/labor/overrides.ts); they never loosen the pack. */
  overrides?: readonly LocationOverride[];
};

// ─── Location overrides ──────────────────────────────────────────────────────

/**
 * A business's own limit for one location, stored in `locations.overrides`.
 * It may only make a rule stricter than the law (checked on save, and the
 * engine applies the stricter of the two on every date).
 * - rest.minHours: minimum rest between shifts (hours).
 * - daily.maxHours: maximum hours worked in one local day.
 * - weekly.maxHours: maximum hours worked in one workweek.
 * - breaks.minMinutes: a break of at least `value` minutes when more than
 *   `afterHours` hours are worked.
 */
export type LocationOverride =
  | { rule: 'rest.minHours'; value: number; note?: string }
  | { rule: 'daily.maxHours'; value: number; note?: string }
  | { rule: 'weekly.maxHours'; value: number; note?: string }
  | { rule: 'breaks.minMinutes'; value: number; afterHours: number; note?: string };

export type Finding = {
  rule: string;
  verdict: Verdict;
  jurisdiction: JurisdictionCode;
  workerId: string;
  shiftIds: string[];
  /** English sentence; the screen shows `text` in the user's language when it has one. */
  message: string;
  /**
   * The same sentence as a translation key under `compliance.finding` and its values
   * (CHG-156): findings reached Spanish screens in English. Rules without it show `message`.
   */
  text?: { key: string; params: Record<string, string> };
  hours?: number;
  multiplier?: number;
  amount?: { value: number; currency: string };
  cite?: Cite;
};

export type PayBreakdown = {
  regularHours: number;
  overtime: { multiplier: number; hours: number }[];
};

export type EvaluationResult = {
  findings: Finding[];
  pay: PayBreakdown;
};
