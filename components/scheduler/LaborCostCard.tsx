/**
 * The visible week's labor cost (CHG-124), managers only: base pay for the
 * hours on the roster plus the premium pay the labor engine prices, per
 * currency, and what the estimate leaves out (people without an hourly rate,
 * premium hours without a price, shifts without a location or template).
 * Computed by services/labor/laborCost.ts.
 */
import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { Colors, type ThemeColors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import { formatMoney, type TFunction } from '@/hooks/useLocale';
import { weekLaborCost, type CostShift, type LaborCostResult } from '@/services/labor/laborCost';
import type { BusinessLocation } from '@/utils/locationValidation';

type Props = {
  /** Managers only: false or absent renders nothing. */
  visible?: boolean;
  shifts: readonly CostShift[];
  locations: readonly BusinessLocation[];
  locationsLoaded: boolean;
  /** Monday of the visible week. */
  weekStart: string;
};

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: { gap: 6, marginBottom: 12, paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.border },
    heading: { fontWeight: '600', color: colors.text },
    total: { fontSize: 20, fontWeight: '700', color: colors.text },
    line: { color: colors.text },
    muted: { color: colors.textSecondary, fontSize: 13 },
  });

const hours = (n: number) => String(Math.round(n * 10) / 10);

/** "pay.overtime.1.5" → "Overtime at 1.5×"; other rules by their translation, else the rule id. */
export const premiumLabel = (rule: string, t: TFunction): string => {
  const overtime = /^pay\.overtime\.(\d+(?:\.\d+)?)$/.exec(rule);
  if (overtime) return t('laborCost.rule.overtimeAt', { m: overtime[1] });
  const known: Record<string, string> = {
    'night.premium': t('laborCost.rule.night'),
    'fairWorkweek.clopening': t('laborCost.rule.clopening'),
    'weekly.overtimeMax': t('laborCost.rule.overtimeCap'),
    'rest.weekly': t('laborCost.rule.weeklyRest'),
    'daily.overtime': t('laborCost.rule.dailyOvertime'),
    'weekly.overtime': t('laborCost.rule.weeklyOvertime'),
    'daily.spreadOfHours': t('laborCost.rule.spreadOfHours'),
    'pay.byClock': t('laborCost.rule.byClock'),
  };
  return known[rule] || rule;
};

const Gaps = ({ result, styles }: { result: LaborCostResult; styles: ReturnType<typeof makeStyles> }) => {
  const { t } = useT();
  return (
    <>
      {result.unrated.length > 0 ? (
        <ThemedText style={styles.muted} testID="labor-cost-unrated">
          {t('laborCost.unrated', {
            names: result.unrated.map((u) => `${u.name} (${hours(u.hours)} h)`).join(', '),
          })}
        </ThemedText>
      ) : null}
      {result.unpriced.map((u) => (
        <ThemedText key={u.rule} style={styles.muted} testID={`labor-cost-unpriced-${u.rule}`}>
          {t('laborCost.unpriced', { rule: premiumLabel(u.rule, t), h: hours(u.hours) })}
        </ThemedText>
      ))}
      {result.notCosted > 0 ? (
        <ThemedText style={styles.muted} testID="labor-cost-not-costed">
          {t('laborCost.notCosted', { n: String(result.notCosted) })}
        </ThemedText>
      ) : null}
    </>
  );
};

export const LaborCostCard = ({ visible, ...rest }: Props) => (visible ? <WeekCost {...rest} /> : null);

const WeekCost = ({ shifts, locations, locationsLoaded, weekStart }: Omit<Props, 'visible'>) => {
  const { t, langCode } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  const styles = makeStyles(colors);
  const result = useMemo(
    () => weekLaborCost({ shifts, locations, locationsLoaded, weekStart }),
    [shifts, locations, locationsLoaded, weekStart],
  );
  // The labor rules panel already asks for a location; nothing to cost without one.
  if (result.status !== 'ready' || result.totals.length === 0) return null;
  const anyRated = result.totals.some((c) => c.ratedHours > 0);

  return (
    <View style={styles.card} testID="labor-cost-card">
      <ThemedText style={styles.heading} accessibilityRole="header">{t('laborCost.title', { date: weekStart })}</ThemedText>
      {!anyRated ? (
        <ThemedText style={styles.line} testID="labor-cost-no-rates">{t('laborCost.noRates')}</ThemedText>
      ) : (
        result.totals.filter((c) => c.ratedHours > 0).map((c) => (
          <View key={c.currency} testID={`labor-cost-${c.currency}`}>
            <ThemedText style={styles.total}>{formatMoney(c.total, c.currency, langCode)}</ThemedText>
            <ThemedText style={styles.line}>
              {t('laborCost.base', { amount: formatMoney(c.base, c.currency, langCode), h: hours(c.ratedHours) })}
            </ThemedText>
            {c.premiums.map((p) => (
              <ThemedText key={p.rule} style={styles.line}>
                {t('laborCost.premium', { rule: premiumLabel(p.rule, t), amount: formatMoney(p.amount, c.currency, langCode), h: hours(p.hours) })}
              </ThemedText>
            ))}
          </View>
        ))
      )}
      <Gaps result={result} styles={styles} />
      <ThemedText style={styles.muted}>{t('laborCost.scope')}</ThemedText>
    </View>
  );
};
