/**
 * rosterService.ts
 *
 * Client-side service for workers, availability, shift templates and roster
 * shifts. Every call goes through the secure proxy (app/api/secure-proxy+api.ts),
 * which takes the tenant from the signed-in session and scopes every
 * statement by it; the `accountId` arguments only exist for older callers.
 *
 * Lists are paged by the proxy (LIST_PAGE_SIZE rows, `hasMore`); the
 * `fetch*` functions read every page up to LIST_MAX_PAGES and say whether
 * rows were left out. They return `{ ok: false, error }` instead of an empty
 * list when the request fails, so a screen can tell "nothing saved yet" from
 * "could not load". The older `list*` functions keep returning [] on failure.
 */

import { coalesceRead } from '@/services/readCoalescer';
import { getSessionToken } from '@/services/authToken';
import { reportPlanRefusal } from '@/services/planSignal';
import { fetchOrNetworkError, proxyErrorText } from '@/services/serverErrorLocale';
import type { AttendanceEntry } from '@/utils/attendanceValidation';

import type { OutboxKind, OutboxPayload } from '@/utils/messageText';

const SECURE_PROXY_URL = process.env.EXPO_PUBLIC_SECURE_PROXY_URL ?? '/api/secure-proxy';

/** Must match LIST_MAX_PAGES in the proxy. */
export const LIST_MAX_PAGES = 20;

// ─── Domain types (DB-aligned) ────────────────────────────────────────────────

export type DayOfWeek = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';

export type DbWorker = {
  id: string;
  accountId: string;
  name: string;
  role: string;
  skills: string[];
  /** Labor attributes (CHG-082); absent on rows from an older proxy. */
  birthDate?: string | null;
  nightWorker?: boolean;
  weeklyLimitOptOut?: boolean;
  noFixedHours?: boolean;
  /** Contact (CHG-111): E.164 phone, email; null when not given. Absent on rows from an older proxy. */
  phone?: string | null;
  email?: string | null;
  /** Hourly pay (CHG-124); null when not entered or the reader is not a manager. */
  hourlyRate?: number | null;
  /** Set: former staff since then (CHG-110), kept for their past shifts. Absent on rows from an older proxy. */
  archivedAt?: string | null;
  createdAt?: string;
  /** As the server sent it; passed back unchanged as `ifUpdatedAt` by an edit. */
  updatedAt?: string;
};

export type DbAvailability = {
  id: string;
  accountId: string;
  workerId: string;
  dayOfWeek: DayOfWeek;
  fromTime: string;
  toTime: string;
};

export type DbShiftTemplate = {
  id: string;
  accountId: string;
  name: string;
  role: string;
  startTime: string;
  endTime: string;
  coverage: number;
  /** The planned break (CHG-128): 0 = none; an older proxy sends none of these. */
  breakMinutes?: number;
  breakStart?: string | null;
  breakPaid?: boolean;
  createdAt?: string;
  /** As the server sent it; passed back unchanged as `ifUpdatedAt` by an edit. */
  updatedAt?: string;
};

export type DbRosterShift = {
  id: string;
  accountId: string;
  date: string;
  workerId: string;
  templateId: string;
  location: string;
  status: 'Draft' | 'Published';
  notified: boolean;
  /** When the status last became Published (set by the database); null for a draft. */
  publishedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

// ─── Result types ─────────────────────────────────────────────────────────────

export type ListResult<T> =
  | { ok: true; data: T[]; truncated: boolean; error?: never }
  | { ok: false; data?: never; truncated?: never; error: string };

/**
 * `status`: the proxy's HTTP status when it refused the write (409 = the row
 * changed since it was read, or a conflict); absent when no answer arrived.
 */
export type UpsertWorkerResult =
  | { success: true; worker: DbWorker; error?: never }
  | { success: false; worker?: never; error: string; status?: number };

export type UpsertAvailabilityResult =
  | { success: true; availability: DbAvailability; error?: never }
  | { success: false; availability?: never; error: string };

export type UpsertTemplateResult =
  | { success: true; template: DbShiftTemplate; error?: never }
  | { success: false; template?: never; error: string; status?: number };

export type UpsertRosterShiftResult =
  | { success: true; shift: DbRosterShift; error?: never }
  | { success: false; shift?: never; error: string };

export type MutationResult =
  | { success: true; error?: never }
  | { success: false; error: string; status?: number };

/** Status / notified changes return the stored shift (absent from an older proxy). */
export type ShiftUpdateResult =
  | { success: true; shift?: DbRosterShift; error?: never }
  | { success: false; shift?: never; error: string };

// ─── Internal helpers ─────────────────────────────────────────────────────────

/** A refused request, with the proxy's HTTP status. */
class ProxyError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export const proxyPost = async <T>(body: Record<string, unknown>): Promise<T> => {
  const token = await getSessionToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const response = await fetchOrNetworkError(SECURE_PROXY_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    // The plan refused it (a trial that ended, a limit reached): the plan readers reload (F-3, F-10).
    if (response.status === 402) reportPlanRefusal();
    // A coded refusal is shown in the user's language (CHG-110); else the server's own sentence.
    const message = proxyErrorText(await response.json().catch(() => null));
    if (message) throw new ProxyError(message, response.status);
    // No JSON body: the route itself is missing (not deployed, or no migrations).
    if (response.status === 404) {
      throw new ProxyError('Service unavailable. Please check your connection or run database migrations.', 404);
    }
    throw new ProxyError(`Server error (${response.status})`, response.status);
  }

  return (await response.json()) as T;
};

const messageOf = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

/** Runs a write; a thrown error or `success: false` becomes `{ success: false, error }`. */
export const mutate = async <T extends Record<string, unknown>>(
  body: Record<string, unknown>,
  fallback: string,
): Promise<({ success: true } & T) | { success: false; error: string; status?: number }> => {
  try {
    const result = await proxyPost<{ success?: boolean; error?: string } & T>(body);
    if (!result.success) return { success: false, error: result.error ?? fallback };
    return { ...result, success: true };
  } catch (err) {
    console.warn(fallback, err);
    return {
      success: false,
      error: messageOf(err, fallback),
      ...(err instanceof ProxyError ? { status: err.status } : {}),
    };
  }
};

type Page<T> = { hasMore?: boolean } & Record<string, unknown> & { [key: string]: T[] | unknown };

/**
 * Pages are read by position, so a row someone adds while a long list is being
 * read moves a row onto the next page as well: keep each id once.
 */
const withoutRepeats = <T>(rows: T[]): T[] => {
  const seen = new Set<unknown>();
  return rows.filter((row) => {
    const id = (row as { id?: unknown }).id;
    if (id === undefined || id === null) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

/**
 * Reads pages 0, 1, … of a list action until `hasMore` is false or LIST_MAX_PAGES is reached.
 * Hooks that ask for the same list in the same turn share one read (CHG-142).
 */
const fetchAllPages = <T>(
  action: string,
  key: string,
  extra: Record<string, unknown> = {},
): Promise<ListResult<T>> =>
  coalesceRead(`${action}:${JSON.stringify(extra)}`, () => readAllPages<T>(action, key, extra));

const readAllPages = async <T>(
  action: string,
  key: string,
  extra: Record<string, unknown>,
): Promise<ListResult<T>> => {
  const rows: T[] = [];
  try {
    for (let page = 0; page < LIST_MAX_PAGES; page += 1) {
      const result = await proxyPost<Page<T>>({ action, ...extra, page });
      const pageRows = result[key];
      rows.push(...(Array.isArray(pageRows) ? (pageRows as T[]) : []));
      if (result.hasMore !== true) return { ok: true, data: withoutRepeats(rows), truncated: false };
    }
    return { ok: true, data: withoutRepeats(rows), truncated: true };
  } catch (err) {
    console.warn(`Unable to ${action}`, err);
    return { ok: false, error: messageOf(err, `Unable to ${action}`) };
  }
};

const orEmpty = <T>(result: ListResult<T>): T[] => (result.ok ? result.data : []);

// ─── Workers ─────────────────────────────────────────────────────────────────

/**
 * The team. `includeFormer`: former staff too (CHG-110), with `archivedAt` set,
 * for screens that name people in past shifts.
 */
export const fetchWorkers = (options: { includeFormer?: boolean } = {}): Promise<ListResult<DbWorker>> =>
  fetchAllPages<DbWorker>('listWorkers', 'workers', options.includeFormer ? { includeFormer: true } : {});

/** @deprecated returns [] on failure; use fetchWorkers. */
export const listWorkers = async (_accountId?: string): Promise<DbWorker[]> => orEmpty(await fetchWorkers());

/**
 * `ifUpdatedAt` is the row's `updatedAt` as it was read: the server then saves
 * only while the row is still that (409 when someone changed it, 404 when it
 * was deleted).
 */
export const upsertWorker = async (worker: Partial<DbWorker> & Pick<DbWorker, 'name' | 'role'>, ifUpdatedAt?: string): Promise<UpsertWorkerResult> => {
  const { id, name, role, skills, birthDate, nightWorker, weeklyLimitOptOut, noFixedHours, phone, email, hourlyRate } = worker;
  const result = await mutate<{ worker: DbWorker }>(
    { action: 'upsertWorker', worker: { id, name, role, skills, birthDate, nightWorker, weeklyLimitOptOut, noFixedHours, phone, email, hourlyRate }, ...(ifUpdatedAt ? { ifUpdatedAt } : {}) },
    'Unable to save worker',
  );
  return result.success ? { success: true, worker: result.worker } : result;
};

/**
 * Adds several people in one request: all of them or none. Each carries its
 * own id, and the server leaves a person whose id is already stored as is, so
 * the same import can be sent again safely.
 */
export const importWorkers = async (
  workers: (Pick<DbWorker, 'id' | 'name' | 'role'> & { skills: string[]; phone?: string | null; email?: string | null })[],
): Promise<{ success: true; added: number; workers: DbWorker[] } | { success: false; error: string }> => {
  const result = await mutate<{ added?: number; workers?: DbWorker[] }>({ action: 'importWorkers', workers }, 'Unable to import the team');
  return result.success ? { success: true, added: result.added ?? 0, workers: result.workers ?? [] } : result;
};

/**
 * What removing a person did (CHG-110): `archived` (former staff, their past
 * shifts kept) or `deleted`, with the shifts removed (from today on) and kept.
 */
export type RemoveWorkerResult =
  | { success: true; outcome: 'archived' | 'deleted'; removedShifts: number; keptShifts: number; error?: never }
  | { success: false; error: string; status?: number };

/**
 * Removes a worker. A worker with roster shifts is refused (409) unless
 * `withShifts` is set (the manager confirmed): then, in one transaction, their
 * shifts from today on are removed and earlier ones kept; a person left with
 * past shifts becomes former staff instead of being deleted (CHG-110).
 */
export const deleteWorker = async (id: string, options: { withShifts?: boolean } = {}): Promise<RemoveWorkerResult> => {
  const result = await mutate<{ outcome?: string; removedShifts?: number; keptShifts?: number }>(
    { action: 'deleteWorker', id, ...(options.withShifts ? { withShifts: true } : {}) },
    'Unable to delete worker',
  );
  if (!result.success) return result;
  return {
    success: true,
    outcome: result.outcome === 'archived' ? 'archived' : 'deleted',
    removedShifts: result.removedShifts ?? 0,
    keptShifts: result.keptShifts ?? 0,
  };
};

/** Brings a former person back to the team; 402 when the plan's people limit has no room (CHG-110). */
export const restoreWorker = async (id: string): Promise<UpsertWorkerResult> => {
  const result = await mutate<{ worker: DbWorker }>({ action: 'restoreWorker', id }, 'Unable to restore this person');
  return result.success ? { success: true, worker: result.worker } : result;
};

// ─── Worker Availability ──────────────────────────────────────────────────────

export const fetchWorkerAvailability = (): Promise<ListResult<DbAvailability>> =>
  fetchAllPages<DbAvailability>('listWorkerAvailability', 'availabilities');

/** @deprecated returns [] on failure; use fetchWorkerAvailability. */
export const listWorkerAvailability = async (_accountId?: string): Promise<DbAvailability[]> =>
  orEmpty(await fetchWorkerAvailability());

export const upsertAvailability = async (
  availability: Omit<DbAvailability, 'accountId' | 'id'> & { id?: string; accountId?: string },
): Promise<UpsertAvailabilityResult> => {
  const { id, workerId, dayOfWeek, fromTime, toTime } = availability;
  const result = await mutate<{ availability: DbAvailability }>(
    { action: 'upsertAvailability', availability: { id, workerId, dayOfWeek, fromTime, toTime } },
    'Unable to save availability',
  );
  return result.success ? { success: true, availability: result.availability } : result;
};

/**
 * Adds one worker's availability for several days in one request: every day is
 * stored or none (F-5). Each slot carries its client id, so a retry after a lost
 * answer is the same rows.
 */
export const addAvailabilitySlots = async (
  slots: (Omit<DbAvailability, 'accountId'> & { accountId?: string })[],
): Promise<{ success: true; availability: DbAvailability[] } | { success: false; error: string; status?: number }> => {
  const result = await mutate<{ availability: DbAvailability[] }>(
    {
      action: 'addAvailabilitySlots',
      availability: slots.map(({ id, workerId, dayOfWeek, fromTime, toTime }) => ({ id, workerId, dayOfWeek, fromTime, toTime })),
    },
    'Unable to save availability',
  );
  return result.success ? { success: true, availability: result.availability } : result;
};

export const deleteAvailability = async (id: string): Promise<MutationResult> => {
  const result = await mutate({ action: 'deleteAvailability', id }, 'Unable to delete availability');
  return result.success ? { success: true } : result;
};

// ─── Days off ─────────────────────────────────────────────────────────────────

export type DbTimeOff = { id: string; accountId: string; workerId: string; date: string; reason: string; createdAt?: string };

export type UpsertTimeOffResult =
  | { success: true; timeOff: DbTimeOff; error?: never }
  | { success: false; timeOff?: never; error: string };

/** Every stored day off, or only those on `date`. */
export const fetchTimeOff = (date?: string): Promise<ListResult<DbTimeOff>> =>
  fetchAllPages<DbTimeOff>('listTimeOff', 'timeOff', date ? { date } : {});

/**
 * `id` is the client's id for a new day off, kept until the save succeeds: a retry
 * after a lost answer is the same row. One day off per worker and date, so saving
 * the same day again replaces its reason and answers with the stored id.
 */
export const upsertTimeOff = async (timeOff: { id: string; workerId: string; date: string; reason: string }): Promise<UpsertTimeOffResult> => {
  const result = await mutate<{ timeOff?: DbTimeOff }>({ action: 'upsertTimeOff', timeOff }, 'Unable to save the day off');
  if (!result.success) return result;
  return result.timeOff ? { success: true, timeOff: result.timeOff } : { success: false, error: 'Unable to save the day off' };
};

/** Several days off in one request: all of them or none (CHG-110). Each carries its client id. */
export const importTimeOff = async (
  timeOff: { id: string; workerId: string; date: string; reason: string }[],
): Promise<{ success: true; timeOff: DbTimeOff[] } | { success: false; error: string }> => {
  const result = await mutate<{ timeOff?: DbTimeOff[] }>({ action: 'importTimeOff', timeOff }, 'Unable to save the days off');
  return result.success ? { success: true, timeOff: result.timeOff ?? [] } : result;
};

export const deleteTimeOff = async (id: string): Promise<MutationResult> => {
  const result = await mutate({ action: 'deleteTimeOff', id }, 'Unable to remove the day off');
  return result.success ? { success: true } : result;
};

// ─── Shift Templates ──────────────────────────────────────────────────────────

export const fetchShiftTemplates = (): Promise<ListResult<DbShiftTemplate>> =>
  fetchAllPages<DbShiftTemplate>('listShiftTemplates', 'templates');

/** @deprecated returns [] on failure; use fetchShiftTemplates. */
export const listShiftTemplates = async (_accountId?: string): Promise<DbShiftTemplate[]> =>
  orEmpty(await fetchShiftTemplates());

/** What the server did with one template of a batch (see addShiftTemplates). */
export type TemplateBatchOutcome = {
  id: string;
  /** added: stored now; already_saved: this id was stored before (a retry); duplicate: an equal template exists, answered instead. */
  outcome: 'added' | 'already_saved' | 'duplicate';
  template: DbShiftTemplate;
};

/**
 * Adds several templates (a playbook) in one request: all or none (CHG-110).
 * Each carries its client id, kept by the caller until the save succeeds, so a
 * retry after a lost answer is the same rows. The server skips a template equal
 * to one already stored and answers with the stored one.
 */
export const addShiftTemplates = async (
  templates: (Omit<DbShiftTemplate, 'accountId' | 'createdAt' | 'updatedAt'>)[],
): Promise<{ success: true; results: TemplateBatchOutcome[] } | { success: false; error: string; status?: number }> => {
  const result = await mutate<{ results?: TemplateBatchOutcome[] }>(
    {
      action: 'addShiftTemplates',
      templates: templates.map(({ id, name, role, startTime, endTime, coverage, breakMinutes, breakStart, breakPaid }) => ({
        id, name, role, startTime, endTime, coverage, ...pickBreak({ breakMinutes, breakStart, breakPaid }),
      })),
    },
    'Unable to save the templates',
  );
  return result.success ? { success: true, results: result.results ?? [] } : result;
};

/** The break fields that were set (CHG-128): an absent break is not sent, so an edit keeps the stored one. */
const pickBreak = (b: Pick<DbShiftTemplate, 'breakMinutes' | 'breakStart' | 'breakPaid'>) =>
  b.breakMinutes === undefined ? {} : { breakMinutes: b.breakMinutes, breakStart: b.breakStart ?? null, breakPaid: b.breakPaid === true };

export const upsertShiftTemplate = async (
  template: Omit<DbShiftTemplate, 'accountId' | 'id'> & { id?: string; accountId?: string },
  /** See upsertWorker. */
  ifUpdatedAt?: string,
): Promise<UpsertTemplateResult> => {
  const { id, name, role, startTime, endTime, coverage, breakMinutes, breakStart, breakPaid } = template;
  const result = await mutate<{ template: DbShiftTemplate }>(
    {
      action: 'upsertShiftTemplate',
      template: { id, name, role, startTime, endTime, coverage, ...pickBreak({ breakMinutes, breakStart, breakPaid }) },
      ...(ifUpdatedAt ? { ifUpdatedAt } : {}),
    },
    'Unable to save template',
  );
  return result.success ? { success: true, template: result.template } : result;
};

export const deleteShiftTemplate = async (id: string): Promise<MutationResult> => {
  const result = await mutate({ action: 'deleteShiftTemplate', id }, 'Unable to delete template');
  return result.success ? { success: true } : result;
};

// ─── Roster ───────────────────────────────────────────────────────────────────

export type RosterFilters = {
  fromDate?: string;
  toDate?: string;
};

export const fetchRoster = (filters?: RosterFilters): Promise<ListResult<DbRosterShift>> =>
  fetchAllPages<DbRosterShift>('listRoster', 'shifts', {
    ...(filters?.fromDate ? { fromDate: filters.fromDate } : {}),
    ...(filters?.toDate ? { toDate: filters.toDate } : {}),
  });

/** @deprecated returns [] on failure; use fetchRoster. */
export const listRoster = async (_accountId?: string, filters?: RosterFilters): Promise<DbRosterShift[]> =>
  orEmpty(await fetchRoster(filters));

export const upsertRosterShift = async (
  shift: Omit<DbRosterShift, 'accountId' | 'id'> & { id?: string; accountId?: string },
): Promise<UpsertRosterShiftResult> => {
  const { id, date, workerId, templateId, location, status, notified } = shift;
  const result = await mutate<{ shift: DbRosterShift }>(
    { action: 'upsertRosterShift', shift: { id, date, workerId, templateId, location, status, notified } },
    'Unable to save shift',
  );
  return result.success ? { success: true, shift: result.shift } : result;
};

/**
 * Adds several new shifts in one request: all of them or none. Each carries its own id.
 * `countAutoAssign` also counts one auto-schedule run against the plan, in the
 * same database transaction: refused shifts are not counted, and a run over the
 * month's limit saves nothing.
 */
export const addRosterShifts = async (
  shifts: (Pick<DbRosterShift, 'id' | 'date' | 'workerId' | 'templateId' | 'status'> & { location?: string | null })[],
  options: { countAutoAssign?: boolean } = {},
): Promise<{ success: true; shifts: DbRosterShift[] } | { success: false; error: string; status?: number }> => {
  const result = await mutate<{ shifts?: DbRosterShift[] }>(
    { action: 'addRosterShifts', shifts, ...(options.countAutoAssign ? { countAutoAssign: true } : {}) },
    'Unable to save the shifts',
  );
  return result.success ? { success: true, shifts: result.shifts ?? [] } : result;
};

/** Changing the status clears `notified` on the server too. */
export const updateShiftStatus = async (id: string, status: 'Draft' | 'Published'): Promise<ShiftUpdateResult> => {
  const result = await mutate<{ shift?: DbRosterShift }>({ action: 'updateShiftStatus', id, status }, 'Unable to update shift status');
  return result.success ? { success: true, shift: result.shift } : result;
};

/**
 * Publishes or unpublishes several shifts in one request, all or none (CHG-110):
 * one id that is no longer on the roster refuses the whole request (404) and
 * nothing changes. Returns every listed shift as stored.
 */
export const setShiftsStatus = async (
  ids: string[],
  status: 'Draft' | 'Published',
): Promise<{ success: true; shifts: DbRosterShift[] } | { success: false; error: string; status?: number }> => {
  const result = await mutate<{ shifts?: DbRosterShift[] }>({ action: 'setShiftsStatus', ids, status }, 'Unable to update the shifts');
  return result.success ? { success: true, shifts: result.shifts ?? [] } : result;
};

/** Refused (409) unless the shift is published. */
export const markShiftNotified = async (id: string): Promise<ShiftUpdateResult> => {
  const result = await mutate<{ shift?: DbRosterShift }>({ action: 'markShiftNotified', id }, 'Unable to mark shift notified');
  return result.success ? { success: true, shift: result.shift } : result;
};

export const deleteRosterShift = async (id: string): Promise<MutationResult> => {
  const result = await mutate({ action: 'deleteRosterShift', id }, 'Unable to delete shift');
  return result.success ? { success: true } : result;
};

// ── Shift messages ────────────────────────────────────────────────────────────

/**
 * A note for the person of one roster shift (CHG-111: stored in the message
 * outbox as kind `note`; `queued` until the manager sends it from "Messages to
 * send" or dismisses it).
 */
export type DbShiftMessage = {
  id: string;
  shiftId: string;
  workerId: string;
  channel: string;
  body: string;
  status: 'queued' | 'sending' | 'sent' | 'failed' | 'cancelled';
  sentAt: string | null;
  createdAt: string;
};

// ─── Sales (POS) upload ───────────────────────────────────────────────────────

export type PosSaleUploadRow = { date: string; revenue: number; covers: number | null; notes: string | null; source: 'upload' };

export type UploadPosSalesResult = { success: true; inserted: number } | { success: false; error: string; status?: number };

/**
 * Saves sales rows through the secure proxy (`uploadPosSales`, Pro only, one
 * upsert per request). Uses the shared proxy helper, so EXPO_PUBLIC_SECURE_PROXY_URL
 * is respected and a refusal comes back as its message, not the raw JSON body (CHG-110).
 */
export const uploadPosSales = async (rows: PosSaleUploadRow[]): Promise<UploadPosSalesResult> => {
  try {
    const result = await proxyPost<{ inserted?: number }>({ action: 'uploadPosSales', rows });
    return { success: true, inserted: typeof result.inserted === 'number' ? result.inserted : rows.length };
  } catch (err) {
    return {
      success: false,
      error: messageOf(err, 'Unable to upload the sales'),
      ...(err instanceof ProxyError ? { status: err.status } : {}),
    };
  }
};

export type SaveShiftMessageResult = { success: true; message: DbShiftMessage } | { success: false; error: string };

/**
 * Queues a note for the person of a roster shift (manager only). `messageId`
 * is kept by the caller until the save succeeds, so a retry is the same note.
 */
export const saveShiftMessage = async (shiftId: string, body: string, messageId?: string): Promise<SaveShiftMessageResult> => {
  const result = await mutate<{ message?: DbShiftMessage }>(
    { action: 'sendShiftMessage', id: shiftId, body, ...(messageId ? { messageId } : {}) },
    'Unable to save the message',
  );
  if (!result.success) return result;
  return result.message ? { success: true, message: result.message } : { success: false, error: 'Unable to save the message' };
};

/** The stored messages of one roster shift, newest first. */
export const fetchShiftMessages = async (shiftId: string): Promise<ListResult<DbShiftMessage>> => {
  try {
    const result = await proxyPost<{ messages?: DbShiftMessage[] }>({ action: 'listShiftMessages', id: shiftId });
    return { ok: true, data: result.messages ?? [], truncated: false };
  } catch (err) {
    return { ok: false, error: messageOf(err, 'Unable to load messages') };
  }
};

// ─── Attendance (CHG-111) ─────────────────────────────────────────────────────

export type { AttendanceEntry };

export type AttendanceWriteResult =
  | { success: true; entry: AttendanceEntry; error?: never }
  | { success: false; entry?: never; error: string; status?: number };

/**
 * Entries clocked in on `fromDate`..`toDate` (with a day of margin each side for
 * the business zone; the caller keeps its own local dates), plus every open entry.
 */
export const fetchAttendance = (range: { fromDate: string; toDate: string }): Promise<ListResult<AttendanceEntry>> =>
  fetchAllPages<AttendanceEntry>('listAttendance', 'entries', range);

const attendanceWrite = async (body: Record<string, unknown>, fallback: string): Promise<AttendanceWriteResult> => {
  const result = await mutate<{ entry?: AttendanceEntry }>(body, fallback);
  if (!result.success) return result;
  return result.entry ? { success: true, entry: result.entry } : { success: false, error: fallback };
};

/**
 * Clocks a person in now; the server's clock sets the time. `id` is the client's
 * id, kept until the save succeeds, so a retry after a lost answer is the same entry.
 */
export const clockIn = (entry: { id: string; workerId: string; rosterId: string | null }): Promise<AttendanceWriteResult> =>
  attendanceWrite({ action: 'clockIn', entry }, 'Unable to clock in');

/** Clocks an open entry out now; an entry already closed answers as stored. */
export const clockOut = (id: string): Promise<AttendanceWriteResult> => attendanceWrite({ action: 'clockOut', id }, 'Unable to clock out');

/**
 * A manager's correction, with a reason. `ifUpdatedAt` is the entry's `updatedAt`
 * exactly as received: 409 when someone changed it since, 404 when there is none.
 */
export const correctAttendance = (
  correction: { id: string; clockIn: string; clockOut: string | null; reason: string },
  ifUpdatedAt: string,
): Promise<AttendanceWriteResult> =>
  attendanceWrite({ action: 'correctAttendance', correction, ifUpdatedAt }, 'Unable to save the correction');

// ── Message outbox (CHG-111) ──────────────────────────────────────────────────

export type OutboxStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'cancelled';

/** One message to one person, as the database queued it (message_outbox). */
export type DbOutboxMessage = {
  id: string;
  kind: OutboxKind;
  workerId: string;
  rosterId: string | null;
  /** Every shift the message covers; sending it marks them as told. */
  rosterIds: string[];
  /** Monday of the message's week, 'YYYY-MM-DD'. */
  weekStart: string;
  channel: 'whatsapp_link' | 'whatsapp_api' | 'email';
  payload: OutboxPayload;
  /** The exact text that was sent; null until sent. */
  body: string | null;
  status: OutboxStatus;
  attempts: number;
  lastError: string | null;
  sentVia: string | null;
  sentAt: string | null;
  createdAt: string;
};

/**
 * `available: false`: the server has no outbox yet (migration not applied);
 * the roster keeps its plain "told" button then.
 */
export type OutboxListResult =
  | { ok: true; available: boolean; messages: DbOutboxMessage[]; truncated: boolean }
  | { ok: false; error: string };

/** The messages still to send (queued, sending, failed) from the week of `fromWeek` on. */
export const fetchPendingMessages = async (fromWeek: string): Promise<OutboxListResult> => {
  try {
    const result = await proxyPost<{ available?: boolean; messages?: DbOutboxMessage[]; hasMore?: boolean }>({ action: 'listOutbox', fromWeek });
    return { ok: true, available: result.available !== false, messages: Array.isArray(result.messages) ? result.messages : [], truncated: result.hasMore === true };
  } catch (err) {
    return { ok: false, error: messageOf(err, 'Unable to load messages') };
  }
};

export type ConfirmSentResult = { success: true; message: DbOutboxMessage } | { success: false; error: string; status?: number };

/**
 * The manager sent the message with the WhatsApp link (`text` is what was
 * filled in), or told the person another way. The server records it as sent
 * and marks its shifts as told in one transaction.
 */
export const confirmMessageSent = async (id: string, via: 'whatsapp_link' | 'in_person', text?: string): Promise<ConfirmSentResult> => {
  const result = await mutate<{ message?: DbOutboxMessage }>(
    { action: 'confirmMessageSent', id, via, ...(via === 'whatsapp_link' ? { body: text ?? '' } : {}) },
    'Unable to save that the message was sent',
  );
  if (!result.success) return result;
  return result.message ? { success: true, message: result.message } : { success: false, error: 'Unable to save that the message was sent' };
};

/** A note the manager will not send. */
export const dismissMessage = async (id: string): Promise<MutationResult> => {
  const result = await mutate({ action: 'dismissMessage', id }, 'Unable to dismiss the note');
  return result.success ? { success: true } : result;
};
