/**
 * What staff see of the schedule (CHG-164): published shifts only. A draft can
 * still change, so it is not a shift anyone should plan around.
 */
import { addDaysToKey } from '@/utils/dateKeys';

type StoredShift = { id: string; date: string; workerId: string; templateId: string; location: string; status: string };
type Named = { id: string; name: string };
type Template = { id: string; name: string; role: string; startTime: string; endTime: string };

export type StaffShift = {
  id: string;
  date: string;
  workerId: string;
  /** Null when the person is no longer on the team list. */
  personName: string | null;
  shiftName: string;
  start: string;
  end: string;
  location: string;
};

/** The published shifts with their names and hours, by date, start time and person. */
export function publishedShifts(shifts: readonly StoredShift[], people: readonly Named[], templates: readonly Template[]): StaffShift[] {
  const names = new Map(people.map((p) => [p.id, p.name]));
  const byId = new Map(templates.map((tpl) => [tpl.id, tpl]));
  return shifts
    .filter((s) => s.status === 'Published')
    .map((s) => {
      const template = byId.get(s.templateId);
      return {
        id: s.id, date: s.date, workerId: s.workerId, personName: names.get(s.workerId) ?? null,
        shiftName: template?.name ?? '?', start: template?.startTime ?? '', end: template?.endTime ?? '', location: s.location,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || (a.personName ?? '').localeCompare(b.personName ?? ''));
}

export type StaffDay = { date: string; shifts: StaffShift[] };

/** The seven days from `weekStart`, each with its shifts (an empty day stays in the list). */
export const staffWeekDays = (weekStart: string, shifts: readonly StaffShift[]): StaffDay[] =>
  Array.from({ length: 7 }, (_, i) => addDaysToKey(weekStart, i)).map((date) => ({ date, shifts: shifts.filter((s) => s.date === date) }));

/** True when a day belongs to the week that starts on `weekStart`. */
export const inWeek = (date: string, weekStart: string): boolean => date >= weekStart && date <= addDaysToKey(weekStart, 6);

/** One person's shifts from `today` on, grouped into this Monday-to-Sunday week and what comes after it. */
export function myUpcoming(shifts: readonly StaffShift[], workerId: string, today: string, thisSunday: string): { thisWeek: StaffShift[]; later: StaffShift[] } {
  const mine = shifts.filter((s) => s.workerId === workerId && s.date >= today);
  return { thisWeek: mine.filter((s) => s.date <= thisSunday), later: mine.filter((s) => s.date > thisSunday) };
}
