/**
 * The forecast checked against the last weeks it did not see (CHG-118): an honest score in
 * plain words, and a day-by-day chart of what happened against the plan. Each column is one
 * day; the filled bar is the shifts worked, the tick is the headcount the plan would have
 * asked for. Red columns are days the plan fell short.
 */
import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { ThemedText } from '@/components/ThemedText';
import { Colors, type ThemeColors } from '@/constants/Colors';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useT } from '@/contexts/LocaleContext';
import type { RecentCheck } from '@/services/forecasting/recentCheck';

const CHART_HEIGHT = 64;

const pct = (x: number) => String(Math.round(x * 100));

export function ForecastCheck({ check }: { check: RecentCheck | null | undefined }) {
  const { t } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  const styles = useMemo(() => makeStyles(colors), [colors]);
  if (!check) return null;
  const max = Math.max(1, ...check.days.map((d) => Math.max(d.actual, d.planned)));
  const short = check.days.filter((d) => d.actual > d.planned + 1e-9).length;
  const summary = t('scheduler.demand.checkChartA11y', {
    days: String(check.days.length),
    short: String(short),
  });
  return (
    <View testID="forecast-check" style={styles.wrap}>
      <ThemedText style={styles.text}>
        {t('scheduler.demand.checkSummary', {
          weeks: String(check.weeks),
          mae: check.meanAbsError.toFixed(1),
          hit: pct(check.plannedHit),
        })}
      </ThemedText>
      <ThemedText style={styles.muted}>
        {check.coverage === null
          ? t('scheduler.demand.checkMase', { mase: check.mase.toFixed(2), naive: check.naiveMase.toFixed(2) })
          : t('scheduler.demand.checkMaseRange', {
              mase: check.mase.toFixed(2),
              naive: check.naiveMase.toFixed(2),
              level: pct(check.intervalLevel),
              coverage: pct(check.coverage),
            })}
      </ThemedText>
      <View accessible accessibilityRole="image" accessibilityLabel={summary} style={styles.chart}>
        {check.days.map((d) => {
          const missed = d.actual > d.planned + 1e-9;
          return (
            <View key={d.date} style={styles.column}>
              <View
                testID={missed ? 'forecast-check-missed' : undefined}
                style={[styles.bar, missed ? styles.barMissed : null, { height: (d.actual / max) * CHART_HEIGHT }]}
              />
              <View style={[styles.tick, { bottom: (d.planned / max) * CHART_HEIGHT }]} />
            </View>
          );
        })}
      </View>
      <ThemedText style={styles.muted}>
        {t('scheduler.demand.checkLegend', { from: check.days[0].date, to: check.days[check.days.length - 1].date })}
      </ThemedText>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    wrap: { marginTop: 6, gap: 4 },
    text: { fontSize: 14 },
    muted: { fontSize: 13, color: colors.icon },
    chart: { flexDirection: 'row', alignItems: 'flex-end', height: CHART_HEIGHT + 4, gap: 1, marginTop: 4 },
    column: { flex: 1, height: CHART_HEIGHT, justifyContent: 'flex-end' },
    bar: { backgroundColor: colors.tint, borderTopLeftRadius: 1, borderTopRightRadius: 1, minHeight: 1 },
    barMissed: { backgroundColor: colors.error },
    tick: { position: 'absolute', left: 0, right: 0, height: 2, backgroundColor: colors.text },
  });
