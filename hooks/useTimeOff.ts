/**
 * Days off: one-off dates a worker cannot work, loaded from and saved through
 * the secure proxy (`worker_time_off`, CHG-098). Before, they lived in the
 * device's storage only, so a second device never saw them.
 *
 * Days off an earlier version saved on this device are uploaded once, the
 * first time the stored list loads, in one request for every worker (all or
 * none, CHG-110); an entry is removed from the device only after the server
 * accepted it.
 *
 * A new day off carries a client id, kept until its save succeeds, so a retry
 * after a lost answer is the same row (CHG-110).
 */
import { useCallback, useEffect, useRef } from 'react';

import { clearStoredExceptions, readStoredExceptions } from '@/hooks/useAvailabilityGrid';
import { log } from '@/services/logger';
import {
  deleteTimeOff,
  fetchTimeOff,
  importTimeOff,
  upsertTimeOff,
  type DbTimeOff,
  type MutationResult,
  type UpsertTimeOffResult,
} from '@/services/rosterService';
import { isDateKey } from '@/utils/dateKeys';
import { newUuid } from '@/utils/schedulingValidation';
import { removeById, restoreAt, usePersistedList } from './usePersistedList';

export type TimeOff = Pick<DbTimeOff, 'id' | 'workerId' | 'date' | 'reason'>;

const toTimeOff = (row: DbTimeOff): TimeOff => ({ id: row.id, workerId: row.workerId, date: row.date, reason: row.reason });

const loadTimeOff = async () => {
  const result = await fetchTimeOff();
  return result.ok ? { ok: true as const, data: result.data.map(toTimeOff), truncated: result.truncated } : result;
};

const byDate = (a: TimeOff, b: TimeOff) => a.date.localeCompare(b.date);

/**
 * Stored days off on any of `dates` (one filtered read per date, in parallel); an error when
 * any date could not be read, so a failed read never looks like "nobody is off".
 */
export const fetchDaysOffOn = async (
  dates: readonly string[],
): Promise<{ ok: true; daysOff: { workerId: string; date: string }[] } | { ok: false; error: string }> => {
  const results = await Promise.all([...new Set(dates)].map((date) => fetchTimeOff(date)));
  const failed = results.find((r) => !r.ok);
  if (failed && !failed.ok) return { ok: false, error: failed.error };
  return { ok: true, daysOff: results.flatMap((r) => (r.ok ? r.data.map((row) => ({ workerId: row.workerId, date: row.date })) : [])) };
};

/** `workerIds` are the stored workers: their device-only days off are uploaded once. */
export const useTimeOff = (accountId: string, workerIds: readonly string[]) => {
  const list = usePersistedList<TimeOff>(accountId, loadTimeOff);
  const { items, write, loaded } = list;
  /** Client ids of new days off not saved yet, by worker and date: a retry sends the same id. */
  const pendingIdsRef = useRef(new Map<string, string>());

  const addTimeOff = useCallback(
    async (workerId: string, date: string, reason: string): Promise<UpsertTimeOffResult> => {
      if (!isDateKey(date)) return { success: false, error: 'date must be a real YYYY-MM-DD date' };
      const text = reason.trim();
      const existing = items.find((item) => item.workerId === workerId && item.date === date);
      const slot = `${workerId}|${date}`;
      const id = existing?.id ?? pendingIdsRef.current.get(slot) ?? newUuid();
      if (!existing) pendingIdsRef.current.set(slot, id);
      const optimistic: TimeOff = { id, workerId, date, reason: text };
      const result = await write({
        id: optimistic.id,
        apply: (prev) => [...prev.filter((item) => item.id !== optimistic.id), optimistic].sort(byDate),
        commit: () => upsertTimeOff({ id, workerId, date, reason: text }),
        rollback: (prev) => (existing ? prev.map((item) => (item.id === optimistic.id ? existing : item)) : removeById(prev, optimistic.id)),
        reconcile: (prev, r) =>
          r.success
            ? [...prev.filter((item) => item.id !== optimistic.id && item.id !== r.timeOff.id), toTimeOff(r.timeOff)].sort(byDate)
            : prev,
      });
      if (result.success) pendingIdsRef.current.delete(slot);
      else log.warn('WORKER', 'Day off save rolled back', { workerId, reason: result.error });
      return result;
    },
    [items, write],
  );

  const removeTimeOff = useCallback(
    async (id: string): Promise<MutationResult> => {
      const index = items.findIndex((item) => item.id === id);
      if (index === -1) return { success: false, error: 'Day off not found' };
      const previous = items[index];
      const result = await write({
        id,
        apply: (prev) => removeById(prev, id),
        commit: () => deleteTimeOff(id),
        rollback: (prev) => restoreAt(prev, previous, index),
      });
      if (!result.success) log.warn('WORKER', 'Day off delete rolled back', { id, reason: result.error });
      return result;
    },
    [items, write],
  );

  // One upload per worker per mount of the days this device still holds.
  const migratedRef = useRef(new Set<string>());
  const refresh = list.refresh;
  useEffect(() => {
    if (!loaded) return;
    const pending = workerIds.filter((id) => !migratedRef.current.has(id));
    if (pending.length === 0) return;
    pending.forEach((id) => migratedRef.current.add(id));
    void (async () => {
      // Every worker's device days off in one request: all are saved or none.
      const found = await Promise.all(pending.map(async (workerId) => ({ workerId, stored: await readStoredExceptions(workerId) })));
      const byDay = new Map<string, { id: string; workerId: string; date: string; reason: string }>();
      for (const { workerId, stored } of found) {
        for (const e of stored) {
          // One day off per worker and date: a repeated date on the device keeps its last reason.
          if (isDateKey(e.date)) byDay.set(`${workerId}|${e.date}`, { id: newUuid(), workerId, date: e.date, reason: (e.reason ?? '').trim().slice(0, 200) });
        }
      }
      const rows = [...byDay.values()];
      if (rows.length === 0) return;
      const result = await importTimeOff(rows);
      if (!result.success) {
        // Kept on the device; the next mount tries again.
        log.warn('WORKER', 'Device days off not uploaded', { count: rows.length, reason: result.error });
        return;
      }
      await Promise.all(found.filter((f) => f.stored.length > 0).map((f) => clearStoredExceptions(f.workerId)));
      log.info('WORKER', 'Device days off uploaded', { count: rows.length });
      refresh();
    })();
  }, [loaded, refresh, workerIds]);

  return {
    timeOff: items,
    loading: list.loading,
    loaded,
    error: list.error,
    addTimeOff,
    removeTimeOff,
    refresh,
  };
};
