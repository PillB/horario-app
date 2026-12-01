/**
 * Hours report on the Analytics screen (CHG-111): per person, planned hours on
 * published shifts, clocked hours, the difference and late arrivals, for this
 * week, the last 4 weeks or typed dates; downloadable as CSV (the table) and as
 * the attendance entries of the period.
 *
 * "Today" and the zone's times are read after mount (web pages are rendered
 * ahead of time; see useHasMounted).
 */
import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { InputField } from '@/components/scheduler/InputField';
import { ThemedText } from '@/components/ThemedText';
import { Colors, brand, type ThemeColors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useHasMounted } from '@/hooks/useHasMounted';
import { LATE_GRACE_MINUTES, useHoursReport, type HoursData } from '@/hooks/useHoursReport';
import { csvDialectFor, toCsv } from '@/utils/csv';
import { todayKey } from '@/utils/dateKeys';
import { downloadTextFile, type DownloadOutcome } from '@/utils/fileDownload';
import {
  HOURS_PERIODS,
  attendanceEntriesTable,
  buildHoursReport,
  hoursPeriodRange,
  hoursReportTable,
  minutesToHours,
  type HoursPeriod,
  type HoursReportRow,
  type HoursTotals,
} from '@/utils/hoursReport';

type TFn = ReturnType<typeof useT>['t'];

const OUTCOME_KEYS: Record<DownloadOutcome, string | null> = {
  downloaded: 'hoursReport.downloaded',
  shared: 'hoursReport.shared',
  cancelled: null,
  failed: 'hoursReport.failed',
};

const fixed = (minutes: number) => minutesToHours(minutes).toFixed(2);

const tableLabels = (t: TFn) => ({
  worker: t('hoursReport.csv.worker'),
  planned: t('hoursReport.csv.planned'),
  clocked: t('hoursReport.csv.clocked'),
  difference: t('hoursReport.csv.difference'),
  late: t('hoursReport.csv.late'),
  open: t('hoursReport.csv.open'),
  total: t('hoursReport.total'),
  formerName: (name: string) => t('analytics.formerName', { name }),
});

const entriesLabels = (t: TFn) => ({
  worker: t('hoursReport.csv.worker'),
  date: t('hoursReport.csv.date'),
  clockIn: t('hoursReport.csv.clockIn'),
  clockOut: t('hoursReport.csv.clockOut'),
  hours: t('hoursReport.csv.hours'),
  shift: t('hoursReport.csv.shift'),
  corrected: t('hoursReport.csv.corrected'),
  zone: t('hoursReport.csv.zone'),
  yes: t('hoursReport.csv.yes'),
  no: t('hoursReport.csv.no'),
  unplanned: t('hoursReport.csv.unplanned'),
});

const Row = ({ name, totals, styles, testID }: { name: string; totals: HoursTotals; styles: Styles; testID: string }) => (
  <View style={styles.tr} testID={testID}>
    <ThemedText style={[styles.td, styles.nameCell]} numberOfLines={2}>{name}</ThemedText>
    <ThemedText style={styles.td}>{fixed(totals.plannedMinutes)}</ThemedText>
    <ThemedText style={styles.td}>{fixed(totals.clockedMinutes)}</ThemedText>
    <ThemedText style={styles.td}>{fixed(totals.differenceMinutes)}</ThemedText>
    <ThemedText style={styles.td}>{String(totals.lateArrivals)}</ThemedText>
    <ThemedText style={styles.td}>{String(totals.openEntries)}</ThemedText>
  </View>
);

const Button = ({ label, hint, onPress, styles, testID }: { label: string; hint: string; onPress: () => void; styles: Styles; testID: string }) => (
  <Pressable
    onPress={onPress}
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityHint={hint}
    style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    testID={testID}
  >
    <ThemedText style={styles.buttonText}>{label}</ThemedText>
  </Pressable>
);

const ReportTable = ({ data, langCode, styles }: { data: HoursData; langCode: string; styles: Styles }) => {
  const { t } = useT();
  const [notice, setNotice] = useState<string | null>(null);
  const report = useMemo(() => buildHoursReport({ ...data, lateGraceMinutes: LATE_GRACE_MINUTES }), [data]);
  const dialect = csvDialectFor(data.countryCode ? `${langCode}-${data.countryCode}` : langCode);
  const save = async (kind: 'hours' | 'entries') => {
    const rows = kind === 'hours' ? hoursReportTable(report, tableLabels(t)) : attendanceEntriesTable(data, entriesLabels(t));
    const outcome = await downloadTextFile(`horario-${kind}-${data.from}-${data.to}.csv`, toCsv(rows, dialect), 'text/csv;charset=utf-8');
    const key = OUTCOME_KEYS[outcome];
    setNotice(key ? t(key) : null);
  };
  const nameOf = (row: HoursReportRow) => (row.former ? t('analytics.formerName', { name: row.name }) : row.name);
  return (
    <>
      {report.rows.length === 0 ? (
        <ThemedText style={styles.muted} testID="hours-report-empty">{t('hoursReport.empty')}</ThemedText>
      ) : (
        <View accessibilityRole="summary" testID="hours-report-table">
          <View style={[styles.tr, styles.th]}>
            {(['worker', 'planned', 'clocked', 'difference', 'late', 'open'] as const).map((col) => (
              <ThemedText key={col} style={[styles.td, styles.thText, col === 'worker' && styles.nameCell]}>{t(`hoursReport.columns.${col}`)}</ThemedText>
            ))}
          </View>
          {report.rows.map((row) => <Row key={row.workerId} name={nameOf(row)} totals={row} styles={styles} testID={`hours-row-${row.workerId}`} />)}
          <Row name={t('hoursReport.total')} totals={report.totals} styles={styles} testID="hours-row-total" />
        </View>
      )}
      <ThemedText style={styles.muted}>{t('hoursReport.lateNote', { n: String(LATE_GRACE_MINUTES), zone: data.defaultTimeZone })}</ThemedText>
      {report.totals.openEntries > 0 ? (
        <ThemedText style={styles.muted}>{t('hoursReport.openNote', { n: String(report.totals.openEntries) })}</ThemedText>
      ) : null}
      {data.truncated ? <ThemedText style={styles.muted} accessibilityRole="alert">{t('scheduler.sync.truncated')}</ThemedText> : null}
      <View style={styles.buttons}>
        <Button label={t('hoursReport.download')} hint={t('hoursReport.downloadHint')} onPress={() => void save('hours')} styles={styles} testID="hours-report-download" />
        <Button label={t('hoursReport.downloadEntries')} hint={t('hoursReport.downloadEntriesHint')} onPress={() => void save('entries')} styles={styles} testID="hours-report-download-entries" />
      </View>
      {notice ? <ThemedText style={styles.muted} accessibilityRole="alert" testID="hours-report-notice">{notice}</ThemedText> : null}
    </>
  );
};

export function HoursReport({ accountId, reloadSignal = 0 }: { accountId: string; reloadSignal?: number }) {
  const { t, langCode } = useT();
  const scheme = useColorScheme();
  const styles = useMemo(() => makeStyles(Colors[scheme ?? 'light']), [scheme]);
  const mounted = useHasMounted();
  const [period, setPeriod] = useState<HoursPeriod>('week');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const range = useMemo(() => (mounted ? hoursPeriodRange(period, todayKey(), custom) : null), [custom, mounted, period]);
  const { data, loaded, error, refresh } = useHoursReport(accountId, range, reloadSignal);

  return (
    <View style={styles.card} testID="hours-report">
      <ThemedText type="subtitle">{t('hoursReport.title')}</ThemedText>
      <ThemedText style={styles.muted}>{t('hoursReport.subtitle')}</ThemedText>
      <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel={t('hoursReport.period.label')}>
        {HOURS_PERIODS.map((option) => (
          <Pressable
            key={option}
            onPress={() => setPeriod(option)}
            accessibilityRole="radio"
            aria-checked={option === period}
            accessibilityLabel={t(`hoursReport.period.${option}`)}
            accessibilityHint={t('hoursReport.period.hint')}
            style={[styles.chip, option === period && styles.chipOn]}
            testID={`hours-period-${option}`}
          >
            <ThemedText style={option === period ? styles.chipOnText : styles.chipText}>{t(`hoursReport.period.${option}`)}</ThemedText>
          </Pressable>
        ))}
      </View>
      {period === 'custom' ? (
        <View>
          <InputField label={t('hoursReport.from')} value={custom.from} onChangeText={(from) => setCustom((c) => ({ ...c, from }))} accessibilityLabel={t('hoursReport.from')} accessibilityHint={t('hoursReport.period.hint')} testID="hours-from" />
          <InputField label={t('hoursReport.to')} value={custom.to} onChangeText={(to) => setCustom((c) => ({ ...c, to }))} accessibilityLabel={t('hoursReport.to')} accessibilityHint={t('hoursReport.period.hint')} testID="hours-to" />
          {mounted && !range ? <ThemedText style={styles.muted} testID="hours-invalid-range">{t('hoursReport.invalidRange')}</ThemedText> : null}
        </View>
      ) : null}
      {error && !loaded ? (
        <View style={styles.buttons}>
          <ThemedText style={styles.error} accessibilityRole="alert" testID="hours-report-error">{t('hoursReport.loadError', { error })}</ThemedText>
          <Button label={t('hoursReport.retry')} hint={t('hoursReport.retryHint')} onPress={() => void refresh()} styles={styles} testID="hours-report-retry" />
        </View>
      ) : null}
      {data ? <ReportTable data={data} langCode={langCode} styles={styles} /> : null}
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: { gap: 12, padding: 16, borderRadius: 12, backgroundColor: colors.surface },
    muted: { color: colors.textSecondary, fontSize: 14 },
    error: { color: colors.error, fontSize: 14 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: { minHeight: 40, paddingHorizontal: 14, justifyContent: 'center', borderRadius: 999, borderWidth: 1, borderColor: colors.border },
    chipOn: { backgroundColor: brand.primaryDark, borderColor: brand.primaryDark },
    chipText: { fontSize: 14, color: colors.text },
    chipOnText: { fontSize: 14, color: '#FFFFFF', fontWeight: '600' },
    tr: { flexDirection: 'row', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 4 },
    th: { borderBottomWidth: 2 },
    thText: { fontWeight: '600' },
    td: { flex: 1, fontSize: 13, textAlign: 'right' },
    nameCell: { flex: 2, textAlign: 'left' },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
    button: { backgroundColor: brand.primaryDark, paddingVertical: 10, paddingHorizontal: 16, borderRadius: 10, minHeight: 44, justifyContent: 'center' },
    buttonText: { color: '#FFFFFF', fontWeight: '700' },
    pressed: { opacity: 0.8 },
  });

type Styles = ReturnType<typeof makeStyles>;
