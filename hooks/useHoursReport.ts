/**
 * Loads what the hours report counts (CHG-111): the roster of the period (and a
 * day either side, for the shifts entries near midnight point at), templates,
 * people (former staff too: their hours stay under their name), locations
 * (zones) and attendance. A failed list is an error, never a table of zeros.
 * Only the latest load may set state (request id), and the numbers say which
 * tenant and period they belong to.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { listLocations } from '@/services/locationService';
import { fetchAttendance, fetchRoster, fetchShiftTemplates, fetchWorkers } from '@/services/rosterService';
import { getBusinessTimeZone } from '@/utils/businessTimeZone';
import { addDaysToKey } from '@/utils/dateKeys';
import type { HoursEntry, HoursReportInput, HoursShift, HoursWorker } from '@/utils/hoursReport';
import { resolveShiftLocation } from '@/utils/scheduleLocation';

export type HoursRange = { from: string; to: string };

/** Minutes after the shift's start before a clock in counts as late (no legal default; see utils/hoursReport.ts). */
export const LATE_GRACE_MINUTES = 5;

export type HoursData = Omit<HoursReportInput, 'lateGraceMinutes'> & {
  truncated: boolean;
  /** Country of the account's location ('' without one), for the CSV's spreadsheet dialect. */
  countryCode: string;
};

/** Every list of the report, or an error naming the first that failed. */
export async function loadHoursData(range: HoursRange): Promise<{ ok: true; data: HoursData } | { ok: false; error: string }> {
  const [roster, templates, workers, locations, attendance] = await Promise.all([
    fetchRoster({ fromDate: addDaysToKey(range.from, -1), toDate: addDaysToKey(range.to, 1) }),
    fetchShiftTemplates(),
    fetchWorkers({ includeFormer: true }),
    listLocations(),
    fetchAttendance({ fromDate: range.from, toDate: range.to }),
  ]);
  if (!roster.ok) return { ok: false, error: roster.error };
  if (!templates.ok) return { ok: false, error: templates.error };
  if (!workers.ok) return { ok: false, error: workers.error };
  if (!locations.ok) return { ok: false, error: locations.error };
  if (!attendance.ok) return { ok: false, error: attendance.error };

  const templateById = new Map(templates.data.map((t) => [t.id, t]));
  const shifts: HoursShift[] = roster.data.flatMap((shift) => {
    const template = templateById.get(shift.templateId);
    if (!template) return [];
    return [{
      id: shift.id,
      workerId: shift.workerId,
      date: shift.date,
      status: shift.status,
      startTime: template.startTime,
      endTime: template.endTime,
      name: template.name,
      timeZone: getBusinessTimeZone(resolveShiftLocation(locations.data, shift.location)),
    }];
  });
  const people: HoursWorker[] = workers.data.map((w) => ({ id: w.id, name: w.name, former: Boolean(w.archivedAt) }));
  const entries: HoursEntry[] = attendance.data.map((e) => ({
    id: e.id, workerId: e.workerId, rosterId: e.rosterId, clockIn: e.clockIn, clockOut: e.clockOut, correctedAt: e.correctedAt,
    // The plan kept at the clock in (20261130000120); a later template edit does not rewrite it.
    planned: e.plannedStart && e.plannedEnd && e.plannedTimeZone ? { startTime: e.plannedStart, endTime: e.plannedEnd, timeZone: e.plannedTimeZone } : null,
  }));
  return {
    ok: true,
    data: {
      from: range.from,
      to: range.to,
      shifts,
      entries,
      workers: people,
      // The account's zone: its only location, else the first listed, else the device's.
      defaultTimeZone: getBusinessTimeZone(resolveShiftLocation(locations.data) ?? locations.data[0] ?? null),
      countryCode: (resolveShiftLocation(locations.data) ?? locations.data[0])?.countryCode ?? '',
      truncated: roster.truncated || templates.truncated || workers.truncated || attendance.truncated,
    },
  };
}

export function useHoursReport(accountId: string, range: HoursRange | null, reloadSignal = 0) {
  const [data, setData] = useState<HoursData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const key = range ? `${accountId}|${range.from}|${range.to}` : null;
  const requestIdRef = useRef(0);
  const from = range?.from;
  const to = range?.to;

  const load = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    if (!from || !to) return;
    setLoading(true);
    const result = await loadHoursData({ from, to });
    if (requestId !== requestIdRef.current) return;
    if (result.ok) {
      setData(result.data);
      setError(null);
      setLoadedKey(`${accountId}|${from}|${to}`);
    } else {
      setError(result.error);
    }
    setLoading(false);
  }, [accountId, from, to]);

  useEffect(() => {
    void load();
  }, [load, reloadSignal]);

  const current = key !== null && loadedKey === key;
  return { data: current ? data : null, loaded: current, loading, error, refresh: load };
}
