/**
 * AnalyticsScreen — live scheduling-performance dashboard.
 *
 * Data is fetched by useAnalytics which joins roster, workers, templates, and
 * demand targets in a single Promise.all call.  All visuals are built from
 * React Native View primitives — no external chart library required.
 *
 * Visual components:
 *   MetricCard   — a single KPI in a rounded card (value + label)
 *   HoursBar     — horizontal bar proportional to max worker hours
 *   FairnessGauge — color-coded fairness label with a progress bar
 */
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, type StyleProp, type TextStyle } from 'react-native';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { InfoTooltip } from '@/components/InfoTooltip';
import { SkeletonCard } from '@/components/SkeletonCard';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { TourStep } from '@/components/TourStep';
import { ANALYTICS_PERIODS, periodRange, useAnalytics, type AnalyticsPeriod, type WorkerHoursEntry } from '@/hooks/useAnalytics';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { todayKey } from '@/utils/dateKeys';
import { useT } from '@/contexts/LocaleContext';
import { useIdentity } from '@/contexts/IdentityContext';
import { InsightsPanel } from '@/components/analytics/InsightsPanel';
import { HoursReport } from '@/components/analytics/HoursReport';
import { Colors, brand, type ThemeColors } from '@/constants/Colors';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useViewer } from '@/hooks/useViewer';
import { useUncoveredValue } from '@/hooks/useUncoveredValue';
import { UncoveredPositionsCard } from '@/components/analytics/UncoveredPositionsCard';
import { PageTitle } from '@/components/PageTitle';
import { labelInName } from '@/utils/labelInName';

// ─── Sub-components ───────────────────────────────────────────────────────────

function MetricCard({
  label,
  value,
  sub,
  accent,
  testID,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: string;
  testID?: string;
}) {
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  const styles = makeStyles(colors, colorScheme ?? 'light');
  return (
    <ThemedView
      style={[styles.metricCard, accent ? { borderLeftColor: accent, borderLeftWidth: 3 } : null]}
    >
      <ThemedText
        type="title"
        testID={testID}
        style={[styles.metricValue, accent ? { color: accent } : null]}
      >
        {value}
      </ThemedText>
      <ThemedText type="defaultSemiBold" style={styles.metricLabel}>
        {label}
      </ThemedText>
      {sub ? <ThemedText style={styles.metricSub}>{sub}</ThemedText> : null}
    </ThemedView>
  );
}

function HoursBar({
  name,
  hours,
  maxHours,
  testID,
}: {
  name: string;
  hours: number;
  maxHours: number;
  testID?: string;
}) {
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  const styles = makeStyles(colors, colorScheme ?? 'light');
  const pct = maxHours > 0 ? Math.min(100, (hours / maxHours) * 100) : 0;
  return (
    <View style={styles.barRow} testID={testID}>
      <ThemedText style={styles.barLabel} numberOfLines={1}>
        {name}
      </ThemedText>
      <View style={styles.barTrack}>
        <View style={[styles.barFill, { width: `${pct}%` as `${number}%` }]} />
      </View>
      <ThemedText style={styles.barValue}>{hours.toFixed(1)}h</ThemedText>
    </View>
  );
}

function FairnessGauge({ score }: { score: number }) {
  const { t } = useT();
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  const styles = makeStyles(colors, colorScheme ?? 'light');
  const MAX_SCORE = 16;
  const barPct = Math.max(4, Math.round((1 - Math.min(score, MAX_SCORE) / MAX_SCORE) * 100));
  let label: string;
  let textColor: string;
  let barColor: string;
  // Text colors are AA-compliant on white (#FFFFFF):
  //   Green 700  #15803D → 5.44:1 ✓ (bar fill uses #15803D for ≥3:1 non-text contrast)
  //   Amber 700  #B45309 → 4.82:1 ✓ (bar fill uses #B45309 for ≥3:1 non-text contrast)
  //   Red   600  #DC2626 → 4.64:1 ✓ (bar fill uses #DC2626 for ≥3:1 non-text contrast)
  if (score < 4) {
    label = t('analytics.fairnessExcellent'); textColor = '#15803D'; barColor = '#15803D';
  } else if (score < 8) {
    label = t('analytics.fairnessGood'); textColor = '#B45309'; barColor = '#B45309';
  } else {
    label = t('analytics.fairnessNeedsAttention'); textColor = '#DC2626'; barColor = '#DC2626';
  }
  return (
    <View style={styles.fairnessRow}>
      <View style={styles.fairnessBarTrack}>
        <View
          style={[styles.fairnessBarFill, { width: `${barPct}%` as `${number}%`, backgroundColor: barColor }]}
        />
      </View>
      <ThemedText style={[styles.fairnessLabel, { color: textColor }]}>{label}</ThemedText>
      <ThemedText style={styles.metricSub}>
        {t('analytics.fairnessStdDev', { n: score.toFixed(1) })}
      </ThemedText>
    </View>
  );
}

/** Says that a list had more rows than the client loads, so the figures leave the oldest out. */
function TruncatedNotice({ visible, style }: { visible: boolean; style: object }) {
  const { t } = useT();
  if (!visible) return null;
  return (
    <ThemedText style={style} accessibilityRole="alert" testID="analytics-truncated">
      {t('scheduler.sync.truncated')}
    </ThemedText>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────────

/** Open positions, with money only once a manager set a value (CHG-147). */
function UncoveredSection({ accountId, reloadSignal, positions, hasDemand, publishedShifts }: {
  accountId: string; reloadSignal: number; positions: number; hasDemand: boolean; publishedShifts: number;
}) {
  const viewer = useViewer(accountId);
  const value = useUncoveredValue(accountId, reloadSignal);
  return (
    <UncoveredPositionsCard
      positions={positions}
      hasDemand={hasDemand}
      publishedShifts={publishedShifts}
      value={value}
      canManage={viewer?.canManage === true}
    />
  );
}

/** The Hours report lists everyone's clock-ins and exports them: managers only (CHG-111). */
function ManagersHoursReport({ accountId, reloadSignal }: { accountId: string; reloadSignal: number }) {
  const viewer = useViewer(accountId);
  if (!viewer?.canManage) return null;
  return (
    <ErrorBoundary>
      <HoursReport accountId={accountId} reloadSignal={reloadSignal} />
    </ErrorBoundary>
  );
}

/** A reload keeps the old figures on screen; this says so until the new ones arrive (CHG-140). */
function UpdatingNotice({ visible, text, style }: { visible: boolean; text: string; style: StyleProp<TextStyle> }) {
  if (!visible) return null;
  return (
    <ThemedText style={style} accessibilityLiveRegion="polite" testID="analytics-updating">
      {text}
    </ThemedText>
  );
}

export default function AnalyticsScreen() {
  const { t } = useT();
  const { accountId: ACCOUNT_ID } = useIdentity();
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  const styles = makeStyles(colors, colorScheme ?? 'light');
  // "Today" is known only in the browser: the page's HTML is built ahead of
  // time, so the default (all dates) is what both renders start from.
  const [period, setPeriod] = useState<AnalyticsPeriod>('all');
  const [today, setToday] = useState<string | null>(null);
  useEffect(() => { setToday(todayKey()); }, []);
  const range = useMemo(() => periodRange(period, today), [period, today]);
  const {
    coverageRate,
    hasDemand,
    draftShifts,
    publishedShifts,
    workerHours,
    fairnessScore,
    uncoveredPositions,
    loading,
    loaded,
    error,
    truncated,
    refresh,
  } = useAnalytics(ACCOUNT_ID, range);
  // Coming back from the Scheduler (a week published, a target changed) shows
  // the new numbers. The figures on screen stay while they reload (the
  // skeleton is only for a first load, a new period or a new tenant), and the
  // insights below reload in place on the same signal.
  const [focusReloads, setFocusReloads] = useState(0);
  useRefreshOnFocus(() => {
    refresh();
    setFocusReloads((n) => n + 1);
  });

  const router = useRouter();
  // The longest bar's hours (0 with no workers).
  const maxHours = Math.max(0, ...workerHours.map((entry) => entry.hours));

  return (
    <ErrorBoundary onRetry={refresh}>
      <PageTitle title={t('nav.analytics')} />
      <ScrollView
        contentContainerStyle={styles.container}
        accessibilityLabel={t('nav.analytics')}
      >
        <ThemedView style={styles.header}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <ThemedText type="title">{t('analytics.title')}</ThemedText>
            <InfoTooltip content={t('analytics.tooltip')} label={t('analytics.title')} />
          </View>
          <ThemedText style={styles.mutedText}>
            {t('analytics.subtitle')}
          </ThemedText>
          <View style={styles.periodRow} accessibilityRole="radiogroup" accessibilityLabel={t('analytics.period.label')}>
            {ANALYTICS_PERIODS.map((option) => {
              const selected = option === period;
              return (
                <Pressable
                  key={option}
                  onPress={() => setPeriod(option)}
                  accessibilityRole="radio"
                  aria-checked={selected}
                  accessibilityLabel={t(`analytics.period.${option}`)}
                  accessibilityHint={t('analytics.period.hint')}
                  testID={`analytics-period-${option}`}
                  style={[styles.periodChip, selected && styles.periodChipSelected]}
                >
                  <ThemedText style={[styles.periodChipText, selected && styles.periodChipTextSelected]}>
                    {t(`analytics.period.${option}`)}
                  </ThemedText>
                </Pressable>
              );
            })}
          </View>
        </ThemedView>

        {!loaded && !error ? (
          <ThemedView style={styles.loadingContainer}>
            <SkeletonCard rows={4} />
          </ThemedView>
        ) : error ? (
          <ThemedView style={styles.loadingContainer}>
            <ThemedText style={styles.errorText} testID="analytics-error">
              {error}
            </ThemedText>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={labelInName(t('common.tryAgain'), t('analytics.retryA11y'))}
              accessibilityHint={t('analytics.retryA11yHint')}
              onPress={refresh}
              style={({ pressed }) => [styles.retryButton, pressed && { opacity: 0.8 }]}
            >
              <ThemedText style={styles.retryButtonText}>{t('common.tryAgain')}</ThemedText>
            </Pressable>
          </ThemedView>
        ) : (
          <>
            <TruncatedNotice visible={truncated} style={styles.mutedText} />
            <UpdatingNotice visible={loading} text={t('analytics.updating')} style={styles.mutedText} />
            {/* ── KPI row ────────────────────────────────────────────────── */}
            <TourStep target="analytics-kpis">
              <View style={styles.kpiRow} aria-busy={loading}>
                <MetricCard
                  label={t('analytics.coverageLabel')}
                  value={hasDemand ? `${coverageRate}%` : '—'}
                  sub={hasDemand ? t('analytics.coverageSub') : t('home.staffingGaps.noTargets')}
                  accent={
                    !hasDemand ? undefined :
                    // Text-safe AA colors (left-border accent + metric value color):
                    //   Green 700 #15803D 5.44:1 · Amber 700 #B45309 4.82:1 · Red 600 #DC2626 4.64:1
                    coverageRate >= 80
                      ? '#15803D'
                      : coverageRate >= 50
                        ? '#B45309'
                        : '#DC2626'
                  }
                  testID="analytics-coverage-rate"
                />
                <MetricCard
                  label={t('analytics.draftsPending')}
                  value={String(draftShifts)}
                  sub={t('analytics.draftsAwaiting')}
                  accent={draftShifts > 0 ? '#B45309' : '#15803D'}
                  testID="analytics-draft-shifts"
                />
              </View>
            </TourStep>

            {/* ── Open positions (CHG-147) ── */}
            <TourStep target="analytics-revenue">
              <UncoveredSection
                key={ACCOUNT_ID}
                accountId={ACCOUNT_ID}
                reloadSignal={focusReloads}
                positions={uncoveredPositions}
                hasDemand={hasDemand}
                publishedShifts={publishedShifts}
              />
            </TourStep>

            {/* ── Worker hours distribution ─────────────────────────────── */}
            <TourStep target="analytics-hours">
              <ThemedView style={styles.card}>
                <ThemedText type="subtitle">{t('analytics.workerHours')}</ThemedText>
                <ThemedText style={styles.mutedText}>
                  {t('analytics.workerHoursSub')}
                </ThemedText>
                {workerHours.length === 0 ? (
                  <ThemedText style={styles.mutedText}>{t('analytics.noPublishedShifts')}</ThemedText>
                ) : (
                  (workerHours as WorkerHoursEntry[]).map((entry) => (
                    <HoursBar
                      key={entry.workerId}
                      name={entry.former ? t('analytics.formerName', { name: entry.workerName }) : entry.workerName}
                      hours={entry.hours}
                      maxHours={maxHours}
                      testID={`hours-bar-${entry.workerId}`}
                    />
                  ))
                )}
              </ThemedView>
            </TourStep>

            {/* ── Fairness score ────────────────────────────────────────── */}
            <TourStep target="analytics-fairness">
              <ThemedView style={styles.card}>
                <ThemedText type="subtitle">{t('analytics.fairness')}</ThemedText>
                <ThemedText style={styles.mutedText}>
                  {t('analytics.fairnessSub')}
                </ThemedText>
                {/* One worker (or none) has nothing to be compared with. */}
                {workerHours.length >= 2 ? (
                  <FairnessGauge score={fairnessScore} />
                ) : (
                  <ThemedText style={styles.mutedText}>{t('analytics.fairnessNeedsTwo')}</ThemedText>
                )}
              </ThemedView>
            </TourStep>

            {/* ── Quick actions ─────────────────────────────────────────── */}
            <ThemedView style={styles.card}>
              <ThemedText type="subtitle">{t('analytics.quickActions')}</ThemedText>
              {/* Not <Link asChild>: on web it drops the Pressable's styles (CHG-050). */}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('analytics.openScheduler')}
                accessibilityHint={t('analytics.openSchedulerHint')}
                onPress={() => router.push('/(tabs)/scheduler')}
                style={({ pressed }) => [styles.primaryButton, pressed && { opacity: 0.8 }]}
              >
                <ThemedText style={styles.primaryButtonText}>{t('analytics.openScheduler')}</ThemedText>
              </Pressable>
            </ThemedView>
            <ErrorBoundary>
              <InsightsPanel key={ACCOUNT_ID} accountId={ACCOUNT_ID} reloadSignal={focusReloads} range={range} />
            </ErrorBoundary>
            <ManagersHoursReport key={ACCOUNT_ID} accountId={ACCOUNT_ID} reloadSignal={focusReloads} />
          </>
        )}
      </ScrollView>
    </ErrorBoundary>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const makeStyles = (colors: ThemeColors, colorScheme: 'light' | 'dark') =>
  StyleSheet.create({
    container: {
      padding: 16,
      gap: 16,
      paddingBottom: 40,
    },
    header: {
      gap: 6,
      marginBottom: 4,
    },
    periodRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      marginTop: 6,
    },
    periodChip: {
      minHeight: 40,
      paddingHorizontal: 14,
      justifyContent: 'center',
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.border,
    },
    periodChipSelected: {
      backgroundColor: brand.primaryDark,
      borderColor: brand.primaryDark,
    },
    periodChipText: {
      fontSize: 14,
      color: colors.text,
    },
    periodChipTextSelected: {
      color: '#FFFFFF',
      fontWeight: '600',
    },
    loadingContainer: {
      padding: 16,
      gap: 12,
    },
    card: {
      gap: 12,
      padding: 16,
      borderRadius: 12,
      backgroundColor: colors.surface,
    },
    kpiRow: {
      flexDirection: 'row',
      gap: 12,
    },
    metricCard: {
      flex: 1,
      padding: 16,
      borderRadius: 12,
      backgroundColor: colors.surface,
      gap: 4,
    },
    metricValue: {
      fontSize: 28,
      lineHeight: 42,
    },
    metricLabel: {
      fontSize: 14,
    },
    metricSub: {
      color: colors.textSecondary, // light: #475569 6.86:1 ✓ AA · dark: #94A3B8 5.27:1 ✓ AA
      fontSize: 13,
      lineHeight: 20,
    },
    mutedText: {
      color: colors.textSecondary, // light: #475569 6.86:1 ✓ AA · dark: #94A3B8 5.27:1 ✓ AA
      fontSize: 14,
    },
    // Worker hours bars
    barRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    barLabel: {
      width: 72,
      fontSize: 13,
    },
    barTrack: {
      flex: 1,
      height: 10,
      borderRadius: 5,
      backgroundColor: colors.border, // light: #E2E8F0 · dark: #334155
      overflow: 'hidden',
    },
    barFill: {
      height: 10,
      borderRadius: 5,
      backgroundColor: brand.primaryDark, // #0F766E — ≥3:1 against Colors.light.border ✓
    },
    errorText: {
      color: colors.error, // light: #DC2626 4.64:1 ✓ AA · dark: #F87171 ✓ AA
      textAlign: 'center',
    },
    retryButton: {
      backgroundColor: brand.primaryDark, // #0F766E — white text 9.30:1 AAA
      paddingVertical: 14,
      paddingHorizontal: 20,
      borderRadius: 10,
      alignSelf: 'center',
      minHeight: 44,
      justifyContent: 'center',
    },
    retryButtonText: {
      color: '#FFFFFF',
      fontWeight: '700',
    },
    primaryButton: {
      backgroundColor: brand.primaryDark, // #0F766E — white text 9.30:1 AAA
      paddingVertical: 14,
      borderRadius: 10,
      alignItems: 'center',
      minHeight: 44,
      justifyContent: 'center',
    },
    primaryButtonText: {
      color: '#FFFFFF',
      fontWeight: '700',
    },
    barValue: {
      width: 40,
      textAlign: 'right',
      fontSize: 13,
    },
    // Fairness gauge
    fairnessRow: {
      gap: 8,
    },
    fairnessBarTrack: {
      height: 10,
      borderRadius: 5,
      backgroundColor: colors.border, // light: #E2E8F0 · dark: #334155
      overflow: 'hidden',
    },
    fairnessBarFill: {
      height: 10,
      borderRadius: 5,
    },
    fairnessLabel: {
      fontWeight: '700',
      fontSize: 15,
    },
  });