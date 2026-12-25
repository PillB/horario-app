/**
 * Capacity figures on Analytics (CHG-159, UX walkthrough 2026-12-20 problem 5): the
 * walkthrough read "2 Cocina needed on 2026-12-21, 0 available: 1 short" and
 * "Cocina 0 of 2 available" while José was published on that day's kitchen shift.
 * Three causes: one published shift counted its template's coverage (2) instead of one
 * person; "available" was guessed from shifts people already had, not from the stored
 * availability; and the loop over (date, role) pairs destructured each key string, so
 * it read its first character as the key and "available" was always 0.
 */
import { computeCapacityGaps, toWeekdayAvailability } from '@/hooks/useCapacityForecast';
import { generateTacticalRecommendations } from '@/hooks/useLeaderInsights';
import type { DbAvailability, DbRosterShift, DbShiftTemplate, DbWorker } from '@/services/rosterService';

const MON = '2026-12-21';
const kitchen: DbShiftTemplate = { id: 'cocina', accountId: 'a', name: 'Cocina tarde', role: 'Cocina', startTime: '13:00', endTime: '21:00', coverage: 2 };
const worker = (id: string): DbWorker => ({ id, accountId: 'a', name: id, role: 'Cocina', skills: [] });
const slot = (workerId: string, dayOfWeek: DbAvailability['dayOfWeek']): DbAvailability => ({ id: `${workerId}-${dayOfWeek}`, accountId: 'a', workerId, dayOfWeek, fromTime: '12:00', toTime: '22:00' });
const shift = (workerId: string, status: DbRosterShift['status'] = 'Published'): DbRosterShift => ({ id: `s-${workerId}`, accountId: 'a', date: MON, workerId, templateId: 'cocina', location: '', status, notified: false });

describe('computeCapacityGaps', () => {
  const workers = [worker('jose'), worker('rosa'), worker('tito')];
  // José and Rosa can work Mondays; Tito only Tuesdays.
  const availability = toWeekdayAvailability([slot('jose', 'Mon'), slot('rosa', 'Mon'), slot('tito', 'Tue')]);

  it('counts one person per published shift, whatever the template needs', () => {
    const [gap] = computeCapacityGaps([{ date: MON, role: 'Cocina', required: 2 }], [shift('jose')], [kitchen], workers, availability);
    expect(gap).toMatchObject({ required: 2, scheduled: 1, gap: 1, available: 2 });
  });

  it('reads availability from the stored weekly slots, not from shifts', () => {
    // Nobody has a shift yet; before CHG-159 "available" was then 0 for everyone.
    const [gap] = computeCapacityGaps([{ date: MON, role: 'Cocina', required: 2 }], [], [kitchen], workers, availability);
    expect(gap).toMatchObject({ scheduled: 0, gap: 2, available: 2 });
  });

  it('does not count drafts', () => {
    const [gap] = computeCapacityGaps([{ date: MON, role: 'Cocina', required: 1 }], [shift('jose', 'Draft')], [kitchen], workers, availability);
    expect(gap).toMatchObject({ scheduled: 0, gap: 1 });
  });

  it('maps every stored weekday to its number (0 = Sunday)', () => {
    const days: DbAvailability['dayOfWeek'][] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    expect(toWeekdayAvailability(days.map((d) => slot('x', d))).map((a) => a.dayOfWeek)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});

describe('the recommendation for a gap', () => {
  const gapWith = (available: number) => ({ date: MON, role: 'Cocina', required: 2, scheduled: 1, available, gap: 1, risk: 'critical' as const, isProjected: false });
  const actionOf = (available: number) => generateTacticalRecommendations([gapWith(available)], [], [], 0)[0].action;

  it('suggests auto-assign only when someone else can work that day', () => {
    expect(actionOf(2).key).toBe('analytics.recs.criticalGap.action');
    // Everyone who can work is already on it: auto-assign cannot help.
    expect(actionOf(1).key).toBe('analytics.recs.criticalGap.actionNobody');
  });

  it('says how many are on the published schedule, not how many are available', () => {
    const rec = generateTacticalRecommendations([gapWith(2)], [], [], 0)[0];
    expect(rec.description.params).toMatchObject({ required: '2', scheduled: '1', gap: '1' });
  });
});
