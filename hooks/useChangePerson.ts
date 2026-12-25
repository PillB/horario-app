/**
 * "Change person" on one stored shift (CHG-158, UX walkthrough 2026-12-20).
 *
 * `loadOptions` lists who could take the shift under the rules auto-assign uses for
 * the shift's location (its roster location, else the account's only one, else the
 * one picked on the roster step) and the stored days off of that date; a failed
 * days-off read is an error, never "nobody is off". `changePerson` saves the new
 * person through `updateShift`: the server clears "told", refuses an overlap (409),
 * and its outbox triggers queue a message for both people when the shift is published.
 */
import { useCallback } from 'react';

import { fetchDaysOffOn } from '@/hooks/useTimeOff';
import { replacementOptions, type ReplacementOption } from '@/services/replacements';
import type { UpsertRosterShiftResult } from '@/services/rosterService';
import type { Worker } from '@/types/scheduler';
import { autoAssignSettings } from '@/utils/autoAssignSettings';
import type { BusinessLocation } from '@/utils/locationValidation';
import { resolveShiftLocation } from '@/utils/scheduleLocation';
import type { Shift, ShiftTemplate } from '@/utils/schedulerMetrics';

export type ReplacementLoad = { ok: true; options: ReplacementOption[] } | { ok: false; error: string };

type Args = {
  getRoster: () => Shift[];
  workers: readonly Worker[];
  templates: readonly ShiftTemplate[];
  locations: readonly BusinessLocation[];
  /** The roster step's location, used when the shift names none and the account has several. */
  pickedLocation: BusinessLocation | null;
  updateShift: (id: string, changes: { workerId: string }) => Promise<UpsertRosterShiftResult>;
};

export function useChangePerson({ getRoster, workers, templates, locations, pickedLocation, updateShift }: Args) {
  const loadOptions = useCallback(
    async (shift: Shift): Promise<ReplacementLoad> => {
      const location = resolveShiftLocation(locations, shift.location) ?? pickedLocation;
      const settings = autoAssignSettings(shift.date, location);
      const off = await fetchDaysOffOn([shift.date]);
      if (!off.ok) return { ok: false, error: off.error };
      const options = replacementOptions(shift, {
        workers: [...workers],
        existingRoster: getRoster(),
        templateCatalog: [...templates],
        constraints: settings.constraints,
        timeZone: settings.timeZone,
        daysOff: off.daysOff,
      });
      return { ok: true, options };
    },
    [getRoster, locations, pickedLocation, templates, workers],
  );

  const changePerson = useCallback(
    (shiftId: string, workerId: string) => updateShift(shiftId, { workerId }),
    [updateShift],
  );

  return { loadOptions, changePerson };
}
