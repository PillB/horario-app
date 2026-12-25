/** Pieces of the staff screens (CHG-164): a dated shift row and the load states. */
import React from 'react';
import { StyleSheet, View } from 'react-native';

import { SkeletonCard } from '@/components/SkeletonCard';
import { ErrorText, Muted } from '@/components/requests/shared';
import { TextActionButton } from '@/components/scheduler/TextActionButton';
import { ThemedText } from '@/components/ThemedText';
import { Colors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useLocations } from '@/hooks/useLocations';
import { getBusinessTimeZone } from '@/utils/businessTimeZone';
import { parseDateKey, todayKey } from '@/utils/dateKeys';
import type { BusinessLocation } from '@/utils/locationValidation';
import { resolveShiftLocation } from '@/utils/scheduleLocation';
import type { StaffShift } from '@/utils/staffSchedule';

/** "Friday, 25 Dec" in the app's language. */
export const dayLabel = (date: string, lang: string): string =>
  parseDateKey(date).toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'short' });

/** One shift: who (or the day), the hours and the shift's name. The reader's own row says so in words, not only by color. */
export function StaffShiftRow({ shift, title, mine, place }: { shift: StaffShift; title: string; mine: boolean; place: string | null }) {
  const { t } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  return (
    <View
      style={[styles.row, { borderLeftColor: mine ? colors.tintText : 'transparent' }]}
      testID={`staff-shift-${shift.id}`}
    >
      <ThemedText type="defaultSemiBold">{mine ? `${title} · ${t('staff.you')}` : title}</ThemedText>
      <ThemedText>{t('staff.hours', { start: shift.start, end: shift.end })}</ThemedText>
      <Muted>{place ? `${shift.shiftName} · ${place}` : shift.shiftName}</Muted>
    </View>
  );
}

/**
 * The account's locations and the date it is at the business (not on the device: a phone
 * ahead of Lima would skip Sunday's shift). Null until the locations have answered; a
 * failed read falls back to the device's zone, as every screen does.
 */
export function useBusinessDay(accountId: string): { locations: BusinessLocation[]; timeZone: string; today: string } | null {
  const { locations, loading } = useLocations(accountId);
  if (loading) return null;
  const timeZone = getBusinessTimeZone(resolveShiftLocation(locations) ?? locations[0] ?? null);
  return { locations, timeZone, today: todayKey(timeZone) };
}

/** The list once it is there; before that a placeholder, or what failed with a retry. */
export function StaffLoad({ shifts, error, truncated, onRetry, children }: {
  shifts: StaffShift[] | null; error: string | null; truncated: boolean; onRetry: () => void; children: (shifts: StaffShift[]) => React.ReactNode;
}) {
  const { t } = useT();
  if (error !== null) {
    return (
      <View style={styles.block}>
        <ErrorText>{t('staff.loadError', { error })}</ErrorText>
        <TextActionButton label={t('common.tryAgain')} onPress={onRetry} accessibilityLabel={t('common.tryAgain')} accessibilityHint={t('errors.retryHint')} testID="staff-retry" />
      </View>
    );
  }
  if (shifts === null) return <SkeletonCard rows={3} />;
  return (
    <>
      {truncated ? <ErrorText>{t('scheduler.sync.truncated')}</ErrorText> : null}
      {children(shifts)}
    </>
  );
}

const styles = StyleSheet.create({
  row: { gap: 2, paddingVertical: 8, paddingLeft: 10, borderLeftWidth: 3 },
  block: { gap: 8 },
});
