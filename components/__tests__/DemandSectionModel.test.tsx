/**
 * DemandSection — the chosen forecast model, its backtest accuracy, the
 * planned headcount at the service level and the prediction interval.
 */
// jest.mock below is hoisted above these imports by babel-jest.
import React from 'react';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { DemandSection } from '../scheduler/DemandSection';
import { type DemandForecast, type ForecastNotices } from '@/services/demandForecast';
import { type RoleModelSummary } from '@/services/forecasting/statisticalForecast';

jest.mock('@/contexts/LocaleContext', () => {
  const { en } = jest.requireActual('@/locales/en');
  const resolve = (path: string): unknown =>
    path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], en);
  return {
    useT: () => ({
      t: (path: string, params?: Record<string, string>) => {
        const value = resolve(path);
        if (typeof value !== 'string') return path;
        return value.replace(/\{(\w+)\}/g, (_: string, k: string) => params?.[k] ?? `{${k}}`);
      },
    }),
  };
});

const noop = () => undefined;
const field = () => noop;

const MODELS: RoleModelSummary[] = [
  {
    role: 'Cook',
    model: 'holtWinters',
    mase: 0.734,
    scores: [],
    historyDays: 400,
    lastDataDate: '2026-10-19',
    historyEndsDaysAgo: 0,
    backtestOrigins: 10,
    intervalSource: 'backtest',
    params: {},
    recentCheck: {
      weeks: 8,
      meanAbsError: 1.04,
      mase: 0.912,
      naiveMase: 1.2,
      coverage: 0.84,
      intervalLevel: 0.8,
      plannedHit: 0.857,
      days: [
        { date: '2026-10-18', actual: 4, expected: 3.5, planned: 4, lower: 2, upper: 5 },
        { date: '2026-10-19', actual: 6, expected: 3.8, planned: 5, lower: 2.2, upper: 5.4 },
      ],
    },
  },
  {
    role: 'Host',
    model: 'seasonalNaive',
    mase: null,
    scores: [],
    historyDays: 20,
    lastDataDate: '2026-10-19',
    historyEndsDaysAgo: 0,
    backtestOrigins: 0,
    intervalSource: 'in-sample',
    params: {},
    recentCheck: null,
  },
];

const TARGETS: DemandForecast[] = [
  {
    date: '2026-10-21',
    role: 'Cook',
    required: 5,
    expected: 3.62,
    serviceLevel: 0.8,
    intervalLevel: 0.8,
    lowerBound: 2.4,
    upperBound: 5.3,
    model: 'holtWinters',
    mase: 0.734,
    source: 'model',
  },
];

const render = (forecastModels?: RoleModelSummary[], forecastNotices?: ForecastNotices): ReactTestRenderer => {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <DemandSection
        fallbackMode="homogeneous"
        setFallbackMode={noop}
        onBulkSave={noop}
        fallbackForm={{ role: '', startDate: '', days: '7', homogeneousDemand: '', shiftsPerDay: '', workersPerShift: '', notes: '' }}
        updateFallbackField={field}
        handleFallbackSubmit={noop}
        fallbackError={null}
        fallbackMessage={null}
        targetForm={{ date: '', role: '', required: '', notes: '' }}
        updateTargetField={field}
        handleTargetSubmit={noop}
        targetError={null}
        forecastButtonLabel="Run forecast"
        forecastHelperText="Ready"
        forecastActionDisabled={false}
        runForecast={noop}
        baselineTargetsRef={{ current: null }}
        demandTargets={TARGETS}
        roster={[]}
        shiftTemplates={[]}
        forecastError={null}
        forecastModels={forecastModels}
        forecastNotices={forecastNotices}
      />,
    );
  });
  return tree;
};

const allText = (tree: ReactTestRenderer): string =>
  tree.root
    .findAll((node) => typeof node.props.children === 'string' || Array.isArray(node.props.children))
    .map((node) => [node.props.children].flat().filter((c: unknown) => typeof c === 'string').join(''))
    .join('\n');

describe('DemandSection forecast model', () => {
  it('shows the model chosen per role and its MASE', () => {
    const text = allText(render(MODELS));
    expect(text).toContain('Forecast model');
    expect(text).toContain('Cook: Holt-Winters (weekly pattern, damped trend)');
    // The in-selection MASE is labelled as optimistic (CHG-118)…
    expect(text).toContain('MASE 0.73 on the 10 backtests that chose it (optimistic');
    expect(text).toContain('Host: Seasonal naive (same day last week)');
    expect(text).toContain('Only 20 days of history');
  });

  it('shows the out-of-sample check: error per day, plan coverage, MASE against naive, range coverage (CHG-118)', () => {
    const tree = render(MODELS);
    const text = allText(tree);
    expect(text).toContain('Checked on the last 8 weeks it had not seen: off by 1.0 people a day on average, and the plan covered demand on 86% of days.');
    expect(text).toContain('MASE 0.91 on those days (repeating last week: 1.20); the 80% range held 84% of days.');
    expect(text).toContain('2026-10-18 to 2026-10-19.');
    // One check, for the role that has one; the short day is marked.
    const host = (testID: string) => tree.root.findAll((n) => typeof n.type === 'string' && n.props.testID === testID);
    expect(host('forecast-check')).toHaveLength(1);
    expect(host('forecast-check-missed')).toHaveLength(1); // 6 worked against 5 planned
    const chart = tree.root.findAll((n) => n.props.accessibilityRole === 'image' && typeof n.props.accessibilityLabel === 'string');
    expect(chart.map((n) => n.props.accessibilityLabel)).toContain(
      'Chart of 2 days: shifts worked against the planned headcount; the plan fell short on 1 days.',
    );
  });

  it('shows the planned percentile, the expected value and the interval for a model target', () => {
    const text = allText(render(MODELS));
    expect(text).toContain('Plans for the 80th percentile (expected 3.6)');
    expect(text).toContain('80% range: 2.4 – 5.3');
    expect(text).toContain('5 needed');
  });

  it('shows no model block before a statistical forecast has run', () => {
    expect(allText(render())).not.toContain('Forecast model');
  });
});

describe('DemandSection forecast notices (CHG-087)', () => {
  it('says when the shift history ends long before today', () => {
    const text = allText(render(MODELS, { historyEndsDaysAgo: 130, signalsTruncated: false }));
    expect(text).toContain('Shift history ends 130 days ago; the days since count as no demand.');
    expect(text).not.toContain('Too many demand signals');
  });

  it('stays quiet about a short gap', () => {
    const text = allText(render(MODELS, { historyEndsDaysAgo: 3, signalsTruncated: false }));
    expect(text).not.toContain('Shift history ends');
  });

  it('says when the proxy left out old signals', () => {
    const text = allText(render(MODELS, { historyEndsDaysAgo: 0, signalsTruncated: true }));
    expect(text).toContain('Too many demand signals to load: the oldest past signals were left out.');
  });
});
