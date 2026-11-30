import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { brand, Colors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import type { DemandForecast } from '@/services/demandForecast';
import {
  applyForecastEnhancements,
  SHORT_SALES_HISTORY_DAYS,
  type DemandRecommendation,
  type ForecastReason,
  type PosSalesRow,
} from '@/services/forecastEngine';
import type { Shift, ShiftTemplate } from '@/utils/schedulerMetrics';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_VISIBLE = 5;
/** Fallback shift duration in hours when no template data is available. */
const FALLBACK_SHIFT_HOURS = 8;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Derive total scheduled worker-hours per date from published shifts.
 * Uses the matching ShiftTemplate start/end times when available;
 * falls back to FALLBACK_SHIFT_HOURS per shift.
 */
function buildScheduledHoursByDate(
  roster: Shift[],
  shiftTemplates: ShiftTemplate[],
): Record<string, number> {
  const templateMap = new Map<string, ShiftTemplate>(
    shiftTemplates.map((t) => [t.id, t]),
  );

  const result: Record<string, number> = {};

  for (const shift of roster) {
    if (shift.status !== 'Published') continue;

    let hours = FALLBACK_SHIFT_HOURS;
    const template = templateMap.get(shift.templateId);
    if (template) {
      // Parse "HH:MM" strings
      const toMinutes = (t: string): number => {
        const parts = t.split(':');
        const h = parseInt(parts[0] ?? '0', 10);
        const m = parseInt(parts[1] ?? '0', 10);
        return h * 60 + m;
      };
      const startMin = toMinutes(template.start);
      const endMin = toMinutes(template.end);
      // Handle overnight shifts
      const durationMin =
        endMin > startMin ? endMin - startMin : 24 * 60 - startMin + endMin;
      hours = durationMin / 60;
    }

    result[shift.date] = (result[shift.date] ?? 0) + hours;
  }

  return result;
}

type T = ReturnType<typeof useT>['t'];

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

type RecommendationRowProps = { rec: DemandRecommendation; t: T };

/** A reason in the user's language; its weekday ("Mon") becomes the locale's own abbreviation (CHG-110). */
export const reasonText = (reason: ForecastReason, t: T): string => {
  const params = reason.params?.day ? { ...reason.params, day: t(`weekday.${reason.params.day.toLowerCase()}`) || reason.params.day } : reason.params;
  return t(reason.key, params);
};

const RecommendationRow: React.FC<RecommendationRowProps> = ({ rec, t }) => {
  const visibleReasons = rec.reasonKeys.slice(0, 2).map((reason) => reasonText(reason, t));
  const adjusted = rec.adjustedRequired;
  const base = rec.baseRequired;
  const changed = adjusted !== base;

  return (
    <View
      style={styles.recRow}
      accessibilityRole="text"
      accessibilityLabel={t('scheduler.salesAdjusted.rowA11y', { date: rec.date, role: rec.role, base: String(base), adjusted: String(adjusted) })}
    >
      {/* Header row */}
      <View style={styles.recHeader}>
        <Text style={styles.recDate}>{rec.date}</Text>
        <Text style={styles.recRole}>{rec.role}</Text>
        <View style={styles.recHeadcount}>
          <Text style={styles.recBase}>{base}</Text>
          <Text style={styles.recArrow}>{' → '}</Text>
          <Text
            style={[
              styles.recAdjusted,
              changed && (adjusted > base ? styles.recUp : styles.recDown),
            ]}
          >
            {adjusted}
          </Text>
          <Text style={styles.recUnit}>{` ${t('scheduler.salesAdjusted.people')}`}</Text>
        </View>
      </View>

      {/* Reasons */}
      {visibleReasons.map((reason, idx) => (
        <View key={idx} style={styles.reasonRow}>
          <Text style={styles.bullet}>{'• '}</Text>
          <Text style={styles.reasonText}>{reason}</Text>
        </View>
      ))}
    </View>
  );
};

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export type ForecastEnhancementsCardProps = {
  sales: PosSalesRow[];
  baseForecast: DemandForecast[];
  roster: Shift[];
  shiftTemplates: ShiftTemplate[];
};

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export const ForecastEnhancementsCard: React.FC<
  ForecastEnhancementsCardProps
> = ({ sales, baseForecast, roster, shiftTemplates }) => {
  const { t } = useT();
  const recommendations = useMemo<DemandRecommendation[]>(() => {
    if (sales.length === 0 || baseForecast.length === 0) return [];

    const scheduledHoursByDate = buildScheduledHoursByDate(roster, shiftTemplates);
    const base = baseForecast.map((f) => ({
      date: f.date,
      role: f.role,
      required: f.required,
    }));

    return applyForecastEnhancements(base, sales, scheduledHoursByDate);
  }, [sales, baseForecast, roster, shiftTemplates]);

  if (recommendations.length === 0) return null;

  const visible = recommendations.slice(0, MAX_VISIBLE);
  const salesDays = recommendations[0]?.salesDays ?? 0;
  const shortHistory = salesDays < SHORT_SALES_HISTORY_DAYS;
  const hidden = recommendations.length - MAX_VISIBLE;

  return (
    <View
      style={styles.card}
      accessibilityRole="none"
      accessibilityLabel={t('scheduler.salesAdjusted.title')}
      testID="sales-adjusted-forecast"
    >
      {/* Card header */}
      <View style={styles.cardHeader}>
        <Text style={styles.cardTitle}>{t('scheduler.salesAdjusted.title')}</Text>
      </View>
      <Text style={styles.historyText}>
        {t('scheduler.salesAdjusted.basedOn', { n: String(salesDays) })}
      </Text>

      {/* Short history: said, not scored */}
      {shortHistory && (
        <View style={styles.disclaimer}>
          <Text style={styles.disclaimerText}>
            {t('scheduler.salesAdjusted.shortHistory', { n: String(SHORT_SALES_HISTORY_DAYS) })}
          </Text>
        </View>
      )}

      {/* Recommendation rows */}
      {visible.map((rec, idx) => (
        <React.Fragment key={`${rec.date}-${rec.role}`}>
          {idx > 0 && <View style={styles.divider} />}
          <RecommendationRow rec={rec} t={t} />
        </React.Fragment>
      ))}

      {/* Overflow note */}
      {hidden > 0 && (
        <Text style={styles.overflowNote}>
          {t('scheduler.salesAdjusted.more', { n: String(hidden) })}
        </Text>
      )}
    </View>
  );
};

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const c = Colors.light;

const styles = StyleSheet.create({
  card: {
    backgroundColor: c.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: c.border,
    padding: 16,
    marginVertical: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: c.text,
  },
  historyText: {
    fontSize: 12,
    color: c.textSecondary,
    marginBottom: 8,
  },
  disclaimer: {
    backgroundColor: brand.warningSurface,
    borderRadius: 8,
    padding: 8,
    marginBottom: 12,
  },
  disclaimerText: {
    fontSize: 12,
    color: brand.accentDark,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: c.border,
    marginVertical: 10,
  },
  recRow: {
    gap: 4,
  },
  recHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  recDate: {
    fontSize: 12,
    color: c.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  recRole: {
    fontSize: 13,
    fontWeight: '600',
    color: c.text,
    flex: 1,
  },
  recHeadcount: {
    flexDirection: 'row',
    alignItems: 'baseline',
  },
  recBase: {
    fontSize: 13,
    color: c.textSecondary,
  },
  recArrow: {
    fontSize: 13,
    color: c.textTertiary,
  },
  recAdjusted: {
    fontSize: 13,
    fontWeight: '700',
    color: c.text,
  },
  recUp: {
    color: brand.error,
  },
  recDown: {
    color: brand.success,
  },
  recUnit: {
    fontSize: 11,
    color: c.textTertiary,
  },
  reasonRow: {
    flexDirection: 'row',
    marginTop: 2,
  },
  bullet: {
    fontSize: 11,
    color: c.textTertiary,
    lineHeight: 16,
  },
  reasonText: {
    fontSize: 11,
    color: c.textSecondary,
    flex: 1,
    lineHeight: 16,
  },
  overflowNote: {
    fontSize: 11,
    color: c.textTertiary,
    textAlign: 'center',
    marginTop: 10,
  },
});