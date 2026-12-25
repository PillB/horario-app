/**
 * The Scheduler for a person on the team (CHG-164): the published week, day by
 * day, with their own shifts marked, and the times recorded for them. Nothing
 * here writes. The manager's Scheduler offered buttons the server refuses to a
 * member and labor-rule findings about named coworkers.
 */
import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { PageTitle } from '@/components/PageTitle';
import { SkeletonCard } from '@/components/SkeletonCard';
import { ErrorText, Muted } from '@/components/requests/shared';
import { entryStatusText } from '@/components/scheduler/AttendancePanel';
import { WeekPicker } from '@/components/scheduler/WeekPicker';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { TourStep } from '@/components/TourStep';
import { Colors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useAttendance } from '@/hooks/useAttendance';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { useStaffSchedule } from '@/hooks/useStaffSchedule';
import { addDaysToKey } from '@/utils/dateKeys';
import type { BusinessLocation } from '@/utils/locationValidation';
import { weekStartOf } from '@/utils/planningWeek';
import { placeName } from '@/utils/scheduleLocation';
import type { Viewer } from '@/utils/staffRequests';
import { inWeek, staffWeekDays, type StaffDay } from '@/utils/staffSchedule';
import { wallClockAt } from '@/utils/zonedTime';

import { dayLabel, StaffLoad, StaffShiftRow, useBusinessDay } from './shared';

export function StaffSchedule({ accountId, viewer }: { accountId: string; viewer: Viewer }) {
  const day = useBusinessDay(accountId);
  return day ? <StaffWeek accountId={accountId} viewer={viewer} {...day} /> : <SkeletonCard rows={3} />;
}

type WeekProps = { accountId: string; viewer: Viewer; locations: readonly BusinessLocation[]; timeZone: string; today: string };

function StaffWeek({ accountId, viewer, locations, timeZone, today }: WeekProps) {
  const { t } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  const [weekStart, setWeekStart] = useState(() => weekStartOf(today));
  const schedule = useStaffSchedule(accountId, weekStart, addDaysToKey(weekStart, 6));
  useRefreshOnFocus(() => void schedule.refresh());
  const me = viewer.worker?.id ?? null;
  const card = [styles.card, { backgroundColor: colors.surface, borderColor: colors.border }];

  return (
    <ThemedView style={styles.screen}>
      <PageTitle title={t('nav.scheduler')} />
      <ScrollView contentContainerStyle={styles.page} testID="staff-schedule">
        <TourStep target="roster-section">
          <ThemedView style={card}>
            <ThemedText type="subtitle" accessibilityRole="header">{t('staff.schedule.title')}</ThemedText>
            <Muted>{t('staff.schedule.intro')}</Muted>
            <WeekPicker weekStart={weekStart} today={today} onChange={(next) => setWeekStart(weekStartOf(next))} hints={{ prev: t('staff.schedule.prevHint'), next: t('staff.schedule.nextHint') }} />
            <StaffLoad shifts={schedule.shifts} error={schedule.error} truncated={schedule.truncated} onRetry={() => void schedule.refresh()}>
              {(shifts) =>
                shifts.length === 0 ? (
                  <Muted>{t('staff.schedule.empty')}</Muted>
                ) : (
                  staffWeekDays(weekStart, shifts).map((day) => <Day key={day.date} day={day} me={me} locations={locations} />)
                )
              }
            </StaffLoad>
          </ThemedView>
        </TourStep>
        {me ? (
          <ThemedView style={card}>
            <MyTimes accountId={accountId} weekStart={weekStart} timeZone={timeZone} />
          </ThemedView>
        ) : null}
      </ScrollView>
    </ThemedView>
  );
}

function Day({ day, me, locations }: { day: StaffDay; me: string | null; locations: readonly BusinessLocation[] }) {
  const { t, langCode } = useT();
  return (
    <View style={styles.day} testID={`staff-day-${day.date}`}>
      <ThemedText type="defaultSemiBold">{dayLabel(day.date, langCode)}</ThemedText>
      {day.shifts.length === 0 ? <Muted>{t('staff.schedule.dayEmpty')}</Muted> : null}
      {day.shifts.map((shift) => (
        <StaffShiftRow key={shift.id} shift={shift} title={shift.personName ?? '?'} mine={shift.workerId === me} place={placeName(locations, shift.location)} />
      ))}
    </View>
  );
}

/** What the manager recorded for this person that week (the server sends a member only their own entries). */
function MyTimes({ accountId, weekStart, timeZone }: { accountId: string; weekStart: string; timeZone: string }) {
  const { t, langCode } = useT();
  const range = useMemo(() => ({ fromDate: weekStart, toDate: addDaysToKey(weekStart, 6) }), [weekStart]);
  const attendance = useAttendance(accountId, range);
  // The server answers with a day more on each side (it does not know the zone) and with every open entry.
  const entries = attendance.entries
    .map((entry) => ({ entry, date: wallClockAt(Date.parse(entry.clockIn), timeZone).dateKey }))
    .filter(({ date }) => inWeek(date, weekStart));
  return (
    <View style={styles.day} testID="staff-times">
      <ThemedText type="defaultSemiBold" accessibilityRole="header">{t('staff.schedule.times')}</ThemedText>
      {attendance.error ? <ErrorText>{t('staff.loadError', { error: attendance.error })}</ErrorText> : null}
      {attendance.truncated ? <ErrorText>{t('scheduler.sync.truncated')}</ErrorText> : null}
      {attendance.loaded && entries.length === 0 ? <Muted>{t('staff.schedule.noTimes')}</Muted> : null}
      {entries.map(({ entry, date }) => (
        <View key={entry.id} testID={`staff-time-${entry.id}`}>
          <ThemedText>{dayLabel(date, langCode)}</ThemedText>
          <Muted>{entryStatusText(entry, timeZone, t)}</Muted>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { padding: 16, gap: 16, width: '100%', maxWidth: 720, alignSelf: 'center' },
  card: { gap: 12, padding: 16, borderRadius: 12, borderWidth: 1 },
  day: { gap: 4 },
});
