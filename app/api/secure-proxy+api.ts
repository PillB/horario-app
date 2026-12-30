/**
 * Secure proxy: the only place the Supabase service-role key is used.
 *
 * The service-role client bypasses row-level security, so this file is the
 * tenant boundary. Every statement is scoped by the tenant taken from the
 * verified Clerk session (server/proxyAuth.ts) — never by an id the client
 * sends. Rules:
 *   - reads filter by account_id;
 *   - updates and deletes match id AND account_id, and report 404 when no row
 *     matched;
 *   - lists are paged (LIST_PAGE_SIZE rows, `hasMore`), ordered with id as the
 *     tie-breaker, and every write payload is read field by field by the
 *     validators in utils/schedulingValidation.ts (shared with the client);
 *   - writes that reference another row (availability → worker, roster →
 *     worker and template) first check that row belongs to the same tenant;
 *   - an upsert with a client-generated id updates only the caller's row; if
 *     no such row exists it inserts, and a primary-key clash with another
 *     tenant's row fails instead of overwriting it.
 * Database error details are logged, not returned to the client.
 */
import { SupabaseClient } from '@supabase/supabase-js';

import { TIER_META, isSubscriptionTier, tierFromLegacy } from '@/constants/pricing';
import { codedError, type ServerErrorCode, type ServerErrorParams } from '@/utils/serverErrors';
import {
  ENTITLEMENT_COLUMNS,
  GRANTABLE_SOURCES,
  entitlementIsActive,
  PlanRefusal,
  gatedClient,
  insertWithinLimit,
  restoreWithinLimit,
  lockedLocationIds,
  resolvePlan,
  type EntitlementRow,
  type EntitlementSource,
} from '@/server/plans';
import { authenticate, type AuthContext } from '@/server/proxyAuth';
import * as billing from '@/server/billing';
import * as staff from '@/server/staffRequests';
import * as accountSettings from '@/server/accountSettings';
import * as outbox from '@/server/messaging/outboxActions';
import { getServiceClient } from '@/server/serviceClient';
import { jsonResponse, optionsResponse, readJsonBody } from '@/server/http';
import {
  DemandForecast,
  ForecastFilters,
  ForecastGenerationMetadata,
  ForecastGenerationResult,
} from '@/services/demandForecast';
import { resolvePack } from '@/services/labor/engine';
import { READ_LIMIT, WRITE_LIMIT, rateLimiter } from '@/server/rateLimit';
import { hitSharedLimit } from '@/server/sharedRateLimit';
import { validateOverrides } from '@/services/labor/overrides';
import { OnboardingProgress } from '@/services/onboardingProgress';
import { logEvents } from '@/server/appEvents';
import { adminOpsHealth } from '@/server/opsHealth';
import { annotateRequest, currentRequest, pseudonym, requestIdFrom, runWithRequest, serverLog } from '@/server/observability';
import { addDaysToKey, inOneIsoWeek, isDateKey, todayKey } from '@/utils/dateKeys';
import {
  type BusinessLocation,
  type LocationHistoryEntry,
  type LocationHistoryValues,
  validateLocationInput,
} from '@/utils/locationValidation';
import { rateFromRow } from '@/utils/workerPay';
import { isInstant, validateClockIn, validateCorrection, type AttendanceEntry } from '@/utils/attendanceValidation';
import {
  isShiftStatus,
  isUuid,
  validateAvailabilityInput,
  validateDemandTargetInput,
  validateDemandTargetKey,
  validateRosterShiftInput,
  validateShiftTemplateInput,
  type ShiftTemplateInput,
  validateWorkerInput,
  type DemandTargetInput,
} from '@/utils/schedulingValidation';

const FORECAST_API_URL = process.env.EXPO_PUBLIC_FORECAST_API_URL;

export const runtime = 'nodejs';

// ─── Result plumbing ──────────────────────────────────────────────────────────

type Result = { status: number; body: unknown };

const ok = (body: unknown): Result => ({ status: 200, body });
const fail = (status: number, error: string): Result => ({ status, body: { error } });
/**
 * A refusal the app can show in the user's language (CHG-110): `error` is the
 * English sentence (en.serverErrors[code]), `code` and `params` let the client
 * pick its own (utils/serverErrors.ts).
 */
const failCoded = (status: number, code: ServerErrorCode, params?: ServerErrorParams): Result => ({ status, body: codedError(code, params) });
const badRequest = (error: string) => fail(400, error);
const notFound = () => fail(404, 'Not found');

/**
 * Every scheduling write is manager-only (CHG-091, QA G1). Before, an org
 * member could create workers, opt a worker out of the weekly limit (in the
 * EU that must be the worker's own written consent), publish rosters and mark
 * them notified. Members keep every read. Reversible: drop an action from
 * this set to open it to members again.
 */
export const SCHEDULING_WRITE_ACTIONS = new Set([
  'upsertWorker', // includes the labor attributes (birth date, night worker, weekly-limit opt-out, no fixed hours)
  'deleteWorker',
  // Un-archives a former person: counted against the people limit like an add (CHG-110).
  'restoreWorker',
  'importWorkers',
  'upsertAvailability',
  'addAvailabilitySlots',
  'deleteAvailability',
  'upsertTimeOff',
  'importTimeOff',
  'deleteTimeOff',
  'upsertShiftTemplate',
  'addShiftTemplates',
  'deleteShiftTemplate',
  'upsertRosterShift',
  'addRosterShifts',
  'updateShiftStatus',
  'setShiftsStatus', // publish / unpublish a week in one request (CHG-110)
  'markShiftNotified',
  'deleteRosterShift',
  'sendShiftMessage',
  // The manager sent a message (wa.me link) or told the person: sets "told" on its shifts (CHG-111).
  'confirmMessageSent',
  'dismissMessage',
  'upsertTargets',
  'deleteDemandTarget',
  // POS sales feed the demand forecast.
  'uploadPosSales',
  // Staff requests (CHG-111): approving writes days off (and may remove shifts) or moves a roster
  // shift. A decline writes nothing and passes the plan gate (server/plans.ts isDecline).
  'decideTimeOffRequest',
  'decideSwap',
]);

/**
 * Actions that need `canManage` (a personal account, or an admin of the
 * organization). Open to members: reads, a forecast (which stores model rows
 * only for a manager), and the member's own per-user data (onboarding;
 * referrals live in their own route).
 */
const MANAGER_ACTIONS = new Set([
  ...SCHEDULING_WRITE_ACTIONS,
  // Attendance (CHG-111): the manager records it until members clock themselves. None of it is
  // plan-gated (red-team fix): the record of entry and exit is a legal duty (DS 004-2006-TR
  // arts. 1-2) that a plan over its people limit must not block. A clock in creates no shift.
  'clockIn',
  'clockOut',
  'correctAttendance',
  // A location decides which labor rules apply, so only admins set it (QA, CHG-080).
  'upsertLocation',
  'deleteLocation',
  'cancelSubscription',
  'createCheckoutSession',
  'changeSubscription',
  'createBillingPortalSession',
  // Who is who on the team (CHG-111). Not plan-gated: a link changes no schedule.
  'decideWorkerClaim',
  'unlinkWorker',
  // What one open position costs the business (CHG-147). Not plan-gated: it changes no schedule.
  'setUncoveredPositionValue',
]);

/**
 * Writes open to members (their own data); they share the write rate limit.
 * The staff-request ones (CHG-111) act only as the session's user: the SQL
 * function takes the user id from the session and checks it is linked.
 */
const MEMBER_WRITE_ACTIONS = new Set([
  // App events about the member's own use (CHG-123, server/appEvents.ts).
  'logEvents',
  'upsertOnboarding',
  'forecast',
  'claimWorker',
  'cancelWorkerClaim',
  'requestTimeOff',
  'cancelTimeOffRequest',
  'offerShift',
  'respondToSwap',
  'cancelSwap',
]);

// The sentences of our own triggers, read back into params for a coded refusal (CHG-110).
const SHIFT_CLASH = /^This person already has a shift on (\S+) from (\S+) to (\S+)$/;
const TEMPLATE_CLASH = /^With these times (.+) would be on two shifts at once on (\S+)\. Move or remove that shift first$/;
const AVAILABILITY_CLASH = /^This person is already available on (\S+) from (\S+) to (\S+)$/;

// 23P01 from our own triggers (roster_no_overlap, template_times_no_overlap,
// worker_availability_no_overlap) carries a sentence
// written for the manager. Any other 23P01 is an exclusion constraint whose text names schema objects.
const exclusionFailure = (message: string): Result => {
  const shift = SHIFT_CLASH.exec(message);
  if (shift) return failCoded(409, 'SHIFT_OVERLAP', { date: shift[1], start: shift[2], end: shift[3] });
  if (message.startsWith('This person already has a shift')) return fail(409, `${message}. Reload and try again`);
  const times = TEMPLATE_CLASH.exec(message);
  if (times) return failCoded(409, 'TEMPLATE_TIMES_OVERLAP', { name: times[1], date: times[2] });
  if (message.startsWith('With these times')) return fail(409, message);
  // worker_availability_no_overlap (CHG-110): the slot it names is the one in the way.
  const slot = AVAILABILITY_CLASH.exec(message);
  if (slot) return failCoded(409, 'AVAILABILITY_OVERLAP', { day: slot[1], from: slot[2], to: slot[3] });
  // attendance_correct (CHG-111).
  if (message === 'This correction overlaps another attendance entry of this person') return failCoded(409, 'ATTENDANCE_OVERLAP');
  if (message.startsWith('This person is already available')) {
    return fail(409, `${message}. Nothing was saved. Change the hours, or remove that slot first`);
  }
  return failCoded(409, 'CONFLICT');
};

/** Sentences of the attendance functions and the roster trigger (CHG-111), by their code. */
const ATTENDANCE_SENTENCES: Record<string, ServerErrorCode> = {
  'This person is former staff. Restore them on the team step before clocking them in': 'WORKER_ARCHIVED_CLOCK',
  'This shift has clock-in records. Its date, person and template stay as they were': 'SHIFT_HAS_ATTENDANCE',
  'A corrected time cannot be in the future': 'ATTENDANCE_FUTURE',
  'The exit time must be after the entry time': 'ATTENDANCE_ORDER',
  // attendance_clock_in (20261130000120): only a shift of today or yesterday.
  'Clock in against a shift of today or yesterday': 'ATTENDANCE_SHIFT_NOT_NOW',
};

/** 23505 from our functions and indexes that the app can explain; any other is a generic conflict. */
const UNIQUE_SENTENCES: Record<string, ServerErrorCode> = {
  'This person is already clocked in': 'ALREADY_CLOCKED_IN',
  'This clock in was already saved and clocked out': 'ATTENDANCE_ID_CLOSED',
};
const uniqueFailure = (message: string): Result => {
  if (Object.hasOwn(UNIQUE_SENTENCES, message)) return failCoded(409, UNIQUE_SENTENCES[message]);
  if (message.includes('shift_swap_requests_one_open_per_shift')) return failCoded(409, 'SWAP_ACTIVE');
  return failCoded(409, 'CONFLICT');
};

/** Database refusals the manager can act on, by SQLSTATE; null = not one of ours (a 500). */
const DB_REFUSALS: Record<string, (message: string) => Result | null> = {
  // attendance_clock_in (CHG-111): one open entry per person; a retried id whose entry is closed.
  // offer_shift: two offers of one shift at once meet the one-open-request index.
  '23505': uniqueFailure,
  // A deadlock the database broke by cancelling this request: nothing was saved, a retry works.
  '40P01': () => failCoded(409, 'RETRY_CONFLICT'),
  '23503': () => failCoded(409, 'STILL_REFERENCED'),
  '23P01': exclusionFailure,
  // The staff-request functions' refusals, 'staff_request:<CODE>' (CHG-111).
  P0001: (message) => staff.staffRequestRefusal({ message }),
  P0002: (message) => staff.staffRequestRefusal({ message }),
  // CHECK roster_notified_needs_published (CHG-109): only a published shift can be marked as told.
  '23514': (message) => {
    if (message.includes('roster_notified_needs_published')) return failCoded(409, 'NOTIFY_NEEDS_PUBLISHED');
    // CHECK shift_templates_break_inside (CHG-128): an edit of the hours that sent no break left the stored one outside.
    if (message.includes('shift_templates_break_inside')) return failCoded(409, 'TEMPLATE_BREAK_OUTSIDE');
    // Trigger roster_worker_active (CHG-110): its sentence is written for the manager.
    if (message === 'This person is former staff. Restore them on the team step before giving them shifts') return failCoded(409, 'WORKER_ARCHIVED');
    if (Object.hasOwn(ATTENDANCE_SENTENCES, message)) return failCoded(409, ATTENDANCE_SENTENCES[message]);
    if (message.includes('attendance_out_after_in')) return failCoded(409, 'ATTENDANCE_ORDER');
    if (message.startsWith('This person is former staff')) return fail(409, message);
    return null;
  },
};

/** Logs the database error and returns a generic message. */
export const dbFailure = (context: string, error: { message?: string; code?: string } | null): Result => {
  serverLog('error', 'db.failure', { context, code: error?.code ?? null, detail: error?.message ?? (error === null ? null : String(error)) });
  const known = error?.code ? (Object.hasOwn(DB_REFUSALS, error.code) ? DB_REFUSALS[error.code](error.message ?? '') : null) : null;
  return known ?? fail(500, 'Database request failed');
};

// ─── Validators ───────────────────────────────────────────────────────────────

/**
 * A real calendar date as YYYY-MM-DD. `isDateKey` round-trips the parts, so 2026-02-31
 * is refused (Date.parse rolls it over to 2026-03-03, and Postgres then rejects it with
 * a 500) (CHG-087).
 */
const isISODate = (v: unknown): v is string => typeof v === 'string' && isDateKey(v);

const isNonEmptyString = (v: unknown, max = 200): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

// ─── Tenant-scoped write helpers ──────────────────────────────────────────────

/**
 * Updates the caller's row when `id` names one, otherwise inserts. Never
 * touches another tenant's row: the update matches id AND account_id, and an
 * insert reusing another tenant's id fails on the primary key.
 */
async function updateOrInsert<Row>(
  client: SupabaseClient,
  table: string,
  ctx: AuthContext,
  id: string | undefined,
  values: Record<string, unknown>,
  columns: string,
  /** The row's `updated_at` as the editor last read it: the update only happens while it still is that. */
  expectedUpdatedAt?: string,
): Promise<{ row: Row } | { error: Result }> {
  if (id !== undefined) {
    if (!isUuid(id)) return { error: badRequest('id must be a UUID') };
    let update = client.from(table).update(values).eq('id', id).eq('account_id', ctx.accountId);
    // Compared inside the UPDATE itself, so two editors cannot both pass.
    if (expectedUpdatedAt !== undefined) update = update.eq('updated_at', expectedUpdatedAt);
    const { data, error } = await update.select(columns).maybeSingle();
    if (error) return { error: dbFailure(`update ${table}`, error) };
    if (data) return { row: data as Row };
    if (expectedUpdatedAt !== undefined) {
      // The editor had read a stored row: it was changed or deleted since. Never insert it again.
      const { data: current, error: readError } = await client.from(table).select('id').eq('id', id).eq('account_id', ctx.accountId).maybeSingle();
      if (readError) return { error: dbFailure(`read ${table}`, readError) };
      return {
        error: current
          ? failCoded(409, 'EDIT_CONFLICT')
          : failCoded(404, 'EDIT_DELETED'),
      };
    }
  }

  const insertValues = { ...values, account_id: ctx.accountId, ...(id !== undefined ? { id } : {}) };
  // People and locations are limited by the plan: count and insert as one step.
  const limited = table === 'workers' || table === 'locations' ? await insertWithinLimit(client, table, ctx.accountId, insertValues) : null;
  const { data, error } = limited ?? (await client.from(table).insert(insertValues).select(columns).single());
  if (error) {
    // The row this one points to (a worker, a template) was deleted while this request ran.
    if (error.code === '23503') {
      serverLog('warn', 'db.refused', { context: `insert ${table}`, code: error.code, detail: error.message ?? null });
      return { error: failCoded(409, 'REFERENCE_DELETED') };
    }
    return { error: dbFailure(`insert ${table}`, error) };
  }
  return { row: data as Row };
}

/**
 * What a refused delete (23503: roster shifts still point at the row) tells the
 * manager to do, per table (F-11, CHG-109; before, "Record is still referenced").
 */
const IN_USE_CODES: Record<string, ServerErrorCode> = {
  workers: 'IN_USE_WORKER',
  shift_templates: 'IN_USE_TEMPLATE',
  // A shift someone clocked in on is part of the attendance record (CHG-111).
  roster: 'IN_USE_SHIFT',
};
export const IN_USE_MESSAGES: Record<string, string> = Object.fromEntries(
  Object.entries(IN_USE_CODES).map(([table, code]) => [table, codedError(code).error]),
);

async function deleteOwned(client: SupabaseClient, table: string, ctx: AuthContext, id: unknown): Promise<Result> {
  if (!isUuid(id)) return badRequest('id must be a UUID');
  const { data, error } = await client
    .from(table)
    .delete()
    .eq('id', id)
    .eq('account_id', ctx.accountId)
    .select('id');
  if (error?.code === '23503' && IN_USE_CODES[table]) {
    serverLog('warn', 'db.refused', { context: `delete ${table}`, code: error.code, detail: error.message ?? null });
    return failCoded(409, IN_USE_CODES[table]);
  }
  if (error) return dbFailure(`delete ${table}`, error);
  return (data ?? []).length ? ok({ success: true }) : notFound();
}

const countOf = (value: unknown): number => (typeof value === 'number' ? value : 0);

/**
 * Removes a person. Without `withShifts` a person with any roster shift is
 * refused (409) and nothing changes. With `withShifts: true` (the manager
 * confirmed it in the app) remove_worker (CHG-110) removes their shifts from
 * today on and keeps the earlier ones: a person left with past shifts becomes
 * former staff (`outcome: 'archived'`), one without is deleted (`'deleted'`).
 */
async function deleteWorker(client: SupabaseClient, ctx: AuthContext, id: unknown, withShifts: unknown): Promise<Result> {
  if (withShifts !== true) return deleteOwned(client, 'workers', ctx, id);
  if (!isUuid(id)) return badRequest('id must be a UUID');
  const { data, error } = await client.rpc('remove_worker', { p_account_id: ctx.accountId, p_worker_id: id });
  if (error?.code === 'P0002') return notFound();
  if (error) return dbFailure('remove_worker', error);
  const answer = (data ?? {}) as { outcome?: unknown; removedShifts?: unknown; keptShifts?: unknown };
  return ok({
    success: true,
    outcome: answer.outcome === 'archived' ? 'archived' : 'deleted',
    removedShifts: countOf(answer.removedShifts),
    keptShifts: countOf(answer.keptShifts),
  });
}

/**
 * Brings a former person back to the team (CHG-110). The plan's people limit is
 * counted in the same transaction (restore_worker, the lock insert_within_limit
 * takes): with no room the answer is 402 and nothing changes.
 */
async function restoreWorker(client: SupabaseClient, ctx: AuthContext, id: unknown): Promise<Result> {
  if (!isUuid(id)) return badRequest('id must be a UUID');
  const { data, error } = await restoreWithinLimit(client, ctx.accountId, id);
  if (error?.code === 'P0002') return notFound();
  if (error) return dbFailure('restore_worker', error);
  return ok({ success: true, worker: rowToWorker(data as WorkerRow) });
}

/** True when every id exists in `table` for the caller's tenant. */
async function ownsAll(client: SupabaseClient, table: string, ctx: AuthContext, ids: string[]): Promise<boolean | Result> {
  const unique = Array.from(new Set(ids));
  if (!unique.every(isUuid)) return badRequest('referenced id must be a UUID');
  const { data, error } = await client
    .from(table)
    .select('id')
    .eq('account_id', ctx.accountId)
    .in('id', unique);
  if (error) return dbFailure(`ownership check ${table}`, error);
  return (data ?? []).length === unique.length;
}

// ─── Paged lists ──────────────────────────────────────────────────────────────

/** Rows per page of the scheduling lists (workers, availability, templates, roster, overrides). */
export const LIST_PAGE_SIZE = 500;
/** Pages a client may request per list: 10 000 rows. */
export const LIST_MAX_PAGES = 20;

/** `page` from the body (default 0), or an error message. */
const readPage = (page: unknown): number | string => {
  const value = page === undefined ? 0 : page;
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) < LIST_MAX_PAGES
    ? (value as number)
    : `page must be an integer from 0 to ${LIST_MAX_PAGES - 1}`;
};

/**
 * One page: asks for LIST_PAGE_SIZE + 1 rows, so `hasMore` needs no count.
 * The caller orders the query with a unique tie-breaker (id), so pages never
 * overlap or skip rows.
 */
const pageRange = (page: number): [number, number] => [page * LIST_PAGE_SIZE, page * LIST_PAGE_SIZE + LIST_PAGE_SIZE];

const pageOf = <Row>(rows: Row[] | null, page: number) => {
  const all = rows ?? [];
  return { rows: all.slice(0, LIST_PAGE_SIZE), page, pageSize: LIST_PAGE_SIZE, hasMore: all.length > LIST_PAGE_SIZE };
};

// ─── Forecasting ──────────────────────────────────────────────────────────────

type HistoricalShift = { date: string; role: string; hours?: number; worker_id?: string };
type ExternalSignal = { date: string; role?: string; signal_type?: string; weight?: number };

const roundToInt = (value: number) => Math.max(0, Math.round(value));
const buildKey = (item: { date: string; role: string }) => `${item.date}::${item.role}`;

/** 400 message for forecast filters with a date that is not a real YYYY-MM-DD date, else null. */
const filtersDateError = (filters: unknown): string | null =>
  isRecord(filters) && filters.date !== undefined && filters.date !== null && filters.date !== '' && !isISODate(filters.date)
    ? 'filters.date must be a real YYYY-MM-DD date'
    : null;

const cleanFilters = (filters: unknown): ForecastFilters | undefined => {
  if (!isRecord(filters)) return undefined;
  const result: ForecastFilters = {};
  if (isISODate(filters.date)) result.date = filters.date;
  if (isNonEmptyString(filters.role, 100)) result.role = filters.role;
  return result;
};

/**
 * Imported shifts plus Published roster shifts (view `forecast_shift_history`,
 * 20261113000104): scheduling with the app builds the forecast's history.
 */
const FORECAST_HISTORY_SOURCE = 'forecast_shift_history';

const fetchHistoricalShifts = async (client: SupabaseClient, ctx: AuthContext, filters?: ForecastFilters) => {
  let query = client
    .from(FORECAST_HISTORY_SOURCE)
    .select('date, role, worker_id, hours')
    .eq('account_id', ctx.accountId)
    // History only: a Published shift on a future date is a plan.
    .lt('date', new Date().toISOString().slice(0, 10))
    .order('date', { ascending: true })
    .limit(500);
  if (filters?.date) query = query.eq('date', filters.date);
  if (filters?.role) query = query.eq('role', filters.role);
  const { data, error } = await query;
  if (error) {
    serverLog('warn', 'forecast.input_unavailable', { context: 'historical shifts', detail: error.message });
    return [] as HistoricalShift[];
  }
  return (data ?? []).map((s) => ({ date: s.date, role: s.role, hours: s.hours ?? 8, worker_id: s.worker_id }));
};

const fetchExternalSignals = async (client: SupabaseClient, ctx: AuthContext, filters?: ForecastFilters) => {
  let query = client
    .from('external_signals')
    .select('date, role, signal_type, weight')
    .eq('account_id', ctx.accountId)
    .order('date', { ascending: true })
    .limit(200);
  if (filters?.date) query = query.eq('date', filters.date);
  if (filters?.role) query = query.eq('role', filters.role);
  const { data, error } = await query;
  if (error) {
    serverLog('warn', 'forecast.input_unavailable', { context: 'external signals', detail: error.message });
    return [] as ExternalSignal[];
  }
  return (data ?? []) as ExternalSignal[];
};

const fetchExistingTargets = async (
  client: SupabaseClient,
  ctx: AuthContext,
  filters?: ForecastFilters,
): Promise<DemandForecast[]> => {
  let query = client
    .from('demand_targets')
    .select('date, role, required, notes, confidence, lower_bound, upper_bound, source')
    .eq('account_id', ctx.accountId)
    .order('date', { ascending: true })
    .limit(500);
  if (filters?.date) query = query.eq('date', filters.date);
  if (filters?.role) query = query.eq('role', filters.role);
  const { data, error } = await query;
  if (error) {
    serverLog('warn', 'forecast.input_unavailable', { context: 'demand targets', detail: error.message });
    return [];
  }
  return (data ?? []).map((row) => ({
    date: row.date,
    role: row.role,
    required: Number(row.required ?? 0),
    notes: row.notes ?? undefined,
    confidence: row.confidence ?? undefined,
    lowerBound: row.lower_bound ?? undefined,
    upperBound: row.upper_bound ?? undefined,
    source: (row.source as 'model' | 'override') ?? 'model',
  }));
};

const toTargetRow = (ctx: AuthContext, t: DemandForecast, defaultSource: 'model' | 'override') => ({
  account_id: ctx.accountId,
  date: t.date,
  role: t.role,
  required: t.required,
  notes: t.notes,
  confidence: t.confidence,
  lower_bound: t.lowerBound,
  upper_bound: t.upperBound,
  source: t.source ?? defaultSource,
});

const callForecastApi = async (inputs: { shifts: HistoricalShift[]; signals: ExternalSignal[]; filters?: ForecastFilters }) => {
  if (!FORECAST_API_URL) return { forecasts: [] as DemandForecast[], attempted: false, failed: false };
  try {
    const response = await fetch(FORECAST_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(inputs),
    });
    if (!response.ok) {
      serverLog('warn', 'forecast.api_status', { status: response.status });
      return { forecasts: [] as DemandForecast[], attempted: true, failed: true };
    }
    const payload = (await response.json()) as DemandForecast[];
    const forecasts = (Array.isArray(payload) ? payload : [])
      .filter((item) => isISODate(item?.date) && isNonEmptyString(item?.role, 100))
      .map((item) => ({ ...item, required: roundToInt(Number(item.required ?? 0)), source: item.source ?? 'model' }));
    return { forecasts, attempted: true, failed: false };
  } catch (error) {
    serverLog('warn', 'forecast.api_failed', { detail: error instanceof Error ? error.message : String(error) });
    return { forecasts: [] as DemandForecast[], attempted: true, failed: true };
  }
};

async function generateForecast(client: SupabaseClient, ctx: AuthContext, filters?: ForecastFilters): Promise<ForecastGenerationResult> {
  const metadata: ForecastGenerationMetadata = {
    hasHistorical: false,
    hasExternalSignals: false,
    hasExistingTargets: false,
    apiAvailable: Boolean(FORECAST_API_URL),
    usedApi: false,
    usedFallback: false,
    apiCallFailed: false,
    fallbackReason: undefined,
  };

  const [shifts, signals, stored] = await Promise.all([
    fetchHistoricalShifts(client, ctx, filters),
    fetchExternalSignals(client, ctx, filters),
    fetchExistingTargets(client, ctx, filters),
  ]);
  metadata.hasHistorical = shifts.length > 0;
  metadata.hasExternalSignals = signals.length > 0;
  metadata.hasExistingTargets = stored.length > 0;

  const api = await callForecastApi({ shifts, signals, filters });
  metadata.usedApi = api.forecasts.length > 0;
  metadata.apiCallFailed = api.failed;
  metadata.usedFallback = !metadata.usedApi;
  if (metadata.usedFallback) {
    // The statistical forecast runs on the client (services/forecasting/):
    // Workers Free allows 10 ms of CPU per request, so this route only
    // fetches history (forecastHistory, listForecastSignals).
    metadata.fallbackReason = !metadata.apiAvailable
      ? 'Forecast API is not configured; use the statistical forecast.'
      : api.failed
        ? 'Forecast API request failed; use the statistical forecast.'
        : 'Forecast API returned no data; use the statistical forecast.';
  }

  const generated = metadata.usedApi ? api.forecasts : [];
  const lookup = new Map<string, DemandForecast>();
  generated.forEach((f) => lookup.set(buildKey(f), f));
  stored.filter((t) => t.source === 'override').forEach((o) => lookup.set(buildKey(o), o));
  const merged = Array.from(lookup.values());

  // A member may read a forecast; only a manager's request stores the model rows (CHG-091).
  const modelRows = merged.filter((f) => f.source !== 'override').map((f) => toTargetRow(ctx, f, 'model'));
  if (modelRows.length && ctx.canManage) {
    const { error } = await client.from('demand_targets').upsert(modelRows, { onConflict: 'account_id,date,role' });
    if (error) serverLog('warn', 'db.failure', { context: 'persist demand targets', code: error.code ?? null, detail: error.message });
  }
  return { forecasts: merged, metadata };
}

/** Rows per history page (Supabase's default max-rows). */
const FORECAST_HISTORY_PAGE_SIZE = 1000;
/** Pages a client may request: 40 000 shifts, newest first. */
const FORECAST_HISTORY_MAX_PAGES = 40;
/** Longest history window, in days (3 years). */
const FORECAST_HISTORY_MAX_DAYS = 1100;

const daysBetweenIso = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Validates a [from, to) date window; returns an error message or null. */
const historyWindowError = (from: unknown, to: unknown): string | null => {
  if (!isISODate(from) || !isISODate(to)) return 'from and to must be YYYY-MM-DD dates';
  const span = daysBetweenIso(from, to);
  if (span <= 0) return 'from must be before to';
  if (span > FORECAST_HISTORY_MAX_DAYS) return `The window is limited to ${FORECAST_HISTORY_MAX_DAYS} days`;
  return null;
};

/**
 * One page of shift history in [from, to), newest first, summed per date ×
 * role ({ date, role, shifts, hours }). The client adds the pages up and fits
 * the forecast itself; this action does no modelling. Page 0 also returns the
 * total row count so the client can fetch the other pages in parallel.
 */
async function forecastHistory(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> {
  const windowError = historyWindowError(p.from, p.to);
  if (windowError) return badRequest(windowError);
  if (p.role !== undefined && !isNonEmptyString(p.role, 100)) return badRequest('role must be a non-empty string');
  const page = p.page === undefined ? 0 : Number(p.page);
  if (!Number.isInteger(page) || page < 0 || page >= FORECAST_HISTORY_MAX_PAGES) {
    return badRequest(`page must be an integer from 0 to ${FORECAST_HISTORY_MAX_PAGES - 1}`);
  }
  const offset = page * FORECAST_HISTORY_PAGE_SIZE;
  let query = client
    .from(FORECAST_HISTORY_SOURCE)
    .select('date, role, hours', page === 0 ? { count: 'exact' } : undefined)
    .eq('account_id', ctx.accountId)
    .gte('date', p.from as string)
    .lt('date', p.to as string);
  if (typeof p.role === 'string') query = query.eq('role', p.role);
  const { data, error, count } = await query
    .order('date', { ascending: false })
    .order('id', { ascending: false })
    .range(offset, offset + FORECAST_HISTORY_PAGE_SIZE - 1);
  if (error) return dbFailure('select shifts history', error);
  const rows = data ?? [];
  const days = new Map<string, { date: string; role: string; shifts: number; hours: number }>();
  for (const row of rows) {
    const key = buildKey(row);
    const day = days.get(key) ?? { date: row.date, role: row.role, shifts: 0, hours: 0 };
    day.shifts += 1;
    day.hours += Number(row.hours ?? 0);
    days.set(key, day);
  }
  return ok({
    days: Array.from(days.values()),
    page,
    pageSize: FORECAST_HISTORY_PAGE_SIZE,
    rows: rows.length,
    total: page === 0 ? count ?? null : null,
  });
}

/**
 * Most signals one listForecastSignals call returns. Each query asks for one more, so
 * the limit stays below the API's max_rows (1000, `supabase/config.toml`): a probe at
 * the cap would be cut to it and never report truncation.
 */
const FORECAST_SIGNALS_LIMIT = 999;

type SignalRow = { date: string; role: string | null; signal_type: string | null; weight: number | string | null };

/**
 * External signals in [from, to); with a role, that role's and the global ones. At most
 * FORECAST_SIGNALS_LIMIT are returned, and `truncated` says whether some were left out
 * (CHG-087). With `targetsFrom` (the first forecast date, inside the window) the
 * signals in [targetsFrom, to) come first, nearest first, and the history signals fill
 * the rest, newest first; without it the window is read newest first. Either way the
 * oldest history signals are the ones dropped, never the future ones being forecast
 * (before, the window was read oldest first and the future was cut off).
 */
async function listForecastSignals(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> {
  const windowError = historyWindowError(p.from, p.to);
  if (windowError) return badRequest(windowError);
  if (p.role !== undefined && !isNonEmptyString(p.role, 100)) return badRequest('role must be a non-empty string');
  const from = p.from as string;
  const to = p.to as string;
  if (p.targetsFrom !== undefined && (!isISODate(p.targetsFrom) || p.targetsFrom <= from || p.targetsFrom > to)) {
    return badRequest('targetsFrom must be a YYYY-MM-DD date after from and not after to');
  }
  const split = p.targetsFrom as string | undefined;
  // Each query asks for one row more than it may keep, to tell whether rows were left out.
  const read = (gte: string, lt: string, ascending: boolean) => {
    let query = client
      .from('external_signals')
      .select('date, role, signal_type, weight')
      .eq('account_id', ctx.accountId)
      .gte('date', gte)
      .lt('date', lt);
    if (typeof p.role === 'string') query = query.in('role', [p.role, 'global']);
    return query.order('date', { ascending }).limit(FORECAST_SIGNALS_LIMIT + 1);
  };
  const [future, past] = await Promise.all(
    split ? [read(split, to, true), read(from, split, false)] : [read(from, to, false)],
  );
  if (future.error) return dbFailure('select external_signals', future.error);
  if (past?.error) return dbFailure('select external_signals', past.error);
  const futureRows = (future.data ?? []) as SignalRow[];
  const pastRows = (past?.data ?? []) as SignalRow[];
  const keptFuture = futureRows.slice(0, FORECAST_SIGNALS_LIMIT);
  const room = FORECAST_SIGNALS_LIMIT - keptFuture.length;
  const keptPast = pastRows.slice(0, room);
  const truncated = futureRows.length > keptFuture.length || pastRows.length > keptPast.length;
  return ok({
    signals: [...keptFuture, ...keptPast].map((s) => ({ ...s, weight: s.weight === null ? null : Number(s.weight) })),
    truncated,
  });
}

/** True when the tenant has at least one row in `table` (matching the filters). */
async function hasRows(client: SupabaseClient, table: string, ctx: AuthContext, filters?: ForecastFilters): Promise<boolean> {
  let query = client.from(table).select('date').eq('account_id', ctx.accountId);
  if (filters?.date) query = query.eq('date', filters.date);
  if (filters?.role) query = query.eq('role', filters.role);
  const { data, error } = await query.limit(1);
  if (error) {
    serverLog('warn', 'db.failure', { context: `${table} unavailable`, code: error.code ?? null, detail: error.message });
    return false;
  }
  return (data ?? []).length > 0;
}

const overrideFromInput = (t: DemandTargetInput): DemandForecast => ({
  date: t.date,
  role: t.role,
  required: t.required,
  source: 'override',
  ...(t.notes !== null ? { notes: t.notes } : {}),
  ...(t.confidence !== null ? { confidence: t.confidence } : {}),
  ...(t.lowerBound !== null ? { lowerBound: t.lowerBound } : {}),
  ...(t.upperBound !== null ? { upperBound: t.upperBound } : {}),
});

/** Manual overrides only: model rows are never written by a client (CHG-088). */
async function upsertTargets(client: SupabaseClient, ctx: AuthContext, targets: unknown): Promise<Result> {
  if (!Array.isArray(targets)) return badRequest('targets must be an array');
  if (targets.length > 500) return badRequest('Maximum 500 targets per request');
  const valid: DemandTargetInput[] = [];
  for (const [index, t] of targets.entries()) {
    const checked = validateDemandTargetInput(t);
    if (!checked.ok) return badRequest(`Invalid target ${index + 1}: ${checked.error}`);
    valid.push(checked.value);
  }
  if (!valid.length) return ok({ success: true, targets: [] });
  const rows = valid.map((t) => ({
    account_id: ctx.accountId,
    date: t.date,
    role: t.role,
    required: t.required,
    notes: t.notes,
    confidence: t.confidence,
    lower_bound: t.lowerBound,
    upper_bound: t.upperBound,
    source: 'override',
  }));
  const { error } = await client.from('demand_targets').upsert(rows, { onConflict: 'account_id,date,role' });
  if (error) return dbFailure('upsert demand_targets', error);
  return ok({ success: true, targets: valid.map(overrideFromInput) });
}

/**
 * One page of the tenant's manual overrides, oldest date first, optionally in
 * [fromDate, toDate] and for one date / role (`filters`, as `forecast` takes).
 */
async function listOverrideTargets(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> {
  const dateError = filtersDateError(p.filters);
  if (dateError) return badRequest(dateError);
  if (p.fromDate !== undefined && !isISODate(p.fromDate)) return badRequest('fromDate must be a real YYYY-MM-DD date');
  if (p.toDate !== undefined && !isISODate(p.toDate)) return badRequest('toDate must be a real YYYY-MM-DD date');
  const page = readPage(p.page);
  if (typeof page === 'string') return badRequest(page);
  const filters = cleanFilters(p.filters);
  let query = client
    .from('demand_targets')
    .select('id, date, role, required, notes, confidence, lower_bound, upper_bound, source')
    .eq('account_id', ctx.accountId)
    .eq('source', 'override');
  if (filters?.date) query = query.eq('date', filters.date);
  if (filters?.role) query = query.eq('role', filters.role);
  if (typeof p.fromDate === 'string') query = query.gte('date', p.fromDate);
  if (typeof p.toDate === 'string') query = query.lte('date', p.toDate);
  const { data, error } = await query
    .order('date', { ascending: true })
    .order('id', { ascending: true })
    .range(...pageRange(page));
  if (error) return dbFailure('list demand_targets', error);
  const { rows, ...meta } = pageOf(data, page);
  return ok({
    ...meta,
    targets: rows.map((row) => ({
      date: row.date,
      role: row.role,
      required: Number(row.required ?? 0),
      notes: row.notes ?? undefined,
      confidence: row.confidence === null ? undefined : Number(row.confidence),
      lowerBound: row.lower_bound === null ? undefined : Number(row.lower_bound),
      upperBound: row.upper_bound === null ? undefined : Number(row.upper_bound),
      source: 'override' as const,
    })),
  });
}

/** Removes the override for one date and role; 404 when the tenant has none. */
async function deleteDemandTarget(client: SupabaseClient, ctx: AuthContext, target: unknown): Promise<Result> {
  const key = validateDemandTargetKey(target);
  if (!key.ok) return badRequest(key.error);
  const { data, error } = await client
    .from('demand_targets')
    .delete()
    .eq('account_id', ctx.accountId)
    .eq('date', key.value.date)
    .eq('role', key.value.role)
    .eq('source', 'override')
    .select('id');
  if (error) return dbFailure('delete demand_targets', error);
  return (data ?? []).length ? ok({ success: true }) : notFound();
}

// ─── Onboarding ───────────────────────────────────────────────────────────────

const ONBOARDING_COLUMNS = 'workers_completed, templates_completed, forecast_completed';

const rowToOnboarding = (row: Record<string, unknown>): OnboardingProgress => ({
  workers: Boolean(row.workers_completed),
  templates: Boolean(row.templates_completed),
  forecast: Boolean(row.forecast_completed),
});

async function getOnboarding(client: SupabaseClient, ctx: AuthContext): Promise<Result> {
  const { data, error } = await client
    .from('onboarding_progress')
    .select(ONBOARDING_COLUMNS)
    .eq('account_id', ctx.accountId)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (error) return dbFailure('select onboarding_progress', error);
  return ok({ progress: data ? rowToOnboarding(data) : null });
}

async function upsertOnboarding(client: SupabaseClient, ctx: AuthContext, flags: unknown): Promise<Result> {
  if (!isRecord(flags)) return badRequest('Missing onboarding payload');
  const progress: OnboardingProgress = {
    workers: Boolean(flags.workers),
    templates: Boolean(flags.templates),
    forecast: Boolean(flags.forecast),
  };
  // A finished step stays finished (trigger onboarding_progress_keep_done), so
  // a tab that has not loaded everything yet cannot undo one. Answer with what
  // is stored, not with what was sent.
  const { data, error } = await client
    .from('onboarding_progress')
    .upsert(
      {
        account_id: ctx.accountId,
        user_id: ctx.userId,
        workers_completed: progress.workers,
        templates_completed: progress.templates,
        forecast_completed: progress.forecast,
      },
      { onConflict: 'account_id,user_id' },
    )
    .select('workers_completed, templates_completed, forecast_completed')
    .maybeSingle();
  if (error) return dbFailure('upsert onboarding_progress', error);
  const stored = data as { workers_completed: boolean; templates_completed: boolean; forecast_completed: boolean } | null;
  return ok({
    success: true,
    progress: stored
      ? { workers: stored.workers_completed, templates: stored.templates_completed, forecast: stored.forecast_completed }
      : progress,
  });
}

// ─── Workers ──────────────────────────────────────────────────────────────────

const WORKER_COLUMNS = 'id, account_id, name, role, skills, birth_date, night_worker, weekly_limit_opt_out, no_fixed_hours, phone, email, hourly_rate, archived_at, created_at, updated_at';
type WorkerRow = {
  id: string; account_id: string; name: string; role: string; skills: string[] | null;
  birth_date: string | null; night_worker: boolean | null; weekly_limit_opt_out: boolean | null; no_fixed_hours: boolean | null;
  phone?: string | null; email?: string | null; hourly_rate?: number | string | null;
  archived_at?: string | null; created_at?: string; updated_at?: string;
};

const rowToWorker = (row: WorkerRow) => ({
  id: row.id,
  accountId: row.account_id,
  name: row.name,
  role: row.role,
  skills: row.skills ?? [],
  birthDate: row.birth_date ?? null,
  nightWorker: Boolean(row.night_worker),
  weeklyLimitOptOut: Boolean(row.weekly_limit_opt_out),
  noFixedHours: Boolean(row.no_fixed_hours),
  // Contact (CHG-111): E.164 phone and email, or null.
  phone: row.phone ?? null,
  email: row.email ?? null,
  // Hourly pay (CHG-124): numeric arrives as a string from PostgREST.
  hourlyRate: rateFromRow(row.hourly_rate),
  // Set: former staff since then (CHG-110), kept for their past shifts.
  archivedAt: row.archived_at ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/**
 * The team. Former staff (CHG-110) only with `includeFormer: true`, for the
 * screens that name people in past shifts (Analytics, the roster history, the
 * former-staff list); every other reader gets the people who can be scheduled.
 */
async function listWorkers(client: SupabaseClient, ctx: AuthContext, pageInput: unknown, includeFormer: unknown): Promise<Result> {
  const page = readPage(pageInput);
  if (typeof page === 'string') return badRequest(page);
  if (includeFormer !== undefined && typeof includeFormer !== 'boolean') return badRequest('includeFormer must be true or false');
  const query = client.from('workers').select(WORKER_COLUMNS).eq('account_id', ctx.accountId);
  const { data, error } = await (includeFormer ? query : query.is('archived_at', null))
    .order('name', { ascending: true })
    .order('id', { ascending: true })
    .range(...pageRange(page));
  if (error) return dbFailure('list workers', error);
  const { rows, ...meta } = pageOf(data as WorkerRow[] | null, page);
  // Hourly pay is for managers only (CHG-124): a member never receives a coworker's rate.
  const toWorker = ctx.canManage ? rowToWorker : (row: WorkerRow) => ({ ...rowToWorker(row), hourlyRate: null });
  return ok({ ...meta, workers: rows.map(toWorker) });
}

async function upsertWorker(client: SupabaseClient, ctx: AuthContext, worker: unknown, ifUpdatedAt?: unknown): Promise<Result> {
  const checked = validateWorkerInput(worker);
  if (!checked.ok) return badRequest(checked.error);
  if (ifUpdatedAt !== undefined && !isStoredTimestamp(ifUpdatedAt)) return badRequest('ifUpdatedAt must be the updatedAt of the worker as it was read');
  const { id, name, role, skills, birthDate, nightWorker, weeklyLimitOptOut, noFixedHours } = checked.value;

  // Labor attributes and contact: absent fields are left as stored (or the column default on insert).
  const result = await updateOrInsert<WorkerRow>(
    client, 'workers', ctx, id,
    {
      name,
      role,
      skills,
      ...(birthDate !== undefined ? { birth_date: birthDate } : {}),
      ...(nightWorker !== undefined ? { night_worker: nightWorker } : {}),
      ...(weeklyLimitOptOut !== undefined ? { weekly_limit_opt_out: weeklyLimitOptOut } : {}),
      ...(noFixedHours !== undefined ? { no_fixed_hours: noFixedHours } : {}),
      ...contactColumns(checked.value),
      ...payColumns(checked.value),
    },
    WORKER_COLUMNS,
    ifUpdatedAt,
  );
  return 'error' in result ? result.error : ok({ success: true, worker: rowToWorker(result.row) });
}

/** The contact columns a checked worker sets: only the fields it carries (CHG-111). */
const contactColumns = (w: { phone?: string | null; email?: string | null }) => ({
  ...(w.phone !== undefined ? { phone: w.phone } : {}),
  ...(w.email !== undefined ? { email: w.email } : {}),
});

/** The pay column a checked worker sets: only when it carries the rate (CHG-124). */
const payColumns = (w: { hourlyRate?: number | null }) => (w.hourlyRate !== undefined ? { hourly_rate: w.hourlyRate } : {});

/** Rows one import may hold. */
const IMPORT_WORKERS_MAX = 200;

/**
 * Adds several people in one step: every row is checked first, then all are
 * inserted in one database transaction (with the plan's people limit counted
 * in that same transaction), so an import is never half saved. Each row
 * carries its own id; a row whose id is already stored for this account is
 * left as it is, so sending the same import again adds nothing twice.
 */
async function importWorkers(client: SupabaseClient, ctx: AuthContext, workers: unknown): Promise<Result> {
  if (!Array.isArray(workers) || workers.length === 0 || workers.length > IMPORT_WORKERS_MAX) {
    return badRequest(`workers must be a list of 1 to ${IMPORT_WORKERS_MAX} people`);
  }
  const rows: { id: string; name: string; role: string; skills: string[]; phone?: string | null; email?: string | null; hourly_rate?: number | null }[] = [];
  for (let i = 0; i < workers.length; i += 1) {
    const checked = validateWorkerInput(workers[i]);
    if (!checked.ok) return badRequest(`Row ${i + 1}: ${checked.error}`);
    const { id, name, role, skills } = checked.value;
    if (id === undefined || !isUuid(id)) return badRequest(`Row ${i + 1}: id must be a UUID`);
    rows.push({ id, name, role, skills, ...contactColumns(checked.value), ...payColumns(checked.value) });
  }
  if (new Set(rows.map((r) => r.id)).size !== rows.length) return badRequest('Each person needs a different id');

  const ids = rows.map((r) => r.id);
  const { data: storedData, error: readError } = await client
    .from('workers')
    .select(WORKER_COLUMNS)
    .eq('account_id', ctx.accountId)
    .in('id', ids);
  if (readError) return dbFailure('read workers before import', readError);
  const stored = (storedData ?? []) as unknown as WorkerRow[];
  const have = new Set(stored.map((w) => w.id));
  const fresh = rows.filter((r) => !have.has(r.id)).map((r) => ({ ...r, account_id: ctx.accountId }));

  let added: WorkerRow[] = [];
  if (fresh.length) {
    const limited = await insertWithinLimit(client, 'workers', ctx.accountId, fresh);
    const { data, error } = limited ?? (await client.from('workers').insert(fresh).select(WORKER_COLUMNS));
    if (error) return dbFailure('import workers', error);
    added = (data ?? []) as unknown as WorkerRow[];
  }
  const byId = new Map([...stored, ...added].map((w) => [w.id, w]));
  return ok({
    success: true,
    added: added.length,
    workers: ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [rowToWorker(row)] : [];
    }),
  });
}

// ─── Worker availability ──────────────────────────────────────────────────────

const AVAILABILITY_COLUMNS = 'id, account_id, worker_id, day_of_week, from_time, to_time';
type AvailabilityRow = { id: string; account_id: string; worker_id: string; day_of_week: string; from_time: string; to_time: string };

const rowToAvailability = (row: AvailabilityRow) => ({
  id: row.id,
  accountId: row.account_id,
  workerId: row.worker_id,
  dayOfWeek: row.day_of_week,
  fromTime: row.from_time,
  toTime: row.to_time,
});

async function listAvailability(client: SupabaseClient, ctx: AuthContext, pageInput: unknown): Promise<Result> {
  const page = readPage(pageInput);
  if (typeof page === 'string') return badRequest(page);
  const { data, error } = await client
    .from('worker_availability')
    .select(AVAILABILITY_COLUMNS)
    .eq('account_id', ctx.accountId)
    .order('worker_id', { ascending: true })
    .order('id', { ascending: true })
    .range(...pageRange(page));
  if (error) return dbFailure('list worker_availability', error);
  const { rows, ...meta } = pageOf(data as AvailabilityRow[] | null, page);
  return ok({ ...meta, availabilities: rows.map(rowToAvailability) });
}

async function upsertAvailability(client: SupabaseClient, ctx: AuthContext, av: unknown): Promise<Result> {
  const checked = validateAvailabilityInput(av);
  if (!checked.ok) return badRequest(checked.error);
  const { id, workerId, dayOfWeek, fromTime, toTime } = checked.value;

  const owns = await ownsAll(client, 'workers', ctx, [workerId]);
  if (owns !== true) return owns === false ? notFound() : owns;

  const values = { worker_id: workerId, day_of_week: dayOfWeek, from_time: fromTime, to_time: toTime };

  if (id !== undefined) {
    const result = await updateOrInsert<AvailabilityRow>(client, 'worker_availability', ctx, id, values, AVAILABILITY_COLUMNS);
    return 'error' in result ? result.error : ok({ success: true, availability: rowToAvailability(result.row) });
  }

  // No id: one slot per worker/day/start. The worker is the caller's, so a
  // conflicting slot is too.
  const { data, error } = await client
    .from('worker_availability')
    .upsert({ ...values, account_id: ctx.accountId }, { onConflict: 'worker_id,day_of_week,from_time' })
    .select(AVAILABILITY_COLUMNS)
    .single();
  if (error) return dbFailure('upsert worker_availability', error);
  return ok({ success: true, availability: rowToAvailability(data as AvailabilityRow) });
}

/** One slot per weekday at most: the day chips of the availability form (F-5). */
export const AVAILABILITY_BATCH_MAX = 7;

type CheckedSlot = { id: string; workerId: string; dayOfWeek: string; fromTime: string; toTime: string };

/** Every slot valid, with its client id, all for one worker and on different days; else the 400 sentence. */
function readAvailabilitySlots(slots: unknown): CheckedSlot[] | string {
  if (!Array.isArray(slots) || slots.length === 0 || slots.length > AVAILABILITY_BATCH_MAX) {
    return `availability must be a list of 1 to ${AVAILABILITY_BATCH_MAX} slots`;
  }
  const out: CheckedSlot[] = [];
  for (let i = 0; i < slots.length; i += 1) {
    const checked = validateAvailabilityInput(slots[i]);
    if (!checked.ok) return `slot ${i + 1}: ${checked.error}`;
    // A retry after a lost answer must name the same rows, so each slot carries its id.
    if (checked.value.id === undefined) return `slot ${i + 1}: id is required`;
    out.push({ ...checked.value, id: checked.value.id });
  }
  if (new Set(out.map((s) => s.workerId)).size !== 1) return 'all slots must be for one worker';
  if (new Set(out.map((s) => s.dayOfWeek)).size !== out.length) return 'each day may appear once';
  if (new Set(out.map((s) => s.id)).size !== out.length) return 'each slot needs its own id';
  return out;
}

/**
 * Adds one worker's availability for several days in one statement: every day
 * is stored or none (CHG-109, F-5; before, one request per day, and a refused
 * day left the others saved). The batch's ids are read first, so nothing is
 * written unless the whole batch is new (red team: an insert that skipped
 * stored ids could save part of a batch and still answer 409):
 * - no id stored: one plain insert; a race on an id or a slot fails it whole;
 * - every id stored by this account with the same values: a retry after a lost
 *   answer, answered with the stored rows;
 * - anything else (another tenant's id, other values, a mix): 409, nothing written.
 * A slot clash (23505 on worker, day and start) whose requested days are all
 * stored already with the same hours is also a replay: a retry that made new ids.
 */
async function addAvailabilitySlots(client: SupabaseClient, ctx: AuthContext, slots: unknown): Promise<Result> {
  const checked = readAvailabilitySlots(slots);
  if (typeof checked === 'string') return badRequest(checked);
  const owns = await ownsAll(client, 'workers', ctx, [checked[0].workerId]);
  if (owns !== true) return owns === false ? notFound() : owns;

  const rows = checked.map((s) => ({
    id: s.id, account_id: ctx.accountId, worker_id: s.workerId, day_of_week: s.dayOfWeek, from_time: s.fromTime, to_time: s.toTime,
  }));
  // Only this account's rows: an id another tenant stored is not looked at (no existence
  // signal); the plain insert below then fails on the primary key, whole (CHG-110).
  const known = await client
    .from('worker_availability')
    .select(AVAILABILITY_COLUMNS)
    .eq('account_id', ctx.accountId)
    .in('id', rows.map((r) => r.id));
  if (known.error) return dbFailure('read worker_availability', known.error);
  const stored = (known.data ?? []) as AvailabilityRow[];
  if (stored.length > 0) {
    const replay = stored.length === rows.length && rows.every((r) => stored.some((s) => s.id === r.id && sameSlot(s, r, ctx.accountId)));
    return replay ? ok({ success: true, availability: stored.map(rowToAvailability) }) : fail(409, 'Conflicting record');
  }
  const { data, error } = await client.from('worker_availability').insert(rows).select(AVAILABILITY_COLUMNS);
  if (!error) return ok({ success: true, availability: ((data ?? []) as AvailabilityRow[]).map(rowToAvailability) });
  if (error.code !== '23505') return dbFailure('add worker_availability', error);
  serverLog('error', 'db.failure', { context: 'add worker_availability', code: error.code, detail: error.message ?? null });
  return availabilityClash(client, ctx, rows);
}

type SlotValues = { account_id: string; worker_id: string; day_of_week: string; from_time: string; to_time: string };

/** Same account, worker, day and hours (times compared as HH:MM, the column may say 09:00:00). */
const sameSlot = (s: AvailabilityRow | SlotValues, r: SlotValues, accountId: string) =>
  s.account_id === accountId &&
  s.worker_id === r.worker_id &&
  s.day_of_week === r.day_of_week &&
  String(s.from_time).slice(0, 5) === r.from_time.slice(0, 5) &&
  String(s.to_time).slice(0, 5) === r.to_time.slice(0, 5);

/** After a slot clash: a replay when every requested day is stored with these hours, else the 409 that names the clash. */
async function availabilityClash(client: SupabaseClient, ctx: AuthContext, rows: SlotValues[]): Promise<Result> {
  const { data, error } = await client
    .from('worker_availability')
    .select(AVAILABILITY_COLUMNS)
    .eq('account_id', ctx.accountId)
    .eq('worker_id', rows[0].worker_id);
  if (error) return dbFailure('read worker_availability', error);
  const stored = (data ?? []) as AvailabilityRow[];
  const matches = rows.map((r) => stored.find((s) => sameSlot(s, r, ctx.accountId)));
  if (matches.every((m) => m !== undefined)) {
    return ok({ success: true, availability: (matches as AvailabilityRow[]).map(rowToAvailability) });
  }
  return failCoded(409, 'AVAILABILITY_SAME_START');
}

// ─── Days off ─────────────────────────────────────────────────────────────────

const TIME_OFF_COLUMNS = 'id, account_id, worker_id, date, reason, created_at';
const TIME_OFF_MAX_REASON = 200;
type TimeOffRow = { id: string; account_id: string; worker_id: string; date: string; reason: string; created_at?: string };

const rowToTimeOff = (row: TimeOffRow) => ({
  id: row.id, accountId: row.account_id, workerId: row.worker_id, date: row.date, reason: row.reason, createdAt: row.created_at,
});

/**
 * Days off of the tenant's workers, oldest date first; `date` narrows to one day (auto-assign).
 * The reason (a time-off request's reason is copied there on approval) is a manager's to read:
 * a member gets the dates with an empty reason (CHG-111 red-team fix).
 */
async function listTimeOff(client: SupabaseClient, ctx: AuthContext, payload: unknown): Promise<Result> {
  const p = isRecord(payload) ? payload : {};
  const page = readPage(p.page);
  if (typeof page === 'string') return badRequest(page);
  if (p.date !== undefined && !isISODate(p.date)) return badRequest('date must be a real YYYY-MM-DD date');
  let query = client.from('worker_time_off').select(TIME_OFF_COLUMNS).eq('account_id', ctx.accountId);
  if (isISODate(p.date)) query = query.eq('date', p.date);
  const { data, error } = await query
    .order('date', { ascending: true })
    .order('id', { ascending: true })
    .range(...pageRange(page));
  if (error) return dbFailure('list worker_time_off', error);
  const { rows, ...meta } = pageOf(data as TimeOffRow[] | null, page);
  const visible = ctx.canManage ? rows : rows.map((row) => ({ ...row, reason: '' }));
  return ok({ ...meta, timeOff: visible.map(rowToTimeOff) });
}

type TimeOffValues = { id?: string; worker_id: string; date: string; reason: string };

/** One day off as the client sends it, or the 400 sentence. `id` is the client's id for a new row. */
function readTimeOff(input: unknown, requireId: boolean): TimeOffValues | string {
  if (!isRecord(input)) return 'timeOff is required';
  const { id, workerId, date, reason } = input;
  if (id !== undefined && !isUuid(id)) return 'id must be a UUID';
  if (requireId && id === undefined) return 'id is required';
  if (!isUuid(workerId)) return 'workerId must be a UUID';
  if (!isISODate(date)) return 'date must be a real YYYY-MM-DD date';
  if (reason !== undefined && typeof reason !== 'string') return 'reason must be text';
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (text.length > TIME_OFF_MAX_REASON) return `reason must be ${TIME_OFF_MAX_REASON} characters or fewer`;
  return { ...(id !== undefined ? { id } : {}), worker_id: workerId, date, reason: text };
}

/**
 * Saves days off in one statement (upsert_time_off, 20261130000116), all or none.
 * One day off per worker and date: saving the same day again replaces its reason
 * and keeps the stored id, so a retry after a lost answer (same id, or a new id
 * for the same worker and date) is the same row. An id stored for another worker,
 * date or account fails the statement on the primary key: 409, nothing saved.
 */
async function saveTimeOff(client: SupabaseClient, ctx: AuthContext, rows: TimeOffValues[]): Promise<{ rows: TimeOffRow[] } | { error: Result }> {
  const owns = await ownsAll(client, 'workers', ctx, rows.map((r) => r.worker_id));
  if (owns !== true) return { error: owns === false ? notFound() : owns };
  const { data, error } = await client.rpc('upsert_time_off', { p_account_id: ctx.accountId, p_rows: rows });
  if (error) return { error: dbFailure('upsert worker_time_off', error) };
  return { rows: (data ?? []) as TimeOffRow[] };
}

/** One day off; `id` (optional) is the client's id for a new row. */
async function upsertTimeOff(client: SupabaseClient, ctx: AuthContext, input: unknown): Promise<Result> {
  const row = readTimeOff(input, false);
  if (typeof row === 'string') return badRequest(row);
  const saved = await saveTimeOff(client, ctx, [row]);
  if ('error' in saved) return saved.error;
  return saved.rows[0] ? ok({ success: true, timeOff: rowToTimeOff(saved.rows[0]) }) : fail(500, 'Database request failed');
}

/** Days off per request when several are saved at once (the device's old days off, uploaded once). */
export const TIME_OFF_BATCH_MAX = 1000;

/** Several days off in one request: all of them or none. Each carries its client id. */
async function importTimeOff(client: SupabaseClient, ctx: AuthContext, list: unknown): Promise<Result> {
  if (!Array.isArray(list) || list.length === 0 || list.length > TIME_OFF_BATCH_MAX) {
    return badRequest(`timeOff must be a list of 1 to ${TIME_OFF_BATCH_MAX} days off`);
  }
  const rows: TimeOffValues[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const row = readTimeOff(list[i], true);
    if (typeof row === 'string') return badRequest(`Day off ${i + 1}: ${row}`);
    rows.push(row);
  }
  if (new Set(rows.map((r) => r.id)).size !== rows.length) return badRequest('Each day off needs a different id');
  if (new Set(rows.map((r) => `${r.worker_id}|${r.date}`)).size !== rows.length) return badRequest('Each person and date may appear once');
  const saved = await saveTimeOff(client, ctx, rows);
  if ('error' in saved) return saved.error;
  return ok({ success: true, timeOff: saved.rows.map(rowToTimeOff) });
}

// ─── Shift templates ──────────────────────────────────────────────────────────

const TEMPLATE_COLUMNS = 'id, account_id, name, role, start_time, end_time, coverage, break_minutes, break_start, break_paid, created_at, updated_at';
type TemplateRow = {
  id: string; account_id: string; name: string; role: string; start_time: string; end_time: string; coverage: number;
  break_minutes?: number | null; break_start?: string | null; break_paid?: boolean | null;
  created_at?: string; updated_at?: string;
};

/** The break columns to write (CHG-128): none when the request sent no break, so an edit keeps the stored one. */
const breakColumns = (b: ShiftTemplateInput['break']): Record<string, unknown> =>
  b === undefined ? {} : { break_minutes: b?.minutes ?? 0, break_start: b?.start ?? null, break_paid: b?.paid ?? false };

const rowToTemplate = (row: TemplateRow) => ({
  id: row.id,
  accountId: row.account_id,
  name: row.name,
  role: row.role,
  startTime: row.start_time,
  endTime: row.end_time,
  coverage: row.coverage,
  breakMinutes: row.break_minutes ?? 0,
  breakStart: row.break_start ?? null,
  breakPaid: row.break_paid === true,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

async function listTemplates(client: SupabaseClient, ctx: AuthContext, pageInput: unknown): Promise<Result> {
  const page = readPage(pageInput);
  if (typeof page === 'string') return badRequest(page);
  const { data, error } = await client
    .from('shift_templates')
    .select(TEMPLATE_COLUMNS)
    .eq('account_id', ctx.accountId)
    .order('name', { ascending: true })
    .order('id', { ascending: true })
    .range(...pageRange(page));
  if (error) return dbFailure('list shift_templates', error);
  const { rows, ...meta } = pageOf(data as TemplateRow[] | null, page);
  return ok({ ...meta, templates: rows.map(rowToTemplate) });
}

async function upsertTemplate(client: SupabaseClient, ctx: AuthContext, tmpl: unknown, ifUpdatedAt?: unknown): Promise<Result> {
  const checked = validateShiftTemplateInput(tmpl);
  if (!checked.ok) return badRequest(checked.error);
  if (ifUpdatedAt !== undefined && !isStoredTimestamp(ifUpdatedAt)) return badRequest('ifUpdatedAt must be the updatedAt of the template as it was read');
  const { id, name, role, startTime, endTime, coverage } = checked.value;
  const result = await updateOrInsert<TemplateRow>(
    client, 'shift_templates', ctx, id,
    { name, role, start_time: startTime, end_time: endTime, coverage, ...breakColumns(checked.value.break) },
    TEMPLATE_COLUMNS,
    ifUpdatedAt,
  );
  return 'error' in result ? result.error : ok({ success: true, template: rowToTemplate(result.row) });
}

/** Templates per request when several are added at once (a playbook). */
export const TEMPLATE_BATCH_MAX = 50;

type TemplateOutcome = { id: string; outcome: 'added' | 'already_saved' | 'duplicate'; template: TemplateRow };

/**
 * Adds several templates (a playbook) in one transaction, all or none
 * (add_shift_templates, 20261130000116). Each carries its client id, kept until
 * the save succeeds, so a retry after a lost answer is the same rows
 * ("already_saved"). A template equal to one the account already has (same
 * name ignoring case, role and hours) is skipped ("duplicate") and the stored one
 * is answered: the server judges duplicates behind a per-account lock, so a
 * double tap cannot save the set twice. An id stored by another account fails
 * the whole batch (409).
 */
async function addShiftTemplates(client: SupabaseClient, ctx: AuthContext, list: unknown): Promise<Result> {
  if (!Array.isArray(list) || list.length === 0 || list.length > TEMPLATE_BATCH_MAX) {
    return badRequest(`templates must be a list of 1 to ${TEMPLATE_BATCH_MAX} templates`);
  }
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const checked = validateShiftTemplateInput(list[i]);
    if (!checked.ok) return badRequest(`Template ${i + 1}: ${checked.error}`);
    const { id, name, role, startTime, endTime, coverage } = checked.value;
    if (id === undefined) return badRequest(`Template ${i + 1}: id is required`);
    rows.push({ id, name, role, start_time: startTime, end_time: endTime, coverage, ...breakColumns(checked.value.break ?? null) });
  }
  if (new Set(rows.map((r) => r.id)).size !== rows.length) return badRequest('Each template needs a different id');
  const sameTemplate = (r: Record<string, unknown>) => `${String(r.name).toLowerCase()}|${String(r.role)}|${String(r.start_time)}|${String(r.end_time)}`;
  if (new Set(rows.map(sameTemplate)).size !== rows.length) return badRequest('Each template may appear once');

  const { data, error } = await client.rpc('add_shift_templates', { p_account_id: ctx.accountId, p_rows: rows });
  if (error) return dbFailure('add shift_templates', error);
  const outcomes = (data ?? []) as TemplateOutcome[];
  return ok({
    success: true,
    results: outcomes.map((o) => ({ id: o.id, outcome: o.outcome, template: rowToTemplate(o.template) })),
  });
}

// ─── Roster ───────────────────────────────────────────────────────────────────

const ROSTER_COLUMNS = 'id, account_id, date, worker_id, template_id, location, status, notified, published_at, created_at, updated_at';
type RosterRow = {
  id: string; account_id: string; date: string; worker_id: string; template_id: string;
  location: string | null; status: string; notified: boolean; published_at?: string | null; created_at?: string; updated_at?: string;
};

const rowToRosterShift = (row: RosterRow) => ({
  id: row.id,
  accountId: row.account_id,
  date: row.date,
  workerId: row.worker_id,
  templateId: row.template_id,
  location: row.location ?? '',
  status: row.status as 'Draft' | 'Published',
  notified: row.notified,
  // Set by the database when the status becomes Published (CHG-106).
  publishedAt: row.published_at ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

async function listRoster(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> {
  if (p.fromDate !== undefined && !isISODate(p.fromDate)) return badRequest('fromDate must be YYYY-MM-DD');
  if (p.toDate !== undefined && !isISODate(p.toDate)) return badRequest('toDate must be YYYY-MM-DD');
  const page = readPage(p.page);
  if (typeof page === 'string') return badRequest(page);
  let query = client
    .from('roster')
    .select(ROSTER_COLUMNS)
    .eq('account_id', ctx.accountId);
  if (typeof p.fromDate === 'string') query = query.gte('date', p.fromDate);
  if (typeof p.toDate === 'string') query = query.lte('date', p.toDate);
  const { data, error } = await query
    .order('date', { ascending: true })
    .order('id', { ascending: true })
    .range(...pageRange(page));
  if (error) return dbFailure('list roster', error);
  const { rows, ...meta } = pageOf(data as RosterRow[] | null, page);
  return ok({ ...meta, shifts: rows.map(rowToRosterShift) });
}

/**
 * `notified` is never taken from the client (CHG-091, QA G4); only
 * markShiftNotified sets it. A new shift is stored un-notified. An update
 * keeps the stored value, and clears it when the date, worker, template or
 * status changes: that assignment has not been sent (a status change clears
 * it in updateShiftStatus too). The update matches the values it was decided
 * on, so a change made in between gives 409 instead of keeping a stale flag.
 */
/** Shown when a roster shift names a location that is not one of the account's. */
export const UNKNOWN_LOCATION = codedError('UNKNOWN_LOCATION').error;

/**
 * A roster shift's location is '' or the id of one of the account's locations
 * (CHG-109 red team: the per-location plan lock and the labor rules read it, and
 * a made-up value passed both). An edit may keep the value its stored row
 * already has, so rows saved before this check (the tour's sample text) stay editable.
 */
async function rosterLocationsRefusal(client: SupabaseClient, ctx: AuthContext, locations: string[], stored?: string | null): Promise<Result | null> {
  const named = Array.from(new Set(locations.filter((l) => l !== '' && l !== (stored ?? ''))));
  if (named.length === 0) return null;
  const owns = named.every(isUuid) ? await ownsAll(client, 'locations', ctx, named) : false;
  if (owns === true) return null;
  return owns === false ? failCoded(400, 'UNKNOWN_LOCATION') : owns;
}

async function upsertRosterShift(client: SupabaseClient, ctx: AuthContext, shift: unknown): Promise<Result> {
  const checked = validateRosterShiftInput(shift);
  if (!checked.ok) return badRequest(checked.error);
  const { id, date, workerId, templateId, location, status } = checked.value;

  const [ownsWorker, ownsTemplate] = await Promise.all([
    ownsAll(client, 'workers', ctx, [workerId]),
    ownsAll(client, 'shift_templates', ctx, [templateId]),
  ]);
  if (ownsWorker !== true) return ownsWorker === false ? notFound() : ownsWorker;
  if (ownsTemplate !== true) return ownsTemplate === false ? notFound() : ownsTemplate;

  const values = { date, worker_id: workerId, template_id: templateId, location, status };
  if (id !== undefined) {
    const existing = await ownRosterRow(client, ctx, id);
    if (isResult(existing)) return existing;
    if (existing) return updateRosterRow(client, ctx, id, existing, values);
  }
  const unknown = await rosterLocationsRefusal(client, ctx, [location]);
  if (unknown) return unknown;

  // New shift (or a client id with no row of this tenant): never notified.
  // A primary-key clash with another tenant's row fails (409) instead of overwriting it.
  const result = await updateOrInsert<RosterRow>(client, 'roster', ctx, undefined, { ...values, notified: false, ...(id !== undefined ? { id } : {}) }, ROSTER_COLUMNS);
  return 'error' in result ? result.error : ok({ success: true, shift: rowToRosterShift(result.row) });
}

type RosterValues = { date: string; worker_id: string; template_id: string; location: string; status: string };

/** An edit of a stored shift: saved only while the row is still the one read; a move clears `notified`. */
async function updateRosterRow(client: SupabaseClient, ctx: AuthContext, id: string, existing: RosterRow, values: RosterValues): Promise<Result> {
  const unknown = await rosterLocationsRefusal(client, ctx, [values.location], existing.location);
  if (unknown) return unknown;
  const reassigned =
    existing.date !== values.date || existing.worker_id !== values.worker_id || existing.template_id !== values.template_id || existing.status !== values.status;
  const { data, error } = await client
    .from('roster')
    .update(reassigned ? { ...values, notified: false } : values)
    .eq('id', id)
    .eq('account_id', ctx.accountId)
    .eq('date', existing.date)
    .eq('worker_id', existing.worker_id)
    .eq('template_id', existing.template_id)
    .eq('status', existing.status)
    .select(ROSTER_COLUMNS)
    .maybeSingle();
  if (error) return dbFailure('update roster', error);
  if (!data) return failCoded(409, 'SHIFT_CHANGED');
  return ok({ success: true, shift: rowToRosterShift(data as RosterRow) });
}

type RosterWrite = { data: unknown; error: { code?: string; message?: string } | { refusal: Result } | null };

/**
 * Counts one auto-schedule run against the plan and saves its shifts in one
 * database transaction (apply_auto_assign, migration 20261118000105): a run the
 * roster refuses is not counted, and a run over the month's limit saves nothing.
 */
async function applyAutoAssignRun(client: SupabaseClient, ctx: AuthContext, rows: Record<string, unknown>[]): Promise<RosterWrite> {
  const resolved = await resolvePlan(client, ctx.accountId);
  if (!resolved.ok) return { data: null, error: { refusal: dbFailure('resolve plan', resolved.error) } };
  const limit = resolved.plan.limits.maxAutoSchedulesPerMonth;
  const outsideWeek = limit === null ? null : autoScheduleWeekRefusal(rows);
  if (outsideWeek) return { data: null, error: { refusal: outsideWeek } };
  const { data, error } = await client.rpc('apply_auto_assign', {
    p_user_id: ctx.userId,
    p_account_id: ctx.accountId,
    p_limit: limit,
    p_rows: rows.map(({ id, date, worker_id, template_id, location, status }) => ({ id, date, worker_id, template_id, location, status })),
  });
  const usedUp: RosterWrite = {
    data: null,
    error: {
      refusal: autoFillUsed(TIER_META[resolved.plan.plan].label, limit),
    },
  };
  if (error?.code === 'PGRST202' || error?.code === '42883') return countThenInsert(client, ctx, rows, limit, usedUp);
  if (error) return { data: null, error };
  // `replayed`: every shift of this run is already on the roster (a retry after a lost answer,
  // CHG-109). The run was counted when it was saved; the stored rows are the answer.
  const answer = data as { rows?: unknown[]; limited?: boolean; replayed?: boolean } | null;
  if (answer?.limited) return usedUp;
  return { data: answer?.rows ?? [], error: null };
}

/** apply_auto_assign is not there yet (migration pending): count, then save, as before it existed. */
async function countThenInsert(
  client: SupabaseClient,
  ctx: AuthContext,
  rows: Record<string, unknown>[],
  limit: number | null,
  usedUp: RosterWrite,
): Promise<RosterWrite> {
  serverLog('error', 'config.migration_missing', { detail: 'apply_auto_assign is missing; apply migration 20261118000105. Counting and saving in two steps.' });
  const counted = await client.rpc('consume_auto_assign', { p_user_id: ctx.userId, p_account_id: ctx.accountId, p_limit: limit });
  if (counted.error) return { data: null, error: counted.error };
  if (Number(counted.data ?? 0) < 0) return usedUp;
  return client.from('roster').insert(rows).select(ROSTER_COLUMNS);
}

/** The plan's auto-filled weeks of this month are used up (402); one counted run buys one week. */
const autoFillUsed = (plan: string, limit: number | null): Result =>
  limit === 1 ? failCoded(402, 'AUTO_FILL_USED_ONE', { plan }) : failCoded(402, 'AUTO_FILL_USED', { plan, n: String(limit) });

/**
 * On a plan with a monthly limit one counted run fills one week (Monday to Sunday, CHG-108):
 * a batch that spans two weeks is refused, so one run cannot fill the month.
 */
export function autoScheduleWeekRefusal(rows: readonly Record<string, unknown>[]): Result | null {
  return inOneIsoWeek(rows.map((r) => String(r.date))) ? null : failCoded(400, 'AUTO_FILL_ONE_WEEK');
}

/** True when the account's plan limits auto-schedules a month (Gratis); a Result when the plan cannot be read. */
async function planLimitsAutoSchedules(client: SupabaseClient, ctx: AuthContext): Promise<boolean | Result> {
  const resolved = await resolvePlan(client, ctx.accountId);
  if (!resolved.ok) return dbFailure('resolve plan', resolved.error);
  return resolved.plan.limits.maxAutoSchedulesPerMonth !== null;
}

/** Shifts one request may add. */
const ADD_ROSTER_SHIFTS_MAX = 1000;

/**
 * Adds several new shifts in one step (applying an auto-assign result): every
 * row is checked first, then all are inserted by one statement, so a schedule
 * is never half applied. Each row carries its own id. A shift that is already
 * on the roster (same id, or same date, worker and template) refuses the whole
 * request with 409 and nothing is added.
 */
/** Sentences for the batch insert's database refusals; nothing was saved in any of them. */
const ADD_ROSTER_SHIFTS_CONFLICTS: Record<string, (message?: string) => Result> = {
  '23505': () => failCoded(409, 'BATCH_SHIFT_DUPLICATE'),
  // Only our own trigger's sentence is passed on (it names the clash); any other 23P01 text names schema objects.
  '23P01': (message) => {
    const clash = SHIFT_CLASH.exec(message ?? '');
    if (clash) return failCoded(409, 'BATCH_SHIFT_OVERLAP', { date: clash[1], start: clash[2], end: clash[3] });
    if (message?.startsWith('This person already has a shift')) return fail(409, `${message}. Nothing was added. Reload and run auto-assign again`);
    return failCoded(409, 'BATCH_SHIFT_OVERLAP_ANY');
  },
  '23503': () => failCoded(409, 'BATCH_REFERENCE_DELETED'),
};

export function addRosterShiftsFailure(error: { code?: string; message?: string }): Result {
  const conflict = error.code ? ADD_ROSTER_SHIFTS_CONFLICTS[error.code] : undefined;
  if (!conflict) return dbFailure('add roster shifts', error);
  serverLog('error', 'db.failure', { context: 'add roster shifts', code: error.code, detail: error.message ?? null });
  return conflict(error.message);
}

async function addRosterShifts(client: SupabaseClient, ctx: AuthContext, shifts: unknown, countAutoAssign?: unknown): Promise<Result> {
  if (!Array.isArray(shifts) || shifts.length === 0 || shifts.length > ADD_ROSTER_SHIFTS_MAX) {
    return badRequest(`shifts must be a list of 1 to ${ADD_ROSTER_SHIFTS_MAX} shifts`);
  }
  const rows: Record<string, unknown>[] = [];
  const workerIds: string[] = [];
  const templateIds: string[] = [];
  for (let i = 0; i < shifts.length; i += 1) {
    const checked = validateRosterShiftInput(shifts[i]);
    if (!checked.ok) return badRequest(`Shift ${i + 1}: ${checked.error}`);
    const { id, date, workerId, templateId, location, status } = checked.value;
    if (id === undefined || !isUuid(id)) return badRequest(`Shift ${i + 1}: id must be a UUID`);
    rows.push({ id, account_id: ctx.accountId, date, worker_id: workerId, template_id: templateId, location, status, notified: false });
    workerIds.push(workerId);
    templateIds.push(templateId);
  }
  if (new Set(rows.map((r) => r.id)).size !== rows.length) return badRequest('Each shift needs a different id');

  const [ownsWorkers, ownsTemplates] = await Promise.all([
    ownsAll(client, 'workers', ctx, workerIds),
    ownsAll(client, 'shift_templates', ctx, templateIds),
  ]);
  if (ownsWorkers !== true) return ownsWorkers === false ? notFound() : ownsWorkers;
  if (ownsTemplates !== true) return ownsTemplates === false ? notFound() : ownsTemplates;
  const unknown = await rosterLocationsRefusal(client, ctx, rows.map((r) => String(r.location ?? '')));
  if (unknown) return unknown;

  return saveRosterBatch(client, ctx, rows, countAutoAssign);
}

/**
 * Inserts checked roster rows in one statement. A batch is how an auto-schedule is applied (the
 * solver runs in the browser). On a plan with a monthly auto-schedule limit every batch is counted,
 * whatever the client says, so leaving out `countAutoAssign` does not skip the count (CHG-104).
 * Single shifts (upsertRosterShift) are manual.
 */
async function saveRosterBatch(client: SupabaseClient, ctx: AuthContext, rows: Record<string, unknown>[], countAutoAssign: unknown): Promise<Result> {
  const count = countAutoAssign === true || (await planLimitsAutoSchedules(client, ctx));
  if (typeof count === 'object') return count;
  const { data, error } = count ? await applyAutoAssignRun(client, ctx, rows) : await client.from('roster').insert(rows).select(ROSTER_COLUMNS);
  if (error) return 'refusal' in error ? error.refusal : addRosterShiftsFailure(error);
  return ok({ success: true, shifts: ((data ?? []) as unknown as RosterRow[]).map(rowToRosterShift) });
}

/** The caller's roster row, null when it has none with this id. */
async function ownRosterRow(client: SupabaseClient, ctx: AuthContext, id: string): Promise<RosterRow | null | Result> {
  const { data, error } = await client
    .from('roster')
    .select(ROSTER_COLUMNS)
    .eq('id', id)
    .eq('account_id', ctx.accountId)
    .maybeSingle();
  if (error) return dbFailure('select roster', error);
  return (data as RosterRow | null) ?? null;
}

const isResult = (v: unknown): v is Result => isRecord(v) && typeof v.status === 'number' && 'body' in v;

/**
 * Changing the status clears `notified`: a shift published again must be
 * sent again (the client shows the same). Setting the status a shift already
 * has changes nothing, so a retry does not clear a sent notification.
 * Returns the stored shift.
 */
async function updateShiftStatus(client: SupabaseClient, ctx: AuthContext, id: unknown, status: unknown): Promise<Result> {
  if (!isUuid(id)) return badRequest('id must be a UUID');
  if (!isShiftStatus(status)) return badRequest('status must be Draft or Published');
  const { data, error } = await client
    .from('roster')
    .update({ status, notified: false })
    .eq('id', id)
    .eq('account_id', ctx.accountId)
    .neq('status', status)
    .select(ROSTER_COLUMNS)
    .maybeSingle();
  if (error) return dbFailure('update roster status', error);
  if (data) return ok({ success: true, shift: rowToRosterShift(data as RosterRow) });
  const existing = await ownRosterRow(client, ctx, id);
  if (isResult(existing)) return existing;
  return existing ? ok({ success: true, shift: rowToRosterShift(existing) }) : notFound();
}

/** Shifts one setShiftsStatus request may change (a month of a large team; matches set_roster_status). */
export const SET_SHIFTS_STATUS_MAX = 1000;

/**
 * Publishes or unpublishes a list of the caller's shifts in one database
 * transaction (set_roster_status, migration 20261130000114): all or none. An id
 * that is not one of the account's shifts (another tenant's, or removed
 * meanwhile) refuses the whole request with 404 and nothing changes. Shifts that
 * already have the status are left as they are; the others get it with "told"
 * cleared, as updateShiftStatus does. Returns every listed shift as stored.
 */
async function setShiftsStatus(client: SupabaseClient, ctx: AuthContext, ids: unknown, status: unknown): Promise<Result> {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > SET_SHIFTS_STATUS_MAX) {
    return badRequest(`ids must be a list of 1 to ${SET_SHIFTS_STATUS_MAX} shift ids`);
  }
  if (!ids.every(isUuid)) return badRequest('Every id must be a UUID');
  if (new Set(ids).size !== ids.length) return badRequest('Each shift may be listed once');
  if (!isShiftStatus(status)) return badRequest('status must be Draft or Published');
  const { data, error } = await client.rpc('set_roster_status', { p_account_id: ctx.accountId, p_ids: ids, p_status: status });
  if (error?.code === 'P0002') return failCoded(404, 'SHIFTS_GONE');
  if (error?.code === 'PGRST202' || error?.code === '42883') {
    serverLog('error', 'config.migration_missing', { detail: 'set_roster_status is missing; apply migration 20261130000114.' });
    return fail(503, 'Publishing a whole week is not available yet. Publish the shifts one at a time');
  }
  if (error) return dbFailure('set roster status', error);
  return ok({ success: true, shifts: ((data ?? []) as RosterRow[]).map(rowToRosterShift) });
}

/** Only a published shift can be marked notified: 409 for a draft, 404 for another tenant's id. */
async function markShiftNotified(client: SupabaseClient, ctx: AuthContext, id: unknown): Promise<Result> {
  if (!isUuid(id)) return badRequest('id must be a UUID');
  const { data, error } = await client
    .from('roster')
    .update({ notified: true })
    .eq('id', id)
    .eq('account_id', ctx.accountId)
    .eq('status', 'Published')
    .select(ROSTER_COLUMNS)
    .maybeSingle();
  if (error) return dbFailure('update roster notified', error);
  if (data) return ok({ success: true, shift: rowToRosterShift(data as RosterRow) });
  const existing = await ownRosterRow(client, ctx, id);
  if (isResult(existing)) return existing;
  return existing ? failCoded(409, 'NOTIFY_UNPUBLISHED') : notFound();
}

// ─── Shift messages ───────────────────────────────────────────────────────────
// Notes and every other message to staff live in message_outbox (CHG-111):
// server/messaging/outboxActions.ts.

// ─── Business locations ───────────────────────────────────────────────────────
// Labor law follows the work location, so the jurisdiction lives here. The
// jurisdiction code must be the one the confirmed place resolves to
// (utils/locationValidation.ts), and the server records who confirmed it.

const LOCATION_COLUMNS =
  'id, account_id, name, country_code, region_code, city_code, jurisdiction_code, time_zone, industry, ' +
  'employer_headcount, locations_count, detected_hint, overrides, confirmed_by, confirmed_at, created_at, updated_at';
type LocationRow = {
  id: string; account_id: string; name: string; country_code: string; region_code: string | null; city_code: string | null;
  jurisdiction_code: string; time_zone: string; industry: BusinessLocation['industry']; employer_headcount: number | null;
  locations_count: number | null; detected_hint: BusinessLocation['detectedHint']; overrides: BusinessLocation['overrides'] | null;
  confirmed_by: string; confirmed_at: string; created_at?: string; updated_at?: string;
};

const rowToLocation = (row: LocationRow): BusinessLocation => ({
  id: row.id,
  name: row.name,
  countryCode: row.country_code,
  regionCode: row.region_code,
  cityCode: row.city_code,
  jurisdictionCode: row.jurisdiction_code,
  timeZone: row.time_zone,
  industry: row.industry,
  employerHeadcount: row.employer_headcount,
  locationsCount: row.locations_count,
  detectedHint: row.detected_hint,
  overrides: row.overrides ?? [],
  confirmedBy: row.confirmed_by,
  confirmedAt: row.confirmed_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

async function listLocations(client: SupabaseClient, ctx: AuthContext): Promise<Result> {
  const { data, error } = await client
    .from('locations')
    .select(LOCATION_COLUMNS)
    .eq('account_id', ctx.accountId)
    .order('created_at', { ascending: true })
    .limit(500);
  if (error) return dbFailure('list locations', error);
  return ok({ locations: (data as unknown as LocationRow[]).map(rowToLocation) });
}

/** A timestamp exactly as the database printed it (compared as text by PostgREST, never re-formatted here). */
const isStoredTimestamp = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 40 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(v);

async function upsertLocation(client: SupabaseClient, ctx: AuthContext, location: unknown, ifUpdatedAt?: unknown): Promise<Result> {
  const checked = validateLocationInput(location);
  if (!checked.ok) return badRequest(checked.message);
  if (ifUpdatedAt !== undefined && !isStoredTimestamp(ifUpdatedAt)) return badRequest('ifUpdatedAt must be the updatedAt of the location as it was read');
  const { id, ...values } = checked.value;
  if (values.overrides === undefined && id !== undefined && isUuid(id)) {
    // An update that keeps the stored overrides may change the jurisdiction:
    // they must still be stricter than the new place's rules (CHG-089).
    const { data, error } = await client
      .from('locations')
      .select('jurisdiction_code, overrides')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();
    if (error) return dbFailure('read location overrides', error);
    const stored = data as { jurisdiction_code: string; overrides: unknown } | null;
    if (stored && stored.jurisdiction_code !== values.jurisdiction_code && Array.isArray(stored.overrides) && stored.overrides.length) {
      const recheck = validateOverrides(stored.overrides, resolvePack(values.jurisdiction_code), todayKey(values.time_zone));
      if (!recheck.ok) {
        return badRequest(`The saved overrides do not fit the new jurisdiction: ${recheck.message} Send overrides with this change.`);
      }
    }
  }
  const result = await updateOrInsert<LocationRow>(
    client, 'locations', ctx, id,
    { ...values, confirmed_by: ctx.userId, confirmed_at: new Date().toISOString() },
    LOCATION_COLUMNS,
    id !== undefined ? (ifUpdatedAt as string | undefined) : undefined,
  );
  return 'error' in result ? result.error : ok({ success: true, location: rowToLocation(result.row) });
}

/**
 * Deletes through public.delete_location so the history trigger records who
 * deleted it (the service-role connection cannot see the Clerk user).
 */
async function deleteLocation(client: SupabaseClient, ctx: AuthContext, id: unknown): Promise<Result> {
  if (!isUuid(id)) return badRequest('id must be a UUID');
  const { data, error } = await client.rpc('delete_location', {
    p_account_id: ctx.accountId,
    p_location_id: id,
    p_actor: ctx.userId,
  });
  if (error) return dbFailure('delete locations', error);
  return data === true ? ok({ success: true }) : notFound();
}

// Change history, written only by the locations trigger
// (20261021000089_location_history.sql). Read-only here.
const LOCATION_HISTORY_COLUMNS =
  'id, location_id, location_name, action, changed_by, changed_at, old_jurisdiction_code, new_jurisdiction_code, ' +
  'old_time_zone, new_time_zone, old_industry, new_industry, old_employer_headcount, new_employer_headcount, old_overrides, new_overrides';
const LOCATION_HISTORY_DEFAULT_LIMIT = 50;
const LOCATION_HISTORY_MAX_LIMIT = 200;
type LocationHistoryRow = {
  id: number; location_id: string; location_name: string; action: LocationHistoryEntry['action']; changed_by: string | null;
  changed_at: string; old_jurisdiction_code: string | null; new_jurisdiction_code: string | null; old_time_zone: string | null;
  new_time_zone: string | null; old_industry: string | null; new_industry: string | null; old_employer_headcount: number | null;
  new_employer_headcount: number | null; old_overrides: unknown[] | null; new_overrides: unknown[] | null;
};

const rowToHistoryEntry = (row: LocationHistoryRow): LocationHistoryEntry => {
  const side = (which: 'old' | 'new'): LocationHistoryValues | null => {
    if ((which === 'old' && row.action === 'insert') || (which === 'new' && row.action === 'delete')) return null;
    return {
      jurisdictionCode: row[`${which}_jurisdiction_code`],
      timeZone: row[`${which}_time_zone`],
      industry: row[`${which}_industry`],
      employerHeadcount: row[`${which}_employer_headcount`],
      overrides: row[`${which}_overrides`],
    };
  };
  return {
    id: row.id,
    locationId: row.location_id,
    locationName: row.location_name,
    action: row.action,
    changedBy: row.changed_by,
    changedAt: row.changed_at,
    old: side('old'),
    new: side('new'),
  };
};

async function listLocationHistory(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> {
  if (p.locationId !== undefined && !isUuid(p.locationId)) return badRequest('locationId must be a UUID');
  if (p.limit !== undefined && (!Number.isInteger(p.limit) || (p.limit as number) < 1 || (p.limit as number) > LOCATION_HISTORY_MAX_LIMIT)) {
    return badRequest(`limit must be a whole number from 1 to ${LOCATION_HISTORY_MAX_LIMIT}`);
  }
  let query = client
    .from('location_history')
    .select(LOCATION_HISTORY_COLUMNS)
    .eq('account_id', ctx.accountId);
  if (p.locationId !== undefined) query = query.eq('location_id', p.locationId as string);
  const { data, error } = await query
    .order('changed_at', { ascending: false })
    .order('id', { ascending: false })
    .limit((p.limit as number | undefined) ?? LOCATION_HISTORY_DEFAULT_LIMIT);
  if (error) return dbFailure('list location history', error);
  return ok({ history: (data as unknown as LocationHistoryRow[]).map(rowToHistoryEntry) });
}

// ─── Attendance (CHG-111) ─────────────────────────────────────────────────────
// Written only by SQL functions (20261130000117_attendance.sql) that stamp the
// time with the database clock, record who and keep a history; the service
// role can read the table and nothing else.

const ATTENDANCE_COLUMNS =
  'id, account_id, worker_id, roster_id, clock_in, clock_out, source, corrected_at, created_by, updated_by, created_at, updated_at, planned_start, planned_end, planned_time_zone';
type AttendanceRow = {
  id: string; account_id: string; worker_id: string; roster_id: string | null; clock_in: string; clock_out: string | null;
  source: string; corrected_at: string | null; created_by: string; updated_by: string; created_at: string; updated_at: string;
  planned_start?: string | null; planned_end?: string | null; planned_time_zone?: string | null;
};

const rowToAttendance = (row: AttendanceRow): AttendanceEntry => ({
  id: row.id,
  accountId: row.account_id,
  workerId: row.worker_id,
  rosterId: row.roster_id,
  clockIn: row.clock_in,
  clockOut: row.clock_out,
  source: 'manager',
  correctedAt: row.corrected_at,
  createdBy: row.created_by,
  updatedBy: row.updated_by,
  createdAt: row.created_at,
  // Through to_jsonb the database prints "2026-11-30T10:00:00.123456+00:00", the same text PostgREST prints.
  updatedAt: row.updated_at,
  // The plan the clock in was made against (20261130000120).
  plannedStart: row.planned_start ?? null,
  plannedEnd: row.planned_end ?? null,
  plannedTimeZone: row.planned_time_zone ?? null,
});

/** Longest period one list request covers. */
export const ATTENDANCE_MAX_DAYS = 400;

/**
 * Whose entries the caller may read: a manager every person's (null), a member
 * only their own linked person's ('' when they are nobody on the team, so they
 * read none). Coworkers' clock times and late arrivals are not a member's to see.
 */
async function attendanceReader(client: SupabaseClient, ctx: AuthContext): Promise<{ workerId: string | null } | { failed: Result }> {
  if (ctx.canManage) return { workerId: null };
  const own = await staff.linkedWorkerId(client, ctx);
  if (own.error) return { failed: dbFailure('attendance reader', own.error) };
  return { workerId: own.id ?? '' };
}

/**
 * Entries whose clock in falls in [fromDate - 1 day, toDate + 2 days) UTC, so
 * every business zone's local dates fromDate..toDate are inside (UTC-12 to
 * UTC+14); the app keeps those of its own dates. Open entries come too,
 * whatever their date: someone still on the clock from last week is news.
 * A member reads only their own (attendanceReader).
 */
async function listAttendance(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> {
  if (!isISODate(p.fromDate) || !isISODate(p.toDate)) return badRequest('fromDate and toDate must be real YYYY-MM-DD dates');
  if (p.toDate < p.fromDate || daysBetweenIso(p.fromDate, p.toDate) > ATTENDANCE_MAX_DAYS) {
    return badRequest(`toDate must be on or after fromDate, at most ${ATTENDANCE_MAX_DAYS} days later`);
  }
  const page = readPage(p.page);
  if (typeof page === 'string') return badRequest(page);
  const reader = await attendanceReader(client, ctx);
  if ('failed' in reader) return reader.failed;
  if (reader.workerId === '') return ok({ page, pageSize: LIST_PAGE_SIZE, hasMore: false, entries: [] });
  const from = `${addDaysToKey(p.fromDate, -1)}T00:00:00Z`;
  const to = `${addDaysToKey(p.toDate, 2)}T00:00:00Z`;
  let query = client.from('attendance').select(ATTENDANCE_COLUMNS).eq('account_id', ctx.accountId);
  if (reader.workerId) query = query.eq('worker_id', reader.workerId);
  const { data, error } = await query
    .or(`clock_out.is.null,and(clock_in.gte.${from},clock_in.lt.${to})`)
    .order('clock_in', { ascending: true })
    .order('id', { ascending: true })
    .range(...pageRange(page));
  if (error) return dbFailure('list attendance', error);
  const { rows, ...meta } = pageOf(data as AttendanceRow[] | null, page);
  return ok({ ...meta, entries: rows.map(rowToAttendance) });
}

/** The answer of an attendance function: the stored entry, or the refusal its error maps to. */
const attendanceAnswer = (context: string, data: unknown, error: { message?: string; code?: string } | null): Result => {
  if (error?.code === 'P0002') return notFound();
  if (error?.code === '22023') {
    serverLog('warn', 'db.refused', { context, code: error.code, detail: error.message ?? null });
    return badRequest((error.message ?? '').replace(/^attendance: /, '') || 'Invalid request');
  }
  if (error) return dbFailure(context, error);
  if (isRecord(data) && data.conflict === true) return failCoded(409, 'EDIT_CONFLICT');
  return ok({ success: true, entry: rowToAttendance(data as AttendanceRow) });
};

/** Clocks a person in now (the database's now), against a shift or without one. */
async function clockIn(client: SupabaseClient, ctx: AuthContext, entry: unknown): Promise<Result> {
  const checked = validateClockIn(entry);
  if (!checked.ok) return badRequest(checked.message);
  const { id, workerId, rosterId } = checked.value;
  const { data, error } = await client.rpc('attendance_clock_in', {
    p_account_id: ctx.accountId, p_id: id, p_worker_id: workerId, p_roster_id: rosterId, p_actor: ctx.userId,
  });
  return attendanceAnswer('attendance_clock_in', data, error);
}

/** Closes an open entry now; an entry already closed answers as stored (a retry changes nothing). */
async function clockOut(client: SupabaseClient, ctx: AuthContext, id: unknown): Promise<Result> {
  if (!isUuid(id)) return badRequest('id must be a UUID');
  const { data, error } = await client.rpc('attendance_clock_out', { p_account_id: ctx.accountId, p_id: id, p_actor: ctx.userId });
  return attendanceAnswer('attendance_clock_out', data, error);
}

/**
 * A manager's correction of an entry's times, with a reason. Saved only while
 * the entry is still the version the editor read (`ifUpdatedAt`, compared in
 * the function): 409 when it changed, 404 when there is none.
 */
async function correctAttendance(client: SupabaseClient, ctx: AuthContext, correction: unknown, ifUpdatedAt: unknown): Promise<Result> {
  const checked = validateCorrection(correction);
  if (!checked.ok) return badRequest(checked.message);
  if (!isStoredTimestamp(ifUpdatedAt) || !isInstant(ifUpdatedAt)) return badRequest('ifUpdatedAt must be the updatedAt of the entry as it was read');
  const { id, clockIn: inAt, clockOut: outAt, reason } = checked.value;
  const { data, error } = await client.rpc('attendance_correct', {
    p_account_id: ctx.accountId, p_id: id, p_clock_in: inAt, p_clock_out: outAt,
    p_if_updated_at: ifUpdatedAt, p_reason: reason, p_actor: ctx.userId,
  });
  return attendanceAnswer('attendance_correct', data, error);
}

// ─── Usage limits ─────────────────────────────────────────────────────────────
// Auto-schedule runs are counted per account and calendar month (UTC). The
// plan decides the limit (Gratis: 1 a month, one week each; paid plans: none).

async function getUsageLimit(client: SupabaseClient, ctx: AuthContext): Promise<Result> {
  const resolved = await resolvePlan(client, ctx.accountId);
  if (!resolved.ok) return dbFailure('resolve plan', resolved.error);
  const limit = resolved.plan.limits.maxAutoSchedulesPerMonth;
  const { data, error } = await client.rpc('auto_assign_month_count', { p_account_id: ctx.accountId });
  if (error) return dbFailure('auto_assign_month_count', error);
  const count = Number(data ?? 0);
  return ok({ count, limit, canAutoAssign: limit === null || count < limit });
}

// ─── POS sales ────────────────────────────────────────────────────────────────

async function uploadPosSales(client: SupabaseClient, ctx: AuthContext, rows: unknown): Promise<Result> {
  if (!Array.isArray(rows) || rows.length === 0) return badRequest('rows must be a non-empty array');
  if (rows.length > 1000) return badRequest('Maximum 1000 rows per upload');
  const clean = [];
  for (const [index, r] of rows.entries()) {
    const revenue = isRecord(r) ? Number(r.revenue) : NaN;
    if (!isRecord(r) || !isISODate(r.date) || !Number.isFinite(revenue) || revenue < 0 || revenue > 1e10) {
      return badRequest(`Invalid row ${index + 1}: needs a YYYY-MM-DD date and a non-negative revenue`);
    }
    const covers = r.covers == null ? null : Number(r.covers);
    if (covers !== null && (!Number.isInteger(covers) || covers < 0)) return badRequest(`Invalid covers in row ${index + 1}`);
    clean.push({
      account_id: ctx.accountId,
      date: r.date,
      revenue,
      covers,
      notes: typeof r.notes === 'string' ? r.notes.slice(0, 500) : null,
      source: r.source === 'manual' ? 'manual' : 'upload',
    });
  }
  const { error } = await client.from('pos_sales').upsert(clean, { onConflict: 'account_id,date' });
  if (error) return dbFailure('upsert pos_sales', error);
  return ok({ inserted: clean.length });
}

async function listPosSales(client: SupabaseClient, ctx: AuthContext, limit: unknown, offset: unknown): Promise<Result> {
  const safeLimit = Math.min(Math.max(1, Number.isInteger(limit) ? (limit as number) : 90), 365);
  const safeOffset = Math.max(0, Number.isInteger(offset) ? (offset as number) : 0);
  const { data, error, count } = await client
    .from('pos_sales')
    .select('id, account_id, date, revenue, covers, notes, source, created_at', { count: 'exact' })
    .eq('account_id', ctx.accountId)
    .order('date', { ascending: false })
    .range(safeOffset, safeOffset + safeLimit - 1);
  if (error) return dbFailure('list pos_sales', error);
  return ok({ rows: data ?? [], total: count ?? 0 });
}

// ─── Plans and subscriptions ──────────────────────────────────────────────────
// The plan in force comes from server/plans.ts. No client-callable action can
// change a plan: paid plans are written only by the signature-verified Paddle
// webhook (app/api/paddle-webhook+api.ts; the actions in server/billing.ts ask
// Paddle and wait for it); trial, tester
// and comp access are rows in account_entitlements, granted by a platform
// admin below.

function rowToSubscription(row: Record<string, unknown>) {
  return {
    id: row.id,
    accountId: row.account_id,
    tier: tierFromLegacy(row.tier),
    status: row.status ?? 'active',
    currentPeriodStart: row.current_period_start ?? null,
    currentPeriodEnd: row.current_period_end ?? null,
    cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
    billingInterval: row.billing_interval ?? 'month',
    countryCode: row.country_code ?? null,
    // Paid through Paddle: the plans screen offers "Change plan" and "Manage billing" instead of checkout.
    provider: row.payment_provider ?? null,
    quantity: typeof row.quantity === 'number' ? row.quantity : null,
    pastDueSince: row.past_due_since ?? null,
    hasBillingAccount: typeof row.paddle_customer_id === 'string',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Clerk user ids allowed to grant plans, from the server-only env var. */
const isPlatformAdmin = (ctx: AuthContext): boolean =>
  !ctx.insecureDev
    ? (process.env.HORARIO_PLATFORM_ADMIN_USER_IDS ?? '').split(',').map((id: string) => id.trim()).filter(Boolean).includes(ctx.userId)
    : process.env.HORARIO_DEV_PLATFORM_ADMIN === '1';

async function getSubscription(client: SupabaseClient, ctx: AuthContext): Promise<Result> {
  let { data, error } = await client.from('subscriptions').select('*').eq('account_id', ctx.accountId).maybeSingle();
  if (error) return dbFailure('select subscriptions', error);
  if (!data) {
    // First read provisions the Gratis row. ignoreDuplicates makes concurrent first reads safe.
    const { error: insertErr } = await client
      .from('subscriptions')
      .upsert({ account_id: ctx.accountId, tier: 'gratis', status: 'active' }, { onConflict: 'account_id', ignoreDuplicates: true });
    if (insertErr) return dbFailure('provision subscriptions', insertErr);
    ({ data, error } = await client.from('subscriptions').select('*').eq('account_id', ctx.accountId).single());
    if (error) return dbFailure('select subscriptions', error);
  }

  const resolved = await resolvePlan(client, ctx.accountId);
  if (!resolved.ok) return dbFailure('resolve plan', resolved.error);
  const [workers, locations, autoAssign, locked] = await Promise.all([
    // The plan's people limit counts the team, not former staff (CHG-110).
    client.from('workers').select('id', { count: 'exact', head: true }).eq('account_id', ctx.accountId).is('archived_at', null),
    client.from('locations').select('id', { count: 'exact', head: true }).eq('account_id', ctx.accountId),
    client.rpc('auto_assign_month_count', { p_account_id: ctx.accountId }),
    // The locations the gate would refuse writes at (same rule), so the client can say so up front.
    lockedLocationIds(client, ctx.accountId, resolved.plan.limits.maxLocations),
  ]);
  return ok({
    subscription: rowToSubscription(data as Record<string, unknown>),
    plan: resolved.plan,
    usage: {
      workers: workers.count ?? 0,
      locations: locations.count ?? 0,
      autoSchedulesThisMonth: Number(autoAssign.data ?? 0),
      // null: could not be read (the client then shows no lock; the server still enforces it).
      lockedLocationIds: locked,
    },
    isPlatformAdmin: isPlatformAdmin(ctx),
  });
}

// ─── Platform admin: grant and revoke access ──────────────────────────────────
// These act on any account, so the only check that matters is isPlatformAdmin.

const ADMIN_ACTIONS = new Set(['adminListEntitlements', 'adminGrantEntitlement', 'adminRevokeEntitlement', 'adminOpsHealth']);
const MAX_GRANT_DAYS = 3660;

const rowToEntitlement = (row: EntitlementRow, now: Date) => ({
  id: row.id,
  accountId: row.account_id,
  plan: row.plan,
  source: row.source,
  startsAt: row.starts_at,
  endsAt: row.ends_at,
  locationQuota: row.location_quota,
  grantedBy: row.granted_by,
  reason: row.reason,
  revokedAt: row.revoked_at,
  revokedBy: row.revoked_by,
  active: entitlementIsActive(row, now),
});

const isAccountId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value);

async function adminListEntitlements(client: SupabaseClient, accountId: unknown): Promise<Result> {
  if (!isAccountId(accountId)) return badRequest('accountId is required');
  const { data, error } = await client
    .from('account_entitlements')
    .select(ENTITLEMENT_COLUMNS)
    .eq('account_id', accountId)
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) return dbFailure('list entitlements', error);
  const now = new Date();
  // Looking an account up must not start its one trial (CHG-109): only the account's own requests do.
  const resolved = await resolvePlan(client, accountId, now, { startTrial: false });
  if (!resolved.ok) return dbFailure('resolve plan', resolved.error);
  return ok({
    entitlements: ((data ?? []) as unknown as EntitlementRow[]).map((row) => rowToEntitlement(row, now)),
    plan: resolved.plan,
  });
}

async function adminGrantEntitlement(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> {
  if (!isAccountId(p.accountId)) return badRequest('accountId is required');
  if (!isSubscriptionTier(p.plan) || p.plan === 'gratis') return badRequest('plan must be esencial or pro');
  if (!GRANTABLE_SOURCES.includes(p.source as EntitlementSource)) return badRequest('source must be comp or tester');
  const days = p.days;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > MAX_GRANT_DAYS) {
    return badRequest(`days must be a whole number from 1 to ${MAX_GRANT_DAYS}`);
  }
  const reason = typeof p.reason === 'string' ? p.reason.trim() : '';
  if (reason.length < 3 || reason.length > 500) return badRequest('reason is required (3 to 500 characters)');
  const quota = p.locationQuota;
  if (quota !== undefined && quota !== null && (typeof quota !== 'number' || !Number.isInteger(quota) || quota < 1 || quota > 1000)) {
    return badRequest('locationQuota must be a whole number from 1 to 1000');
  }
  const now = new Date();
  const { data, error } = await client
    .from('account_entitlements')
    .insert({
      account_id: p.accountId,
      plan: p.plan,
      source: p.source,
      starts_at: now.toISOString(),
      ends_at: new Date(now.getTime() + days * 86_400_000).toISOString(),
      location_quota: quota ?? null,
      granted_by: ctx.userId,
      reason,
    })
    .select(ENTITLEMENT_COLUMNS)
    .single();
  if (error) return dbFailure('grant entitlement', error);
  return ok({ success: true, entitlement: rowToEntitlement(data as unknown as EntitlementRow, now) });
}

async function adminRevokeEntitlement(client: SupabaseClient, ctx: AuthContext, id: unknown): Promise<Result> {
  if (!isUuid(id)) return badRequest('id must be a UUID');
  const { data, error } = await client
    .from('account_entitlements')
    .update({ revoked_at: new Date().toISOString(), revoked_by: ctx.userId })
    .eq('id', id)
    .is('revoked_at', null)
    .select('id');
  if (error) return dbFailure('revoke entitlement', error);
  return (data ?? []).length ? ok({ success: true }) : notFound();
}

/** What the forecast can draw on for these filters (the `status` action). */
async function forecastStatus(client: SupabaseClient, ctx: AuthContext, rawFilters: unknown): Promise<Result> {
  const dateError = filtersDateError(rawFilters);
  if (dateError) return badRequest(dateError);
  // History is checked for the role only: a forecast for a date is made
  // from earlier days, so the date filter does not apply to history.
  const filters = cleanFilters(rawFilters);
  const roleOnly = filters?.role ? { role: filters.role } : undefined;
  const [hasHistorical, hasExternalSignals, hasExistingTargets] = await Promise.all([
    hasRows(client, FORECAST_HISTORY_SOURCE, ctx, roleOnly),
    hasRows(client, 'external_signals', ctx, filters),
    hasRows(client, 'demand_targets', ctx, filters),
  ]);
  const status: ForecastGenerationMetadata = {
    hasHistorical,
    hasExternalSignals,
    hasExistingTargets,
    apiAvailable: Boolean(FORECAST_API_URL),
    usedApi: false,
    usedFallback: false,
    apiCallFailed: false,
    fallbackReason: undefined,
  };
  return ok(status);
}

// ─── Dispatcher ───────────────────────────────────────────────────────────────

/** The `forecast` action: refuses unreadable date filters, then fits the forecast. */
async function forecastAction(client: SupabaseClient, ctx: AuthContext, filters: unknown): Promise<Result> {
  const dateError = filtersDateError(filters);
  if (dateError) return badRequest(dateError);
  return ok(await generateForecast(client, ctx, cleanFilters(filters)));
}

async function dispatch(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> {
  switch (p.action) {
    case 'forecast':
      return forecastAction(client, ctx, p.filters);
    case 'status':
      return forecastStatus(client, ctx, p.filters);
    case 'forecastHistory':
      return forecastHistory(client, ctx, p);
    case 'listForecastSignals':
      return listForecastSignals(client, ctx, p);
    case 'loadTargets':
      return listOverrideTargets(client, ctx, p);
    case 'upsertTargets':
      return upsertTargets(client, ctx, p.targets);
    case 'deleteDemandTarget':
      return deleteDemandTarget(client, ctx, p.target);
    case 'getOnboarding':
      return getOnboarding(client, ctx);
    case 'upsertOnboarding':
      return upsertOnboarding(client, ctx, p.flags);
    case 'listShiftTemplates':
      return listTemplates(client, ctx, p.page);
    case 'upsertShiftTemplate':
      return upsertTemplate(client, ctx, p.template, p.ifUpdatedAt);
    case 'addShiftTemplates':
      return addShiftTemplates(client, ctx, p.templates);
    case 'deleteShiftTemplate':
      return deleteOwned(client, 'shift_templates', ctx, p.id);
    case 'listLocations':
      return listLocations(client, ctx);
    case 'upsertLocation':
      return upsertLocation(client, ctx, p.location, p.ifUpdatedAt);
    case 'deleteLocation':
      return deleteLocation(client, ctx, p.id);
    case 'listLocationHistory':
      return listLocationHistory(client, ctx, p);
    case 'uploadPosSales':
      return uploadPosSales(client, ctx, p.rows);
    case 'listPosSales':
      return listPosSales(client, ctx, p.limit, p.offset);
    case 'getSubscription':
      return getSubscription(client, ctx);
    case 'cancelSubscription':
      return billing.cancelSubscription(client, ctx);
    case 'createCheckoutSession':
      return billing.createCheckoutSession(client, ctx, p);
    case 'changeSubscription':
      return billing.changeSubscription(client, ctx, p);
    case 'createBillingPortalSession':
      return billing.createBillingPortalSession(client, ctx);
    default:
      return (
        dispatchAdmin(client, ctx, p) ??
        dispatchRoster(client, ctx, p) ??
        dispatchMessages(client, ctx, p) ??
        dispatchUsage(client, ctx, p) ??
        dispatchTeam(client, ctx, p)
      );
  }
}

/** Platform-admin actions (ADMIN_ACTIONS, checked before dispatch); null for any other action. */
function dispatchAdmin(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> | null {
  switch (p.action) {
    case 'adminListEntitlements':
      return adminListEntitlements(client, p.accountId);
    case 'adminGrantEntitlement':
      return adminGrantEntitlement(client, ctx, p);
    case 'adminRevokeEntitlement':
      return adminRevokeEntitlement(client, ctx, p.id);
    case 'adminOpsHealth':
      return adminOpsHealth(client, p.days, dbFailure);
    default:
      return null;
  }
}

/** Staff requests (CHG-111, server/staffRequests.ts); null for any other action. */
function dispatchStaff(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> | null {
  switch (p.action) {
    case 'whoAmI':
      return staff.whoAmI(client, ctx, dbFailure);
    case 'listStaffRequests':
      return staff.listStaffRequests(client, ctx, dbFailure);
    case 'claimWorker':
      return staff.claimWorker(client, ctx, p, dbFailure);
    case 'cancelWorkerClaim':
      return staff.cancelWorkerClaim(client, ctx, p, dbFailure);
    case 'decideWorkerClaim':
      return staff.decideWorkerClaim(client, ctx, p, dbFailure);
    case 'unlinkWorker':
      return staff.unlinkWorker(client, ctx, p, dbFailure);
    case 'requestTimeOff':
      return staff.requestTimeOff(client, ctx, p, dbFailure);
    case 'cancelTimeOffRequest':
      return staff.cancelTimeOffRequest(client, ctx, p, dbFailure);
    case 'decideTimeOffRequest':
      return staff.decideTimeOffRequest(client, ctx, p, dbFailure);
    case 'offerShift':
      return staff.offerShift(client, ctx, p, dbFailure);
    case 'respondToSwap':
      return staff.respondToSwap(client, ctx, p, dbFailure);
    case 'cancelSwap':
      return staff.cancelSwap(client, ctx, p, dbFailure);
    case 'decideSwap':
      return staff.decideSwap(client, ctx, p, dbFailure);
    default:
      return dispatchSettings(client, ctx, p);
  }
}

/** Account settings (CHG-147, server/accountSettings.ts); null for any other action. */
function dispatchSettings(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> | null {
  switch (p.action) {
    case 'getAccountSettings':
      return accountSettings.getAccountSettings(client, ctx, dbFailure);
    case 'setUncoveredPositionValue':
      return accountSettings.setUncoveredPositionValue(client, ctx, p, dbFailure);
    default:
      return null;
  }
}

/** The roster's and later actions (split from dispatch to keep it under the complexity ceiling, CHG-110), then the staff requests' (CHG-111); null for any other action. */
function dispatchRoster(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> | null {
  switch (p.action) {
    case 'listRoster':
      return listRoster(client, ctx, p);
    case 'upsertRosterShift':
      return upsertRosterShift(client, ctx, p.shift);
    case 'addRosterShifts':
      return addRosterShifts(client, ctx, p.shifts, p.countAutoAssign);
    case 'updateShiftStatus':
      return updateShiftStatus(client, ctx, p.id, p.status);
    case 'setShiftsStatus':
      return setShiftsStatus(client, ctx, p.ids, p.status);
    case 'markShiftNotified':
      return markShiftNotified(client, ctx, p.id);
    case 'deleteRosterShift':
      return deleteOwned(client, 'roster', ctx, p.id);
    default:
      return dispatchAttendance(client, ctx, p);
  }
}

/** Attendance (CHG-111); null for any other action. */
function dispatchAttendance(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> | null {
  switch (p.action) {
    case 'listAttendance':
      return listAttendance(client, ctx, p);
    case 'clockIn':
      return clockIn(client, ctx, p.entry);
    case 'clockOut':
      return clockOut(client, ctx, p.id);
    case 'correctAttendance':
      return correctAttendance(client, ctx, p.correction, p.ifUpdatedAt);
    default:
      return dispatchStaff(client, ctx, p);
  }
}

/** Messages to staff (CHG-111): the outbox and shift notes; null for any other action. */
/** The account's usage: the auto-schedule count, and app events (CHG-123). */
function dispatchUsage(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> | null {
  switch (p.action) {
    case 'getUsageLimit':
      return getUsageLimit(client, ctx);
    case 'logEvents':
      return logEvents(client, ctx, p.events);
    default:
      return null;
  }
}

function dispatchMessages(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> | null {
  switch (p.action) {
    case 'listOutbox':
      return outbox.listOutbox(client, ctx, p);
    case 'confirmMessageSent':
      return outbox.confirmMessageSent(client, ctx, p);
    case 'dismissMessage':
      return outbox.dismissMessage(client, ctx, p.id);
    case 'sendShiftMessage':
      return outbox.sendShiftMessage(client, ctx, p);
    case 'listShiftMessages':
      return outbox.listShiftMessages(client, ctx, p.id);
    default:
      return null;
  }
}

/** The team step's actions: people, availability, days off (split from dispatch for the complexity ceiling). */
async function dispatchTeam(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> {
  switch (p.action) {
    case 'listWorkers':
      return listWorkers(client, ctx, p.page, p.includeFormer);
    case 'upsertWorker':
      return upsertWorker(client, ctx, p.worker, p.ifUpdatedAt);
    case 'deleteWorker':
      return deleteWorker(client, ctx, p.id, p.withShifts);
    case 'restoreWorker':
      return restoreWorker(client, ctx, p.id);
    case 'importWorkers':
      return importWorkers(client, ctx, p.workers);
    case 'listWorkerAvailability':
      return listAvailability(client, ctx, p.page);
    case 'upsertAvailability':
      return upsertAvailability(client, ctx, p.availability);
    case 'addAvailabilitySlots':
      return addAvailabilitySlots(client, ctx, p.availability);
    case 'deleteAvailability':
      return deleteOwned(client, 'worker_availability', ctx, p.id);
    case 'listTimeOff':
      return listTimeOff(client, ctx, p);
    case 'upsertTimeOff':
      return upsertTimeOff(client, ctx, p.timeOff);
    case 'importTimeOff':
      return importTimeOff(client, ctx, p.timeOff);
    case 'deleteTimeOff':
      return deleteOwned(client, 'worker_time_off', ctx, p.id);
    default:
      return badRequest('Unsupported action');
  }
}

/**
 * Every request gets an id (the caller's `X-Request-Id` when valid, else a new one), returned
 * in `X-Request-Id` and in any 5xx body, and one `proxy.request` log line with its action,
 * status and duration (CHG-123, server/observability.ts).
 */
export async function POST(request: Request): Promise<Response> {
  const requestId = requestIdFrom(request.headers.get('x-request-id'));
  const started = Date.now();
  return runWithRequest({ requestId }, async () => {
    const response = await handlePost(request);
    response.headers.set('X-Request-Id', requestId);
    serverLog(response.status >= 500 ? 'error' : 'info', 'proxy.request', { status: response.status, durationMs: Date.now() - started });
    return response;
  });
}

/** A 5xx body names the request, so a reported error leads to its log lines. */
const withRequestId = (r: Result): unknown =>
  r.status >= 500 && isRecord(r.body) ? { ...r.body, requestId: currentRequest()?.requestId } : r.body;

/**
 * Whether any string or key in a parsed body holds a NUL character (U+0000). Postgres stores
 * neither text nor jsonb with one, so such a request came back as a 500 "Database request
 * failed" after reaching the database (QA round 2026-12-30), and a 5xx makes the client's event
 * queue retry a batch that can never be stored. Walked without recursion, so a deep body cannot
 * overflow the stack.
 */
export const hasNulCharacter = (value: unknown): boolean => {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const item = stack.pop();
    if (typeof item === 'string') {
      if (item.includes('\u0000')) return true;
    } else if (Array.isArray(item)) {
      stack.push(...item);
    } else if (item !== null && typeof item === 'object') {
      for (const [key, inner] of Object.entries(item)) {
        if (key.includes('\u0000')) return true;
        stack.push(inner);
      }
    }
  }
  return false;
};

/** The request body with its action, or the 400 to answer. */
async function readPayload(
  request: Request,
): Promise<{ ok: true; payload: Record<string, unknown> & { action: string } } | { ok: false; refusal: Result }> {
  const body = await readJsonBody(request);
  if (!body.ok) return { ok: false, refusal: fail(body.status, body.error) };
  const payload = body.value;
  if (!isRecord(payload) || typeof payload.action !== 'string') return { ok: false, refusal: badRequest('Missing action') };
  if (hasNulCharacter(payload)) return { ok: false, refusal: badRequest('Text cannot contain a null character (U+0000). Type it again instead of pasting it') };
  return { ok: true, payload: payload as Record<string, unknown> & { action: string } };
}

/** 403 when the session's role may not run the action. */
function roleRefusal(action: string, ctx: AuthContext): Result | null {
  if (MANAGER_ACTIONS.has(action) && !ctx.canManage) {
    return fail(
      403,
      SCHEDULING_WRITE_ACTIONS.has(action)
        ? 'Only an admin of this business can change the schedule. Ask an admin to make this change'
        : 'Only an admin of this business can do this',
    );
  }
  if (ADMIN_ACTIONS.has(action) && !isPlatformAdmin(ctx)) return fail(403, 'Only a platform admin can do this');
  return null;
}

async function handlePost(request: Request): Promise<Response> {
  const origin = request.headers.get('origin');
  const respond = (r: Result) => jsonResponse(withRequestId(r), r.status, origin);
  const tooMany = (retryAfterSeconds: number) => {
    const response = respond(failCoded(429, 'RATE_LIMITED'));
    response.headers.set('Retry-After', String(retryAfterSeconds));
    return response;
  };

  // Authentication first (CHG-146): a request without a valid session is refused before its body is
  // read or parsed, so an anonymous client cannot make the server parse large payloads.
  const auth = await authenticate(request);
  if (!auth.ok) return respond(fail(auth.status, auth.error));
  annotateRequest({ account: pseudonym(auth.ctx.accountId), user: pseudonym(auth.ctx.userId) });

  const read = await readPayload(request);
  if (!read.ok) return respond(read.refusal);
  const { payload } = read;
  annotateRequest({ action: payload.action.slice(0, 64) });
  const refused = roleRefusal(payload.action, auth.ctx);
  if (refused) return respond(refused);

  // Counted per signed-in user after authentication, so an anonymous flood
  // cannot fill the table and one user cannot use up another's allowance.
  const isWrite = MANAGER_ACTIONS.has(payload.action) || MEMBER_WRITE_ACTIONS.has(payload.action);
  const verdict = rateLimiter.hit(`${auth.ctx.userId}:${isWrite ? 'w' : 'r'}`, isWrite ? WRITE_LIMIT : READ_LIMIT);
  if (!verdict.allowed) {
    return tooMany(verdict.retryAfterSeconds);
  }

  const client = getServiceClient();
  if (!client) {
    serverLog('error', 'config.missing', { detail: 'Supabase service credentials are not configured' });
    return respond(fail(503, 'Database is not configured'));
  }

  // The few actions that create shifts, message staff or reach the payment provider are also
  // counted across every instance (CHG-126, server/sharedRateLimit.ts).
  const shared = await hitSharedLimit(client, payload.action, auth.ctx.userId);
  if (!shared.allowed) {
    return tooMany(shared.retryAfterSeconds);
  }

  try {
    // The plan is checked at the action's first database request (server/plans.ts).
    return respond(await dispatch(gatedClient(client, auth.ctx.accountId, payload, SCHEDULING_WRITE_ACTIONS), auth.ctx, payload));
  } catch (error) {
    if (error instanceof PlanRefusal) {
      const { status, ...body } = error.refusal;
      return respond({ status, body });
    }
    serverLog('error', 'proxy.unhandled', { detail: error instanceof Error ? `${error.name}: ${error.message}` : String(error), stack: error instanceof Error ? error.stack?.split('\n').slice(0, 4).join(' | ') : undefined });
    return respond(fail(500, 'Request failed'));
  }
}

export function OPTIONS(request: Request): Response {
  return optionsResponse(request.headers.get('origin'));
}
