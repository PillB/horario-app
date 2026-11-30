/**
 * CHG-110: the business limits of Advanced controls are stored per location as
 * stricter-only overrides, and every auto-assign run reads them from the stored
 * location (so they survive a reload). The law's values come from the statutes
 * cited in the packs: Germany ArbZG §5(1), 11 h rest between working days;
 * Ontario ESA 2000 s.17, 48 h a week.
 */
import { autoAssignSettings } from '@/utils/autoAssignSettings';
import { checkBusinessLimits, limitsFromOverrides, parseLimitField, withBusinessLimits } from '@/utils/businessLimits';

const DATE = '2026-12-01';
const berlin = { jurisdictionCode: 'DE', timeZone: 'Europe/Berlin', overrides: [] as Record<string, unknown>[] };
const toronto = { jurisdictionCode: 'CA-ON', timeZone: 'America/Toronto', overrides: [] as Record<string, unknown>[] };

describe('checkBusinessLimits', () => {
  it('saves a rest stricter than the law (12 h in Germany, where ArbZG §5(1) sets 11 h)', () => {
    expect(checkBusinessLimits(berlin, { minRestHours: 12, maxWeeklyHours: null }, DATE)).toEqual({
      ok: true,
      overrides: [{ rule: 'rest.minHours', value: 12 }],
    });
  });

  it.each([11, 10])('explains instead of saving a rest of %s h in Germany: the law already requires 11 h', (value) => {
    expect(checkBusinessLimits(berlin, { minRestHours: value, maxWeeklyHours: null }, DATE)).toEqual({
      ok: false, kind: 'not_stricter', field: 'minRestHours', value, law: 11, place: 'Germany',
    });
  });

  it('explains a weekly maximum at or above the law (Ontario, 48 h) and saves one below it', () => {
    expect(checkBusinessLimits(toronto, { minRestHours: null, maxWeeklyHours: 48 }, DATE)).toMatchObject({ ok: false, field: 'maxWeeklyHours', law: 48 });
    expect(checkBusinessLimits(toronto, { minRestHours: null, maxWeeklyHours: 47.5 }, DATE)).toEqual({
      ok: true, overrides: [{ rule: 'weekly.maxHours', value: 47.5 }],
    });
  });

  it('refuses values outside the override ranges with the field named', () => {
    expect(checkBusinessLimits(berlin, { minRestHours: 25, maxWeeklyHours: null }, DATE)).toEqual({ ok: false, kind: 'out_of_range', field: 'minRestHours', max: 24 });
    expect(checkBusinessLimits(toronto, { minRestHours: null, maxWeeklyHours: 0 }, DATE)).toEqual({ ok: false, kind: 'out_of_range', field: 'maxWeeklyHours', max: 168 });
  });

  it('keeps the location\'s other overrides and drops a limit left empty', () => {
    const stored = [{ rule: 'daily.maxHours', value: 9, note: 'union' }, { rule: 'rest.minHours', value: 13 }];
    expect(withBusinessLimits(stored, { minRestHours: null, maxWeeklyHours: 40 })).toEqual([
      { rule: 'daily.maxHours', value: 9, note: 'union' },
      { rule: 'weekly.maxHours', value: 40 },
    ]);
    expect(limitsFromOverrides(stored)).toEqual({ minRestHours: 13, maxWeeklyHours: null });
  });
});

describe('parseLimitField', () => {
  it('reads empty as no limit, a decimal comma as a decimal, and text as invalid', () => {
    expect(parseLimitField('  ')).toBeNull();
    expect(parseLimitField('11,5')).toBe(11.5);
    expect(parseLimitField('ten')).toBeUndefined();
  });
});

describe('a saved limit reaches auto-assign from the stored location (survives a reload)', () => {
  it('uses the stored 12 h rest and 40 h week in Germany', () => {
    const saved = checkBusinessLimits(berlin, { minRestHours: 12, maxWeeklyHours: 40 }, DATE);
    if (!saved.ok) throw new Error(`expected the limits to be accepted, got ${JSON.stringify(saved)}`);
    // What a reload reads: the location row with the overrides as stored.
    const reloaded = { ...berlin, overrides: JSON.parse(JSON.stringify(saved.overrides)) as unknown[] };
    const { constraints } = autoAssignSettings(DATE, reloaded);
    expect(constraints).toMatchObject({ minRestHoursBetweenShifts: 12, maxWeeklyHours: 40 });
  });
});
