/**
 * Which business location new shifts and auto-assign are for. Shown only when
 * the account has more than one location: with one, that location applies.
 * The location decides the labor rules and the time zone (CHG-098; before,
 * an account with several locations got no legal limits in auto-assign).
 *
 * A location beyond the plan is marked, and choosing it says up front that its
 * shifts are read-only (CHG-110, red team M4). Which locations are beyond the
 * plan is the server's answer (`usage.lockedLocationIds` from getSubscription,
 * the same rule as the gate in server/plans.ts); the client decides nothing.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { PricingModal } from '@/components/PricingModal';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { Colors, brand, type ThemeColors } from '@/constants/Colors';
import { TIER_META } from '@/constants/pricing';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useSubscription } from '@/hooks/useSubscription';

type LocationRef = { id: string; name: string; timeZone: string };

type Props = {
  locations: readonly LocationRef[];
  selectedId: string | null;
  onSelect: (id: string) => void;
};

export const LocationPicker = (props: Props) => (props.locations.length < 2 ? null : <LocationChoices {...props} />);

const LocationChoices = ({ locations, selectedId, onSelect }: Props) => {
  const { t } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  const styles = makeStyles(colors);
  const { tier, usage } = useSubscription();
  const [pricingVisible, setPricingVisible] = useState(false);
  const locked = new Set(usage?.lockedLocationIds ?? []);
  const selected = locations.find((location) => location.id === selectedId) ?? null;
  return (
    <ThemedView style={styles.card} testID="location-picker">
      <ThemedText type="defaultSemiBold">{t('scheduler.locationPicker.title')}</ThemedText>
      <ThemedText style={styles.muted}>
        {selectedId ? t('scheduler.locationPicker.help') : t('scheduler.locationPicker.none')}
      </ThemedText>
      <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel={t('scheduler.locationPicker.title')}>
        {locations.map((location) => {
          const isSelected = location.id === selectedId;
          const isLocked = locked.has(location.id);
          const label = isLocked ? t('scheduler.locationPicker.lockedName', { name: location.name }) : location.name;
          return (
            <Pressable
              key={location.id}
              onPress={() => onSelect(location.id)}
              accessibilityRole="radio"
              aria-checked={isSelected}
              accessibilityLabel={label}
              accessibilityHint={t('scheduler.locationPicker.hint', { zone: location.timeZone })}
              testID={`location-option-${location.id}`}
              style={[styles.chip, isSelected && styles.chipSelected]}
            >
              <ThemedText style={[styles.chipText, isSelected && styles.chipTextSelected]}>{label}</ThemedText>
            </Pressable>
          );
        })}
      </View>
      {selected && locked.has(selected.id) ? (
        <View style={[styles.notice, { backgroundColor: colors.warningSurface, borderColor: colors.warning }]} accessibilityRole="alert" testID="location-locked-notice">
          {pricingVisible ? <PricingModal visible onClose={() => setPricingVisible(false)} /> : null}
          <ThemedText style={styles.noticeText}>
            {t('scheduler.locationPicker.lockedNotice', { name: selected.name, plan: TIER_META[tier].label })}
          </ThemedText>
          <Pressable
            onPress={() => setPricingVisible(true)}
            accessibilityRole="button"
            accessibilityLabel={t('upgrade.buttonA11y')}
            accessibilityHint={t('upgrade.buttonHint')}
            style={({ pressed }) => [styles.noticeButton, { borderColor: colors.text }, pressed && styles.pressed]}
          >
            <ThemedText style={styles.noticeButtonText}>{t('upgrade.buttonA11y')}</ThemedText>
          </Pressable>
        </View>
      ) : null}
    </ThemedView>
  );
};

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: {
      gap: 8,
      padding: 16,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
    },
    muted: { color: colors.textSecondary, fontSize: 14 },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: {
      minHeight: 44,
      paddingHorizontal: 14,
      justifyContent: 'center',
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.border,
    },
    chipSelected: { backgroundColor: brand.primaryDark, borderColor: brand.primaryDark },
    chipText: { fontSize: 14, color: colors.text },
    chipTextSelected: { color: '#FFFFFF', fontWeight: '600' },
    notice: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 6 },
    noticeText: { fontSize: 13, lineHeight: 19, color: colors.text },
    noticeButton: { alignSelf: 'flex-start', borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, minHeight: 44, justifyContent: 'center' },
    noticeButtonText: { fontSize: 13, fontWeight: '600', color: colors.text },
    pressed: { opacity: 0.85 },
  });
