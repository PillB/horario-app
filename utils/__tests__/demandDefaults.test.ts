/**
 * What the Demand step's forms start with (CHG-161). The café of the UX walkthrough
 * (2026-12-20, Lima): Barra needs one person in the morning and one in the afternoon,
 * Cocina one a day.
 */
import { defaultDemandRole, demandStartDate, peoplePerDay, targetFor } from '@/utils/demandDefaults';

const TEMPLATES = [
  { role: 'Barra', coverage: 1 },
  { role: 'Cocina', coverage: 1 },
  { role: 'Barra', coverage: 2 },
];

describe('defaultDemandRole', () => {
  it("is the first template's role, else the first person's, else empty", () => {
    expect(defaultDemandRole(TEMPLATES, [{ role: 'Salón' }])).toBe('Barra');
    expect(defaultDemandRole([], [{ role: 'Salón' }])).toBe('Salón');
    expect(defaultDemandRole([], [])).toBe('');
  });
});

describe('peoplePerDay', () => {
  it("adds up the coverage of the role's templates, whatever the case", () => {
    expect(peoplePerDay('Barra', TEMPLATES)).toBe('3');
    expect(peoplePerDay(' cocina ', TEMPLATES)).toBe('1');
  });
  it('is empty for a role no template has, so nothing is made up', () => {
    expect(peoplePerDay('Salón', TEMPLATES)).toBe('');
    expect(peoplePerDay('', TEMPLATES)).toBe('');
  });
});

describe('demandStartDate', () => {
  it('on Saturday 2026-12-19 is Monday 2026-12-21, the week being planned', () => {
    expect(demandStartDate('2026-12-19', [])).toBe('2026-12-21');
  });
  it('on a Tuesday is today: this week is the one being planned and has started', () => {
    expect(demandStartDate('2026-12-22', [])).toBe('2026-12-22');
  });
  it('follows the week that has drafts', () => {
    expect(demandStartDate('2026-12-22', [{ date: '2027-01-06', status: 'Draft' }])).toBe('2027-01-04');
  });
});

describe('targetFor', () => {
  const stored = [{ date: '2026-12-21', role: 'Cocina', required: 2 }] as Parameters<typeof targetFor>[0];
  it('matches the day and the role, whatever the case', () => {
    expect(targetFor(stored, '2026-12-21', 'cocina ')?.required).toBe(2);
    expect(targetFor(stored, '2026-12-22', 'Cocina')).toBeUndefined();
    expect(targetFor(stored, '2026-12-21', '')).toBeUndefined();
  });
});
