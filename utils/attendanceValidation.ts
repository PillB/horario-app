/**
 * Attendance (CHG-111): the shapes and checks shared by the proxy and the app.
 *
 * Clock in and clock out carry no time: the database stamps them (now()).
 * Only a manager's correction carries times, as ISO 8601 instants with an
 * explicit offset (a time without one would be read in whatever zone the
 * reader is in), plus a reason that goes into the history.
 */
import { isDateKey } from '@/utils/dateKeys';
import { isUuid } from '@/utils/schedulingValidation';

/** An entry as the proxy returns it (camelCase of public.attendance). */
export type AttendanceEntry = {
  id: string;
  accountId: string;
  workerId: string;
  /** The roster shift it was clocked against; null for an entry without a shift. */
  rosterId: string | null;
  /** ISO instant, set by the database clock (or by a correction). */
  clockIn: string;
  /** Null while the person is on the clock. */
  clockOut: string | null;
  source: 'manager';
  /** When a manager last corrected the times; null = as clocked. */
  correctedAt: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  /** As the server sent it; passed back unchanged as `ifUpdatedAt` by a correction. */
  updatedAt: string;
  /**
   * The shift's plan when the person clocked in against it (template start / end, HH:MM, and the
   * location's IANA zone), kept on the entry so a later template edit does not rewrite it
   * (20261130000120). Null for an entry without a shift; absent from an older server.
   */
  plannedStart?: string | null;
  plannedEnd?: string | null;
  plannedTimeZone?: string | null;
};

export type ClockInInput = { id: string; workerId: string; rosterId: string | null };

export type CorrectionInput = { id: string; clockIn: string; clockOut: string | null; reason: string };

export const ATTENDANCE_REASON_MAX = 200;

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * An ISO 8601 instant with Z or an offset, on a real date (Date.parse takes
 * 2026-02-30 and rolls it over; the database refuses it with a 500).
 */
export const isInstant = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 40 && INSTANT.test(v) && isDateKey(v.slice(0, 10)) && Number.isFinite(Date.parse(v));

/** Why a correction is refused, for the form's own sentence (the message is the proxy's 400). */
export type CorrectionProblem = 'format' | 'reason' | 'future' | 'order';

type Checked<T> = { ok: true; value: T } | { ok: false; message: string; problem?: CorrectionProblem };

export function validateClockIn(input: unknown): Checked<ClockInInput> {
  if (typeof input !== 'object' || input === null) return { ok: false, message: 'entry is required' };
  const { id, workerId, rosterId } = input as Record<string, unknown>;
  if (!isUuid(id)) return { ok: false, message: 'entry.id must be a UUID' };
  if (!isUuid(workerId)) return { ok: false, message: 'entry.workerId must be a UUID' };
  if (rosterId !== undefined && rosterId !== null && !isUuid(rosterId)) return { ok: false, message: 'entry.rosterId must be a UUID or null' };
  return { ok: true, value: { id, workerId, rosterId: (rosterId as string | null | undefined) ?? null } };
}

/** The times of a correction, read and checked against each other and `nowMs`. */
function correctionTimes(clockIn: unknown, clockOut: unknown, nowMs: number): Checked<{ clockIn: string; clockOut: string | null }> {
  if (!isInstant(clockIn)) return { ok: false, problem: 'format', message: 'correction.clockIn must be an ISO time with an offset' };
  const out = clockOut ?? null;
  if (out !== null && !isInstant(out)) {
    return { ok: false, problem: 'format', message: 'correction.clockOut must be an ISO time with an offset, or null' };
  }
  const inMs = Date.parse(clockIn);
  const outMs = out === null ? null : Date.parse(out);
  if (inMs > nowMs || (outMs !== null && outMs > nowMs)) return { ok: false, problem: 'future', message: 'A corrected time cannot be in the future' };
  if (outMs !== null && outMs <= inMs) return { ok: false, problem: 'order', message: 'The exit time must be after the entry time' };
  return { ok: true, value: { clockIn, clockOut: out } };
}

/**
 * A correction: real instants in order, not in the future (`nowMs`), and a
 * reason. The database checks the same again with its own clock.
 */
export function validateCorrection(input: unknown, nowMs: number = Date.now()): Checked<CorrectionInput> {
  if (typeof input !== 'object' || input === null) return { ok: false, message: 'correction is required' };
  const { id, clockIn, clockOut, reason } = input as Record<string, unknown>;
  if (!isUuid(id)) return { ok: false, message: 'correction.id must be a UUID' };
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (text.length === 0 || text.length > ATTENDANCE_REASON_MAX) {
    return { ok: false, problem: 'reason', message: `correction.reason must be 1 to ${ATTENDANCE_REASON_MAX} characters` };
  }
  const times = correctionTimes(clockIn, clockOut, nowMs);
  return times.ok ? { ok: true, value: { id, ...times.value, reason: text } } : times;
}
