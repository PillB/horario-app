/**
 * Staff requests (CHG-111): the shared types, input checks and state machines
 * of "This is me" claims, time-off requests and shift swaps.
 *
 * The database decides every transition (supabase/migrations/
 * 20261130000118_staff_requests.sql); these tables mirror it so the app shows
 * only the buttons a transition exists for, and the proxy refuses a malformed
 * request before it reaches the database. Diagrams:
 * docs/architecture/features/staff-requests.md.
 */
import { isDateKey } from '@/utils/dateKeys';
import { isUuid } from '@/utils/schedulingValidation';

// ─── States ──────────────────────────────────────────────────────────────────

export const CLAIM_STATUSES = ['pending', 'confirmed', 'rejected', 'cancelled', 'revoked'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const TIME_OFF_REQUEST_STATUSES = ['pending', 'approved', 'declined', 'cancelled'] as const;
export type TimeOffRequestStatus = (typeof TIME_OFF_REQUEST_STATUSES)[number];

export const SWAP_STATUSES = ['offered', 'accepted', 'approved', 'declined', 'refused', 'cancelled', 'expired'] as const;
export type SwapStatus = (typeof SWAP_STATUSES)[number];

/** States a request can still leave. */
export const OPEN_SWAP_STATUSES: readonly SwapStatus[] = ['offered', 'accepted'];

// ─── Rows as the proxy sends them ────────────────────────────────────────────

export type WorkerClaim = {
  id: string;
  workerId: string;
  userId: string;
  status: ClaimStatus;
  createdAt: string;
  decidedAt: string | null;
};

export type TimeOffRequest = {
  id: string;
  workerId: string;
  requestedBy: string;
  startDate: string;
  endDate: string;
  reason: string;
  status: TimeOffRequestStatus;
  managerNote: string;
  shiftAction: 'keep' | 'remove' | null;
  createdAt: string;
  decidedAt: string | null;
};

export type ShiftSwapRequest = {
  id: string;
  rosterId: string;
  fromWorkerId: string;
  requestedBy: string;
  /** null: offered to anyone with the shift's role. */
  targetWorkerId: string | null;
  takerWorkerId: string | null;
  shiftDate: string;
  shiftTemplateId: string;
  shiftLocation: string;
  note: string;
  managerNote: string;
  status: SwapStatus;
  /** Why it closed: the shift started, it changed before approval, or a person in it left the team (20261130000120). */
  expiredReason: 'started' | 'shift_changed' | 'person_left' | null;
  createdAt: string;
  decidedAt: string | null;
};

/** Who is asking: from the proxy's whoAmI. */
export type Viewer = {
  userId: string;
  /** The tenant the server acts on; absent from servers before CHG-112. */
  accountId?: string;
  canManage: boolean;
  /** The person on the team this user is (confirmed link), or null. */
  worker: { id: string; name: string; role: string; archived: boolean } | null;
  /** The user's open claim, if any. */
  claim: WorkerClaim | null;
};

// ─── Input checks (client and proxy) ─────────────────────────────────────────

export const REQUEST_TEXT_MAX = 200;
/** A time-off request covers at most this many days (the database's check). */
export const TIME_OFF_MAX_DAYS = 62;

type Check<T> = { ok: true; value: T } | { ok: false; error: string };

const dayNumber = (key: string): number => Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))) / 86_400_000;

/** Days from start to end inclusive; 0 or less when end is before start. */
export const daysInRange = (startDate: string, endDate: string): number => dayNumber(endDate) - dayNumber(startDate) + 1;

const readText = (value: unknown, field: string): Check<string> => {
  if (value === undefined || value === null) return { ok: true, value: '' };
  if (typeof value !== 'string') return { ok: false, error: `${field} must be text` };
  const text = value.trim();
  return text.length > REQUEST_TEXT_MAX
    ? { ok: false, error: `${field} must be at most ${REQUEST_TEXT_MAX} characters` }
    : { ok: true, value: text };
};

export type TimeOffRequestInput = { id: string; startDate: string; endDate: string; reason: string };

/** A time-off request as typed: a client id, real dates, end on or after start, at most 62 days. */
export function validateTimeOffRequestInput(raw: unknown): Check<TimeOffRequestInput> {
  if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'request is required' };
  const r = raw as Record<string, unknown>;
  if (!isUuid(r.id)) return { ok: false, error: 'id must be a UUID' };
  if (typeof r.startDate !== 'string' || !isDateKey(r.startDate)) return { ok: false, error: 'startDate must be a real YYYY-MM-DD date' };
  if (typeof r.endDate !== 'string' || !isDateKey(r.endDate)) return { ok: false, error: 'endDate must be a real YYYY-MM-DD date' };
  const days = daysInRange(r.startDate, r.endDate);
  if (days < 1) return { ok: false, error: 'endDate must be on or after startDate' };
  if (days > TIME_OFF_MAX_DAYS) return { ok: false, error: `a request covers at most ${TIME_OFF_MAX_DAYS} days` };
  const reason = readText(r.reason, 'reason');
  if (!reason.ok) return reason;
  return { ok: true, value: { id: r.id, startDate: r.startDate, endDate: r.endDate, reason: reason.value } };
}

export type SwapOfferInput = { id: string; rosterId: string; targetWorkerId: string | null; note: string };

export function validateSwapOfferInput(raw: unknown): Check<SwapOfferInput> {
  if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'offer is required' };
  const r = raw as Record<string, unknown>;
  if (!isUuid(r.id)) return { ok: false, error: 'id must be a UUID' };
  if (!isUuid(r.rosterId)) return { ok: false, error: 'rosterId must be a UUID' };
  if (r.targetWorkerId !== undefined && r.targetWorkerId !== null && !isUuid(r.targetWorkerId)) {
    return { ok: false, error: 'targetWorkerId must be a UUID or empty' };
  }
  const note = readText(r.note, 'note');
  if (!note.ok) return note;
  return { ok: true, value: { id: r.id, rosterId: r.rosterId, targetWorkerId: (r.targetWorkerId as string | null | undefined) ?? null, note: note.value } };
}

export const validateNote = (value: unknown): Check<string> => readText(value, 'note');

export type ShiftChoice = { action: 'keep' | 'remove'; shiftIds: string[] } | null;

/** The manager's answer to "this person has shifts on those days": keep or remove, with the shifts they saw. */
export function validateShiftChoice(action: unknown, shiftIds: unknown): Check<ShiftChoice> {
  if (action === undefined || action === null) return { ok: true, value: null };
  if (action !== 'keep' && action !== 'remove') return { ok: false, error: 'shiftAction must be keep or remove' };
  if (!Array.isArray(shiftIds) || shiftIds.length > 100 || !shiftIds.every(isUuid)) {
    return { ok: false, error: 'shiftIds must be a list of up to 100 shift ids' };
  }
  return { ok: true, value: { action, shiftIds: shiftIds as string[] } };
}

// ─── State machines: which events a viewer may fire ──────────────────────────

export type ClaimEvent = 'confirm' | 'reject' | 'cancel';
export type TimeOffEvent = 'approve' | 'decline' | 'cancel';
export type SwapEvent = 'accept' | 'refuse' | 'cancel' | 'approve' | 'decline';

/** Mirrors decide_worker_claim / cancel_worker_claim. */
export function claimEvents(claim: WorkerClaim, viewer: Pick<Viewer, 'userId' | 'canManage'>): ClaimEvent[] {
  if (claim.status !== 'pending') return [];
  const events: ClaimEvent[] = [];
  if (viewer.canManage) events.push('confirm', 'reject');
  if (claim.userId === viewer.userId) events.push('cancel');
  return events;
}

/** Mirrors decide_time_off_request / cancel_time_off_request. */
export function timeOffEvents(request: TimeOffRequest, viewer: Pick<Viewer, 'userId' | 'canManage'>): TimeOffEvent[] {
  if (request.status !== 'pending') return [];
  const events: TimeOffEvent[] = [];
  if (viewer.canManage) events.push('approve', 'decline');
  if (request.requestedBy === viewer.userId) events.push('cancel');
  return events;
}

/**
 * Mirrors respond_to_swap / cancel_swap / decide_swap. `shiftRole` is the role
 * of the offered shift's template (an open offer is for that role only).
 * The database re-checks everything (day off, overlap, the shift unchanged).
 */
export function swapEvents(swap: ShiftSwapRequest, viewer: Viewer, shiftRole: string | null): SwapEvent[] {
  const events: SwapEvent[] = [];
  const me = viewer.worker && !viewer.worker.archived ? viewer.worker : null;
  if (swap.status === 'offered' && me && me.id !== swap.fromWorkerId) {
    if (swap.targetWorkerId === me.id) events.push('accept', 'refuse');
    else if (swap.targetWorkerId === null && shiftRole !== null && me.role === shiftRole) events.push('accept');
  }
  if (OPEN_SWAP_STATUSES.includes(swap.status) && swap.requestedBy === viewer.userId) events.push('cancel');
  if (viewer.canManage) {
    if (swap.status === 'accepted') events.push('approve');
    if (OPEN_SWAP_STATUSES.includes(swap.status)) events.push('decline');
  }
  return events;
}

/** Requests waiting for a manager: claims and time off pending, swaps accepted by a coworker. */
export function pendingForManager(lists: { claims: readonly WorkerClaim[]; timeOff: readonly TimeOffRequest[]; swaps: readonly ShiftSwapRequest[] }): number {
  return (
    lists.claims.filter((c) => c.status === 'pending').length +
    lists.timeOff.filter((r) => r.status === 'pending').length +
    lists.swaps.filter((s) => s.status === 'accepted').length
  );
}
