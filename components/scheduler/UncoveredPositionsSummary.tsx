/**
 * Demand step: open positions now, or before and after a forecast that ran (CHG-147, CHG-161: a
 * week typed by hand used to read "+21, before forecast 14, after 35"). Counts people, not money:
 * a money figure appears under each count only once a manager has set what one open position
 * costs the business (Analytics), in its locations' currency. Before CHG-147 this card was
 * "Lost revenue exposure", positions × a fixed 325 in dollars.
 */
import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { type DemandForecast } from '@/services/demandForecast';
import { type Shift, type ShiftTemplate, countUncoveredPositions } from '@/utils/schedulerMetrics';
import { uncoveredMoney } from '@/utils/uncoveredValue';
import { useIdentity } from '@/contexts/IdentityContext';
import { useUncoveredValue } from '@/hooks/useUncoveredValue';
import { formatMoney } from '@/hooks/useLocale';
import { schedulerStyles as styles } from '@/styles/scheduler.styles';
import { Colors, brand, type ThemeColors } from '@/constants/Colors';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useT } from '@/contexts/LocaleContext';

type Props = {
  /** The demand a forecast started from; the same list as `currentTargets` when none has run. */
  baselineTargets: DemandForecast[];
  currentTargets: DemandForecast[];
  roster: Shift[];
  shiftTemplates: ShiftTemplate[];
  reloadSignal?: number;
};

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    positiveBadge: {
      backgroundColor: colors.success,
      borderRadius: 4,
      paddingHorizontal: 8,
      paddingVertical: 2,
    },
    negativeBadge: {
      backgroundColor: colors.errorSurface,
      borderRadius: 4,
      paddingHorizontal: 8,
      paddingVertical: 2,
    },
    badgeTextPositive: {
      color: '#FFFFFF',
      fontSize: 13,
      fontWeight: '600',
    },
    badgeTextNegative: {
      color: colors.error,
      fontSize: 13,
      fontWeight: '600',
    },
    progressTrack: {
      height: 6,
      borderRadius: 3,
      backgroundColor: colors.border,
      overflow: 'hidden',
      marginVertical: 8,
    },
    progressFill: {
      height: '100%',
      borderRadius: 3,
      backgroundColor: brand.primaryDark,
    },
    mutedText: {
      color: colors.textSecondary,
      fontSize: 13,
    },
    columnRight: {
      alignItems: 'flex-end',
    },
  });

export const UncoveredPositionsSummary = ({
  baselineTargets,
  currentTargets,
  roster,
  shiftTemplates,
  reloadSignal = 0,
}: Props) => {
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  const localStyles = makeStyles(colors);
  const { t, langCode } = useT();
  const { accountId } = useIdentity();
  const value = useUncoveredValue(accountId, reloadSignal);

  const metrics = useMemo(() => {
    const baselineGap = countUncoveredPositions(baselineTargets, roster, shiftTemplates).totalGap;
    const currentGap = countUncoveredPositions(currentTargets, roster, shiftTemplates).totalGap;
    const delta = baselineGap - currentGap;
    const improvement = baselineGap > 0 ? Math.max(0, delta / baselineGap) : 0;
    return { baselineGap, currentGap, delta, improvement };
  }, [baselineTargets, currentTargets, roster, shiftTemplates]);

  if (!baselineTargets.length && !currentTargets.length) return null;

  const improvementPercent = `${Math.min(100, Math.max(0, metrics.improvement * 100)).toFixed(0)}%`;
  const isPositive = metrics.delta >= 0;
  const deltaLabel = isPositive ? `−${metrics.delta}` : `+${Math.abs(metrics.delta)}`;
  const moneyOf = (positions: number) => {
    const money = uncoveredMoney(positions, value.setting, value.currency);
    return money ? formatMoney(money.amount, money.currency, langCode) : null;
  };
  const column = (label: string, gap: number, testID: string) => {
    const money = moneyOf(gap);
    return (
      <>
        <ThemedText style={localStyles.mutedText}>{label}</ThemedText>
        <ThemedText type="defaultSemiBold" testID={testID}>{t('scheduler.demand.uncovered', { n: String(gap) })}</ThemedText>
        {money ? <ThemedText style={localStyles.mutedText}>{money}</ThemedText> : null}
      </>
    );
  };

  if (baselineTargets === currentTargets) {
    return (
      <ThemedView style={styles.lossSummary}>
        <ThemedText type="defaultSemiBold">{t('scheduler.demand.openPositions')}</ThemedText>
        <View>{column(t('scheduler.demand.openPositionsNow'), metrics.currentGap, 'open-positions-now')}</View>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.lossSummary}>
      <View style={styles.rowBetween}>
        <ThemedText type="defaultSemiBold">{t('scheduler.demand.openPositions')}</ThemedText>
        <View style={[styles.badge, isPositive ? localStyles.positiveBadge : localStyles.negativeBadge]}>
          <ThemedText style={isPositive ? localStyles.badgeTextPositive : localStyles.badgeTextNegative}>
            {deltaLabel}
          </ThemedText>
        </View>
      </View>
      <ThemedText style={localStyles.mutedText}>
        {t('scheduler.demand.openPositionsDesc')}
      </ThemedText>
      <View style={localStyles.progressTrack}>
        <View style={[localStyles.progressFill, { width: improvementPercent as `${number}%` }]} />
      </View>
      <View style={styles.rowBetween}>
        <View>{column(t('scheduler.demand.beforeForecast'), metrics.baselineGap, 'open-positions-before')}</View>
        <View style={localStyles.columnRight}>{column(t('scheduler.demand.afterForecast'), metrics.currentGap, 'open-positions-after')}</View>
      </View>
    </ThemedView>
  );
};
