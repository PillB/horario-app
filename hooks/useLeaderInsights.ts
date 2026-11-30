import { useMemo, useEffect, useRef } from 'react';
import {
  useCapacityForecast,
  type CapacityGap,
  type BurnoutRisk,
  type CapacityTrend,
} from '@/hooks/useCapacityForecast';
import {
  useSchedulerInsights,
  type SchedulerInsight,
} from '@/hooks/useSchedulerInsights';
import { trackEvent } from '@/services/analytics';
import { useIdentity } from '@/contexts/IdentityContext';
import type { AnalyticsRange } from '@/hooks/useAnalytics';

// ─── Public types ─────────────────────────────────────────────────────────────

/**
 * A text to show: a locale key with its parameters, translated by the screen
 * (InsightsPanel), so the hook needs no locale. A plain string is shown as is.
 *
 * Every action names something the app does today (CHG-110, red team M8): the
 * old texts sent the manager to "voluntary shift swaps", "Scheduler →
 * Auto-Assign" and "Post open roles", none of which exist, and quoted revenue
 * from an invented $180 per shift and burnout thresholds with no source.
 */
export type InsightText = string | { key: string; params?: Record<string, string> };

const msg = (key: string, params?: Record<string, string | number>): InsightText => ({
  key: `analytics.recs.${key}`,
  params: params && Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
});

export type RecommendationCategory =
  | 'staffing'
  | 'scheduling'
  | 'compliance'
  | 'retention';

export type RecommendationEffort = 'low' | 'medium' | 'high';

export type RecommendationTimeframe =
  | 'immediate'
  | 'this_week'
  | 'this_month';

export type TacticalRecommendation = {
  id: string;
  priority: number;
  category: RecommendationCategory;
  title: InsightText;
  description: InsightText;
  action: InsightText;
  /** Ordering weight only; never shown (it is not a measured amount). */
  estimatedRevenueImpact: number;
  effort: RecommendationEffort;
  timeframe: RecommendationTimeframe;
};

export type StrategicCategory =
  | 'hiring'
  | 'training'
  | 'process'
  | 'technology';

export type StrategicTimeframe = 'month' | 'quarter' | 'half_year';

export type StrategicRecommendation = {
  id: string;
  category: StrategicCategory;
  title: InsightText;
  insight: InsightText;
  evidence: InsightText[];
  recommendedAction: InsightText;
  projectedImpactPct: number;
  timeframe: StrategicTimeframe;
};

export type UseLeaderInsightsReturn = {
  tactical: TacticalRecommendation[];
  strategic: StrategicRecommendation[];
  loading: boolean;
  /** A source failed to load: the recommendations are not shown as if the data were empty. */
  error: string | null;
};

// ─── Revenue estimation constants ────────────────────────────────────────────

/**
 * Average revenue per uncovered shift unit.
 * Adjust per business type; used when demandTarget.revenuePerUnit is absent.
 */
const DEFAULT_REVENUE_PER_SHIFT_UNIT = 180;

// ─── Pure computation: tactical recommendations ────────────────────────────────

export function generateTacticalRecommendations(
  gaps: CapacityGap[],
  burnoutRisks: BurnoutRisk[],
  insights: SchedulerInsight[],
  uncoveredRevenue: number,
): TacticalRecommendation[] {
  const recommendations: TacticalRecommendation[] = [];
  let priorityCounter = 1;

  // ── Rule 1: Critical capacity gaps → cover role on date ──────────────────
  const criticalGaps = gaps.filter((g) => g.risk === 'critical');
  for (const gap of criticalGaps) {
    const revenueImpact = Math.round(gap.gap * DEFAULT_REVENUE_PER_SHIFT_UNIT);
    recommendations.push({
      id: `tac-critical-gap-${gap.date}-${gap.role}`,
      priority: priorityCounter++,
      category: 'staffing',
      title: msg('criticalGap.title', { role: gap.role, date: gap.date }),
      description: msg('criticalGap.desc', { required: gap.required, available: gap.available, gap: gap.gap, role: gap.role, date: gap.date }),
      action: msg('criticalGap.action', { gap: gap.gap, role: gap.role, date: gap.date }),
      estimatedRevenueImpact: revenueImpact,
      effort: gap.gap === 1 ? 'low' : gap.gap <= 3 ? 'medium' : 'high',
      timeframe: 'immediate',
    });
  }

  // ── Rule 2: Warning-level gaps ────────────────────────────────────────────
  const warningGaps = gaps.filter((g) => g.risk === 'warning');
  for (const gap of warningGaps) {
    const revenueImpact = Math.round(gap.gap * DEFAULT_REVENUE_PER_SHIFT_UNIT * 0.6);
    recommendations.push({
      id: `tac-warning-gap-${gap.date}-${gap.role}`,
      priority: priorityCounter++,
      category: 'staffing',
      title: msg('warningGap.title', { role: gap.role, date: gap.date }),
      description: msg('warningGap.desc', { gap: gap.gap, role: gap.role, date: gap.date }),
      action: msg('warningGap.action', { gap: gap.gap, role: gap.role, date: gap.date }),
      estimatedRevenueImpact: revenueImpact,
      effort: 'low',
      timeframe: 'this_week',
    });
  }

  // ── Rule 3: High burnout risk → redistribute worker shifts ───────────────
  const highBurnout = burnoutRisks.filter((b) => b.risk === 'high');
  for (const worker of highBurnout) {
    recommendations.push({
      id: `tac-burnout-${worker.workerId}`,
      priority: priorityCounter++,
      category: 'retention',
      title: msg('highLoad.title', { name: worker.workerName }),
      description: msg('highLoad.desc', {
        name: worker.workerName,
        pct: Math.round(worker.utilizationPct),
        assigned: Math.round(worker.assignedHours),
        available: Math.round(worker.availableHours),
      }),
      action: msg('highLoad.action', { name: worker.workerName }),
      estimatedRevenueImpact: Math.round(worker.assignedHours * 25),
      effort: 'medium',
      timeframe: 'this_week',
    });
  }

  // ── Rule 4: Medium burnout risk → monitor ────────────────────────────────
  const mediumBurnout = burnoutRisks.filter((b) => b.risk === 'medium');
  if (mediumBurnout.length >= 3) {
    const names = mediumBurnout
      .slice(0, 3)
      .map((b) => b.workerName)
      .join(', ');
    recommendations.push({
      id: 'tac-burnout-medium-group',
      priority: priorityCounter++,
      category: 'retention',
      title: msg('mediumLoad.title', { n: mediumBurnout.length }),
      description: msg('mediumLoad.desc', { n: mediumBurnout.length, names }),
      action: msg('mediumLoad.action'),
      estimatedRevenueImpact: mediumBurnout.length * 300,
      effort: 'low',
      timeframe: 'this_week',
    });
  }

  // ── Rule 5: Many draft shifts → publish pending shifts ───────────────────
  const manyDraftsInsight = insights.find((i) => i.id === 'many-drafts');
  if (manyDraftsInsight) {
    recommendations.push({
      id: 'tac-publish-drafts',
      priority: priorityCounter++,
      category: 'scheduling',
      title: 'Publish pending draft shifts',
      description:
        'Several shifts remain in Draft and are not visible to workers or counted toward ' +
        'coverage. Publishing them will immediately improve your coverage metrics.',
      action:
        // Names the real buttons (components/scheduler/WeekActions.tsx); a test keeps them in step with the labels.
        'Open the Scheduler\'s roster step and press "Publish N draft shifts" in the week box: it checks the week ' +
        'against the labor rules, then publishes its drafts in one step. Then press "Share week" to send it to your team.',
      estimatedRevenueImpact: Math.round(manyDraftsInsight.impactPct * 20),
      effort: 'low',
      timeframe: 'immediate',
    });
  }

  // ── Rule 6: High uncovered revenue → trigger auto-assign ─────────────────
  if (uncoveredRevenue > 1000) {
    recommendations.push({
      id: 'tac-auto-assign-high-revenue',
      priority: priorityCounter++,
      category: 'scheduling',
      title: msg('uncovered.title'),
      description: msg('uncovered.desc', { amount: Math.round(uncoveredRevenue).toLocaleString('en-US') }),
      action: msg('uncovered.action'),
      estimatedRevenueImpact: Math.round(uncoveredRevenue * 0.7),
      effort: 'low',
      timeframe: 'immediate',
    });
  }

  // ── Rule 7: No workers on roster ─────────────────────────────────────────
  const noWorkersInsight = insights.find((i) => i.id === 'no-workers');
  if (noWorkersInsight) {
    recommendations.push({
      id: 'tac-add-workers',
      priority: priorityCounter++,
      category: 'staffing',
      title: msg('noWorkers.title'),
      description: msg('noWorkers.desc'),
      action: msg('noWorkers.action'),
      estimatedRevenueImpact: 500,
      effort: 'medium',
      timeframe: 'immediate',
    });
  }

  // ── Rule 8: Low coverage (non-zero) → fill coverage gaps ─────────────────
  const lowCoverageInsight = insights.find((i) => i.id === 'low-coverage');
  if (lowCoverageInsight) {
    recommendations.push({
      id: 'tac-fill-low-coverage',
      priority: priorityCounter++,
      category: 'scheduling',
      title: msg('lowCoverage.title'),
      description:
        lowCoverageInsight.value === undefined ? lowCoverageInsight.body : msg('lowCoverage.desc', { rate: lowCoverageInsight.value }),
      action: msg('lowCoverage.action'),
      estimatedRevenueImpact: Math.round(lowCoverageInsight.impactPct * 500),
      effort: 'medium' as const,
      timeframe: 'this_week' as const,
    });
  }

  return recommendations.sort((a, b) => a.priority - b.priority);
}

// ─── Pure computation: strategic recommendations ────────────────────────────

export function generateStrategicRecommendations(
  trends: CapacityTrend[],
  burnoutRisks: BurnoutRisk[],
): StrategicRecommendation[] {
  const recommendations: StrategicRecommendation[] = [];

  const risingTrends = trends.filter((t) => t.direction === 'degrading');
  if (risingTrends.length > 0) {
    recommendations.push({
      id: 'str-hire-for-demand',
      category: 'hiring',
      title: msg('hire.title'),
      insight: msg('hire.insight', { n: risingTrends.length }),
      evidence: risingTrends.map((t) => msg('hire.evidence', { role: t.role, n: t.projectedGapIn14Days.toFixed(0) })),
      recommendedAction: msg('hire.action'),
      projectedImpactPct: 15,
      timeframe: 'month',
    });
  }

  const highBurnoutCount = burnoutRisks.filter((b) => b.risk === 'high').length;
  if (highBurnoutCount >= 2) {
    recommendations.push({
      id: 'str-cross-train',
      category: 'training',
      title: msg('crossTrain.title'),
      insight: msg('crossTrain.insight', { n: highBurnoutCount }),
      evidence: [msg('crossTrain.evidence', { n: highBurnoutCount })],
      recommendedAction: msg('crossTrain.action'),
      projectedImpactPct: 10,
      timeframe: 'quarter',
    });
  }

  return recommendations;
}

// ─── Hook ────────────────────────────────────────────────────────────────────

/**
 * `reloadSignal`: each change after mount reloads both sources (see useReloadOnSignal).
 * `range`: the Analytics period; the coverage, draft and hours insights are computed
 * for it. Capacity gaps and workload look ahead from today whatever the period.
 */
export function useLeaderInsights(reloadSignal?: number, range?: AnalyticsRange): UseLeaderInsightsReturn {
  // The signed-in tenant, so an organization switch reloads (was the build-time env id).
  const { accountId } = useIdentity();

  const {
    gaps,
    burnoutRisks,
    trends,
    loading: capacityLoading,
    error: capacityError,
  } = useCapacityForecast(accountId, reloadSignal);

  const { insights, loading: insightsLoading, error: insightsError } = useSchedulerInsights(accountId, reloadSignal, range);
  const error = capacityError ?? insightsError;

  const lastEventRef = useRef<string | null>(null);

  const tactical = useMemo(
    () => generateTacticalRecommendations(gaps, burnoutRisks, insights, 0),
    [gaps, burnoutRisks, insights],
  );

  const strategic = useMemo(
    () => generateStrategicRecommendations(trends, burnoutRisks),
    [trends, burnoutRisks],
  );

  const loading = capacityLoading || insightsLoading;

  // Emit analytics only when the top recommendation changes
  useEffect(() => {
    if (loading || tactical.length === 0) return;
    const topId = tactical[0].id;
    if (lastEventRef.current === topId) return;
    lastEventRef.current = topId;
    void (trackEvent as (e: string, p: Record<string, unknown>) => Promise<void>)(
      'leader_insights_generated',
      { tacticalCount: tactical.length, strategicCount: strategic.length, topRecommendationId: topId },
    );
  }, [loading, tactical, strategic]);

  return { tactical, strategic, loading, error };
}