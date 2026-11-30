/**
 * FormerStaffList — people removed after they had worked (CHG-110).
 *
 * Their past shifts stay in the history, so they are kept as former staff
 * instead of deleted. The list is folded under the team on the team step; each
 * row has Restore, which puts the person back on the team (refused by the
 * server when the plan's people limit has no room). Renders nothing when there
 * are no former staff.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { Colors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import type { FormerWorker } from '@/hooks/useWorkers';

import { TextActionButton } from './TextActionButton';

type Props = {
  formerWorkers: readonly FormerWorker[] | undefined;
  /** Without it (a screen that cannot restore) the list is not shown. */
  onRestore: ((workerId: string) => void) | undefined;
};

export function FormerStaffList({ formerWorkers, onRestore }: Props) {
  const { t } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  const [open, setOpen] = useState(false);
  if (!formerWorkers?.length || !onRestore) return null;
  const title = t('scheduler.former.title', { n: String(formerWorkers.length) });
  return (
    <View style={[styles.box, { borderTopColor: colors.border }]} testID="former-staff">
      <Pressable
        onPress={() => setOpen((v) => !v)}
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityHint={t('scheduler.former.showHint')}
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        style={({ pressed }) => [styles.header, pressed && styles.pressed]}
        testID="former-staff-toggle"
      >
        <ThemedText style={[styles.chevron, { color: colors.tintText }]}>{open ? '▾' : '▸'}</ThemedText>
        <ThemedText type="defaultSemiBold" style={{ color: colors.text }}>{title}</ThemedText>
      </Pressable>
      {open ? (
        <View style={styles.list}>
          <ThemedText style={[styles.help, { color: colors.textSecondary }]}>{t('scheduler.former.help')}</ThemedText>
          {formerWorkers.map((worker) => (
            <View key={worker.id} style={[styles.row, { borderBottomColor: colors.border }]} testID={`former-worker-${worker.id}`}>
              <View style={styles.who}>
                <ThemedText>{worker.name}</ThemedText>
                <ThemedText style={[styles.help, { color: colors.textSecondary }]}>
                  {t('scheduler.former.since', { role: worker.role, date: worker.archivedAt.slice(0, 10) })}
                </ThemedText>
              </View>
              <TextActionButton
                label={t('scheduler.former.restore')}
                onPress={() => onRestore(worker.id)}
                accessibilityLabel={t('scheduler.former.restoreA11y', { name: worker.name })}
                accessibilityHint={t('scheduler.former.restoreHint')}
                testID={`restore-worker-${worker.id}`}
              />
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 12, paddingTop: 8 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  chevron: { fontSize: 14, width: 14 },
  pressed: { opacity: 0.7 },
  list: { gap: 4 },
  help: { fontSize: 13, lineHeight: 18 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  who: { flexShrink: 1, gap: 2 },
});
