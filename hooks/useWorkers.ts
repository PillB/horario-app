/**
 * Workers and their weekly availability, loaded from and saved through the
 * secure proxy (services/rosterService.ts). Writes are optimistic: the screen
 * changes at once and goes back, with the server's error returned, when the
 * proxy refuses the write (CHG-088; before, a failed save still showed as
 * saved and was gone on reload).
 */
import { useCallback, useMemo } from 'react';

import { log } from '@/services/logger';
import {
  addAvailabilitySlots,
  deleteAvailability,
  deleteWorker,
  fetchWorkerAvailability,
  fetchWorkers,
  restoreWorker as restoreStoredWorker,
  upsertAvailability,
  upsertWorker,
  type DayOfWeek,
  type DbAvailability,
  type DbWorker,
  type MutationResult,
  type RemoveWorkerResult,
  type UpsertAvailabilityResult,
  type UpsertWorkerResult,
} from '@/services/rosterService';
import { newUuid, validateAvailabilityInput, validateWorkerInput } from '@/utils/schedulingValidation';
import type { WorkerLaborAttributes } from '@/utils/workerLaborValidation';
import type { WorkerContact } from '@/utils/workerContactValidation';
import { judgeRefusedEdit, removeById, restoreAt, upsertById, usePersistedList, type LoadResult } from './usePersistedList';

export type WorkerAvailabilitySlot = {
  /** The stored slot's id (absent only on slots built outside this hook). */
  id?: string;
  day: string;
  from: string;
  to: string;
};

export type WorkerWithAvailability = {
  id: string;
  /** Short human-readable identifier shown in the UI, e.g. "W-1". Derived from list position. */
  displayId: string;
  name: string;
  role: string;
  skills: string[];
  availability: WorkerAvailabilitySlot[];
  birthDate?: string | null;
  nightWorker?: boolean;
  weeklyLimitOptOut?: boolean;
  noFixedHours?: boolean;
  /** Contact (CHG-111): E.164 phone and email, null when not given. */
  phone?: string | null;
  email?: string | null;
  /** Hourly pay (CHG-124), null when not entered or when the reader is not a manager. */
  hourlyRate?: number | null;
  /** The stored row's `updatedAt`, exactly as the server sent it. */
  updatedAt?: string;
};

/** A person removed after they had worked (CHG-110): kept so their past shifts keep a name. */
export type FormerWorker = { id: string; name: string; role: string; archivedAt: string };

export type WorkerPay = { hourlyRate: number | null };

export type WorkerChanges = { name: string; role: string; skills: string[] } & Partial<WorkerLaborAttributes> & Partial<WorkerContact> & Partial<WorkerPay>;

/**
 * An edit's outcome. `alreadySaved`: refused, but the reloaded row already
 * holds these values. `conflictUpdatedAt`: refused with 409 because the row
 * changed elsewhere; the `updatedAt` of the version now stored, which a save
 * sends to replace it.
 */
export type UpdateWorkerResult =
  | { success: true; alreadySaved?: boolean; error?: never }
  | { success: false; error: string; conflictUpdatedAt?: string };

type StoredWorker = Omit<WorkerWithAvailability, 'displayId'> & { archivedAt?: string | null };

const toSlot = (av: DbAvailability): WorkerAvailabilitySlot => ({ id: av.id, day: av.dayOfWeek, from: av.fromTime, to: av.toTime });

const toStoredWorker = (db: DbWorker, availability: WorkerAvailabilitySlot[]): StoredWorker => ({
  id: db.id,
  name: db.name,
  role: db.role,
  skills: db.skills ?? [],
  birthDate: db.birthDate ?? null,
  nightWorker: db.nightWorker ?? false,
  weeklyLimitOptOut: db.weeklyLimitOptOut ?? false,
  noFixedHours: db.noFixedHours ?? false,
  phone: db.phone ?? null,
  email: db.email ?? null,
  hourlyRate: db.hourlyRate ?? null,
  availability,
  ...(db.updatedAt ? { updatedAt: db.updatedAt } : {}),
  ...(db.archivedAt ? { archivedAt: db.archivedAt } : {}),
});

const loadWorkers = async (): Promise<LoadResult<StoredWorker>> => {
  // Former staff too: their past shifts on the roster need a name (CHG-110).
  const [workers, availability] = await Promise.all([fetchWorkers({ includeFormer: true }), fetchWorkerAvailability()]);
  if (!workers.ok) return workers;
  if (!availability.ok) return availability;
  const slots = new Map<string, WorkerAvailabilitySlot[]>();
  availability.data.forEach((av) => slots.set(av.workerId, [...(slots.get(av.workerId) ?? []), toSlot(av)]));
  log.debug('WORKER', 'Workers loaded', { count: workers.data.length });
  return {
    ok: true,
    data: workers.data.map((w) => toStoredWorker(w, slots.get(w.id) ?? [])),
    truncated: workers.truncated || availability.truncated,
  };
};

const withSlots = (items: StoredWorker[], workerId: string, change: (slots: WorkerAvailabilitySlot[]) => WorkerAvailabilitySlot[]) =>
  items.map((w) => (w.id === workerId ? { ...w, availability: change(w.availability) } : w));

/** `accountId` only names the tenant (a new one reloads); the proxy takes it from the session. */
export const useWorkers = (accountId: string) => {
  const list = usePersistedList<StoredWorker>(accountId, loadWorkers);
  const { items, write, refresh, getItems } = list;

  // The team: the people who can be scheduled. Former staff are listed apart.
  const workers = useMemo<WorkerWithAvailability[]>(
    () => items.filter((w) => !w.archivedAt).map(({ archivedAt: _archived, ...w }, i) => ({ ...w, displayId: `W-${i + 1}` })),
    [items],
  );
  const formerWorkers = useMemo<FormerWorker[]>(
    () =>
      items
        .flatMap((w) => (w.archivedAt ? [{ id: w.id, name: w.name, role: w.role, archivedAt: w.archivedAt }] : []))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [items],
  );

  const addWorker = useCallback(
    async (name: string, role: string, skills: string[], labor?: Partial<WorkerLaborAttributes> & Partial<WorkerContact> & Partial<WorkerPay>): Promise<UpsertWorkerResult> => {
      const checked = validateWorkerInput({ id: newUuid(), name, role, skills, ...labor });
      if (!checked.ok) return { success: false, error: checked.error };
      const input = { ...checked.value, id: checked.value.id as string, accountId };
      const optimistic = toStoredWorker(input, []);
      const result = await write({
        id: input.id,
        apply: (prev) => [...prev, optimistic],
        commit: () => upsertWorker(input),
        rollback: (prev) => removeById(prev, input.id),
        reconcile: (prev, r) => (r.success ? upsertById(prev, toStoredWorker(r.worker, prev.find((w) => w.id === r.worker.id)?.availability ?? [])) : prev),
      });
      if (result.success) log.info('WORKER', 'Worker added', { workerId: input.id, skillCount: skills.length });
      else log.warn('WORKER', 'Worker add rolled back', { workerId: input.id, reason: result.error });
      return result;
    },
    [accountId, write],
  );

  /**
   * Saves new values for an existing worker; labor fields left out keep their stored value.
   * `ifUpdatedAt` is the row's `updatedAt` as the edit form read it (when Edit was
   * pressed); without it, the one in the list now. The server refuses (409) a row changed since.
   */
  const updateWorker = useCallback(
    async (id: string, changes: WorkerChanges, ifUpdatedAt?: string): Promise<UpdateWorkerResult> => {
      const previous = items.find((w) => w.id === id);
      if (!previous) return { success: false, error: 'Worker not found' };
      const checked = validateWorkerInput({ ...changes, id });
      if (!checked.ok) return { success: false, error: checked.error };
      const input = { ...checked.value, id, accountId };
      const sentUpdatedAt = ifUpdatedAt ?? previous.updatedAt;
      const result = await write({
        id,
        apply: (prev) => prev.map((w) => (w.id === id ? { ...w, ...checked.value, id } : w)),
        // Saves only while the stored row is still the one this list read.
        commit: () => upsertWorker(input, sentUpdatedAt),
        rollback: (prev) => prev.map((w) => (w.id === id ? previous : w)),
        reconcile: (prev, r) => (r.success ? prev.map((w) => (w.id === id ? toStoredWorker(r.worker, w.availability) : w)) : prev),
        reloadOnFailure: false,
      });
      if (result.success) return { success: true };
      log.warn('WORKER', 'Worker update rolled back', { workerId: id, reason: result.error });
      const { id: _id, ...wanted } = checked.value;
      const outcome = judgeRefusedEdit(await refresh(), getItems(), id, wanted, result.status, sentUpdatedAt);
      if (outcome.kind === 'saved') return { success: true, alreadySaved: true };
      if (outcome.kind === 'conflict') return { success: false, error: result.error, conflictUpdatedAt: outcome.row.updatedAt };
      return { success: false, error: result.error };
    },
    [accountId, getItems, items, refresh, write],
  );

  /**
   * Removes a person from the team. Without `withShifts` the proxy refuses
   * (409) while shifts reference them. With it (the manager confirmed) their
   * shifts from today on go and earlier ones stay; a person left with past
   * shifts comes back as former staff, without availability (CHG-110).
   */
  const removeWorker = useCallback(
    async (id: string, options: { withShifts?: boolean } = {}): Promise<RemoveWorkerResult> => {
      const index = items.findIndex((w) => w.id === id);
      if (index === -1) return { success: false, error: 'Worker not found' };
      const previous = items[index];
      const result = await write({
        id,
        apply: (prev) => removeById(prev, id),
        commit: () => deleteWorker(id, options),
        rollback: (prev) => restoreAt(prev, previous, index),
        reconcile: (prev, r) =>
          r.success && r.outcome === 'archived'
            ? upsertById(prev, { ...previous, availability: [], archivedAt: new Date().toISOString() })
            : prev,
      });
      if (!result.success) log.warn('WORKER', 'Worker delete rolled back', { workerId: id, reason: result.error });
      return result;
    },
    [items, write],
  );

  /** Brings a former person back to the team; refused (402) when the plan's people limit has no room. */
  const restoreWorker = useCallback(
    async (id: string): Promise<MutationResult> => {
      const previous = items.find((w) => w.id === id);
      if (!previous?.archivedAt) return { success: false, error: 'Worker not found' };
      const result = await write({
        id,
        apply: (prev) => prev.map((w) => (w.id === id ? { ...w, archivedAt: null } : w)),
        commit: () => restoreStoredWorker(id),
        rollback: (prev) => prev.map((w) => (w.id === id ? previous : w)),
        reconcile: (prev, r) => (r.success ? prev.map((w) => (w.id === id ? toStoredWorker(r.worker, w.availability) : w)) : prev),
      });
      if (!result.success) log.warn('WORKER', 'Worker restore rolled back', { workerId: id, reason: result.error });
      return result.success ? { success: true } : { success: false, error: result.error, ...(result.status !== undefined ? { status: result.status } : {}) };
    },
    [items, write],
  );

  const addAvailability = useCallback(
    async (workerId: string, day: DayOfWeek, from: string, to: string): Promise<UpsertAvailabilityResult> => {
      const checked = validateAvailabilityInput({ id: newUuid(), workerId, dayOfWeek: day, fromTime: from, toTime: to });
      if (!checked.ok) return { success: false, error: checked.error };
      const input = { ...checked.value, id: checked.value.id as string, accountId };
      const result = await write({
        id: workerId,
        apply: (prev) => withSlots(prev, workerId, (slots) => [...slots, { id: input.id, day, from, to }]),
        commit: () => upsertAvailability(input),
        rollback: (prev) => withSlots(prev, workerId, (slots) => slots.filter((s) => s.id !== input.id)),
        reconcile: (prev, r) =>
          r.success
            ? withSlots(prev, workerId, (slots) => [...slots.filter((s) => s.id !== input.id && s.id !== r.availability.id), toSlot(r.availability)])
            : prev,
      });
      if (result.success) log.info('WORKER', 'Availability added', { workerId, day });
      else log.warn('WORKER', 'Availability add rolled back', { workerId, reason: result.error });
      return result;
    },
    [accountId, write],
  );

  /**
   * Adds the same hours on several days for one worker in one request: all days
   * are stored or none (F-5, CHG-109). Before, one request per day: a refused
   * day left the others saved, and the form was changed after each answer.
   */
  const addAvailabilityDays = useCallback(
    async (workerId: string, days: DayOfWeek[], from: string, to: string): Promise<MutationResult> => {
      const inputs: (DbAvailability & { id: string })[] = [];
      for (const day of days) {
        const checked = validateAvailabilityInput({ id: newUuid(), workerId, dayOfWeek: day, fromTime: from, toTime: to });
        if (!checked.ok) return { success: false, error: checked.error };
        inputs.push({ ...checked.value, id: checked.value.id as string, accountId });
      }
      if (inputs.length === 0) return { success: false, error: 'Choose at least one day' };
      const ids = new Set(inputs.map((s) => s.id));
      const result = await write({
        id: workerId,
        apply: (prev) => withSlots(prev, workerId, (slots) => [...slots, ...inputs.map((s) => ({ id: s.id, day: s.dayOfWeek, from, to }))]),
        commit: () => addAvailabilitySlots(inputs),
        rollback: (prev) => withSlots(prev, workerId, (slots) => slots.filter((s) => !s.id || !ids.has(s.id))),
        reconcile: (prev, r) =>
          r.success
            ? withSlots(prev, workerId, (slots) => {
                // A replay may answer with rows the list already shows (stored by the lost first attempt).
                const answered = new Set(r.availability.map((a) => a.id));
                return [...slots.filter((s) => !s.id || (!ids.has(s.id) && !answered.has(s.id))), ...r.availability.map(toSlot)];
              })
            : prev,
      });
      if (result.success) log.info('WORKER', 'Availability added', { workerId, days: days.length });
      else log.warn('WORKER', 'Availability add rolled back', { workerId, reason: result.error });
      return result.success ? { success: true } : { success: false, error: result.error, ...('status' in result && result.status !== undefined ? { status: result.status } : {}) };
    },
    [accountId, write],
  );

  const removeAvailability = useCallback(
    async (workerId: string, slotId: string): Promise<MutationResult> => {
      const worker = items.find((w) => w.id === workerId);
      const index = worker?.availability.findIndex((s) => s.id === slotId) ?? -1;
      if (!worker || index === -1) return { success: false, error: 'Availability not found' };
      const previous = worker.availability[index];
      const result = await write({
        id: workerId,
        apply: (prev) => withSlots(prev, workerId, (slots) => slots.filter((s) => s.id !== slotId)),
        commit: () => deleteAvailability(slotId),
        rollback: (prev) =>
          withSlots(prev, workerId, (slots) => {
            if (slots.some((s) => s.id === slotId)) return slots;
            const next = slots.slice();
            next.splice(Math.min(index, next.length), 0, previous);
            return next;
          }),
      });
      if (!result.success) log.warn('WORKER', 'Availability delete rolled back', { workerId, reason: result.error });
      return result;
    },
    [items, write],
  );

  return {
    workers,
    /** People removed after they had worked, by name (CHG-110). */
    formerWorkers,
    loading: list.loading,
    /** True once a load has succeeded for this tenant. */
    loaded: list.loaded,
    /** The last load's error (the list keeps its previous rows). */
    error: list.error,
    /** More rows than the client reads (LIST_MAX_PAGES pages). */
    truncated: list.truncated,
    addWorker,
    updateWorker,
    removeWorker,
    restoreWorker,
    addAvailability,
    addAvailabilityDays,
    removeAvailability,
    refresh: list.refresh,
  };
};
