/**
 * WorkerRemovalConfirm — asks before a person with shifts is removed (F-11, CHG-109; CHG-110).
 *
 * A person who has worked is not deleted: their past shifts stay in the
 * history (attendance records, the forecast, the posting habit) and they move
 * to Former staff; their upcoming shifts are removed. A person with upcoming
 * shifts only is removed with them. Confirming does either in one transaction
 * (remove_worker); the counts here are from the screen's roster.
 *
 * Renders nothing unless the pending removal is for `workerId`.
 */
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { Colors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import type { WorkerRemoval } from '@/hooks/useSchedulerHandlers';

type Props = {
  pending: WorkerRemoval | null | undefined;
  workerId: string;
  onConfirm: (() => void) | undefined;
  onCancel: (() => void) | undefined;
};

export function WorkerRemovalConfirm({ pending, workerId, onConfirm, onCancel }: Props) {
  const { t } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  if (!pending || pending.workerId !== workerId || !onConfirm || !onCancel) return null;
  const n = String(pending.upcoming + pending.past);
  const params = { name: pending.name, upcoming: String(pending.upcoming), past: String(pending.past), n };
  const archives = pending.past > 0;
  const lines = archives
    ? [
        t('scheduler.remove.withShifts.pastKept', params),
        ...(pending.upcoming > 0 ? [t('scheduler.remove.withShifts.upcomingRemoved', params)] : []),
        t('scheduler.remove.withShifts.formerNote', params),
      ]
    : [t('scheduler.remove.withShifts.onlyUpcoming', params)];
  const confirmLabel = t(archives ? 'scheduler.remove.withShifts.confirmArchive' : 'scheduler.remove.withShifts.confirm', params);
  const confirmHint = t(archives ? 'scheduler.remove.withShifts.confirmArchiveHint' : 'scheduler.remove.withShifts.confirmHint');
  return (
    <View
      style={[styles.box, { borderColor: colors.error, backgroundColor: colors.errorSurface }]}
      accessibilityRole="alert"
      testID={`remove-worker-with-shifts-${workerId}`}
    >
      <ThemedText style={[styles.title, { color: colors.text }]}>{t('scheduler.remove.withShifts.title', params)}</ThemedText>
      {lines.map((line) => (
        <ThemedText key={line} style={[styles.body, { color: colors.text }]}>{line}</ThemedText>
      ))}
      <View style={styles.actions}>
        <Pressable
          onPress={onConfirm}
          accessibilityRole="button"
          accessibilityLabel={confirmLabel}
          accessibilityHint={confirmHint}
          style={({ pressed }) => [styles.button, { backgroundColor: colors.error }, pressed && styles.pressed]}
          testID={`confirm-remove-worker-${workerId}`}
        >
          <ThemedText style={styles.buttonText}>{confirmLabel}</ThemedText>
        </Pressable>
        <Pressable
          onPress={onCancel}
          accessibilityRole="button"
          accessibilityLabel={t('scheduler.remove.withShifts.cancel', params)}
          accessibilityHint={t('scheduler.remove.withShifts.cancelHint')}
          style={({ pressed }) => [styles.button, styles.secondary, { borderColor: colors.border }, pressed && styles.pressed]}
          testID={`cancel-remove-worker-${workerId}`}
        >
          <ThemedText style={[styles.secondaryText, { color: colors.text }]}>{t('scheduler.remove.withShifts.cancel', params)}</ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: 10, padding: 12, gap: 6, marginTop: 6, marginBottom: 8 },
  title: { fontSize: 14, fontWeight: '700' },
  body: { fontSize: 13, lineHeight: 19 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  button: { borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, minHeight: 44, justifyContent: 'center' },
  buttonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  secondary: { backgroundColor: 'transparent', borderWidth: 1 },
  secondaryText: { fontSize: 13, fontWeight: '600' },
  pressed: { opacity: 0.85 },
});
