/**
 * The labor-rule question before a publish (CHG-110). Oracle: Spain's Estatuto de
 * los Trabajadores art. 34.3 requires 12 h between the end of one working day and
 * the start of the next; a 17:00–23:00 close followed by a 07:00 open leaves 8 h,
 * a violation. Six-hour shifts keep art. 34.4's break rule (over 6 h) out of it. US federal law has
 * no rest minimum for adults, so the same pair in Ohio is not one.
 */
import { evaluateCompliance, type ComplianceShift } from '@/hooks/useCompliance';
import type { Worker } from '@/types/scheduler';
import type { BusinessLocation } from '@/utils/locationValidation';
import type { ShiftTemplate } from '@/utils/schedulerMetrics';
import { calendarWeekStart, needsConfirm, publishCheckMessage, shiftPublishCheck, shiftsInWeek, swapApprovalCheck, weekPublishCheck } from '@/utils/weekPublish';

const location = (over: Partial<BusinessLocation>): BusinessLocation => ({
  id: '00000000-0000-0000-0000-0000000000e1',
  name: 'Madrid Centro',
  countryCode: 'ES',
  regionCode: null,
  cityCode: null,
  jurisdictionCode: 'ES',
  timeZone: 'Europe/Madrid',
  industry: 'retail',
  employerHeadcount: null,
  locationsCount: null,
  detectedHint: null,
  overrides: [],
  confirmedBy: 'user_a',
  confirmedAt: '2026-10-20T00:00:00Z',
  ...over,
});
const MADRID = location({});
const OHIO = location({ id: '00000000-0000-0000-0000-0000000000u1', name: 'Columbus', countryCode: 'US', regionCode: 'OH', jurisdictionCode: 'US', timeZone: 'America/New_York' });

const ana: Worker = { id: 'w-ana', displayId: 'W-1', name: 'Ana', role: 'Clerk', skills: [], availability: [] };
const close: ShiftTemplate = { id: 't-close', name: 'Close', role: 'Clerk', start: '17:00', end: '23:00', coverage: 1 };
const open: ShiftTemplate = { id: 't-open', name: 'Open', role: 'Clerk', start: '07:00', end: '13:00', coverage: 1 };
const shift = (id: string, date: string, template: ShiftTemplate, loc = ''): ComplianceShift => ({
  id, date, workerId: ana.id, templateId: template.id, location: loc, status: 'Draft', template, worker: ana,
});

// Sunday 2026-11-01 to Saturday 2026-11-07.
const WEEK = '2026-11-01';
const clopening = [shift('s-mon', '2026-11-02', close), shift('s-tue', '2026-11-03', open)];
const fine = [shift('s-mon', '2026-11-02', open), shift('s-wed', '2026-11-04', open)];
const t = (key: string, params?: Record<string, string>) => `${key}${params ? JSON.stringify(params) : ''}`;

describe('weekPublishCheck', () => {
  it('counts the week\'s violations (8 h rest in Spain)', () => {
    const compliance = evaluateCompliance({ shifts: clopening, locations: [MADRID], locationsLoaded: true, weekStart: WEEK });
    const check = weekPublishCheck(compliance, ['s-mon', 's-tue']);
    expect(check).toEqual({ violations: 1, unchecked: 0 });
    expect(needsConfirm(check)).toBe(true);
  });

  it('asks nothing for a week with no violation', () => {
    const inOhio = evaluateCompliance({ shifts: clopening, locations: [OHIO], locationsLoaded: true, weekStart: WEEK });
    expect(weekPublishCheck(inOhio, ['s-mon', 's-tue'])).toEqual({ violations: 0, unchecked: 0 });
    const rested = evaluateCompliance({ shifts: fine, locations: [MADRID], locationsLoaded: true, weekStart: WEEK });
    expect(needsConfirm(weekPublishCheck(rested, ['s-mon', 's-wed']))).toBe(false);
  });

  it('counts shifts that could not be checked, so "no violations" never means "not checked"', () => {
    const none = evaluateCompliance({ shifts: fine, locations: [], locationsLoaded: true, weekStart: WEEK });
    expect(weekPublishCheck(none, ['s-mon', 's-wed'])).toEqual({ violations: 0, unchecked: 2 });
    // Two locations and the shifts name neither: not checked.
    const unlinked = evaluateCompliance({ shifts: fine, locations: [MADRID, OHIO], locationsLoaded: true, weekStart: WEEK });
    expect(weekPublishCheck(unlinked, ['s-mon'])).toEqual({ violations: 0, unchecked: 1 });
  });
});

describe('shiftPublishCheck', () => {
  it('counts only the violations that involve the shift, in its own calendar week', () => {
    const other = shift('s-thu', '2026-11-05', open);
    expect(shiftPublishCheck(clopening[1], [...clopening, other], [MADRID], true)).toEqual({ violations: 1, unchecked: 0 });
    expect(shiftPublishCheck(other, [...clopening, other], [MADRID], true)).toEqual({ violations: 0, unchecked: 0 });
  });

  it('checks a shift of a later week, not the week on screen', () => {
    const later = [shift('n-mon', '2026-11-09', close), shift('n-tue', '2026-11-10', open)];
    // Weeks run Monday to Sunday, as on Home and in auto-assign (CHG-111): a Sunday belongs to
    // the week that started six days before, not to the next one.
    expect(calendarWeekStart('2026-11-10')).toBe('2026-11-09');
    expect(calendarWeekStart('2026-11-09')).toBe('2026-11-09');
    expect(calendarWeekStart('2026-11-15')).toBe('2026-11-09');
    expect(shiftPublishCheck(later[1], later, [MADRID], true)).toEqual({ violations: 1, unchecked: 0 });
  });

  it('says a shift with no location to check against is unchecked', () => {
    expect(shiftPublishCheck(fine[0], fine, [], true)).toEqual({ violations: 0, unchecked: 1 });
    expect(shiftPublishCheck(fine[0], fine, [MADRID], false)).toEqual({ violations: 0, unchecked: 1 });
  });
});

describe('shiftsInWeek and the message', () => {
  it('keeps the seven days from the first, both ends included', () => {
    const dates = ['2026-10-31', '2026-11-01', '2026-11-07', '2026-11-08'].map((date) => ({ date }));
    expect(shiftsInWeek(dates, WEEK).map((s) => s.date)).toEqual(['2026-11-01', '2026-11-07']);
  });

  it('names both counts and asks', () => {
    expect(publishCheckMessage({ violations: 2, unchecked: 1 }, t)).toBe(
      'weekActions.confirm.violations{"n":"2"} weekActions.confirm.unchecked{"n":"1"} weekActions.confirm.question',
    );
    expect(publishCheckMessage({ violations: 0, unchecked: 3 }, t)).toBe('weekActions.confirm.unchecked{"n":"3"} weekActions.confirm.question');
  });
});

// CHG-111 red-team fix: approving a swap ran no labor check although the docs said it did.
describe('swapApprovalCheck', () => {
  const ben: Worker = { id: 'w-ben', displayId: 'W-2', name: 'Ben', role: 'Clerk', skills: [], availability: [] };
  // Ben closes Monday 17:00–23:00 in Madrid; Ana offers her Tuesday 07:00 open.
  const bensClose: ComplianceShift = { ...shift('b-mon', '2026-11-02', close, MADRID.id), workerId: ben.id, worker: ben };
  const anasOpen = shift('a-tue', '2026-11-03', open, MADRID.id);

  it('finds the 8 h rest Ben would get if he took the open after his close (Spain, 12 h)', () => {
    const check = swapApprovalCheck({ rosterId: 'a-tue', takerWorkerId: ben.id }, [bensClose, anasOpen], ben, [MADRID], true);
    expect(check).toEqual({ violations: 1, unchecked: 0 });
    expect(needsConfirm(check)).toBe(true);
    // The same shift stays fine with Ana, who did not close Monday: the finding is the move's.
    expect(shiftPublishCheck(anasOpen, [bensClose, anasOpen], [MADRID], true)).toEqual({ violations: 0, unchecked: 0 });
  });

  it('asks nothing when the taker is rested, and says "not checked" for a shift it cannot see', () => {
    const bensWed: ComplianceShift = { ...shift('b-wed', '2026-11-04', close, MADRID.id), workerId: ben.id, worker: ben };
    expect(swapApprovalCheck({ rosterId: 'a-tue', takerWorkerId: ben.id }, [bensWed, anasOpen], ben, [MADRID], true)).toEqual({ violations: 0, unchecked: 0 });
    expect(swapApprovalCheck({ rosterId: 'gone', takerWorkerId: ben.id }, [anasOpen], ben, [MADRID], true)).toEqual({ violations: 0, unchecked: 1 });
  });
});
