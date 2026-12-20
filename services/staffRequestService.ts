/**
 * Staff requests through the secure proxy (CHG-111): who am I, the lists, and
 * one call per event of the claim, time-off and swap state machines
 * (utils/staffRequests.ts). Every write returns `{ success: false, error,
 * status }` on a refusal, with the server's sentence in the user's language.
 */
import { coalesceRead } from '@/services/readCoalescer';
import { mutate, proxyPost } from '@/services/rosterService';
import type { ShiftSwapRequest, TimeOffRequest, Viewer, WorkerClaim } from '@/utils/staffRequests';

/** A person on the team linked to a signed-in user; listed for a manager whatever the link's age. */
export type WorkerLink = { workerId: string; userId: string };

export type StaffRequestLists = { claims: WorkerClaim[]; timeOff: TimeOffRequest[]; swaps: ShiftSwapRequest[]; links: WorkerLink[]; truncated: boolean };

export type Loaded<T> = { ok: true; data: T } | { ok: false; error: string };

const messageOf = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

/** Screens that mount several viewer-gated cards in one commit share one request (readCoalescer, CHG-147). */
export function fetchViewer(): Promise<Loaded<Viewer>> {
  return coalesceRead('whoAmI', async () => {
    try {
      return { ok: true as const, data: await proxyPost<Viewer>({ action: 'whoAmI' }) };
    } catch (err) {
      return { ok: false as const, error: messageOf(err, 'Unable to load your account') };
    }
  });
}

export async function fetchStaffRequests(): Promise<Loaded<StaffRequestLists>> {
  try {
    const r = await proxyPost<Partial<StaffRequestLists>>({ action: 'listStaffRequests' });
    return { ok: true, data: { claims: r.claims ?? [], timeOff: r.timeOff ?? [], swaps: r.swaps ?? [], links: r.links ?? [], truncated: r.truncated === true } };
  } catch (err) {
    return { ok: false, error: messageOf(err, 'Unable to load requests') };
  }
}

export type WriteResult<T = Record<string, never>> = ({ success: true } & T) | { success: false; error: string; status?: number };

export const claimWorker = (id: string, workerId: string) =>
  mutate<{ claim: WorkerClaim }>({ action: 'claimWorker', id, workerId }, 'Unable to send your request');

export const cancelWorkerClaim = (id: string) => mutate<{ claim: WorkerClaim }>({ action: 'cancelWorkerClaim', id }, 'Unable to cancel the request');

export const decideWorkerClaim = (id: string, confirm: boolean) =>
  mutate<{ claim: WorkerClaim }>({ action: 'decideWorkerClaim', id, confirm }, 'Unable to save the decision');

export const unlinkWorker = (workerId: string) => mutate({ action: 'unlinkWorker', workerId }, 'Unable to remove the link');

export const requestTimeOff = (request: { id: string; startDate: string; endDate: string; reason: string }) =>
  mutate<{ request: TimeOffRequest }>({ action: 'requestTimeOff', request }, 'Unable to send the request');

export const cancelTimeOffRequest = (id: string) =>
  mutate<{ request: TimeOffRequest }>({ action: 'cancelTimeOffRequest', id }, 'Unable to cancel the request');

/**
 * A shift on the requested days, as decide_time_off_request lists it. `removable`: from the
 * business's today on and without clock-ins; "remove" keeps the others (past work is the record).
 */
export type ConflictingShift = { id: string; date: string; templateId: string; status: string; removable: boolean };

export type TimeOffDecision = {
  outcome: 'approved' | 'declined' | 'needs_choice';
  request: TimeOffRequest;
  shifts?: ConflictingShift[];
  daysOff: number;
  removedShifts: number;
  /** Shifts on those days left in place: all of them on "keep", the past or attended ones on "remove". */
  keptShifts: number;
};

export const decideTimeOffRequest = (
  id: string,
  approve: boolean,
  note: string,
  choice?: { action: 'keep' | 'remove'; shiftIds: string[] },
) =>
  mutate<TimeOffDecision>(
    { action: 'decideTimeOffRequest', id, approve, note, ...(choice ? { shiftAction: choice.action, shiftIds: choice.shiftIds } : {}) },
    'Unable to save the decision',
  );

export const offerShift = (offer: { id: string; rosterId: string; targetWorkerId: string | null; note: string }) =>
  mutate<{ swap: ShiftSwapRequest }>({ action: 'offerShift', offer }, 'Unable to offer the shift');

export const respondToSwap = (id: string, accept: boolean) =>
  mutate<{ swap: ShiftSwapRequest }>({ action: 'respondToSwap', id, accept }, 'Unable to send your answer');

export const cancelSwap = (id: string) => mutate<{ swap: ShiftSwapRequest }>({ action: 'cancelSwap', id }, 'Unable to cancel the offer');

export const decideSwap = (id: string, approve: boolean, note: string) =>
  mutate<{ swap: ShiftSwapRequest }>({ action: 'decideSwap', id, approve, note }, 'Unable to save the decision');
