/**
 * Attendance on the roster step (CHG-111).
 *
 * - `ShiftClock`: under a shift of today (or an overnight one of yesterday),
 *   "Clock in" / "Clock out" and what was recorded.
 * - `AttendancePanel`: who is on the clock now, who clocked out today, a clock
 *   in without a shift, and a manager's correction of an entry (times typed in
 *   the business zone, with a reason that goes into the history).
 *
 * The time of a clock in or out is the server's: until its answer the entry
 * says "Saving…", never this device's clock. Times render after mount (they
 * depend on the clock and the zone; see useHasMounted).
 */
import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { Colors, brand, type ThemeColors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import type { AttendanceItem, useAttendance } from '@/hooks/useAttendance';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useHasMounted } from '@/hooks/useHasMounted';
import { localClock, localDateTime, parseLocalDateTime } from '@/utils/attendanceTime';
import { validateCorrection } from '@/utils/attendanceValidation';
import { addDaysToKey, todayKey } from '@/utils/dateKeys';
import { minutesToHours } from '@/utils/hoursReport';
import { wallClockAt } from '@/utils/zonedTime';
import { InputField } from './InputField';
import { SectionCard } from './SectionCard';
import { labelInName } from '@/utils/labelInName';

type Attendance = ReturnType<typeof useAttendance>;
type TFn = ReturnType<typeof useT>['t'];

const hoursText = (entry: AttendanceItem): string =>
  entry.clockOut ? minutesToHours((Date.parse(entry.clockOut) - Date.parse(entry.clockIn)) / 60_000).toFixed(2) : '';

/** What an entry says: saving, on the clock since, or worked from–to. */
export const entryStatusText = (entry: AttendanceItem, timeZone: string, t: TFn): string => {
  if (entry.pending === 'in' || entry.pending === 'out' || !entry.clockIn) return t('attendance.saving');
  const from = localClock(Date.parse(entry.clockIn), timeZone);
  if (!entry.clockOut) return t('attendance.onClockSince', { time: from });
  const worked = t('attendance.worked', { from, to: localClock(Date.parse(entry.clockOut), timeZone), hours: hoursText(entry) });
  return entry.correctedAt ? `${worked} · ${t('attendance.corrected')}` : worked;
};

/** True when `date` is today or yesterday in the zone: a shift that may be running or just ended. */
export const isClockableDate = (date: string, timeZone: string): boolean => {
  const today = todayKey(timeZone);
  return date === today || date === addDaysToKey(today, -1);
};

const ActionButton = ({ label, a11yLabel, hint, onPress, disabled, testID, styles }: {
  label: string; a11yLabel: string; hint: string; onPress: () => void; disabled?: boolean; testID: string; styles: Styles;
}) => (
  <Pressable
    onPress={onPress}
    disabled={disabled}
    accessibilityRole="button"
    accessibilityLabel={labelInName(label, a11yLabel)} // WCAG 2.5.3 in every language (CHG-155)
    accessibilityHint={hint}
    accessibilityState={{ disabled: Boolean(disabled) }}
    style={({ pressed }) => [styles.actionBtn, disabled && styles.disabled, pressed && styles.pressed]}
    testID={testID}
  >
    <ThemedText style={styles.actionBtnText}>{label}</ThemedText>
  </Pressable>
);

/** Clock in / out under one roster shift; renders nothing for a shift that is not today's or yesterday's. */
export const ShiftClock = ({ shift, workerName, attendance, timeZone }: {
  shift: { id: string; workerId: string; date: string };
  workerName: string;
  attendance: Attendance;
  timeZone: string;
}) => {
  const { t } = useT();
  const styles = useStyles();
  const mounted = useHasMounted();
  const [error, setError] = useState<string | null>(null);
  if (!mounted || !attendance.loaded || !isClockableDate(shift.date, timeZone)) return null;

  const ofShift = attendance.entries.filter((e) => e.rosterId === shift.id);
  const open = attendance.entries.find((e) => e.workerId === shift.workerId && e.clockOut === null);
  const run = async (write: () => Promise<{ success: boolean; error?: string }>) => {
    setError(null);
    const result = await write();
    if (!result.success) setError(result.error ?? null);
  };
  return (
    <View style={styles.shiftClock} testID={`shift-clock-${shift.id}`}>
      {ofShift.map((entry) => (
        <ThemedText key={entry.id} style={styles.muted}>{entryStatusText(entry, timeZone, t)}</ThemedText>
      ))}
      {open && open.rosterId === shift.id ? (
        <ActionButton
          label={t('attendance.clockOut')}
          a11yLabel={t('attendance.clockOutA11y', { name: workerName })}
          hint={t('attendance.clockOutHint')}
          onPress={() => run(() => attendance.clockOut(open.id))}
          disabled={Boolean(open.pending)}
          testID={`clock-out-${shift.id}`}
          styles={styles}
        />
      ) : null}
      {!open ? (
        <ActionButton
          label={t('attendance.clockIn')}
          a11yLabel={t('attendance.clockInA11y', { name: workerName, date: shift.date })}
          hint={t('attendance.clockInHint')}
          onPress={() => run(() => attendance.clockIn(shift.workerId, shift.id))}
          testID={`clock-in-${shift.id}`}
          styles={styles}
        />
      ) : null}
      {error ? <ThemedText accessibilityRole="alert" style={styles.error}>{error}</ThemedText> : null}
    </View>
  );
};

/** The form's sentence for a correction it refuses before sending. */
const correctionProblem = (inText: string, outText: string, reason: string, entry: AttendanceItem, timeZone: string, t: TFn) => {
  // An entry time left as shown keeps its seconds (the form shows minutes only).
  const clockIn = inText.trim() === localDateTime(Date.parse(entry.clockIn), timeZone) ? entry.clockIn : parseLocalDateTime(inText, timeZone);
  const outShown = entry.clockOut ? localDateTime(Date.parse(entry.clockOut), timeZone) : '';
  const clockOut = outText.trim() === '' ? null : outText.trim() === outShown ? entry.clockOut : parseLocalDateTime(outText, timeZone);
  if (!clockIn || (outText.trim() !== '' && !clockOut)) return { message: t('attendance.problems.format') };
  const checked = validateCorrection({ id: entry.id, clockIn, clockOut, reason });
  if (!checked.ok) return { message: t(`attendance.problems.${checked.problem ?? 'format'}`) };
  return { times: { clockIn, clockOut } };
};

const CorrectionForm = ({ entry, workerName, timeZone, attendance, onDone, styles }: {
  entry: AttendanceItem; workerName: string; timeZone: string; attendance: Attendance; onDone: () => void; styles: Styles;
}) => {
  const { t } = useT();
  const [inText, setInText] = useState(localDateTime(Date.parse(entry.clockIn), timeZone));
  const [outText, setOutText] = useState(entry.clockOut ? localDateTime(Date.parse(entry.clockOut), timeZone) : '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const checked = correctionProblem(inText, outText, reason, entry, timeZone, t);
    if (!checked.times) return setError(checked.message);
    setError(null);
    const result = await attendance.correct(entry.id, checked.times, reason);
    if (result.success) onDone();
    else setError(result.error);
  };
  return (
    <View style={styles.form} testID={`correct-form-${entry.id}`}>
      <InputField label={t('attendance.correctIn')} value={inText} onChangeText={setInText} accessibilityLabel={`${t('attendance.correctIn')} · ${workerName}`} accessibilityHint={t('attendance.correctHint')} testID={`correct-in-${entry.id}`} />
      <InputField label={t('attendance.correctOut')} value={outText} onChangeText={setOutText} accessibilityLabel={`${t('attendance.correctOut')} · ${workerName}`} accessibilityHint={t('attendance.correctHint')} testID={`correct-out-${entry.id}`} />
      <InputField label={t('attendance.correctReason')} value={reason} onChangeText={setReason} accessibilityLabel={t('attendance.correctReason')} accessibilityHint={t('attendance.correctHint')} testID={`correct-reason-${entry.id}`} />
      <View style={styles.row}>
        <ActionButton label={t('attendance.correctSave')} a11yLabel={t('attendance.correctSave')} hint={t('attendance.correctSaveHint')} onPress={save} testID={`correct-save-${entry.id}`} styles={styles} />
        <ActionButton label={t('attendance.correctCancel')} a11yLabel={t('attendance.correctCancel')} hint={t('attendance.correctCancelHint')} onPress={onDone} testID={`correct-cancel-${entry.id}`} styles={styles} />
      </View>
      {error ? <ThemedText accessibilityRole="alert" style={styles.error} testID={`correct-error-${entry.id}`}>{error}</ThemedText> : null}
    </View>
  );
};

const EntryRow = ({ entry, name, timeZone, attendance, styles }: {
  entry: AttendanceItem; name: string; timeZone: string; attendance: Attendance; styles: Styles;
}) => {
  const { t } = useT();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = entry.rosterId ? name : `${name} · ${t('attendance.unplanned')}`;
  const clockOut = async () => {
    setError(null);
    const result = await attendance.clockOut(entry.id);
    if (!result.success) setError(result.error);
  };
  return (
    <View style={styles.entry} testID={`attendance-entry-${entry.id}`}>
      <ThemedText style={styles.name}>{label}</ThemedText>
      <ThemedText style={styles.muted}>{entryStatusText(entry, timeZone, t)}</ThemedText>
      <View style={styles.row}>
        {entry.clockOut === null ? (
          <ActionButton label={t('attendance.clockOut')} a11yLabel={t('attendance.clockOutA11y', { name })} hint={t('attendance.clockOutHint')} onPress={clockOut} disabled={Boolean(entry.pending)} testID={`attendance-clock-out-${entry.id}`} styles={styles} />
        ) : null}
        {!editing ? (
          <ActionButton label={t('attendance.correct')} a11yLabel={t('attendance.correctA11y', { name })} hint={t('attendance.correctHint')} onPress={() => setEditing(true)} disabled={Boolean(entry.pending)} testID={`attendance-correct-${entry.id}`} styles={styles} />
        ) : null}
      </View>
      {editing ? <CorrectionForm entry={entry} workerName={name} timeZone={timeZone} attendance={attendance} onDone={() => setEditing(false)} styles={styles} /> : null}
      {error ? <ThemedText accessibilityRole="alert" style={styles.error}>{error}</ThemedText> : null}
    </View>
  );
};

const UnplannedClockIn = ({ workers, attendance, styles }: {
  workers: { id: string; name: string }[]; attendance: Attendance; styles: Styles;
}) => {
  const { t } = useT();
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const onClock = new Set(attendance.entries.filter((e) => e.clockOut === null).map((e) => e.workerId));
  const clockIn = async () => {
    if (!picked) return setError(t('attendance.chooseWorker'));
    setError(null);
    const result = await attendance.clockIn(picked, null);
    if (result.success) setPicked(null);
    else setError(result.error);
  };
  return (
    <View style={styles.block}>
      <ThemedText type="defaultSemiBold">{t('attendance.unplannedTitle')}</ThemedText>
      <ThemedText style={styles.muted}>{t('attendance.unplannedHelp')}</ThemedText>
      <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel={t('attendance.unplannedTitle')}>
        {workers.filter((w) => !onClock.has(w.id)).map((w) => (
          <Pressable
            key={w.id}
            onPress={() => setPicked(w.id)}
            accessibilityRole="radio"
            aria-checked={picked === w.id}
            accessibilityLabel={w.name}
            accessibilityHint={t('attendance.unplannedHint')}
            style={[styles.chip, picked === w.id && styles.chipOn]}
            testID={`unplanned-worker-${w.id}`}
          >
            <ThemedText style={picked === w.id ? styles.chipOnText : styles.chipText}>{w.name}</ThemedText>
          </Pressable>
        ))}
      </View>
      <ActionButton label={t('attendance.clockIn')} a11yLabel={t('attendance.unplannedA11y')} hint={t('attendance.unplannedHint')} onPress={clockIn} testID="unplanned-clock-in" styles={styles} />
      {error ? <ThemedText accessibilityRole="alert" style={styles.error} testID="unplanned-error">{error}</ThemedText> : null}
    </View>
  );
};

export const AttendancePanel = ({ attendance, workers, names, timeZone }: {
  attendance: Attendance;
  /** People on the team (who can clock in). */
  workers: { id: string; name: string }[];
  /** Names of everyone an entry may name, former staff included. */
  names: ReadonlyMap<string, string>;
  timeZone: string;
}) => {
  const { t } = useT();
  const styles = useStyles();
  const mounted = useHasMounted();
  const today = mounted ? todayKey(timeZone) : null;
  const { open, closedToday } = useMemo(() => ({
    open: attendance.entries.filter((e) => e.clockOut === null),
    closedToday: attendance.entries.filter(
      (e) => e.clockOut !== null && today !== null && wallClockAt(Date.parse(e.clockIn), timeZone).dateKey === today,
    ),
  }), [attendance.entries, timeZone, today]);
  const nameOf = (id: string) => names.get(id) ?? id;

  return (
    <SectionCard title={t('attendance.title')}>
      <View testID="attendance-panel" style={styles.block}>
        <ThemedText style={styles.muted}>{t('attendance.intro')}</ThemedText>
        {mounted ? <ThemedText style={styles.muted}>{t('attendance.zoneNote', { zone: timeZone })}</ThemedText> : null}
        {attendance.error ? (
          <View style={styles.row}>
            <ThemedText accessibilityRole="alert" style={styles.error}>{t('attendance.loadError', { error: attendance.error })}</ThemedText>
            <ActionButton label={t('attendance.retry')} a11yLabel={t('attendance.retry')} hint={t('attendance.retryHint')} onPress={() => void attendance.refresh()} testID="attendance-retry" styles={styles} />
          </View>
        ) : null}
        {mounted && attendance.loaded ? (
          <>
            <ThemedText type="defaultSemiBold">{t('attendance.openTitle')}</ThemedText>
            {open.length === 0 ? <ThemedText style={styles.muted}>{t('attendance.openEmpty')}</ThemedText> : null}
            {open.map((e) => <EntryRow key={e.id} entry={e} name={nameOf(e.workerId)} timeZone={timeZone} attendance={attendance} styles={styles} />)}
            {closedToday.length > 0 ? <ThemedText type="defaultSemiBold">{t('attendance.todayTitle')}</ThemedText> : null}
            {closedToday.map((e) => <EntryRow key={e.id} entry={e} name={nameOf(e.workerId)} timeZone={timeZone} attendance={attendance} styles={styles} />)}
            <UnplannedClockIn workers={workers} attendance={attendance} styles={styles} />
          </>
        ) : null}
      </View>
    </SectionCard>
  );
};

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    block: { gap: 8 },
    shiftClock: { gap: 4, marginTop: 6 },
    entry: { gap: 4, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border },
    form: { gap: 4, marginTop: 4 },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
    name: { fontSize: 14, fontWeight: '600', color: colors.text },
    muted: { fontSize: 13, color: colors.textSecondary },
    error: { fontSize: 13, color: colors.error },
    actionBtn: {
      borderWidth: 1, borderColor: colors.tint, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 4,
      minHeight: 32, justifyContent: 'center', alignSelf: 'flex-start',
    },
    actionBtnText: { color: colors.tintText, fontSize: 13, fontWeight: '600' },
    disabled: { opacity: 0.5 },
    pressed: { opacity: 0.7 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    chip: { minHeight: 32, paddingHorizontal: 10, justifyContent: 'center', borderRadius: 16, borderWidth: 1, borderColor: colors.border },
    chipOn: { backgroundColor: brand.primaryDark, borderColor: brand.primaryDark },
    chipText: { fontSize: 13, color: colors.text },
    chipOnText: { fontSize: 13, color: '#FFFFFF', fontWeight: '600' },
  });

type Styles = ReturnType<typeof makeStyles>;

const useStyles = (): Styles => {
  const scheme = useColorScheme();
  return useMemo(() => makeStyles(Colors[scheme ?? 'light']), [scheme]);
};
