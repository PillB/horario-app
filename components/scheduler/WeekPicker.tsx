/**
 * The one week control of the roster step (CHG-157). Every card on the step
 * (labor rules, labor cost, staffing against demand, publish and share, messages,
 * the list and the calendar) shows the week chosen here.
 */
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { Colors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useHasMounted } from '@/hooks/useHasMounted';
import { addDaysToKey, parseDateKey } from '@/utils/dateKeys';
import { weekStartOf } from '@/utils/planningWeek';

type Props = {
  weekStart: string;
  /** Today's date key; tells this week and next week apart. */
  today: string;
  onChange: (weekStart: string) => void;
  /** What the arrows' hints say when the week drives something other than the roster step's cards. */
  hints?: { prev: string; next: string };
};

const formatDay = (key: string, lang: string, withYear: boolean): string =>
  parseDateKey(key).toLocaleDateString(lang, { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}) });

/** "21 dic. – 27 dic. 2026" in the app's language. */
export const weekRangeLabel = (weekStart: string, lang: string): string => {
  const end = addDaysToKey(weekStart, 6);
  return `${formatDay(weekStart, lang, false)} – ${formatDay(end, lang, true)}`;
};

type Relation = 'current' | 'next' | 'other';

const relationTo = (weekStart: string, today: string): Relation => {
  const thisWeek = weekStartOf(today);
  if (weekStart === thisWeek) return 'current';
  return weekStart === addDaysToKey(thisWeek, 7) ? 'next' : 'other';
};

/** The dates come from the clock, so the picker renders after mount (hydration, React #418). */
export function WeekPicker(props: Props) {
  return useHasMounted() ? <WeekPickerRow {...props} /> : null;
}

function WeekPickerRow({ weekStart, today, onChange, hints }: Props) {
  const { t, langCode } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  const relation = relationTo(weekStart, today);
  const range = weekRangeLabel(weekStart, langCode);
  const tag = relation === 'current' ? t('weekPicker.current') : relation === 'next' ? t('weekPicker.next') : null;

  const arrow = (days: number, label: string, hint: string, glyph: string, testID: string) => (
    <Pressable
      onPress={() => onChange(addDaysToKey(weekStart, days))}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={[styles.arrow, { borderColor: colors.border }]}
      testID={testID}
    >
      <ThemedText style={[styles.arrowText, { color: colors.tintText }]}>{glyph}</ThemedText>
    </Pressable>
  );

  return (
    <View style={styles.row} accessibilityLabel={`${t('weekPicker.a11y')}: ${range}`} testID="week-picker">
      {arrow(-7, t('weekPicker.prev'), hints?.prev ?? t('weekPicker.prevHint'), '‹', 'week-picker-prev')}
      <View style={styles.center}>
        <ThemedText style={styles.range} accessibilityLiveRegion="polite" testID="week-picker-range">{range}</ThemedText>
        {tag ? <ThemedText style={[styles.tag, { color: colors.tintText }]}>{tag}</ThemedText> : null}
      </View>
      {arrow(7, t('weekPicker.nextLabel'), hints?.next ?? t('weekPicker.nextHint'), '›', 'week-picker-next')}
      {relation !== 'current' ? (
        <Pressable
          onPress={() => onChange(weekStartOf(today))}
          accessibilityRole="button"
          accessibilityLabel={t('weekPicker.goToCurrent')}
          accessibilityHint={t('weekPicker.goToCurrentHint')}
          style={[styles.current, { borderColor: colors.border }]}
          testID="week-picker-current"
        >
          <ThemedText style={[styles.currentText, { color: colors.tintText }]}>{t('weekPicker.goToCurrent')}</ThemedText>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  arrow: { minWidth: 44, minHeight: 44, borderWidth: 1, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  arrowText: { fontSize: 22, lineHeight: 26, fontWeight: '600' },
  center: { flexGrow: 1, flexShrink: 1, alignItems: 'center', minWidth: 140 },
  range: { fontSize: 16, fontWeight: '700', textAlign: 'center' },
  tag: { fontSize: 13, fontWeight: '600' },
  current: { minHeight: 44, paddingHorizontal: 12, borderWidth: 1, borderRadius: 8, justifyContent: 'center' },
  currentText: { fontSize: 14, fontWeight: '600' },
});
