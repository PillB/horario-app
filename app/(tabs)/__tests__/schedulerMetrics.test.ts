import type { DemandForecast } from '@/services/demandForecast';
import { countUncoveredPositions, type Shift, type ShiftTemplate } from '@/utils/schedulerMetrics';

// CHG-147: one Published roster shift is one person, whatever the template's `coverage`.
const templates: ShiftTemplate[] = [
  { id: 'support', name: 'Support Shift', role: 'Support', start: '09:00', end: '17:00', coverage: 2 },
  { id: 'front', name: 'Front Desk', role: 'Front Desk', start: '08:00', end: '12:00', coverage: 1 },
];

const shift = (id: string, date: string, templateId: string, status: Shift['status']): Shift => ({
  id, date, workerId: `W-${id}`, templateId, location: 'HQ', status,
});

describe('countUncoveredPositions', () => {
  it('counts one person per published shift, not the template coverage', () => {
    const target: DemandForecast = { date: '2024-12-12', role: 'Support', required: 3 };
    // Before CHG-147 the one person on a coverage-2 template counted as 2, leaving a gap of 1.
    expect(countUncoveredPositions([target], [shift('p1', '2024-12-12', 'support', 'Published')], templates))
      .toEqual({ totalGap: 2, totalRequired: 3 });
  });

  it('ignores drafts, other dates, other roles and shifts whose template is gone', () => {
    const roster = [
      shift('d1', '2024-12-13', 'support', 'Draft'),
      shift('p1', '2024-12-14', 'support', 'Published'),
      shift('p2', '2024-12-13', 'front', 'Published'),
      shift('p3', '2024-12-13', 'deleted', 'Published'),
    ];
    const targets: DemandForecast[] = [
      { date: '2024-12-13', role: 'Support', required: 2 },
      { date: '2024-12-13', role: 'Front Desk', required: 1 },
    ];
    expect(countUncoveredPositions(targets, roster, templates)).toEqual({ totalGap: 2, totalRequired: 3 });
  });

  it('never counts extra people on one target against a gap on another', () => {
    const roster = [
      shift('a', '2024-12-15', 'front', 'Published'),
      shift('b', '2024-12-15', 'front', 'Published'),
      shift('c', '2024-12-15', 'front', 'Published'),
    ];
    const targets: DemandForecast[] = [
      { date: '2024-12-15', role: 'Front Desk', required: 1 },
      { date: '2024-12-15', role: 'Support', required: 2 },
    ];
    expect(countUncoveredPositions(targets, roster, templates)).toEqual({ totalGap: 2, totalRequired: 3 });
  });

  it('counts model forecasts as well as overrides (the Demand step compares them)', () => {
    const targets: DemandForecast[] = [
      { date: '2024-12-16', role: 'Support', required: 1, source: 'model' } as DemandForecast,
      { date: '2024-12-16', role: 'Front Desk', required: 2, source: 'override' } as DemandForecast,
    ];
    expect(countUncoveredPositions(targets, [], templates)).toEqual({ totalGap: 3, totalRequired: 3 });
  });

  it('is zero for no demand', () => {
    expect(countUncoveredPositions([], [shift('p', '2024-12-12', 'support', 'Published')], templates)).toEqual({ totalGap: 0, totalRequired: 0 });
  });
});
