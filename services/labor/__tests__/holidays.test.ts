/**
 * Public holidays (CHG-160, UX walkthrough 2026-12-20 problem 6: 25 December was a normal
 * Friday). Oracles: Easter dates from the ecclesiastical tables (2024-03-31, 2025-04-20,
 * 2026-04-05, 2027-03-28, 2038-04-25, 2285-03-22), Peru's 16 holidays from D. Leg. 713
 * art. 6 as amended by Ley 31822, the 100 % surcharge of art. 9 (pay for the hours = 2×).
 */
import { weekHolidays } from '@/hooks/useWeekHolidays';
import type { Worker } from '@/types/scheduler';
import type { BusinessLocation } from '@/utils/locationValidation';
import type { ShiftTemplate } from '@/utils/schedulerMetrics';
import { zonedShiftSpan } from '@/utils/zonedTime';

import { evaluateShifts } from '../engine';
import { easterSunday, holidayOn, holidaysOfYear } from '../holidays';
import { weekLaborCost } from '../laborCost';
import { PACKS } from '../packs';
import { driftReport, UPCOMING_PHASE_DAYS } from '../sourceDrift';
import type { HolidayRule, LaborShift } from '../types';

const LIMA = 'America/Lima';
const PE = PACKS.PE.holidays as HolidayRule;
let n = 0;
const shift = (date: string, from: string, to: string): LaborShift => ({ id: `h${++n}`, ...zonedShiftSpan(date, from, to, LIMA) });

describe('easterSunday', () => {
  it.each([[2024, '2024-03-31'], [2025, '2025-04-20'], [2026, '2026-04-05'], [2027, '2027-03-28'], [2038, '2038-04-25'], [2285, '2285-03-22']])(
    '%i → %s', (year, date) => expect(easterSunday(year)).toBe(date),
  );
});

describe('Peru holidays', () => {
  it('2027 has the 16 national holidays, Holy Thursday and Friday from Easter', () => {
    const dates = holidaysOfYear(PE, 2027).map((h) => h.date);
    expect(dates).toEqual([
      '2027-01-01', '2027-03-25', '2027-03-26', '2027-05-01', '2027-06-07', '2027-06-29', '2027-07-23',
      '2027-07-28', '2027-07-29', '2027-08-06', '2027-08-30', '2027-10-08', '2027-11-01', '2027-12-08',
      '2027-12-09', '2027-12-25',
    ]);
  });

  it('names Christmas 2026 and nothing on an ordinary day', () => {
    expect(holidayOn(PE, '2026-12-25')).toEqual({ date: '2026-12-25', name: 'Navidad' });
    expect(holidayOn(PE, '2026-12-24')).toBeNull();
  });

  it('says nothing outside the years the list is known for', () => {
    expect(holidaysOfYear(PE, 2023)).toEqual([]);
    expect(holidaysOfYear(PE, 2028)).toEqual([]);
  });
});

describe('the rules panel', () => {
  const holidayFindings = (shifts: LaborShift[]) =>
    evaluateShifts({ jurisdiction: 'PE', timeZone: LIMA }, { id: 'w' }, shifts).findings.filter((f) => f.rule === 'holiday.work');

  it('flags 8 h on Christmas at 2×', () => {
    expect(holidayFindings([shift('2026-12-25', '08:00', '16:00')])).toEqual([
      expect.objectContaining({ verdict: 'premium', hours: 8, multiplier: 2, message: expect.stringContaining('Navidad (2026-12-25)') }),
    ]);
  });

  it('counts only the hours after midnight of a night shift into the holiday', () => {
    // 24 Dec 22:00 to 25 Dec 06:00 (Lima has no DST): 6 h fall on Christmas.
    expect(holidayFindings([shift('2026-12-24', '22:00', '06:00')]).map((f) => f.hours)).toEqual([6]);
  });

  it('flags nothing on an ordinary day, nor in a country without a list', () => {
    expect(holidayFindings([shift('2026-12-23', '08:00', '16:00')])).toEqual([]);
    const es = evaluateShifts({ jurisdiction: 'ES', timeZone: 'Europe/Madrid' }, { id: 'w' }, [
      { id: 'es', ...zonedShiftSpan('2026-12-25', '08:00', '16:00', 'Europe/Madrid') },
    ]).findings;
    expect(es.filter((f) => f.rule === 'holiday.work')).toEqual([]);
  });
});

const lima: BusinessLocation = {
  id: '00000000-0000-0000-0000-0000000000e1', name: 'Café', countryCode: 'PE', regionCode: null, cityCode: null,
  jurisdictionCode: 'PE', timeZone: LIMA, industry: 'food_service', employerHeadcount: null, locationsCount: null,
  detectedHint: null, overrides: [], confirmedBy: 'u', confirmedAt: '2026-10-20T00:00:00Z',
};

describe('labor cost', () => {
  it('adds the 100 % surcharge: 8 h at S/ 10 on Christmas cost S/ 160', () => {
    const ana: Worker = { id: 'a', displayId: 'a', name: 'Ana', role: 'Barista', skills: [], availability: [], hourlyRate: 10 };
    const day: ShiftTemplate = { id: 't', name: 'Día', role: 'Barista', start: '08:00', end: '16:00', coverage: 1 };
    const r = weekLaborCost({
      shifts: [{ id: 's', date: '2026-12-25', workerId: 'a', templateId: 't', location: '', status: 'Draft', template: day, worker: ana }],
      locations: [lima], locationsLoaded: true, weekStart: '2026-12-21',
    });
    expect(r.totals[0]).toMatchObject({ currency: 'PEN', hours: 8, base: 80, premium: 80, total: 160 });
  });
});

describe('the calendar', () => {
  it('names the holidays of the week for the only location', () => {
    expect(weekHolidays([lima], '2026-12-21')).toEqual({ '2026-12-25': 'Navidad' });
    expect(weekHolidays([lima], '2026-12-14')).toEqual({});
    expect(weekHolidays([], '2026-12-21')).toEqual({});
  });
});

describe('drift monitor', () => {
  it(`asks for next year's list ${UPCOMING_PHASE_DAYS} days before it runs out`, () => {
    const listed = (today: string) => driftReport({ PE: PACKS.PE }, today, []).upcomingPhases.filter((p) => p.includes('holidays'));
    expect(listed('2027-10-31')).toEqual([]); // 61 days before 2027-12-31
    expect(listed('2027-11-01')).toEqual([expect.stringContaining('PE › holidays: the list is known only to 2027-12-31 (60 days)')]);
  });
});
