import { defaultPlanningWeek, formDateForWeek, weekStartOf } from '../planningWeek';

// Calendar checked by hand: 2026-12-21 is a Monday, 2026-12-24 a Thursday,
// 2026-12-19 a Saturday, 2026-12-20 a Sunday, 2026-12-31 a Thursday, 2027-01-01 a Friday.
describe('defaultPlanningWeek', () => {
  it('opens next week on a Saturday night with nothing drafted (the walkthrough case)', () => {
    expect(defaultPlanningWeek('2026-12-19', [])).toBe('2026-12-21');
  });

  it('stays on this week from Monday to Wednesday', () => {
    expect(defaultPlanningWeek('2026-12-21', [])).toBe('2026-12-21');
    expect(defaultPlanningWeek('2026-12-23', [])).toBe('2026-12-21');
  });

  it('looks ahead from Thursday through Sunday', () => {
    expect(defaultPlanningWeek('2026-12-24', [])).toBe('2026-12-28');
    expect(defaultPlanningWeek('2026-12-27', [])).toBe('2026-12-28');
  });

  it('goes to the earliest week with an unfinished draft, even ahead of the look-ahead week', () => {
    const shifts = [
      { date: '2027-01-12', status: 'Draft' },
      { date: '2027-01-05', status: 'Draft' },
      { date: '2026-12-29', status: 'Published' },
    ];
    expect(defaultPlanningWeek('2026-12-21', shifts)).toBe('2027-01-04');
  });

  it('ignores drafts on days already past', () => {
    expect(defaultPlanningWeek('2026-12-24', [{ date: '2026-12-22', status: 'Draft' }])).toBe('2026-12-28');
  });

  it('keeps a draft dated today in this week', () => {
    expect(defaultPlanningWeek('2026-12-24', [{ date: '2026-12-24', status: 'Draft' }])).toBe('2026-12-21');
  });

  it('crosses the year end', () => {
    expect(defaultPlanningWeek('2026-12-31', [])).toBe('2027-01-04');
    expect(weekStartOf('2027-01-01')).toBe('2026-12-28');
  });
});

describe('formDateForWeek', () => {
  it('uses the Monday of a week not started yet', () => {
    expect(formDateForWeek('2026-12-28', '2026-12-24')).toBe('2026-12-28');
  });

  it('uses today inside the current week, so a fill does not reach days already worked', () => {
    expect(formDateForWeek('2026-12-21', '2026-12-24')).toBe('2026-12-24');
  });

  it('keeps the Monday of a past week the manager went back to', () => {
    expect(formDateForWeek('2026-12-07', '2026-12-24')).toBe('2026-12-07');
  });
});
