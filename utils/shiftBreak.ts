/**
 * The break a shift template plans (CHG-128): one break of `minutes`, starting at
 * the wall-clock time `start` (HH:MM) of the shift's own day, or the next day for an
 * overnight shift whose break falls after midnight. It lies strictly inside the shift:
 * it starts after the shift starts and ends before the shift ends, so a break is never
 * the first or last minute of a shift, which would only shorten it.
 *
 * `paid` says whether the break counts as time worked. Unpaid is the default because
 * it is the common legal case: Peru's refrigerio is outside the working day
 * (D.S. 007-2002-TR art. 7), as is Chile's colación (Código del Trabajo art. 34).
 * Paid covers short paid rest breaks (US breaks under 20 minutes) and Mexico's break
 * when the worker cannot leave the workplace (LFT art. 64), which the law counts as
 * work. A paid break still counts as a break for the compliance rules on breaks.
 *
 * The same rule is enforced in four places that must agree: this file (the forms and
 * the proxy), the database check `shift_templates_break_inside`
 * (20261211000124_template_breaks.sql) and the time arithmetic below, which every
 * hours total, the compliance panel and auto-assign use.
 */
import { parseHHMM, zonedShiftSpan, zonedToUtc } from '@/utils/zonedTime';

/** The longest break a template may plan, in minutes. */
export const BREAK_MINUTES_MAX = 240;

export type PlannedBreak = { minutes: number; start: string; paid: boolean };

/** The break fields a template may carry (absent or 0 minutes = no break). */
export type TemplateBreakFields = { breakMinutes?: number; breakStart?: string | null; breakPaid?: boolean };

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = 1440;

const clock = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Wall-clock length of a template's window, in minutes (an end at or before the start is the next day). */
export const wallLength = (start: string, end: string): number => {
  const s = clock(start);
  const e = clock(end);
  return e > s ? e - s : e + DAY - s;
};

/**
 * Wall-clock minutes from the shift's start to the break's start (always > 0), or a
 * reason the break does not fit. Both times are HH:MM.
 */
export const breakOffset = (shiftStart: string, shiftEnd: string, breakStart: string, minutes: number): number | 'outside' => {
  const s = clock(shiftStart);
  let b = clock(breakStart);
  if (b <= s) b += DAY;
  const offset = b - s;
  return offset + minutes < wallLength(shiftStart, shiftEnd) ? offset : 'outside';
};

/** The template's planned break, or null when it plans none or its fields cannot be read. */
export const plannedBreak = (template: { start: string; end: string } & TemplateBreakFields): PlannedBreak | null => {
  const minutes = template.breakMinutes ?? 0;
  const start = template.breakStart;
  if (!Number.isInteger(minutes) || minutes <= 0 || typeof start !== 'string' || !HHMM.test(start)) return null;
  if (!HHMM.test(template.start) || !HHMM.test(template.end)) return null;
  if (breakOffset(template.start, template.end, start, minutes) === 'outside') return null;
  return { minutes, start, paid: template.breakPaid === true };
};

/** Minutes of the template's window that count as work on the clock (paid breaks count). */
export const workedWallMinutes = (template: { start: string; end: string } & TemplateBreakFields): number => {
  const b = plannedBreak(template);
  return wallLength(template.start, template.end) - (b && !b.paid ? b.minutes : 0);
};

/**
 * Suggested start for a new break: the middle of the shift, rounded down to a quarter
 * hour, moved so the whole break fits (null when it cannot fit at all).
 */
export const suggestBreakStart = (shiftStart: string, shiftEnd: string, minutes: number): string | null => {
  if (!HHMM.test(shiftStart) || !HHMM.test(shiftEnd) || !(minutes > 0)) return null;
  const length = wallLength(shiftStart, shiftEnd);
  if (minutes + 2 > length) return null;
  const latest = length - minutes - 1;
  const offset = Math.min(Math.max(Math.floor((length - minutes) / 2 / 15) * 15, 1), latest);
  const at = (clock(shiftStart) + offset) % DAY;
  return `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
};

export type Span = { start: number; end: number };

/** `span` with the parts covered by `breaks` taken out (both in one unit). */
export const subtractBreaks = (span: Span, breaks: readonly Span[] | undefined): Span[] => {
  if (!breaks || breaks.length === 0) return [{ start: span.start, end: span.end }];
  const cuts = breaks
    .map((b) => ({ start: Math.max(b.start, span.start), end: Math.min(b.end, span.end) }))
    .filter((b) => b.end > b.start)
    .sort((a, b) => a.start - b.start);
  const out: Span[] = [];
  let from = span.start;
  for (const c of cuts) {
    if (c.start > from) out.push({ start: from, end: c.start });
    from = Math.max(from, c.end);
  }
  if (span.end > from) out.push({ start: from, end: span.end });
  return out;
};

/** Length of `span` minus its breaks. */
export const spanWorked = (span: Span & { breaks?: readonly Span[] }): number =>
  subtractBreaks(span, span.breaks).reduce((n, w) => n + w.end - w.start, 0);

/**
 * The template's break when the shift starts on `dateKey` in `timeZone`, in epoch
 * milliseconds, for the labor engine (null when it plans none or nothing of it falls in the
 * shift). Same arithmetic as the assigner's `shiftInterval`: the start is the break's wall
 * time on the shift's timeline (a time in a spring-forward gap reads as just after it), never
 * before the shift starts; the length is elapsed time, clipped at the shift's end. So the
 * compliance panel, labor cost and auto-assign count the same minutes (CHG-128 review: on a
 * spring-forward night the break was placed after the shift and lost).
 */
export const zonedTemplateBreak = (
  dateKey: string,
  template: { start: string; end: string } & TemplateBreakFields,
  timeZone: string,
  shift: Span = zonedShiftSpan(dateKey, template.start, template.end, timeZone),
): (Span & { paid: boolean }) | null => {
  const b = plannedBreak(template);
  if (!b) return null;
  let at = parseHHMM(b.start);
  if (at <= parseHHMM(template.start)) at += 1440;
  const start = Math.max(shift.start, zonedToUtc(dateKey, at, timeZone));
  const end = Math.min(shift.end, start + b.minutes * 60_000);
  return end > start ? { start, end, paid: b.paid } : null;
};

/** A validated break as the request and template fields (undefined = not sent: no fields). */
export const breakFields = (b: PlannedBreak | null | undefined): TemplateBreakFields =>
  b === undefined ? {} : { breakMinutes: b?.minutes ?? 0, breakStart: b?.start ?? null, breakPaid: b?.paid ?? false };

/** The template form's break fields, as typed. */
export type BreakForm = { breakMinutes: string; breakStart: string; breakPaid: string };

export const EMPTY_BREAK_FORM: BreakForm = { breakMinutes: '0', breakStart: '', breakPaid: 'false' };

/** A stored template's break as form fields. */
export const breakFormOf = (template: TemplateBreakFields): BreakForm => ({
  breakMinutes: String(template.breakMinutes ?? 0),
  breakStart: template.breakStart ?? '',
  breakPaid: template.breakPaid ? 'true' : 'false',
});

export type BreakFormResult =
  | { ok: true; value: { breakMinutes: number; breakStart: string | null; breakPaid: boolean } }
  | { ok: false; error: 'breakMinutesFormat' | 'breakStartFormat' | 'breakNoRoom' | 'breakOutside'; params: Record<string, string> };

/**
 * Reads the form's break against the shift's start and end (both valid HH:MM). An empty
 * minutes field is no break; an empty start takes `suggestBreakStart`, which the saved
 * template then shows in the list.
 */
export const readBreakForm = (form: BreakForm, shiftStart: string, shiftEnd: string): BreakFormResult => {
  const typed = form.breakMinutes.trim();
  const minutes = typed === '' ? 0 : Number(typed);
  const params = { minutes: String(minutes), shiftStart, shiftEnd, start: form.breakStart.trim() };
  if (!/^\d+$/.test(typed === '' ? '0' : typed) || minutes > BREAK_MINUTES_MAX) {
    return { ok: false, error: 'breakMinutesFormat', params };
  }
  if (minutes === 0) return { ok: true, value: { breakMinutes: 0, breakStart: null, breakPaid: false } };
  const start = params.start === '' ? suggestBreakStart(shiftStart, shiftEnd, minutes) : params.start;
  if (start === null) return { ok: false, error: 'breakNoRoom', params };
  if (!HHMM.test(start)) return { ok: false, error: 'breakStartFormat', params };
  if (breakOffset(shiftStart, shiftEnd, start, minutes) === 'outside') return { ok: false, error: 'breakOutside', params: { ...params, start } };
  return { ok: true, value: { breakMinutes: minutes, breakStart: start, breakPaid: form.breakPaid === 'true' } };
};

/**
 * A roster shift as the labor engine reads it: its span in `timeZone` and the
 * template's break (CHG-128). The compliance panel and the labor cost both use it,
 * so a planned break is a break in both.
 */
export const templateLaborShift = (
  id: string,
  dateKey: string,
  template: { start: string; end: string } & TemplateBreakFields,
  timeZone: string,
): { id: string; start: number; end: number; breaks?: (Span & { paid: boolean })[] } => {
  const span = zonedShiftSpan(dateKey, template.start, template.end, timeZone);
  const b = zonedTemplateBreak(dateKey, template, timeZone, span);
  return { id, start: span.start, end: span.end, ...(b ? { breaks: [b] } : {}) };
};
