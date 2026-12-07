/**
 * CHG-124: the week's labor cost. Expected amounts are worked out by hand from
 * the law each pack encodes (written next to each case), not read back from
 * the code: FLSA weekly overtime at 1.5× after 40 h, California daily
 * overtime, Colombia's 35 % night surcharge, Peru's unpriced overtime.
 */
import { weekLaborCost, type CostShift } from '../laborCost';
import type { Worker } from '@/types/scheduler';
import type { BusinessLocation } from '@/utils/locationValidation';
import type { ShiftTemplate } from '@/utils/schedulerMetrics';

const location = (over: Partial<BusinessLocation>): BusinessLocation => ({
  id: '00000000-0000-0000-0000-0000000000e1',
  name: 'Store',
  countryCode: 'US',
  regionCode: null,
  cityCode: null,
  jurisdictionCode: 'US',
  timeZone: 'America/New_York',
  industry: 'retail',
  employerHeadcount: null,
  locationsCount: null,
  detectedHint: null,
  overrides: [],
  confirmedBy: 'user_a',
  confirmedAt: '2026-10-20T00:00:00Z',
  ...over,
});

const person = (id: string, name: string, hourlyRate: number | null): Worker => ({
  id, displayId: id, name, role: 'Clerk', skills: [], availability: [], hourlyRate,
});
const template = (start: string, end: string): ShiftTemplate => ({ id: `t-${start}-${end}`, name: 'T', role: 'Clerk', start, end, coverage: 1 });
const DAY = template('09:00', '17:00');

/** `null`: a shift whose template is missing (deleted or not loaded). */
const shift = (id: string, date: string, worker: Worker, t: ShiftTemplate | null = DAY, loc = ''): CostShift => ({
  id, date, workerId: worker.id, templateId: t?.id ?? 'none', location: loc, status: 'Draft', template: t ?? undefined, worker,
});

// Monday 2026-12-07 to Sunday 2026-12-13.
const WEEK = '2026-12-07';
const days = (n: number) => ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'].slice(0, n);

describe('weekLaborCost', () => {
  it('waits for locations and asks for one when there is none', () => {
    const ana = person('a', 'Ana', 20);
    expect(weekLaborCost({ shifts: [shift('s', WEEK, ana)], locations: [], locationsLoaded: false, weekStart: WEEK }).status).toBe('loading');
    expect(weekLaborCost({ shifts: [shift('s', WEEK, ana)], locations: [], locationsLoaded: true, weekStart: WEEK }).status).toBe('no-location');
  });

  it('US, 40 h at $20: $800 and no premium (FLSA overtime starts after 40 h)', () => {
    const ana = person('a', 'Ana', 20);
    const r = weekLaborCost({ shifts: days(5).map((d, i) => shift(`s${i}`, d, ana)), locations: [location({})], locationsLoaded: true, weekStart: WEEK });
    expect(r.totals).toEqual([{ currency: 'USD', hours: 40, ratedHours: 40, base: 800, premium: 0, total: 800, premiums: [] }]);
    expect(r.unrated).toEqual([]);
    expect(r.unpriced).toEqual([]);
  });

  it('US, 48 h at $20: 40 × 20 + 8 × 30 = $1,040', () => {
    const ana = person('a', 'Ana', 20);
    const r = weekLaborCost({ shifts: days(6).map((d, i) => shift(`s${i}`, d, ana)), locations: [location({})], locationsLoaded: true, weekStart: WEEK });
    const [usd] = r.totals;
    expect(usd.base).toBe(960);
    expect(usd.premium).toBe(80);
    expect(usd.total).toBe(1040);
    expect(usd.premiums).toEqual([{ rule: 'pay.overtime.1.5', hours: 8, amount: 80 }]);
  });

  it('California, one 13 h day at $20: 8 h + 4 h at 1.5× + 1 h at 2× = $160 + $120 + $40 = $320', () => {
    const ana = person('a', 'Ana', 20);
    const long = template('06:00', '19:00');
    const r = weekLaborCost({
      shifts: [shift('s', WEEK, ana, long)],
      locations: [location({ jurisdictionCode: 'US-CA', regionCode: 'CA', timeZone: 'America/Los_Angeles' })],
      locationsLoaded: true, weekStart: WEEK,
    });
    const [usd] = r.totals;
    expect(usd.hours).toBe(13);
    expect(usd.base).toBe(260);
    // Overtime premiums: 4 h × 20 × 0.5 = 40 and 1 h × 20 × 1 = 20. The missed meal's hour has no multiplier: listed, not priced.
    expect(usd.premiums.filter((p) => p.rule.startsWith('pay.overtime'))).toEqual([
      { rule: 'pay.overtime.1.5', hours: 4, amount: 40 },
      { rule: 'pay.overtime.2', hours: 1, amount: 20 },
    ]);
    expect(usd.base + 40 + 20).toBe(320);
  });

  it('counts the hours of a person without a rate and names them, without inventing money', () => {
    const ana = person('a', 'Ana', 20);
    const luis = person('l', 'Luis', null);
    const r = weekLaborCost({
      shifts: [shift('a1', WEEK, ana), shift('l1', WEEK, luis), shift('l2', '2026-12-08', luis)],
      locations: [location({})], locationsLoaded: true, weekStart: WEEK,
    });
    expect(r.totals[0]).toMatchObject({ hours: 24, ratedHours: 8, base: 160, total: 160 });
    expect(r.unrated).toEqual([{ workerId: 'l', name: 'Luis', hours: 16 }]);
  });

  it('Colombia, 22:00–06:00 at COP 8,000: 8 night hours × 8,000 × 0.35 = COP 22,400 on top of 64,000', () => {
    const ana = person('a', 'Ana', 8000);
    const night = template('22:00', '06:00');
    const r = weekLaborCost({
      shifts: [shift('s', WEEK, ana, night)],
      locations: [location({ countryCode: 'CO', jurisdictionCode: 'CO', timeZone: 'America/Bogota' })],
      locationsLoaded: true, weekStart: WEEK,
    });
    const [cop] = r.totals;
    expect(cop.currency).toBe('COP');
    expect(cop.base).toBe(64000);
    expect(cop.premiums).toContainEqual({ rule: 'night.premium', hours: 8, amount: 22400 });
  });

  it('Peru, a 10 h day: soles, and the 2 overtime hours are listed as not priced (the 25 % / 35 % is not in the pack)', () => {
    const ana = person('a', 'Ana', 7.5);
    const long = template('08:00', '18:00');
    const r = weekLaborCost({
      shifts: [shift('s', WEEK, ana, long)],
      locations: [location({ countryCode: 'PE', jurisdictionCode: 'PE', timeZone: 'America/Lima' })],
      locationsLoaded: true, weekStart: WEEK,
    });
    expect(r.totals[0]).toMatchObject({ currency: 'PEN', hours: 10, base: 75, premium: 0, total: 75 });
    expect(r.unpriced).toEqual([{ rule: 'daily.overtime', hours: 2 }]);
  });

  it('Poland: the night premium is on the minimum wage, so it is listed, not priced at the person\'s rate', () => {
    const ana = person('a', 'Ana', 40);
    const night = template('22:00', '06:00');
    const r = weekLaborCost({
      shifts: [shift('s', WEEK, ana, night)],
      locations: [location({ countryCode: 'PL', jurisdictionCode: 'PL', timeZone: 'Europe/Warsaw' })],
      locationsLoaded: true, weekStart: WEEK,
    });
    expect(r.totals[0].premiums.find((p) => p.rule === 'night.premium')).toBeUndefined();
    expect(r.unpriced).toContainEqual({ rule: 'night.premium', hours: 8 });
  });

  it('keeps only the visible week, and counts shifts it cannot cost', () => {
    const ana = person('a', 'Ana', 20);
    const r = weekLaborCost({
      shifts: [
        shift('before', '2026-12-06', ana),
        shift('in', WEEK, ana),
        shift('after', '2026-12-14', ana),
        shift('no-template', '2026-12-08', ana, null),
      ],
      locations: [location({})], locationsLoaded: true, weekStart: WEEK,
    });
    expect(r.totals[0].hours).toBe(8);
    expect(r.notCosted).toBe(1);
  });

  it('gives one total per currency when locations use different ones', () => {
    const ana = person('a', 'Ana', 20);
    const rosa = person('r', 'Rosa', 8);
    const us = location({ id: '00000000-0000-0000-0000-0000000000a1', name: 'Miami' });
    const pe = location({ id: '00000000-0000-0000-0000-0000000000b1', name: 'Lima', countryCode: 'PE', jurisdictionCode: 'PE', timeZone: 'America/Lima' });
    const r = weekLaborCost({
      shifts: [shift('a', WEEK, ana, DAY, us.id), shift('r', WEEK, rosa, DAY, pe.id)],
      locations: [us, pe], locationsLoaded: true, weekStart: WEEK,
    });
    expect(r.totals.map((t) => [t.currency, t.total])).toEqual([['USD', 160], ['PEN', 64]]);
  });
});
