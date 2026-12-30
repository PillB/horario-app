/**
 * Validation for the scheduling records the secure proxy stores: workers,
 * weekly availability, shift templates, roster shifts and demand overrides.
 * Shared by the client hooks (checked before the optimistic update) and the
 * proxy (checked again before any query), like utils/workerLaborValidation.ts.
 *
 * Every validator reads named fields from the payload and returns a new,
 * explicit object: unknown fields are dropped, so a client cannot write a
 * column (account_id, created_at, …) by adding it to the body.
 */
import { isDateKey } from '@/utils/dateKeys';
import { validateWorkerContact, type WorkerContact } from '@/utils/workerContactValidation';
import { validateWorkerLabor, type WorkerLaborAttributes } from '@/utils/workerLaborValidation';
import { validateWorkerPay } from '@/utils/workerPay';
import { BREAK_MINUTES_MAX, breakOffset, type PlannedBreak } from '@/utils/shiftBreak';

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

export const NAME_MAX = 100;
export const ROLE_MAX = 100;
export const SKILL_MAX = 100;
export const SKILLS_MAX = 50;
export const LOCATION_MAX = 200;
/** People one team import may hold (the proxy refuses more; the client says so first). */
export const IMPORT_WORKERS_MAX = 200;
export const NOTES_MAX = 500;
export const COVERAGE_MAX = 500;
export const REQUIRED_MAX = 10_000;

export const DAYS_OF_WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
export type DayOfWeek = (typeof DAYS_OF_WEEK)[number];
export type ShiftStatus = 'Draft' | 'Published';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_PATTERN.test(v);

/** A random v4 UUID (crypto.randomUUID when the runtime has it). The proxy refuses other ids. */
export const newUuid = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16));
  hex[12] = '4';
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const s = hex.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
};

export const isHHMM = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
export const isDayOfWeek = (v: unknown): v is DayOfWeek => DAYS_OF_WEEK.includes(v as DayOfWeek);
export const isShiftStatus = (v: unknown): v is ShiftStatus => v === 'Draft' || v === 'Published';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (error: string) => ({ ok: false as const, error });

/** C0 and C1 control characters, tab and line breaks included: a label is one line. */
export const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/;
/**
 * Bidirectional embeddings, overrides and isolates (U+202A–202E, U+2066–2069). They reorder the
 * text around them, so "\u202Eeman" shows as "name" (Trojan Source, CVE-2021-42574). The plain
 * direction marks U+200E and U+200F stay allowed: Arabic and Hebrew names use them.
 */
export const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/;
/** A character a reader sees: a letter, digit, punctuation or symbol (emoji included). */
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

export type LabelProblem = 'missing' | 'tooLong' | 'control' | 'invisible';

/**
 * What is wrong with a one-line label (a name, role or skill), or null (QA round 2026-12-30).
 * Before, any string with a non-space character passed: a name of only a zero-width space was
 * stored as an empty-looking row, and a role with a hidden character never matched its
 * template's role, so auto-assign never picked that person.
 */
export const labelProblem = (v: unknown, max: number): LabelProblem | null => {
  if (typeof v !== 'string' || v.trim().length === 0) return 'missing';
  if (v.trim().length > max) return 'tooLong';
  if (CONTROL_CHARS.test(v) || BIDI_CONTROLS.test(v)) return 'control';
  return VISIBLE.test(v) ? null : 'invisible';
};

const isText = (v: unknown, max: number): v is string => labelProblem(v, max) === null;

/**
 * The server's English refusal of a label: the old wording for a missing or too long one. A null
 * answer means the value is a string, which the validators below rely on when they trim it.
 */
const labelError = (field: string, v: unknown, max: number): string | null => {
  const problem = labelProblem(v, max);
  if (problem === 'control') return `${field} contains control or text-direction characters`;
  if (problem === 'invisible') return `${field} needs a visible letter or number`;
  return problem ? `${field} is required (max ${max} chars)` : null;
};

/** `id` absent → undefined (the server inserts); present → must be a UUID. */
const readId = (raw: Record<string, unknown>): { ok: true; id: string | undefined } | { ok: false; error: string } => {
  if (raw.id === undefined) return { ok: true, id: undefined };
  return isUuid(raw.id) ? { ok: true, id: raw.id } : fail('id must be a UUID');
};

// ─── Workers ─────────────────────────────────────────────────────────────────

export type WorkerInput = { id?: string; name: string; role: string; skills: string[] } & Partial<WorkerLaborAttributes> & Partial<WorkerContact> & { hourlyRate?: number | null };

export const validateWorkerInput = (raw: unknown, today?: string): ValidationResult<WorkerInput> => {
  if (!isRecord(raw)) return fail('worker is required');
  const id = readId(raw);
  if (!id.ok) return id;
  const labelRefusal = labelError('name', raw.name, NAME_MAX) ?? labelError('role', raw.role, ROLE_MAX);
  if (labelRefusal) return fail(labelRefusal);
  const skills = raw.skills === undefined ? [] : raw.skills;
  if (!Array.isArray(skills) || skills.length > SKILLS_MAX || !skills.every((s) => isText(s, SKILL_MAX))) {
    return fail(`skills must be up to ${SKILLS_MAX} short strings`);
  }
  // Labor attributes: absent fields stay absent (an update keeps what is stored).
  const labor = validateWorkerLabor(raw, today);
  if (!labor.ok) return fail(labor.error);
  // Contact (CHG-111): phone normalized to E.164, email trimmed; absent stays absent.
  const contact = validateWorkerContact(raw);
  if (!contact.ok) return fail(contact.error);
  // Hourly pay (CHG-124): absent stays absent, null clears.
  const pay = validateWorkerPay(raw);
  if (!pay.ok) return fail(pay.error);
  return {
    ok: true,
    value: {
      ...(id.id !== undefined ? { id: id.id } : {}),
      name: (raw.name as string).trim(),
      role: (raw.role as string).trim(),
      skills: (skills as string[]).map((s) => s.trim()),
      ...labor.values,
      ...contact.values,
      ...pay.values,
    },
  };
};

// ─── Availability ────────────────────────────────────────────────────────────

export type AvailabilityInput = { id?: string; workerId: string; dayOfWeek: DayOfWeek; fromTime: string; toTime: string };

/** An earlier end time means the window ends the next day; equal times are refused. */
export const validateAvailabilityInput = (raw: unknown): ValidationResult<AvailabilityInput> => {
  if (!isRecord(raw)) return fail('availability is required');
  const id = readId(raw);
  if (!id.ok) return id;
  if (!isUuid(raw.workerId)) return fail('workerId must be a UUID');
  if (!isDayOfWeek(raw.dayOfWeek)) return fail('dayOfWeek must be Mon–Sun');
  if (!isHHMM(raw.fromTime)) return fail('fromTime must be HH:MM');
  if (!isHHMM(raw.toTime)) return fail('toTime must be HH:MM');
  if (raw.fromTime === raw.toTime) return fail('fromTime and toTime must differ');
  return {
    ok: true,
    value: {
      ...(id.id !== undefined ? { id: id.id } : {}),
      workerId: raw.workerId,
      dayOfWeek: raw.dayOfWeek,
      fromTime: raw.fromTime,
      toTime: raw.toTime,
    },
  };
};

// ─── Shift templates ─────────────────────────────────────────────────────────

export type ShiftTemplateInput = {
  id?: string;
  name: string;
  role: string;
  startTime: string;
  endTime: string;
  coverage: number;
  /**
   * The planned break (CHG-128): undefined = not sent (an edit keeps the stored break,
   * a new template has none), null = no break.
   */
  break?: PlannedBreak | null;
};

const hasBreakField = (raw: Record<string, unknown>): boolean =>
  raw.breakMinutes !== undefined || raw.breakStart !== undefined || raw.breakPaid !== undefined;

/** The break fields of a template, read against its start and end (both already HH:MM). */
const readBreak = (raw: Record<string, unknown>, startTime: string, endTime: string): ValidationResult<PlannedBreak | null | undefined> => {
  if (!hasBreakField(raw)) return { ok: true, value: undefined };
  const minutes = raw.breakMinutes ?? 0;
  if (!Number.isInteger(minutes) || (minutes as number) < 0 || (minutes as number) > BREAK_MINUTES_MAX) {
    return fail(`breakMinutes must be a whole number of minutes from 0 to ${BREAK_MINUTES_MAX}`);
  }
  if (raw.breakPaid !== undefined && typeof raw.breakPaid !== 'boolean') return fail('breakPaid must be true or false');
  const start = raw.breakStart;
  if (minutes === 0) {
    if (start !== undefined && start !== null && start !== '') return fail('breakStart must be empty when breakMinutes is 0');
    return { ok: true, value: null };
  }
  if (!isHHMM(start)) return fail('breakStart must be HH:MM when the template has a break');
  if (breakOffset(startTime, endTime, start, minutes as number) === 'outside') {
    return fail(`The ${minutes as number} min break at ${start} must start after ${startTime} and end before ${endTime}`);
  }
  return { ok: true, value: { minutes: minutes as number, start, paid: raw.breakPaid === true } };
};

/** An earlier end time is an overnight shift; equal times are refused. */
export const validateShiftTemplateInput = (raw: unknown): ValidationResult<ShiftTemplateInput> => {
  if (!isRecord(raw)) return fail('template is required');
  const id = readId(raw);
  if (!id.ok) return id;
  const labelRefusal = labelError('name', raw.name, NAME_MAX) ?? labelError('role', raw.role, ROLE_MAX);
  if (labelRefusal) return fail(labelRefusal);
  if (!isHHMM(raw.startTime)) return fail('startTime must be HH:MM');
  if (!isHHMM(raw.endTime)) return fail('endTime must be HH:MM');
  if (raw.startTime === raw.endTime) return fail('startTime and endTime must differ');
  if (!Number.isInteger(raw.coverage) || (raw.coverage as number) < 1 || (raw.coverage as number) > COVERAGE_MAX) {
    return fail(`coverage must be an integer between 1 and ${COVERAGE_MAX}`);
  }
  const plannedBreak = readBreak(raw, raw.startTime, raw.endTime);
  if (!plannedBreak.ok) return plannedBreak;
  return {
    ok: true,
    value: {
      ...(id.id !== undefined ? { id: id.id } : {}),
      name: (raw.name as string).trim(),
      role: (raw.role as string).trim(),
      startTime: raw.startTime,
      endTime: raw.endTime,
      coverage: raw.coverage as number,
      ...(plannedBreak.value !== undefined ? { break: plannedBreak.value } : {}),
    },
  };
};

// ─── Roster shifts ───────────────────────────────────────────────────────────

export type RosterShiftInput = {
  id?: string;
  date: string;
  workerId: string;
  templateId: string;
  location: string;
  status: ShiftStatus;
  notified: boolean;
};

/**
 * A shift can only be marked notified once it is published; status and
 * notified default to Draft / false.
 */
export const validateRosterShiftInput = (raw: unknown): ValidationResult<RosterShiftInput> => {
  if (!isRecord(raw)) return fail('shift is required');
  const id = readId(raw);
  if (!id.ok) return id;
  if (typeof raw.date !== 'string' || !isDateKey(raw.date)) return fail('date must be a real YYYY-MM-DD date');
  if (!isUuid(raw.workerId)) return fail('workerId must be a UUID');
  if (!isUuid(raw.templateId)) return fail('templateId must be a UUID');
  if (raw.status !== undefined && !isShiftStatus(raw.status)) return fail('status must be Draft or Published');
  if (raw.notified !== undefined && typeof raw.notified !== 'boolean') return fail('notified must be true or false');
  if (raw.location !== undefined && raw.location !== null && typeof raw.location !== 'string') return fail('location must be a string');
  const location = typeof raw.location === 'string' ? raw.location.trim() : '';
  if (location.length > LOCATION_MAX) return fail(`location must be at most ${LOCATION_MAX} chars`);
  const status: ShiftStatus = raw.status ?? 'Draft';
  const notified = raw.notified === true;
  if (notified && status !== 'Published') return fail('only a published shift can be notified');
  return {
    ok: true,
    value: {
      ...(id.id !== undefined ? { id: id.id } : {}),
      date: raw.date,
      workerId: raw.workerId,
      templateId: raw.templateId,
      location,
      status,
      notified,
    },
  };
};

// ─── Demand overrides ────────────────────────────────────────────────────────

export type DemandTargetKey = { date: string; role: string };
export type DemandTargetInput = DemandTargetKey & {
  required: number;
  notes: string | null;
  confidence: number | null;
  lowerBound: number | null;
  upperBound: number | null;
};

export const validateDemandTargetKey = (raw: unknown): ValidationResult<DemandTargetKey> => {
  if (!isRecord(raw)) return fail('target is required');
  if (typeof raw.date !== 'string' || !isDateKey(raw.date)) return fail('date must be a real YYYY-MM-DD date');
  const roleRefusal = labelError('role', raw.role, ROLE_MAX);
  if (roleRefusal) return fail(roleRefusal);
  return { ok: true, value: { date: raw.date, role: (raw.role as string).trim() } };
};

const optionalNumber = (v: unknown, min: number, max: number): number | null | undefined => {
  if (v === undefined || v === null) return null;
  const n = Number(v);
  return typeof v === 'number' && Number.isFinite(n) && n >= min && n <= max ? n : undefined;
};

/** A manual demand override for one date and role (source is always 'override'). */
export const validateDemandTargetInput = (raw: unknown): ValidationResult<DemandTargetInput> => {
  const key = validateDemandTargetKey(raw);
  if (!key.ok) return key;
  const t = raw as Record<string, unknown>;
  const required = typeof t.required === 'number' ? t.required : typeof t.required === 'string' && t.required.trim() ? Number(t.required) : NaN;
  if (!Number.isFinite(required) || required < 0 || required > REQUIRED_MAX) {
    return fail(`required must be a number between 0 and ${REQUIRED_MAX}`);
  }
  if (t.notes !== undefined && t.notes !== null && typeof t.notes !== 'string') return fail('notes must be a string');
  const notes = typeof t.notes === 'string' && t.notes.trim() ? t.notes.trim() : null;
  if (notes && notes.length > NOTES_MAX) return fail(`notes must be at most ${NOTES_MAX} chars`);
  const confidence = optionalNumber(t.confidence, 0, 1);
  if (confidence === undefined) return fail('confidence must be a number from 0 to 1');
  const lowerBound = optionalNumber(t.lowerBound, 0, REQUIRED_MAX);
  const upperBound = optionalNumber(t.upperBound, 0, REQUIRED_MAX);
  if (lowerBound === undefined || upperBound === undefined) return fail(`bounds must be numbers between 0 and ${REQUIRED_MAX}`);
  if (lowerBound !== null && upperBound !== null && lowerBound > upperBound) return fail('lowerBound must not exceed upperBound');
  return { ok: true, value: { ...key.value, required: Math.round(required), notes, confidence, lowerBound, upperBound } };
};
