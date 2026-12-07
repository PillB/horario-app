/**
 * The secure proxy's staff-request actions (CHG-111): "This is me", time-off
 * requests and shift swaps. Each write is one SQL function of migration
 * 20261130000118_staff_requests.sql, which holds every rule between rows
 * under the account's lock; this file checks the input, passes the session's
 * account and user (never the client's), and turns the function's
 * `staff_request:<CODE>` refusals into coded answers (utils/serverErrors.ts).
 *
 * Who may call what (classified in app/api/secure-proxy+api.ts):
 *   reads, any signed-in user   whoAmI, listStaffRequests (a member sees their
 *                               own requests and open offers for their role)
 *   member writes (own data)    claimWorker, cancelWorkerClaim, requestTimeOff,
 *                               cancelTimeOffRequest, offerShift, respondToSwap,
 *                               cancelSwap
 *   manager                     decideWorkerClaim, unlinkWorker,
 *                               decideTimeOffRequest, decideSwap
 */
import type { SupabaseClient } from '@supabase/supabase-js';

import type { AuthContext } from '@/server/proxyAuth';
import { codedError, type ServerErrorCode } from '@/utils/serverErrors';
import { isUuid } from '@/utils/schedulingValidation';
import {
  OPEN_SWAP_STATUSES,
  validateNote,
  validateShiftChoice,
  validateSwapOfferInput,
  validateTimeOffRequestInput,
  type ShiftSwapRequest,
  type TimeOffRequest,
  type WorkerClaim,
} from '@/utils/staffRequests';

type Result = { status: number; body: unknown };
type DbError = { message?: string; code?: string } | null;
/** The proxy's dbFailure: logs and maps the database's refusals. */
export type DbFailure = (context: string, error: DbError) => Result;

const ok = (body: unknown): Result => ({ status: 200, body });
const badRequest = (error: string): Result => ({ status: 400, body: { error } });

// ─── Refusals ────────────────────────────────────────────────────────────────

/** HTTP status of each refusal the functions raise as 'staff_request:<CODE>'. */
export const STAFF_REQUEST_REFUSALS: Record<string, { status: number; code: ServerErrorCode }> = {
  REQUEST_NOT_LINKED: { status: 403, code: 'REQUEST_NOT_LINKED' },
  REQUEST_WORKER_ARCHIVED: { status: 409, code: 'REQUEST_WORKER_ARCHIVED' },
  REQUEST_NOT_FOUND: { status: 404, code: 'REQUEST_NOT_FOUND' },
  REQUEST_NOT_PENDING: { status: 409, code: 'REQUEST_NOT_PENDING' },
  REQUEST_NOT_YOURS: { status: 403, code: 'REQUEST_NOT_YOURS' },
  CLAIM_PENDING_OTHER: { status: 409, code: 'CLAIM_PENDING_OTHER' },
  CLAIM_ARCHIVED: { status: 409, code: 'CLAIM_ARCHIVED' },
  CLAIM_TAKEN: { status: 409, code: 'CLAIM_TAKEN' },
  CLAIM_ALREADY_LINKED: { status: 409, code: 'CLAIM_ALREADY_LINKED' },
  TIME_OFF_RANGE: { status: 400, code: 'TIME_OFF_RANGE' },
  TIME_OFF_PAST: { status: 400, code: 'TIME_OFF_PAST' },
  TIME_OFF_OVERLAP: { status: 409, code: 'TIME_OFF_OVERLAP' },
  SWAP_NOT_YOUR_SHIFT: { status: 403, code: 'SWAP_NOT_YOUR_SHIFT' },
  SWAP_STARTED: { status: 409, code: 'SWAP_STARTED' },
  SWAP_ACTIVE: { status: 409, code: 'SWAP_ACTIVE' },
  SWAP_TAKER_ROLE: { status: 409, code: 'SWAP_TAKER_ROLE' },
  SWAP_TAKER_ARCHIVED: { status: 409, code: 'SWAP_TAKER_ARCHIVED' },
  SWAP_TAKER_SELF: { status: 409, code: 'SWAP_TAKER_SELF' },
  SWAP_TAKER_DAY_OFF: { status: 409, code: 'SWAP_TAKER_DAY_OFF' },
  SWAP_TAKER_OVERLAP: { status: 409, code: 'SWAP_TAKER_OVERLAP' },
  SWAP_TAKER_MISSING: { status: 404, code: 'REQUEST_NOT_FOUND' },
  SWAP_TAKEN: { status: 409, code: 'SWAP_TAKEN' },
  SWAP_NOT_FOR_YOU: { status: 403, code: 'SWAP_NOT_FOR_YOU' },
  SWAP_NO_TAKER: { status: 409, code: 'SWAP_NO_TAKER' },
  // A client id reused for a request that is over (20261130000120).
  REQUEST_ID_USED: { status: 409, code: 'REQUEST_ID_USED' },
};

const REFUSAL_MESSAGE = /^staff_request:([A-Z_]+)$/;

/** A refusal raised by a staff-request function, or null for any other error. */
export function staffRequestRefusal(error: DbError): Result | null {
  const match = REFUSAL_MESSAGE.exec(error?.message ?? '');
  const refusal = match ? STAFF_REQUEST_REFUSALS[match[1]] : undefined;
  return refusal ? { status: refusal.status, body: codedError(refusal.code) } : null;
}

const answer = async (
  context: string,
  call: PromiseLike<{ data: unknown; error: DbError }>,
  dbFailure: DbFailure,
  shape: (data: unknown) => Result,
): Promise<Result> => {
  const { data, error } = await call;
  if (error) return staffRequestRefusal(error) ?? dbFailure(context, error);
  return shape(data);
};

// ─── Row mapping ─────────────────────────────────────────────────────────────

type Row = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export const rowToClaim = (r: Row): WorkerClaim => ({
  id: str(r.id),
  workerId: str(r.worker_id),
  userId: str(r.user_id),
  status: r.status as WorkerClaim['status'],
  createdAt: str(r.created_at),
  decidedAt: strOrNull(r.decided_at),
});

export const rowToTimeOffRequest = (r: Row): TimeOffRequest => ({
  id: str(r.id),
  workerId: str(r.worker_id),
  requestedBy: str(r.requested_by),
  startDate: str(r.start_date),
  endDate: str(r.end_date),
  reason: str(r.reason),
  status: r.status as TimeOffRequest['status'],
  managerNote: str(r.manager_note),
  shiftAction: (r.shift_action as TimeOffRequest['shiftAction']) ?? null,
  createdAt: str(r.created_at),
  decidedAt: strOrNull(r.decided_at),
});

export const rowToSwap = (r: Row): ShiftSwapRequest => ({
  id: str(r.id),
  rosterId: str(r.roster_id),
  fromWorkerId: str(r.from_worker_id),
  requestedBy: str(r.requested_by),
  targetWorkerId: strOrNull(r.target_worker_id),
  takerWorkerId: strOrNull(r.taker_worker_id),
  shiftDate: str(r.shift_date),
  shiftTemplateId: str(r.shift_template_id),
  shiftLocation: str(r.shift_location),
  note: str(r.note),
  managerNote: str(r.manager_note),
  status: r.status as ShiftSwapRequest['status'],
  expiredReason: (r.expired_reason as ShiftSwapRequest['expiredReason']) ?? null,
  createdAt: str(r.created_at),
  decidedAt: strOrNull(r.decided_at),
});

const asRow = (v: unknown): Row => (typeof v === 'object' && v !== null ? (v as Row) : {});

// ─── Reads ───────────────────────────────────────────────────────────────────

const CLAIM_COLUMNS = 'id, worker_id, user_id, status, created_at, decided_at';
const TIME_OFF_REQUEST_COLUMNS = 'id, worker_id, requested_by, start_date, end_date, reason, status, manager_note, shift_action, created_at, decided_at';
const SWAP_COLUMNS =
  'id, roster_id, from_worker_id, requested_by, target_worker_id, taker_worker_id, shift_date, shift_template_id, shift_location, note, manager_note, status, expired_reason, created_at, decided_at';

/** Rows per list; a list that reaches it says `truncated`. */
export const STAFF_REQUEST_LIST_MAX = 500;
/** Decided requests stay listed this long. */
export const DECIDED_KEEP_DAYS = 30;

type LinkedWorker = { id: string; name: string; role: string; archived_at: string | null };

async function linkedWorker(client: SupabaseClient, ctx: AuthContext): Promise<{ worker: LinkedWorker | null; error: DbError }> {
  const { data, error } = await client
    .from('workers')
    .select('id, name, role, archived_at')
    .eq('account_id', ctx.accountId)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  return { worker: (data as LinkedWorker | null) ?? null, error };
}

/**
 * The id of the person the signed-in user is on the team, or null. The proxy
 * narrows a member's reads of coworkers' data (attendance) to it.
 */
export async function linkedWorkerId(client: SupabaseClient, ctx: AuthContext): Promise<{ id: string | null; error: DbError }> {
  const { worker, error } = await linkedWorker(client, ctx);
  return { id: worker?.id ?? null, error };
}

/** Who the signed-in user is here: role, the person they are on the team, their open claim. */
export async function whoAmI(client: SupabaseClient, ctx: AuthContext, dbFailure: DbFailure): Promise<Result> {
  const [linked, claim] = await Promise.all([
    linkedWorker(client, ctx),
    client.from('worker_claims').select(CLAIM_COLUMNS).eq('account_id', ctx.accountId).eq('user_id', ctx.userId).eq('status', 'pending').maybeSingle(),
  ]);
  if (linked.error) return dbFailure('whoAmI', linked.error);
  if (claim.error) return dbFailure('whoAmI', claim.error);
  const w = linked.worker;
  return ok({
    userId: ctx.userId,
    // The tenant this session acts on (CHG-112): the artifact app has no Clerk
    // session of its own and learns its account from here.
    accountId: ctx.accountId,
    canManage: ctx.canManage,
    worker: w ? { id: w.id, name: w.name, role: w.role, archived: w.archived_at !== null } : null,
    claim: claim.data ? rowToClaim(claim.data as Row) : null,
  });
}

const recentOrOpen = (open: readonly string[], since: string) => `status.in.(${open.join(',')}),updated_at.gte.${since}`;

/**
 * What a member may see of the swaps: their own offers, offers to them or
 * taken by them, and open offers for their role (not their own).
 */
export function visibleSwapsForMember(swaps: readonly ShiftSwapRequest[], me: { userId: string; worker: { id: string; role: string } | null }, roleOfTemplate: ReadonlyMap<string, string>): ShiftSwapRequest[] {
  const w = me.worker;
  return swaps.filter((s) => {
    if (s.requestedBy === me.userId) return true;
    if (!w) return false;
    if (s.targetWorkerId === w.id || s.takerWorkerId === w.id) return true;
    return s.status === 'offered' && s.targetWorkerId === null && s.fromWorkerId !== w.id && roleOfTemplate.get(s.shiftTemplateId) === w.role;
  });
}

/** A person on the team linked to a signed-in user (workers.user_id). */
export type WorkerLink = { workerId: string; userId: string };

/**
 * Every current link, whatever its age, so a manager can always unlink (the
 * confirmed claim that made it leaves the list after 30 days). A member gets none.
 */
async function currentLinks(client: SupabaseClient, ctx: AuthContext): Promise<{ data: unknown; error: DbError }> {
  if (!ctx.canManage) return { data: [], error: null };
  return client
    .from('workers')
    .select('id, user_id')
    .eq('account_id', ctx.accountId)
    .not('user_id', 'is', null)
    .order('id')
    .limit(STAFF_REQUEST_LIST_MAX);
}

/**
 * Claims, time-off requests and swaps: open ones, and those decided in the last
 * 30 days. A manager sees the account's, and every current link; a member sees
 * their own (see visibleSwapsForMember). Swaps whose shift started are expired first.
 */
export async function listStaffRequests(client: SupabaseClient, ctx: AuthContext, dbFailure: DbFailure, now = new Date()): Promise<Result> {
  const expired = await client.rpc('expire_shift_swaps', { p_account_id: ctx.accountId });
  if (expired.error) return dbFailure('expire_shift_swaps', expired.error);
  const since = new Date(now.getTime() - DECIDED_KEEP_DAYS * 86_400_000).toISOString();

  let claims = client.from('worker_claims').select(CLAIM_COLUMNS).eq('account_id', ctx.accountId).or(recentOrOpen(['pending'], since));
  let timeOff = client.from('time_off_requests').select(TIME_OFF_REQUEST_COLUMNS).eq('account_id', ctx.accountId).or(recentOrOpen(['pending'], since));
  if (!ctx.canManage) {
    claims = claims.eq('user_id', ctx.userId);
    timeOff = timeOff.eq('requested_by', ctx.userId);
  }
  const swaps = client.from('shift_swap_requests').select(SWAP_COLUMNS).eq('account_id', ctx.accountId).or(recentOrOpen(OPEN_SWAP_STATUSES, since));
  const [c, t, s, linked, templates, links] = await Promise.all([
    claims.order('created_at', { ascending: false }).order('id').limit(STAFF_REQUEST_LIST_MAX),
    timeOff.order('created_at', { ascending: false }).order('id').limit(STAFF_REQUEST_LIST_MAX),
    swaps.order('created_at', { ascending: false }).order('id').limit(STAFF_REQUEST_LIST_MAX),
    ctx.canManage ? Promise.resolve({ worker: null, error: null }) : linkedWorker(client, ctx),
    ctx.canManage ? Promise.resolve({ data: [], error: null }) : client.from('shift_templates').select('id, role').eq('account_id', ctx.accountId).limit(STAFF_REQUEST_LIST_MAX),
    currentLinks(client, ctx),
  ]);
  const failed = [c, t, s, linked, templates, links].find((r) => r.error);
  if (failed) return dbFailure('listStaffRequests', failed.error);

  const rows = <T>(data: unknown, map: (r: Row) => T): T[] => (Array.isArray(data) ? data.map((r) => map(asRow(r))) : []);
  const allSwaps = rows(s.data, rowToSwap);
  const roleOf = new Map(rows(templates.data, (r) => [str(r.id), str(r.role)] as const));
  const visible = ctx.canManage ? allSwaps : visibleSwapsForMember(allSwaps, { userId: ctx.userId, worker: linked.worker }, roleOf);
  const lengths = [c.data, t.data, s.data, links.data].map((d) => (Array.isArray(d) ? d.length : 0));
  return ok({
    claims: rows(c.data, rowToClaim),
    timeOff: rows(t.data, rowToTimeOffRequest),
    swaps: visible,
    links: rows(links.data, (r): WorkerLink => ({ workerId: str(r.id), userId: str(r.user_id) })),
    truncated: lengths.some((n) => n >= STAFF_REQUEST_LIST_MAX),
  });
}

// ─── "This is me" ────────────────────────────────────────────────────────────

export async function claimWorker(client: SupabaseClient, ctx: AuthContext, p: Row, dbFailure: DbFailure): Promise<Result> {
  if (!isUuid(p.id)) return badRequest('id must be a UUID');
  if (!isUuid(p.workerId)) return badRequest('workerId must be a UUID');
  return answer(
    'claim_worker',
    client.rpc('claim_worker', { p_account_id: ctx.accountId, p_user_id: ctx.userId, p_id: p.id, p_worker_id: p.workerId }),
    dbFailure,
    (data) => ok({ success: true, claim: rowToClaim(asRow(data)) }),
  );
}

export async function cancelWorkerClaim(client: SupabaseClient, ctx: AuthContext, p: Row, dbFailure: DbFailure): Promise<Result> {
  if (!isUuid(p.id)) return badRequest('id must be a UUID');
  return answer(
    'cancel_worker_claim',
    client.rpc('cancel_worker_claim', { p_account_id: ctx.accountId, p_user_id: ctx.userId, p_id: p.id }),
    dbFailure,
    (data) => ok({ success: true, claim: rowToClaim(asRow(data)) }),
  );
}

const readDecision = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);

export async function decideWorkerClaim(client: SupabaseClient, ctx: AuthContext, p: Row, dbFailure: DbFailure): Promise<Result> {
  if (!isUuid(p.id)) return badRequest('id must be a UUID');
  const confirm = readDecision(p.confirm);
  if (confirm === null) return badRequest('confirm must be true or false');
  return answer(
    'decide_worker_claim',
    client.rpc('decide_worker_claim', { p_account_id: ctx.accountId, p_manager_id: ctx.userId, p_id: p.id, p_confirm: confirm }),
    dbFailure,
    (data) => ok({ success: true, claim: rowToClaim(asRow(asRow(data).claim)) }),
  );
}

export async function unlinkWorker(client: SupabaseClient, ctx: AuthContext, p: Row, dbFailure: DbFailure): Promise<Result> {
  if (!isUuid(p.workerId)) return badRequest('workerId must be a UUID');
  return answer(
    'unlink_worker',
    client.rpc('unlink_worker', { p_account_id: ctx.accountId, p_manager_id: ctx.userId, p_worker_id: p.workerId }),
    dbFailure,
    () => ok({ success: true }),
  );
}

// ─── Time off ────────────────────────────────────────────────────────────────

export async function requestTimeOff(client: SupabaseClient, ctx: AuthContext, p: Row, dbFailure: DbFailure): Promise<Result> {
  const input = validateTimeOffRequestInput(p.request);
  if (!input.ok) return badRequest(input.error);
  const { id, startDate, endDate, reason } = input.value;
  return answer(
    'request_time_off',
    client.rpc('request_time_off', { p_account_id: ctx.accountId, p_user_id: ctx.userId, p_id: id, p_start: startDate, p_end: endDate, p_reason: reason }),
    dbFailure,
    (data) => ok({ success: true, request: rowToTimeOffRequest(asRow(data)) }),
  );
}

export async function cancelTimeOffRequest(client: SupabaseClient, ctx: AuthContext, p: Row, dbFailure: DbFailure): Promise<Result> {
  if (!isUuid(p.id)) return badRequest('id must be a UUID');
  return answer(
    'cancel_time_off_request',
    client.rpc('cancel_time_off_request', { p_account_id: ctx.accountId, p_user_id: ctx.userId, p_id: p.id }),
    dbFailure,
    (data) => ok({ success: true, request: rowToTimeOffRequest(asRow(data)) }),
  );
}

/** A shift on the requested days; `removable` = from today on and without clock-ins ("remove" keeps the others). */
type NeedsChoiceShift = { id: string; date: string; templateId: string; status: string; removable: boolean };

/**
 * Approve or decline. Approving over shifts answers `outcome: "needs_choice"`
 * with the shifts (200, nothing changed); the manager sends `shiftAction`
 * ('keep' | 'remove') and the `shiftIds` they were shown.
 */
export async function decideTimeOffRequest(client: SupabaseClient, ctx: AuthContext, p: Row, dbFailure: DbFailure): Promise<Result> {
  if (!isUuid(p.id)) return badRequest('id must be a UUID');
  const approve = readDecision(p.approve);
  if (approve === null) return badRequest('approve must be true or false');
  const note = validateNote(p.note);
  if (!note.ok) return badRequest(note.error);
  const choice = validateShiftChoice(p.shiftAction, p.shiftIds);
  if (!choice.ok) return badRequest(choice.error);
  return answer(
    'decide_time_off_request',
    client.rpc('decide_time_off_request', {
      p_account_id: ctx.accountId,
      p_manager_id: ctx.userId,
      p_id: p.id,
      p_approve: approve,
      p_note: note.value,
      p_shift_action: choice.value?.action ?? null,
      p_shift_ids: choice.value?.shiftIds ?? null,
    }),
    dbFailure,
    (data) => {
      const d = asRow(data);
      return ok({
        success: true,
        outcome: d.outcome,
        request: rowToTimeOffRequest(asRow(d.request)),
        ...(Array.isArray(d.shifts) ? { shifts: d.shifts as NeedsChoiceShift[] } : {}),
        daysOff: typeof d.daysOff === 'number' ? d.daysOff : 0,
        removedShifts: typeof d.removedShifts === 'number' ? d.removedShifts : 0,
        keptShifts: typeof d.keptShifts === 'number' ? d.keptShifts : 0,
      });
    },
  );
}

// ─── Swaps ───────────────────────────────────────────────────────────────────

export async function offerShift(client: SupabaseClient, ctx: AuthContext, p: Row, dbFailure: DbFailure): Promise<Result> {
  const input = validateSwapOfferInput(p.offer);
  if (!input.ok) return badRequest(input.error);
  const { id, rosterId, targetWorkerId, note } = input.value;
  return answer(
    'offer_shift',
    client.rpc('offer_shift', {
      p_account_id: ctx.accountId,
      p_user_id: ctx.userId,
      p_id: id,
      p_roster_id: rosterId,
      p_target_worker_id: targetWorkerId,
      p_note: note,
    }),
    dbFailure,
    (data) => ok({ success: true, swap: rowToSwap(asRow(data)) }),
  );
}

/** A swap function's {outcome, swap}; an expiry is a 409 the app can explain. */
const swapOutcome = (data: unknown): Result => {
  const d = asRow(data);
  const swap = rowToSwap(asRow(d.swap));
  if (d.outcome === 'expired') {
    const code: ServerErrorCode = swap.expiredReason === 'shift_changed' ? 'SWAP_SHIFT_CHANGED' : 'SWAP_STARTED';
    return { status: 409, body: { ...codedError(code), swap } };
  }
  return ok({ success: true, outcome: d.outcome, swap, ...(d.shift ? { shift: asRow(d.shift) } : {}) });
};

export async function respondToSwap(client: SupabaseClient, ctx: AuthContext, p: Row, dbFailure: DbFailure): Promise<Result> {
  if (!isUuid(p.id)) return badRequest('id must be a UUID');
  const accept = readDecision(p.accept);
  if (accept === null) return badRequest('accept must be true or false');
  return answer(
    'respond_to_swap',
    client.rpc('respond_to_swap', { p_account_id: ctx.accountId, p_user_id: ctx.userId, p_id: p.id, p_accept: accept }),
    dbFailure,
    swapOutcome,
  );
}

export async function cancelSwap(client: SupabaseClient, ctx: AuthContext, p: Row, dbFailure: DbFailure): Promise<Result> {
  if (!isUuid(p.id)) return badRequest('id must be a UUID');
  return answer(
    'cancel_swap',
    client.rpc('cancel_swap', { p_account_id: ctx.accountId, p_user_id: ctx.userId, p_id: p.id }),
    dbFailure,
    (data) => ok({ success: true, swap: rowToSwap(asRow(data)) }),
  );
}

export async function decideSwap(client: SupabaseClient, ctx: AuthContext, p: Row, dbFailure: DbFailure): Promise<Result> {
  if (!isUuid(p.id)) return badRequest('id must be a UUID');
  const approve = readDecision(p.approve);
  if (approve === null) return badRequest('approve must be true or false');
  const note = validateNote(p.note);
  if (!note.ok) return badRequest(note.error);
  return answer(
    'decide_swap',
    client.rpc('decide_swap', { p_account_id: ctx.accountId, p_manager_id: ctx.userId, p_id: p.id, p_approve: approve, p_note: note.value }),
    dbFailure,
    swapOutcome,
  );
}
