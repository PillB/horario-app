/**
 * The published schedule of a date range for a staff screen (CHG-164). The
 * answer is kept with the range it was asked for: after a week change the old
 * week's shifts are not shown under the new week's dates, and an older answer
 * never replaces a newer one.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { fetchRoster, fetchShiftTemplates, fetchWorkers } from '@/services/rosterService';
import { publishedShifts, type StaffShift } from '@/utils/staffSchedule';

type Loaded = { key: string; shifts: StaffShift[] | null; error: string | null; truncated: boolean };

export function useStaffSchedule(accountId: string, fromDate: string, toDate: string) {
  const key = `${accountId}|${fromDate}|${toDate}`;
  const [state, setState] = useState<Loaded>({ key: '', shifts: null, error: null, truncated: false });
  const requestRef = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++requestRef.current;
    // Former staff included: a published shift of a past week keeps its person's name.
    const [people, templates, roster] = await Promise.all([fetchWorkers({ includeFormer: true }), fetchShiftTemplates(), fetchRoster({ fromDate, toDate })]);
    if (request !== requestRef.current) return;
    if (!people.ok || !templates.ok || !roster.ok) {
      const failed = [people, templates, roster].find((r) => !r.ok);
      setState({ key, shifts: null, error: failed && !failed.ok ? failed.error : '', truncated: false });
      return;
    }
    setState({
      key,
      shifts: publishedShifts(roster.data, people.data, templates.data),
      error: null,
      truncated: people.truncated || templates.truncated || roster.truncated,
    });
  }, [key, fromDate, toDate]);

  useEffect(() => {
    void refresh();
    const ref = requestRef;
    return () => {
      ref.current += 1; // an answer after unmount or a range change is dropped
    };
  }, [refresh]);

  const current = state.key === key;
  return {
    shifts: current ? state.shifts : null,
    error: current ? state.error : null,
    /** A list reached the page cap: what is shown may miss shifts. */
    truncated: current && state.truncated,
    refresh,
  };
}
