/**
 * Home for a person on the team (CHG-164): their own published shifts of this
 * week and next, and where to go next. The manager's Home (gaps, setup, team
 * card, forecasts) is not theirs to act on, and the server refuses its writes.
 */
import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';

import { PageTitle } from '@/components/PageTitle';
import { SkeletonCard } from '@/components/SkeletonCard';
import { Muted } from '@/components/requests/shared';
import { TextActionButton } from '@/components/scheduler/TextActionButton';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { TourStep } from '@/components/TourStep';
import { Colors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { useStaffSchedule } from '@/hooks/useStaffSchedule';
import { addDaysToKey } from '@/utils/dateKeys';
import type { BusinessLocation } from '@/utils/locationValidation';
import { weekStartOf } from '@/utils/planningWeek';
import { placeName } from '@/utils/scheduleLocation';
import type { Viewer } from '@/utils/staffRequests';
import { myUpcoming, type StaffShift } from '@/utils/staffSchedule';

import { dayLabel, StaffLoad, StaffShiftRow, useBusinessDay } from './shared';

export function StaffHome({ accountId, viewer }: { accountId: string; viewer: Viewer }) {
  const { t } = useT();
  const router = useRouter();
  const colors = Colors[useColorScheme() ?? 'light'];
  const linked = viewer.worker && !viewer.worker.archived ? viewer.worker : null;
  return (
    <>
      <PageTitle title={t('nav.home')} />
      <ScrollView contentContainerStyle={styles.page}>
        <TourStep target="home-header">
          <ThemedView style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]} testID="staff-home">
            <ThemedText type="subtitle" accessibilityRole="header">{t('staff.home.title')}</ThemedText>
            {linked ? <MyShifts accountId={accountId} workerId={linked.id} /> : <NotLinked viewer={viewer} onOpen={() => router.push('/profile' as Href)} />}
          </ThemedView>
        </TourStep>
        <View style={styles.actions}>
          <TextActionButton
            label={t('staff.home.team')}
            onPress={() => router.push('/scheduler' as Href)}
            accessibilityLabel={t('staff.home.team')}
            accessibilityHint={t('staff.home.teamHint')}
            testID="staff-open-schedule"
          />
          {linked ? (
            <TextActionButton
              label={t('staff.home.requests')}
              onPress={() => router.push('/profile' as Href)}
              accessibilityLabel={t('staff.home.requests')}
              accessibilityHint={t('staff.home.requestsHint')}
              testID="staff-open-requests"
            />
          ) : null}
        </View>
      </ScrollView>
    </>
  );
}

function NotLinked({ viewer, onOpen }: { viewer: Viewer; onOpen: () => void }) {
  const { t } = useT();
  if (viewer.worker) return <Muted>{t('requests.me.former')}</Muted>;
  if (viewer.claim) return <Muted>{t('staff.home.waiting')}</Muted>;
  return (
    <>
      <ThemedText>{t('staff.home.notLinked')}</ThemedText>
      <TextActionButton label={t('staff.home.link')} onPress={onOpen} accessibilityLabel={t('staff.home.link')} accessibilityHint={t('staff.home.linkHint')} testID="staff-link-me" />
    </>
  );
}

function MyShifts({ accountId, workerId }: { accountId: string; workerId: string }) {
  const day = useBusinessDay(accountId);
  return day ? <MyShiftList accountId={accountId} workerId={workerId} today={day.today} locations={day.locations} /> : <SkeletonCard rows={3} />;
}

function MyShiftList({ accountId, workerId, today, locations }: { accountId: string; workerId: string; today: string; locations: readonly BusinessLocation[] }) {
  const { t, langCode } = useT();
  const thisSunday = addDaysToKey(weekStartOf(today), 6);
  const schedule = useStaffSchedule(accountId, today, addDaysToKey(thisSunday, 7));
  useRefreshOnFocus(() => void schedule.refresh());

  const group = (title: string, empty: string, shifts: StaffShift[], testID: string) => (
    <View style={styles.group} testID={testID}>
      <ThemedText type="defaultSemiBold">{title}</ThemedText>
      {shifts.length === 0 ? <Muted>{empty}</Muted> : null}
      {shifts.map((shift) => (
        <StaffShiftRow
          key={shift.id}
          shift={shift}
          title={shift.date === today ? t('staff.home.today', { day: dayLabel(shift.date, langCode) }) : dayLabel(shift.date, langCode)}
          mine={false}
          place={placeName(locations, shift.location)}
        />
      ))}
    </View>
  );
  return (
    <StaffLoad shifts={schedule.shifts} error={schedule.error} truncated={schedule.truncated} onRetry={() => void schedule.refresh()}>
      {(shifts) => {
        const mine = myUpcoming(shifts, workerId, today, thisSunday);
        return (
          <>
            {group(t('staff.home.thisWeek'), t('staff.home.noneThisWeek'), mine.thisWeek, 'my-this-week')}
            {group(t('staff.home.nextWeek'), t('staff.home.noneNextWeek'), mine.later, 'my-next-week')}
          </>
        );
      }}
    </StaffLoad>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 16, width: '100%', maxWidth: 720, alignSelf: 'center' },
  card: { gap: 12, padding: 16, borderRadius: 12, borderWidth: 1 },
  group: { gap: 4 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
