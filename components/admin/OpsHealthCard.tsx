/**
 * Platform health on /admin (CHG-138): alerts first, then the numbers they rest on, read from the
 * proxy action adminOpsHealth (SQL function ops_health). Only platform admins reach this screen,
 * and the proxy refuses everyone else.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { Colors, brand, type ThemeColors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import type { HealthAlert, OpsHealth } from '@/server/opsHealth';
import { adminOpsHealth } from '@/services/subscriptionService';

const DAYS = 7;
const DASH = '—';

const pct = (v: number | null | undefined) => (v === null || v === undefined ? DASH : `${Math.round(v * 1000) / 10} %`);
const num = (v: number | null | undefined) => (v === null || v === undefined ? DASH : String(v));

const ALERT_KEY: Record<HealthAlert['code'], string> = {
  solver_failures: 'admin.alertSolverFailures',
  solver_slow: 'admin.alertSolverSlow',
  forecast_coverage: 'admin.alertForecastCoverage',
  crash_spread: 'admin.alertCrashSpread',
  slow_first_week: 'admin.alertSlowFirstWeek',
};
const IS_RATE: Record<HealthAlert['code'], boolean> = {
  solver_failures: true,
  solver_slow: false,
  forecast_coverage: true,
  crash_spread: false,
  slow_first_week: false,
};

export function alertText(alert: HealthAlert, t: (key: string, params?: Record<string, string>) => string): string {
  const fmt = IS_RATE[alert.code] ? pct : num;
  return t(ALERT_KEY[alert.code], { value: fmt(alert.value), threshold: fmt(alert.threshold), sample: String(alert.sample) });
}

export function OpsHealthCard(): React.JSX.Element {
  const { t } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  const styles = makeStyles(colors);
  const [state, setState] = useState<{ health: OpsHealth; alerts: HealthAlert[] } | { error: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    const result = await adminOpsHealth(DAYS);
    setBusy(false);
    setState(result.success ? { health: result.health, alerts: result.alerts } : { error: result.error });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <ThemedView style={styles.card} testID="ops-health">
      <View style={styles.header}>
        <ThemedText type="defaultSemiBold" accessibilityRole="header" style={styles.flex}>
          {t('admin.healthTitle', { days: String(DAYS) })}
        </ThemedText>
        <Pressable
          onPress={load}
          disabled={busy}
          style={styles.refresh}
          accessibilityRole="button"
          accessibilityLabel={t('admin.healthRefresh')}
          accessibilityHint={t('admin.healthRefreshHint')}
          accessibilityState={{ disabled: busy }}>
          <ThemedText style={styles.refreshText}>{t('admin.healthRefresh')}</ThemedText>
        </Pressable>
      </View>
      <ThemedText style={styles.muted}>{t('admin.healthSubtitle')}</ThemedText>
      {state === null ? <ThemedText style={styles.muted}>{t('admin.healthLoading')}</ThemedText> : null}
      {state && 'error' in state ? (
        <ThemedText style={styles.alert} accessibilityRole="alert" testID="ops-health-error">
          {state.error}
        </ThemedText>
      ) : null}
      {state && 'health' in state ? <HealthBody health={state.health} alerts={state.alerts} styles={styles} /> : null}
    </ThemedView>
  );
}

function HealthBody({ health: h, alerts, styles }: { health: OpsHealth; alerts: HealthAlert[]; styles: ReturnType<typeof makeStyles> }) {
  const { t } = useT();
  return (
    <>
      {alerts.length === 0 ? (
        <ThemedText style={styles.ok} testID="ops-health-no-alerts">{t('admin.healthNoAlerts')}</ThemedText>
      ) : (
        alerts.map((a) => (
          <ThemedText key={a.code} style={styles.alert} accessibilityRole="alert" testID={`ops-alert-${a.code}`}>
            {alertText(a, t)}
          </ThemedText>
        ))
      )}
      <ThemedText>{t('admin.healthEvents', { total: String(h.events.total), businesses: String(h.events.businesses), phones: String(h.events.from_phones) })}</ThemedText>
      <ThemedText>
        {t('admin.healthSolver', { runs: String(h.solver.runs), failures: String(h.solver.failures), rate: pct(h.solver.failure_rate), p95: num(h.solver.p95_wall_ms) })}
      </ThemedText>
      <ThemedText>
        {t('admin.healthForecast', {
          checks: String(h.forecast.checks),
          businesses: String(h.forecast.businesses),
          hit: pct(h.forecast.planned_hit),
          mase: num(h.forecast.mase),
          naive: num(h.forecast.naive_mase),
        })}
      </ThemedText>
      <ThemedText>
        {t('admin.healthActivation', {
          started: String(h.activation.accounts_started),
          published: String(h.activation.accounts_published),
          within: String(h.activation.within_15_min),
          median: num(h.activation.median_minutes),
        })}
      </ThemedText>
      <ThemedText>{t('admin.healthCrashes', { reports: String(h.crashes.reports) })}</ThemedText>
      {h.crashes.groups.map((g) => (
        <View key={`${g.name}|${g.message}|${g.frame}|${g.platform}`} style={styles.crash}>
          <ThemedText type="defaultSemiBold">{`${g.name ?? DASH}: ${g.message ?? ''}`}</ThemedText>
          <ThemedText style={styles.muted}>
            {t('admin.healthCrashRow', { businesses: String(g.businesses), reports: String(g.reports), platform: g.platform ?? DASH, frame: g.frame || DASH })}
          </ThemedText>
        </View>
      ))}
    </>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: { borderRadius: 12, borderWidth: 1, borderColor: colors.border, padding: 16, gap: 8, backgroundColor: colors.surface },
    header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    flex: { flex: 1 },
    muted: { fontSize: 13, color: colors.textSecondary },
    ok: { color: colors.tintText },
    alert: { color: colors.error, fontWeight: '600' },
    refresh: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 10 },
    refreshText: { color: brand.primaryDark, fontWeight: '600' },
    crash: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 6, gap: 2 },
  });
