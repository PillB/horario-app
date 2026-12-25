/**
 * Instances shared by the auto-assign benchmark and the six-hourly QA round (CHG-153):
 * one week, three roles, availability windows and night workers drawn from a seeded RNG.
 */
import { assignShifts, type AssignmentInput, type LaborConstraints } from '@/services/shiftAssigner';
import { createHighsSolver, type HighsModule } from '@/services/optimizer/highsSolver';
import type { OptimizeInput } from '@/services/optimizer/assignmentModel';
import type { Shift, ShiftTemplate } from '@/utils/schedulerMetrics';
import type { Worker } from '@/types/scheduler';

// eslint-disable-next-line @typescript-eslint/no-require-imports
export const solver = createHighsSolver(require('highs') as () => Promise<HighsModule>);

const mulberry32 = (seed: number) => {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const DATES = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08'];
const ROLES = ['Cook', 'Server', 'Cashier'];
// Spanish limits as the scheduler would merge them: 9 h a day, 40 h a week, 12 h rest.
const CONSTRAINTS: LaborConstraints = { maxDailyHours: 9, maxWeeklyHours: 40, minRestHoursBetweenShifts: 12 };
const WINDOWS = [
  { from: '06:00', to: '16:00' },
  { from: '10:00', to: '23:59' },
  { from: '00:00', to: '23:59' },
  { from: '14:00', to: '23:59' },
];

export const makeCase = (workerCount: number, seed: number): OptimizeInput => {
  const rng = mulberry32(seed);
  const workers: Worker[] = Array.from({ length: workerCount }, (_, i) => {
    const days = DAYS.filter(() => rng() < 0.75);
    const window = WINDOWS[Math.floor(rng() * WINDOWS.length)];
    const nights = rng() < 0.2;
    const availability = days.flatMap((day) => [
      { day, ...window },
      ...(nights ? [{ day, from: '22:00', to: '23:59' }, { day: DAYS[(DAYS.indexOf(day) + 1) % 7], from: '00:00', to: '07:00' }] : []),
    ]);
    return { id: `w${i}`, displayId: `W-${i}`, name: `w${i}`, role: ROLES[i % ROLES.length], skills: [], availability };
  });
  // Demand: about 85 % of what 5 shifts a week per worker could cover, per role.
  const perRole = Math.max(1, Math.round((workerCount / ROLES.length) * 5 * 0.85 / 7));
  const templates: ShiftTemplate[] = ROLES.flatMap((role, r) => {
    const split = [0.4, 0.35, 0.25].map((share) => Math.max(1, Math.round(perRole * share)));
    return [
      { id: `${role}-am`, name: `${role} AM`, role, start: '07:00', end: '15:00', coverage: split[0] },
      { id: `${role}-mid`, name: `${role} mid`, role, start: '11:00', end: '19:00', coverage: split[1] },
      { id: `${role}-pm`, name: `${role} PM`, role, start: '15:00', end: '23:00', coverage: split[2] },
      ...(r === 0 ? [{ id: `${role}-night`, name: `${role} night`, role, start: '23:00', end: '07:00', coverage: 1 }] : []),
    ];
  });
  return { date: DATES[0], dates: DATES, templates, workers, existingRoster: [], constraints: CONSTRAINTS, timeZone: 'Europe/Madrid' };
};

export const toShifts = (assignments: { date: string; templateId: string; workerId: string }[], tag: string): Shift[] =>
  assignments.map((a, i) => ({ id: `${tag}${i}`, ...a, location: '', status: 'Draft' }));

export const greedyWeek = (input: OptimizeInput) => {
  let roster: Shift[] = [];
  const all: { date: string; templateId: string; workerId: string }[] = [];
  for (const date of DATES) {
    const day: AssignmentInput = { ...input, date, existingRoster: roster, templateCatalog: input.templates };
    const result = assignShifts(day);
    all.push(...result.assignments);
    roster = roster.concat(toShifts(result.assignments, date));
  }
  return all;
};

