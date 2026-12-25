/**
 * The Demand step's two forms: one day's target, and the same demand for a run
 * of days (CHG-161). Only what the manager typed is state; everything else is
 * read from the stored team, templates, roster and demand on each render, so a
 * default can never overwrite what was typed.
 */
import { useCallback, useMemo, useState } from 'react';

import { useHasMounted } from '@/hooks/useHasMounted';
import type { DemandForecast } from '@/services/demandForecast';
import { todayKey } from '@/utils/dateKeys';
import { defaultDemandRole, demandStartDate, peoplePerDay, targetFor } from '@/utils/demandDefaults';
import { isoDate } from '@/utils/schedulerUtils';

type TargetForm = { date: string; role: string; required: string; notes: string };
type FallbackForm = {
  role: string;
  startDate: string;
  days: string;
  homogeneousDemand: string;
  shiftsPerDay: string;
  workersPerShift: string;
  notes: string;
};

type Sources = {
  workers: readonly { role: string }[];
  templates: readonly { role: string; coverage: number }[];
  roster: readonly { date: string; status: string }[];
  rosterLoaded: boolean;
  targets: readonly DemandForecast[];
};

type Edits = { onTargetEdit: () => void; onFallbackEdit: () => void };

const targetView = (typed: Partial<TargetForm>, role: string, date: string, targets: readonly DemandForecast[]): TargetForm => {
  const form = { date: typed.date ?? date, role: typed.role ?? role };
  const stored = targetFor(targets, form.date, form.role);
  return {
    ...form,
    required: typed.required ?? (stored ? String(stored.required) : ''),
    notes: typed.notes ?? stored?.notes ?? '',
  };
};

export function useDemandForms({ workers, templates, roster, rosterLoaded, targets }: Sources, { onTargetEdit, onFallbackEdit }: Edits) {
  const [typedTarget, setTypedTarget] = useState<Partial<TargetForm>>({});
  const [typedFallback, setTypedFallback] = useState<Partial<FallbackForm>>({});
  // Dates depend on the clock: empty in the HTML rendered at build time (QA U3, React #418).
  const hasMounted = useHasMounted();
  const role = defaultDemandRole(templates, workers);

  const targetForm = useMemo(
    () => targetView(typedTarget, role, hasMounted ? isoDate(3) : '', targets),
    [hasMounted, role, targets, typedTarget],
  );

  const fallbackForm = useMemo<FallbackForm>(() => {
    const today = hasMounted ? todayKey() : '';
    const defaults = {
      role,
      startDate: today && rosterLoaded ? demandStartDate(today, roster) : today,
      days: '7',
      homogeneousDemand: peoplePerDay(typedFallback.role ?? role, templates),
      shiftsPerDay: '',
      workersPerShift: '',
      notes: '',
    };
    return { ...defaults, ...typedFallback };
  }, [hasMounted, role, roster, rosterLoaded, templates, typedFallback]);

  const updateTargetField = useCallback(
    (key: keyof TargetForm) => (value: string) => {
      onTargetEdit();
      setTypedTarget((prev) => {
        const next = { ...prev, [key]: value };
        if (key !== 'date' && key !== 'role') return next;
        // Another day or role that already has demand shows its own number and notes.
        const { required, notes, ...where } = next;
        const { date, role: nextRole } = targetView(where, role, isoDate(3), []);
        return targetFor(targets, date, nextRole) ? where : next;
      });
    },
    [onTargetEdit, role, targets],
  );
  const updateFallbackField = useCallback(
    (key: keyof FallbackForm) => (value: string) => {
      onFallbackEdit();
      setTypedFallback((prev) => ({ ...prev, [key]: value }));
    },
    [onFallbackEdit],
  );

  return { targetForm, updateTargetField, fallbackForm, updateFallbackField };
}
