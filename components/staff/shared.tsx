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
import { parseDateKey } from '@/utils/dateKeys';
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

/** The list once it is there; before that a placeholder, or what failed with a retry. */
export function StaffLoad({ shifts, error, onRetry, children }: {
  shifts: StaffShift[] | null; error: string | null; onRetry: () => void; children: (shifts: StaffShift[]) => React.ReactNode;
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
  return shifts === null ? <SkeletonCard rows={3} /> : <>{children(shifts)}</>;
}

const styles = StyleSheet.create({
  row: { gap: 2, paddingVertical: 8, paddingLeft: 10, borderLeftWidth: 3 },
  block: { gap: 8 },
});
