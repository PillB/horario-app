/**
 * Who can take one stored shift instead of the person on it (CHG-158, UX walkthrough
 * 2026-12-20: a sick day left the manager no way to put someone else on a shift).
 *
 * The same hard rules as auto-assign (`checkEligibility`: role, day off, availability,
 * overlap, daily / weekly hours, overtime, rest, weekly rest), checked against every
 * stored shift (the shift itself is the current person's, so it weighs on nobody listed).
 * People who cannot take it are listed with the first rule they would break, so the
 * manager sees why.
 */
import {
  buildCatalog,
  buildCheckContext,
  checkEligibility,
  resolveRoster,
  timelineFor,
  type AssignmentInput,
  type ShortfallReasonCode,
} from '@/services/shiftAssigner';
import type { Worker } from '@/types/scheduler';
import { spanWorked } from '@/utils/shiftBreak';
import type { Shift } from '@/utils/schedulerMetrics';
import { isoWeekDates } from '@/utils/dateKeys';

export type ReplacementOption = {
  worker: Worker;
  /** null: can take it. Otherwise the first rule the person would break. */
  reason: ShortfallReasonCode | null;
  /** Hours the person already has in the shift's Monday–Sunday week. */
  weekHours: number;
};

export type ReplacementInput = Pick<
  AssignmentInput,
  'workers' | 'existingRoster' | 'templateCatalog' | 'constraints' | 'timeZone' | 'daysOff'
>;

/**
 * Everyone with the shift's role except the person on it: first those who can take it,
 * fewest hours that week first, then the others by the rule they would break. Empty when
 * the shift's template is unknown.
 */
export function replacementOptions(shift: Shift, input: ReplacementInput): ReplacementOption[] {
  const catalog = buildCatalog({ ...input, date: shift.date, templates: [] });
  const template = catalog.get(shift.templateId);
  if (!template) return [];
  const at = timelineFor({ ...input, date: shift.date, templates: [] });
  const ctx = buildCheckContext(shift.date, input.constraints, at, input.daysOff);
  const others = resolveRoster(input.existingRoster, catalog, at);
  const week = new Set(isoWeekDates(shift.date));
  const hoursOf = (workerId: string) =>
    others.reduce((sum, e) => (e.workerId === workerId && week.has(e.date) ? sum + spanWorked(e) / 60 : sum), 0);

  const options = input.workers
    .filter((w) => w.id !== shift.workerId && w.role === template.role)
    .map((worker) => ({ worker, reason: checkEligibility(worker, template, others, ctx), weekHours: hoursOf(worker.id) }));
  return options.sort(
    (a, b) =>
      Number(a.reason !== null) - Number(b.reason !== null) ||
      (a.reason === null ? a.weekHours - b.weekHours : 0) ||
      a.worker.name.localeCompare(b.worker.name),
  );
}
