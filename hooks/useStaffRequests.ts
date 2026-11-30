/**
 * useStaffRequests (CHG-111): who the signed-in user is on the team, the
 * staff requests they may see, and one function per event of the claim,
 * time-off and swap state machines (utils/staffRequests.ts).
 *
 * The server decides every transition, so nothing is applied optimistically:
 * each event is sent, then the lists reload (also after a refusal, which may
 * mean the request changed meanwhile). A new request carries a client id kept
 * until it is saved, so a retry after a lost answer is the same request.
 * Loads are guarded by a request id: an older answer never overwrites a newer one.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import * as api from '@/services/staffRequestService';
import type { StaffRequestLists, TimeOffDecision } from '@/services/staffRequestService';
import { newUuid } from '@/utils/schedulingValidation';
import { pendingForManager, type Viewer } from '@/utils/staffRequests';

const EMPTY: StaffRequestLists = { claims: [], timeOff: [], swaps: [], truncated: false };

type Options = {
  /** Called after a decision that changed the roster or days off, so the screen reloads them. */
  onScheduleChanged?: () => void;
};

/** The client id of a new request, the same until it is saved (then the slot is cleared). */
export function clientIdFor(ids: Map<string, string>, slot: string): string {
  const existing = ids.get(slot);
  if (existing) return existing;
  const id = newUuid();
  ids.set(slot, id);
  return id;
}

type Outcome = { success: true } | { success: false; error: string };

export function useStaffRequests({ onScheduleChanged }: Options = {}) {
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [lists, setLists] = useState<StaffRequestLists>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const requestId = useRef(0);
  const clientIds = useRef(new Map<string, string>());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    const [who, list] = await Promise.all([api.fetchViewer(), api.fetchStaffRequests()]);
    if (!mounted.current || id !== requestId.current) return;
    setLoading(false);
    if (!who.ok || !list.ok) {
      setLoadError(!who.ok ? who.error : (list as { error: string }).error);
      return;
    }
    setLoadError(null);
    setViewer(who.data);
    setLists(list.data);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Sends one event; shows its refusal; reloads either way. */
  const send = useCallback(
    async <R extends { success: boolean; error?: string }>(key: string, call: () => Promise<R>, changesSchedule: (r: R) => boolean = () => false): Promise<R> => {
      setBusy(key);
      setActionError(null);
      const result = await call();
      if (!mounted.current) return result;
      setBusy(null);
      if (!result.success) setActionError(result.error ?? null);
      else if (changesSchedule(result)) onScheduleChanged?.();
      void reload();
      return result;
    },
    [onScheduleChanged, reload],
  );


  const claimMe = useCallback(
    async (workerId: string): Promise<Outcome> => {
      const slot = `claim:${workerId}`;
      const r = await send(slot, () => api.claimWorker(clientIdFor(clientIds.current, slot), workerId));
      if (r.success) clientIds.current.delete(slot);
      return r;
    },
    [send],
  );

  const askTimeOff = useCallback(
    async (startDate: string, endDate: string, reason: string): Promise<Outcome> => {
      const slot = `timeoff:${startDate}:${endDate}`;
      const r = await send(slot, () => api.requestTimeOff({ id: clientIdFor(clientIds.current, slot), startDate, endDate, reason }));
      if (r.success) clientIds.current.delete(slot);
      return r;
    },
    [send],
  );

  const offerShift = useCallback(
    async (rosterId: string, targetWorkerId: string | null, note: string): Promise<Outcome> => {
      const slot = `offer:${rosterId}:${targetWorkerId ?? 'any'}`;
      const r = await send(slot, () => api.offerShift({ id: clientIdFor(clientIds.current, slot), rosterId, targetWorkerId, note }));
      if (r.success) clientIds.current.delete(slot);
      return r;
    },
    [send],
  );

  const decideTimeOff = useCallback(
    (id: string, approve: boolean, note: string, choice?: { action: 'keep' | 'remove'; shiftIds: string[] }) =>
      send<({ success: true } & TimeOffDecision) | { success: false; error: string; status?: number }>(
        id,
        () => api.decideTimeOffRequest(id, approve, note, choice),
        // "needs_choice" changed nothing; a decline writes no day off.
        (r) => r.success && r.outcome === 'approved',
      ),
    [send],
  );

  const actions = useMemo(
    () => ({
      claimMe,
      askTimeOff,
      offerShift,
      decideTimeOff,
      cancelClaim: (id: string) => send(id, () => api.cancelWorkerClaim(id)),
      decideClaim: (id: string, confirm: boolean) => send(id, () => api.decideWorkerClaim(id, confirm)),
      unlink: (workerId: string) => send(workerId, () => api.unlinkWorker(workerId)),
      cancelTimeOff: (id: string) => send(id, () => api.cancelTimeOffRequest(id)),
      respond: (id: string, accept: boolean) => send(id, () => api.respondToSwap(id, accept)),
      cancelSwap: (id: string) => send(id, () => api.cancelSwap(id)),
      decideSwap: (id: string, approve: boolean, note: string) => send(id, () => api.decideSwap(id, approve, note), () => approve),
    }),
    [askTimeOff, claimMe, decideTimeOff, offerShift, send],
  );

  const pendingCount = viewer?.canManage ? pendingForManager(lists) : 0;

  return { viewer, ...lists, loading, loadError, actionError, busy, pendingCount, reload, ...actions };
}

export type StaffRequestsState = ReturnType<typeof useStaffRequests>;
