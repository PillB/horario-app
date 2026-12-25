/**
 * SectionNav — the scheduler's step bar.
 *
 * The scheduler shows one step at a time (team, shift templates, demand,
 * roster) instead of one long page. A step that is set up shows a check mark,
 * so the bar doubles as the progress indicator.
 */
import React from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { Colors, brand, type ThemeColors } from '@/constants/Colors';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useT } from '@/contexts/LocaleContext';
import { SCHEDULER_SECTIONS, type SchedulerSection } from '@/hooks/useSchedulerHandlers';

type Props = {
  active: SchedulerSection | null;
  onSelect: (section: SchedulerSection) => void;
  /** Steps whose data exists (shown with a check mark). */
  done: Partial<Record<SchedulerSection, boolean>>;
  /** Optional counts shown next to the label, e.g. number of workers. */
  counts?: Partial<Record<SchedulerSection, number>>;
};

export function SectionNav({ active, onSelect, done, counts }: Props) {
  const { t } = useT();
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  const styles = makeStyles(colors);
  // On a phone the four steps share the width, marker above label.
  const { width } = useWindowDimensions();
  const compact = width < 600;

  return (
    <View style={styles.bar}>
      <View
        style={styles.row}
        accessibilityRole="tablist"
        accessibilityLabel={t('scheduler.sections.navLabel')}
      >
        {SCHEDULER_SECTIONS.map((key, index) => {
          const selected = key === active;
          const label = t(`scheduler.sections.${key}`);
          const count = counts?.[key];
          // The spoken name contains the visible text, count included (WCAG 2.5.3 Label in Name, CHG-162).
          const shown = typeof count === 'number' && count > 0 ? `${label} · ${count}` : label;
          // The step number is drawn in the marker; axe counts it as visible text, so the name
          // starts with it too ("1 Team · 3"). Found on a fresh account by round 5 (CHG-163).
          const named = `${index + 1} ${shown}`;
          return (
            <Pressable
              key={key}
              onPress={() => onSelect(key)}
              accessibilityRole="tab"
              aria-selected={selected}
              accessibilityLabel={
                done[key] ? t('scheduler.sections.doneA11y', { step: named }) : named
              }
              accessibilityHint={t('scheduler.sections.hint')}
              testID={`section-tab-${key}`}
              style={({ pressed }) => [
                styles.tab,
                compact && styles.tabCompact,
                selected && styles.tabSelected,
                pressed && styles.tabPressed,
              ]}
            >
              {/* The step number and check mark are decoration: the tab's name and the "set up" state say it. */}
              <View style={[styles.marker, done[key] && styles.markerDone, selected && !done[key] && styles.markerSelected]} aria-hidden>
                <ThemedText style={[styles.markerText, (done[key] || selected) && styles.markerTextOn]}>
                  {/* A zero-width space ends the marker, so the page text is "1 Team", not one word
                      "1Team" that no name can contain (axe, round 5, CHG-163). It draws nothing. */}
                  {done[key] ? '✓' : `${index + 1}\u200B`}
                </ThemedText>
              </View>
              <ThemedText style={[styles.label, compact && styles.labelCompact, selected && styles.labelSelected]} numberOfLines={1}>
                {shown}
              </ThemedText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    bar: {
      borderBottomWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    row: {
      flexDirection: 'row',
      paddingHorizontal: 8,
      gap: 4,
    },
    tabCompact: {
      flex: 1,
      flexDirection: 'column',
      justifyContent: 'center',
      gap: 2,
      paddingHorizontal: 2,
      paddingVertical: 6,
    },
    labelCompact: {
      fontSize: 12,
      lineHeight: 16,
    },
    tab: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 12,
      minHeight: 48,
      borderBottomWidth: 3,
      borderColor: 'transparent',
    },
    tabSelected: {
      borderColor: brand.primary,
    },
    tabPressed: {
      opacity: 0.7,
    },
    marker: {
      width: 22,
      height: 22,
      borderRadius: 11,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.border,
    },
    markerSelected: {
      backgroundColor: brand.primaryDark,
    },
    markerDone: {
      backgroundColor: brand.primaryDark,
    },
    markerText: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '700',
      color: colors.text,
    },
    markerTextOn: {
      color: '#FFFFFF',
    },
    label: {
      fontSize: 15,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    labelSelected: {
      color: colors.tintText,
    },
  });
