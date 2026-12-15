/**
 * Staffing against demand for the visible roster week (CHG-142), managers only,
 * beside the labor cost: shifts above the stored demand with the least hours
 * they take, positions still open, and shifts the demand does not cover.
 * Computed by utils/demandFit.ts.
 */
import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { Colors, type ThemeColors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import { weekDemandFit, type FitShift, type FitTarget } from '@/utils/demandFit';
import type { ShiftTemplate } from '@/utils/schedulerMetrics';

type Props = {
  /** Managers only: false or absent renders nothing. */
  visible?: boolean;
  /** Absent until the scheduler passes them: nothing to compare. */
  targets?: readonly FitTarget[];
  shifts: readonly FitShift[];
  templates?: readonly ShiftTemplate[];
  /** Monday of the visible week. */
  weekStart: string;
};

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: { gap: 6, marginBottom: 12, paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.border },
    heading: { fontWeight: '600', color: colors.text },
    line: { color: colors.text },
    muted: { color: colors.textSecondary, fontSize: 13 },
  });

const oneDecimal = (n: number) => String(Math.round(n * 10) / 10);

export const DemandFitCard = ({ visible, ...rest }: Props) => (visible ? <WeekFit {...rest} /> : null);

const NONE: readonly never[] = [];

const WeekFit = ({ targets = NONE, shifts, templates = NONE, weekStart }: Omit<Props, 'visible'>) => {
  const { t } = useT();
  const styles = makeStyles(Colors[useColorScheme() ?? 'light']);
  const fit = useMemo(() => weekDemandFit(targets, shifts, templates, weekStart), [targets, shifts, templates, weekStart]);
  // An empty week has nothing to compare; the roster step already says how to add shifts.
  if (fit.slots === 0 && fit.withoutDemand === 0) return null;

  return (
    <View style={styles.card} testID="demand-fit-card">
      <ThemedText style={styles.heading} accessibilityRole="header">{t('demandFit.title', { date: weekStart })}</ThemedText>
      {fit.slots === 0 ? (
        <ThemedText style={styles.line} testID="demand-fit-no-demand">{t('demandFit.noDemand')}</ThemedText>
      ) : (
        <>
          {fit.peopleAbove > 0 ? (
            <ThemedText style={styles.line} testID="demand-fit-above">
              {t('demandFit.above', { n: String(fit.peopleAbove), h: oneDecimal(fit.hoursAbove) })}
            </ThemedText>
          ) : null}
          {fit.peopleBelow > 0 ? (
            <ThemedText style={styles.line} testID="demand-fit-below">{t('demandFit.below', { n: String(fit.peopleBelow) })}</ThemedText>
          ) : null}
          {fit.peopleAbove === 0 && fit.peopleBelow === 0 ? (
            <ThemedText style={styles.line} testID="demand-fit-match">{t('demandFit.match')}</ThemedText>
          ) : null}
          {fit.withoutDemand > 0 ? (
            <ThemedText style={styles.muted} testID="demand-fit-without">{t('demandFit.withoutDemand', { n: String(fit.withoutDemand) })}</ThemedText>
          ) : null}
          <ThemedText style={styles.muted}>{t('demandFit.scope')}</ThemedText>
        </>
      )}
    </View>
  );
};
