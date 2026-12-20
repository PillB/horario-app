import type { DemandForecast } from '@/services/demandForecast';
import { publishedByDateRole, slotKey } from '@/utils/staffingGaps';

export type ShiftTemplate = {
  id: string;
  name: string;
  role: string;
  start: string;
  end: string;
  coverage: number;
  /** The planned break (CHG-128, utils/shiftBreak.ts): absent or 0 = none. */
  breakMinutes?: number;
  /** Wall-clock HH:MM the break starts, strictly inside the shift. */
  breakStart?: string;
  /** True when the break counts as time worked. */
  breakPaid?: boolean;
  /** The stored row's `updatedAt`, exactly as the server sent it. */
  updatedAt?: string;
};

export type Shift = {
  id: string;
  date: string;
  workerId: string;
  templateId: string;
  location: string;
  status: 'Draft' | 'Published';
  notified?: boolean;
};

/**
 * Demand positions with nobody published on them (CHG-147). One Published roster shift is one
 * person in its template's role on its date, the rule Home and Analytics use
 * (utils/staffingGaps.ts); drafts and shifts whose template is gone fill nothing. Every target
 * counts, model forecasts included. Until CHG-147 this was `computeUncoveredLoss`, which added a
 * template's whole `coverage` per shift (two people for one person on a template that needs
 * two) and priced each gap at a fixed 325.
 */
export const countUncoveredPositions = (
  targets: readonly DemandForecast[],
  roster: readonly Shift[],
  shiftTemplates: readonly ShiftTemplate[],
): { totalGap: number; totalRequired: number } => {
  const published = publishedByDateRole(roster, shiftTemplates);
  let totalGap = 0;
  let totalRequired = 0;
  for (const target of targets) {
    totalRequired += target.required;
    totalGap += Math.max(0, target.required - (published.get(slotKey(target.date, target.role)) ?? 0));
  }
  return { totalGap, totalRequired };
};
