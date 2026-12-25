/** What staff see of the schedule (CHG-164). Dates by hand: 2026-12-21 is a Monday, 2026-12-27 its Sunday. */
import type { BusinessLocation } from '../locationValidation';
import { placeName } from '../scheduleLocation';
import { inWeek, myUpcoming, publishedShifts, staffWeekDays } from '../staffSchedule';

const people = [{ id: 'ana', name: 'Ana' }, { id: 'luis', name: 'Luis' }];
const templates = [
  { id: 'am', name: 'Mañana', role: 'Barista', startTime: '07:00', endTime: '14:00' },
  { id: 'pm', name: 'Tarde', role: 'Barista', startTime: '14:00', endTime: '21:00' },
];
const shift = (id: string, date: string, workerId: string, templateId: string, status = 'Published') => ({ id, date, workerId, templateId, status, location: '' });

const stored = [
  shift('late', '2026-12-25', 'ana', 'pm'),
  shift('early', '2026-12-25', 'luis', 'am'),
  shift('draft', '2026-12-26', 'ana', 'am', 'Draft'),
  shift('past', '2026-12-21', 'ana', 'am'),
  shift('sunday', '2026-12-27', 'ana', 'am'),
  shift('monday', '2026-12-28', 'ana', 'am'),
  shift('gone', '2026-12-25', 'deleted-person', 'deleted-template'),
];

describe('publishedShifts', () => {
  const list = publishedShifts(stored, people, templates);

  it('leaves drafts out and sorts by date, then start time', () => {
    expect(list.map((s) => s.id)).toEqual(['past', 'gone', 'early', 'late', 'sunday', 'monday']);
  });

  it('carries the name and hours; a deleted person or template is said to be unknown, not hidden', () => {
    expect(list.find((s) => s.id === 'late')).toMatchObject({ personName: 'Ana', shiftName: 'Tarde', start: '14:00', end: '21:00' });
    expect(list.find((s) => s.id === 'gone')).toMatchObject({ personName: null, shiftName: '?' });
  });

  it('puts each shift under its day and keeps the empty days', () => {
    const days = staffWeekDays('2026-12-21', list);
    expect(days.map((d) => [d.date, d.shifts.length])).toEqual([
      ['2026-12-21', 1], ['2026-12-22', 0], ['2026-12-23', 0], ['2026-12-24', 0], ['2026-12-25', 3], ['2026-12-26', 0], ['2026-12-27', 1],
    ]);
  });

  it('gives a person their own shifts from today on, Sunday in this week and Monday in the next', () => {
    const mine = myUpcoming(list, 'ana', '2026-12-25', '2026-12-27');
    expect(mine.thisWeek.map((s) => s.id)).toEqual(['late', 'sunday']);
    expect(mine.later.map((s) => s.id)).toEqual(['monday']);
  });
});

it('a week holds its Monday and Sunday and neither neighbour', () => {
  expect(['2026-12-20', '2026-12-21', '2026-12-27', '2026-12-28'].map((d) => inWeek(d, '2026-12-21'))).toEqual([false, true, true, false]);
});

describe('placeName', () => {
  const at = (id: string, name: string) => ({ id, name }) as BusinessLocation;
  it('names the place only when there are several to tell apart', () => {
    expect(placeName([at('l1', 'Miraflores')], 'l1')).toBeNull();
    expect(placeName([at('l1', 'Miraflores'), at('l2', 'Barranco')], 'l2')).toBe('Barranco');
    expect(placeName([at('l1', 'Miraflores'), at('l2', 'Barranco')], '')).toBeNull();
  });
});
