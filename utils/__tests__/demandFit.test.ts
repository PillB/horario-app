import { weekDemandFit } from '@/utils/demandFit';
import type { ShiftTemplate } from '@/utils/schedulerMetrics';

// Hand-worked week of Monday 2026-12-14.
const MON = '2026-12-14';
const TUE = '2026-12-15';
const SUN = '2026-12-20';
const NEXT_MON = '2026-12-21';

const templates: ShiftTemplate[] = [
  // 8 h with a 60-minute unpaid break: 7 h of work.
  { id: 'day', name: 'Day', role: 'Cook', start: '08:00', end: '16:00', coverage: 1, breakMinutes: 60, breakStart: '12:00', breakPaid: false },
  // 4 h, no break.
  { id: 'short', name: 'Short', role: 'Cook', start: '11:00', end: '15:00', coverage: 1 },
  // Overnight 22:00-06:00, 8 h, paid 30-minute break stays in.
  { id: 'night', name: 'Night', role: 'Guard', start: '22:00', end: '06:00', coverage: 1, breakMinutes: 30, breakStart: '02:00', breakPaid: true },
];

const shift = (date: string, templateId: string) => ({ date, templateId });

describe('weekDemandFit (CHG-142)', () => {
  it('counts the shortest extra shifts as the hours above demand', () => {
    // Monday cooks: demand 1, rostered day (7 h) + short (4 h) + short (4 h) → 2 above, 4 + 4 = 8 h.
    const fit = weekDemandFit(
      [{ date: MON, role: 'Cook', required: 1, source: 'override' }],
      [shift(MON, 'day'), shift(MON, 'short'), shift(MON, 'short')],
      templates,
      MON,
    );
    expect(fit).toEqual({ slots: 1, peopleAbove: 2, hoursAbove: 8, peopleBelow: 0, withoutDemand: 0 });
  });

  it('counts open positions and never lets extra people on one day hide a gap on another', () => {
    const fit = weekDemandFit(
      [
        { date: MON, role: 'Cook', required: 1 },
        { date: TUE, role: 'Cook', required: 3 },
      ],
      [shift(MON, 'day'), shift(MON, 'day'), shift(TUE, 'day')],
      templates,
      MON,
    );
    // Monday: 1 above (7 h). Tuesday: 2 open.
    expect(fit).toEqual({ slots: 2, peopleAbove: 1, hoursAbove: 7, peopleBelow: 2, withoutDemand: 0 });
  });

  it('keeps roles apart and counts a paid break as work on an overnight shift', () => {
    const fit = weekDemandFit(
      [
        { date: SUN, role: 'Guard', required: 0 },
        { date: SUN, role: 'Cook', required: 1 },
      ],
      [shift(SUN, 'night'), shift(SUN, 'day')],
      templates,
      MON,
    );
    // The guard is above a demand of 0 for the whole 8 h; the cook matches.
    expect(fit).toEqual({ slots: 2, peopleAbove: 1, hoursAbove: 8, peopleBelow: 0, withoutDemand: 0 });
  });

  it('leaves out other weeks, model rows and shifts without demand or template', () => {
    const fit = weekDemandFit(
      [
        { date: MON, role: 'Cook', required: 1, source: 'override' },
        { date: TUE, role: 'Cook', required: 5, source: 'model' },
        { date: NEXT_MON, role: 'Cook', required: 4, source: 'override' },
      ],
      [shift(MON, 'day'), shift(TUE, 'day'), shift(MON, 'night'), shift(MON, 'gone'), shift(NEXT_MON, 'day')],
      templates,
      MON,
    );
    // Tuesday's cook and Monday's guard have no stored demand; 'gone' has no template.
    expect(fit).toEqual({ slots: 1, peopleAbove: 0, hoursAbove: 0, peopleBelow: 0, withoutDemand: 2 });
  });

  it('takes the larger demand when two overrides name the same day and role', () => {
    const fit = weekDemandFit(
      [
        { date: MON, role: 'Cook', required: 1 },
        { date: MON, role: 'Cook', required: 2 },
      ],
      [shift(MON, 'day')],
      templates,
      MON,
    );
    expect(fit).toEqual({ slots: 1, peopleAbove: 0, hoursAbove: 0, peopleBelow: 1, withoutDemand: 0 });
  });
});
