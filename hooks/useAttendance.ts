/**
 * Attendance entries of a date range (CHG-111), loaded and written through the
 * secure proxy with usePersistedList: request-id guarded loads, optimistic
 * writes that roll back, outcomes dropped after a tenant or range switch.
 *
 * The time of a clock in or out is the server's. Until the answer arrives the
 * entry shows `pending` (the screen says "Saving…", never the device's time);
 * the answer replaces it with the stored row.
 *
 * A clock in carries a client id, kept per person and shift until the save
 * succeeds, so pressing again after a lost answer is the same entry (the
 * server answers the stored one while it is open). The id is also dropped once
 * a reload lists the entry (the save went through though its answer was lost):
 * otherwise the person's next clock in on that shift, after a clock out, would
 * send the old id and be refused (CHG-111 fix). A tenant switch drops them all.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { log } from '@/services/logger';
import {
  clockIn as clockInRequest,
  clockOut as clockOutRequest,
  correctAttendance,
  fetchAttendance,
  type AttendanceEntry,
  type AttendanceWriteResult,
} from '@/services/rosterService';
import { getBusinessTimeZone } from '@/utils/businessTimeZone';
import { addDaysToKey, todayKey } from '@/utils/dateKeys';
import type { BusinessLocation } from '@/utils/locationValidation';
import { resolveShiftLocation } from '@/utils/scheduleLocation';
import { newUuid } from '@/utils/schedulingValidation';
import { removeById, upsertById, usePersistedList } from './usePersistedList';

export type AttendanceItem = AttendanceEntry & {
  /** A write in flight: its time is not known yet. */
  pending?: 'in' | 'out' | 'correct';
};

const byClockIn = (a: AttendanceItem, b: AttendanceItem) => a.clockIn.localeCompare(b.clockIn) || a.id.localeCompare(b.id);

const reconcileWith = (prev: AttendanceItem[], result: AttendanceWriteResult) =>
  result.success ? upsertById(prev, result.entry).sort(byClockIn) : prev;

export type AttendanceRange = { fromDate: string; toDate: string };

export const useAttendance = (accountId: string, range: AttendanceRange | null) => {
  const key = range ? `${accountId}|${range.fromDate}|${range.toDate}` : `${accountId}|none`;
  const list = usePersistedList<AttendanceItem>(key, async () => {
    if (!range) return { ok: true, data: [], truncated: false };
    const result = await fetchAttendance(range);
    return result.ok ? { ok: true, data: [...result.data].sort(byClockIn), truncated: result.truncated } : result;
  });
  const { items, write } = list;
  /** Client ids of clock ins not saved yet, by person and shift. */
  const pendingIdsRef = useRef(new Map<string, string>());
  useEffect(() => {
    pendingIdsRef.current = new Map();
  }, [accountId]);
  useEffect(() => {
    const saved = new Set(items.filter((item) => !item.pending).map((item) => item.id));
    for (const [slot, id] of pendingIdsRef.current) if (saved.has(id)) pendingIdsRef.current.delete(slot);
  }, [items]);

  const clockIn = useCallback(
    async (workerId: string, rosterId: string | null): Promise<AttendanceWriteResult> => {
      const slot = `${workerId}|${rosterId ?? ''}`;
      const id = pendingIdsRef.current.get(slot) ?? newUuid();
      pendingIdsRef.current.set(slot, id);
      const placeholder: AttendanceItem = {
        id, accountId, workerId, rosterId, clockIn: '', clockOut: null, source: 'manager', correctedAt: null,
        createdBy: '', updatedBy: '', createdAt: '', updatedAt: '', pending: 'in',
      };
      const result = await write({
        id,
        apply: (prev) => [...removeById(prev, id), placeholder],
        commit: () => clockInRequest({ id, workerId, rosterId }),
        rollback: (prev) => removeById(prev, id),
        reconcile: reconcileWith,
      });
      if (result.success) pendingIdsRef.current.delete(slot);
      else log.warn('WORKER', 'Clock in rolled back', { workerId, reason: result.error });
      return result;
    },
    [accountId, write],
  );

  const clockOut = useCallback(
    async (id: string): Promise<AttendanceWriteResult> => {
      const previous = items.find((item) => item.id === id);
      if (!previous) return { success: false, error: 'Entry not found' };
      const result = await write({
        id,
        apply: (prev) => prev.map((item) => (item.id === id ? { ...item, pending: 'out' as const } : item)),
        commit: () => clockOutRequest(id),
        rollback: (prev) => prev.map((item) => (item.id === id ? previous : item)),
        reconcile: reconcileWith,
      });
      if (!result.success) log.warn('WORKER', 'Clock out rolled back', { id, reason: result.error });
      return result;
    },
    [items, write],
  );

  /**
   * Saves a manager's correction. Sent with the entry's `updatedAt` as it was
   * read: when someone changed it since, the server answers 409, nothing changes
   * and the list reloads with their version.
   */
  const correct = useCallback(
    async (id: string, times: { clockIn: string; clockOut: string | null }, reason: string): Promise<AttendanceWriteResult> => {
      const previous = items.find((item) => item.id === id);
      if (!previous) return { success: false, error: 'Entry not found' };
      const result = await write({
        id,
        apply: (prev) => prev.map((item) => (item.id === id ? { ...item, ...times, pending: 'correct' as const } : item)),
        commit: () => correctAttendance({ id, ...times, reason }, previous.updatedAt),
        rollback: (prev) => prev.map((item) => (item.id === id ? previous : item)),
        reconcile: reconcileWith,
      });
      if (!result.success) log.warn('WORKER', 'Attendance correction rolled back', { id, reason: result.error });
      return result;
    },
    [items, write],
  );

  return {
    entries: items,
    loading: list.loading,
    loaded: list.loaded,
    error: list.error,
    truncated: list.truncated,
    refresh: list.refresh,
    clockIn,
    clockOut,
    correct,
  };
};

/**
 * The roster step's attendance: yesterday and today in the business zone (an
 * overnight shift that started yesterday), plus every open entry. "Today" is
 * read after mount (the page's HTML is built ahead of time) and when the zone
 * changes; a screen left open past midnight keeps yesterday's range until it
 * reloads (open entries come whatever their date).
 */
export const useRosterAttendance = (accountId: string, locations: readonly BusinessLocation[]) => {
  const timeZone = useMemo(() => getBusinessTimeZone(resolveShiftLocation(locations) ?? locations[0] ?? null), [locations]);
  const [range, setRange] = useState<AttendanceRange | null>(null);
  useEffect(() => {
    const today = todayKey(timeZone);
    setRange({ fromDate: addDaysToKey(today, -1), toDate: today });
  }, [timeZone]);
  return { attendance: useAttendance(accountId, range), timeZone };
};
