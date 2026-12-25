/**
 * Public holidays of the visible week (CHG-160), from the labor pack of the roster's
 * location: the account's only location, else none (with several, a shift's own
 * location decides its rules in the panel; the calendar header names no holiday).
 */
import { useMemo } from 'react';

import { resolvePack } from '@/services/labor/engine';
import { holidaysOnDates } from '@/services/labor/holidays';
import { isoWeekDates } from '@/utils/dateKeys';
import type { BusinessLocation } from '@/utils/locationValidation';
import { resolveShiftLocation } from '@/utils/scheduleLocation';

export function weekHolidays(locations: readonly BusinessLocation[], weekStart: string): Record<string, string> {
  const location = resolveShiftLocation(locations);
  if (!location) return {};
  try {
    return holidaysOnDates(resolvePack(location.jurisdictionCode).holidays, isoWeekDates(weekStart));
  } catch {
    // An unknown jurisdiction code (a pack removed since): no holidays rather than a crash.
    return {};
  }
}

export const useWeekHolidays = (locations: readonly BusinessLocation[], weekStart: string): Record<string, string> =>
  useMemo(() => weekHolidays(locations, weekStart), [locations, weekStart]);
