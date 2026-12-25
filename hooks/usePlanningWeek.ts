/**
 * The week the roster step shows (CHG-157). Until the manager picks one, it is
 * `defaultPlanningWeek` of the stored roster, decided once when the roster has
 * loaded (a later save must not move the page under the manager's eyes).
 *
 * The shift form's date, which "Auto-assign the week" fills, stays in the same
 * week: a week picked moves the date into it, and a date typed into another
 * week moves the picker.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { isDateKey, todayKey } from '@/utils/dateKeys';
import { defaultPlanningWeek, formDateForWeek, weekStartOf } from '@/utils/planningWeek';

type FormDate = { date: string; setDate: (date: string) => void };

export function usePlanningWeek(
  roster: readonly { date: string; status: string }[],
  rosterLoaded: boolean,
  form?: FormDate,
): { weekStart: string; today: string; chooseWeek: (weekStart: string) => void } {
  const [choice, setChoice] = useState<string | null>(null);
  const [initial, setInitial] = useState<string | null>(null);
  const today = todayKey();

  useEffect(() => {
    if (rosterLoaded && initial === null) setInitial(defaultPlanningWeek(todayKey(), roster));
  }, [rosterLoaded, initial, roster]);

  const chooseWeek = useCallback((weekStart: string) => setChoice(weekStartOf(weekStart)), []);
  const weekStart = choice ?? initial ?? weekStartOf(today);

  const formDate = form?.date ?? '';
  const setFormDate = form?.setDate;
  const inWeek = isDateKey(formDate) && weekStartOf(formDate) === weekStart;
  // One effect for both directions, so a commit that changes both (the default
  // week arriving while the form fills its own date) cannot pull them apart and
  // back again: a week that moved wins; otherwise a complete date the manager
  // typed into another week moves the picker. A date half typed moves nothing.
  // Until the stored roster has set the week, the form's date is its own default, not a
  // choice: on a weekend it falls in next week and used to win over an earlier or later
  // unfinished week (Codex review, PR 104). When the week is known, the form follows it.
  const ready = initial !== null || choice !== null;
  const previous = useRef({ weekStart, formDate, ready });
  useEffect(() => {
    const before = previous.current;
    previous.current = { weekStart, formDate, ready };
    if (!setFormDate || inWeek || !ready) return;
    if (weekStart !== before.weekStart || !before.ready) setFormDate(formDateForWeek(weekStart, todayKey()));
    else if (formDate !== before.formDate && isDateKey(formDate)) chooseWeek(formDate);
  }, [weekStart, formDate, inWeek, ready, setFormDate, chooseWeek]);

  return { weekStart, today, chooseWeek };
}
