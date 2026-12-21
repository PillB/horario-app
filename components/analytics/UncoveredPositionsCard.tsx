/**
 * Analytics: demand positions with nobody published on them (CHG-147, Pablo's decision
 * 2026-12-18). A money figure appears only after a manager enters what one open position costs
 * the business, in its locations' currency; before CHG-147 this card showed positions × a fixed
 * 325 in dollars for every business.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { InputField } from '@/components/scheduler/InputField';
import { Colors, brand, type ThemeColors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import { formatMoney } from '@/hooks/useLocale';
import type { UseUncoveredValue } from '@/hooks/useUncoveredValue';
import { parseUncoveredValue, uncoveredMoney } from '@/utils/uncoveredValue';

type Props = {
  positions: number;
  hasDemand: boolean;
  publishedShifts: number;
  value: UseUncoveredValue;
  canManage: boolean;
};

type Styles = ReturnType<typeof makeStyles>;

const Button = ({ label, hint, onPress, styles, testID, disabled }: {
  label: string; hint: string; onPress: () => void; styles: Styles; testID: string; disabled?: boolean;
}) => (
  <Pressable
    onPress={onPress}
    disabled={disabled}
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityHint={hint}
    accessibilityState={{ disabled: Boolean(disabled) }}
    style={({ pressed }) => [styles.button, (pressed || disabled) && styles.pressed]}
    testID={testID}
  >
    <ThemedText style={styles.buttonText}>{label}</ThemedText>
  </Pressable>
);

/** The manager's form: one amount in the locations' currency; Clear removes the money figure. */
function ValueEditor({ value, styles, onDone }: { value: UseUncoveredValue; styles: Styles; onDone: () => void }) {
  const { t } = useT();
  const currency = value.currency as string;
  const [text, setText] = useState(value.setting?.currency === currency && value.setting.value !== null ? String(value.setting.value) : '');
  const [error, setError] = useState<string | null>(null);
  const submit = async (amount: number | null) => {
    const failure = await value.save(amount);
    if (failure) setError(failure);
    else onDone();
  };
  const onSave = () => {
    const amount = parseUncoveredValue(text);
    if (amount === null) setError(t('analytics.uncovered.invalid'));
    else void submit(amount);
  };
  return (
    <View style={styles.editor}>
      <InputField
        label={t('analytics.uncovered.inputLabel', { currency })}
        value={text}
        placeholder={t('analytics.uncovered.inputPlaceholder')}
        onChangeText={setText}
        keyboardType="numeric"
        accessibilityLabel={t('analytics.uncovered.inputLabel', { currency })}
        accessibilityHint={t('analytics.uncovered.inputHint')}
        testID="uncovered-value-input"
      />
      {error ? <ThemedText style={styles.error} accessibilityRole="alert" testID="uncovered-value-error">{error}</ThemedText> : null}
      <View style={styles.row}>
        <Button label={t('analytics.uncovered.save')} hint={t('analytics.uncovered.saveHint')} onPress={onSave} styles={styles} testID="uncovered-value-save" disabled={value.saving} />
        {value.setting?.value != null ? (
          <Button label={t('analytics.uncovered.clear')} hint={t('analytics.uncovered.clearHint')} onPress={() => void submit(null)} styles={styles} testID="uncovered-value-clear" disabled={value.saving} />
        ) : null}
        <Button label={t('analytics.uncovered.cancel')} hint={t('analytics.uncovered.cancelHint')} onPress={onDone} styles={styles} testID="uncovered-value-cancel" />
      </View>
    </View>
  );
}

/** What a manager can do about the money figure; nothing for a member. */
function ManagerValue({ value, hasMoney, styles }: { value: UseUncoveredValue; hasMoney: boolean; styles: Styles }) {
  const { t } = useT();
  const [editing, setEditing] = useState(false);
  if (!value.loaded) return null;
  if (value.currency === null) {
    return <ThemedText style={styles.muted} testID="uncovered-value-no-currency">{t('analytics.uncovered.noCurrency')}</ThemedText>;
  }
  if (editing) return <ValueEditor value={value} styles={styles} onDone={() => setEditing(false)} />;
  return (
    <Button
      label={t(hasMoney ? 'analytics.uncovered.change' : 'analytics.uncovered.set')}
      hint={t('analytics.uncovered.setHint')}
      onPress={() => setEditing(true)}
      styles={styles}
      testID="uncovered-value-edit"
    />
  );
}

// "1 published shift", not "1 published shifts".
function describe(t: ReturnType<typeof useT>['t'], hasDemand: boolean, publishedShifts: number): string {
  if (!hasDemand) return t('analytics.uncovered.noDemand');
  if (publishedShifts === 1) return t('analytics.uncovered.descOne');
  return t('analytics.uncovered.desc', { n: String(publishedShifts) });
}

export function UncoveredPositionsCard({ positions, hasDemand, publishedShifts, value, canManage }: Props) {
  const { t, langCode } = useT();
  const colorScheme = useColorScheme();
  const styles = makeStyles(Colors[colorScheme ?? 'light']);
  const money = hasDemand ? uncoveredMoney(positions, value.setting, value.currency) : null;
  const countColor = positions > 0 ? '#DC2626' : '#15803D';
  return (
    <ThemedView style={styles.card}>
      <ThemedText type="subtitle">{t('analytics.uncovered.title')}</ThemedText>
      <ThemedText type="title" testID="analytics-uncovered-positions" style={[styles.count, hasDemand && { color: countColor }]}>
        {hasDemand ? String(positions) : '—'}
      </ThemedText>
      <ThemedText style={styles.muted} testID="analytics-uncovered-desc">
        {describe(t, hasDemand, publishedShifts)}
      </ThemedText>
      {money ? (
        <ThemedText style={styles.money} testID="analytics-uncovered-money">
          {t('analytics.uncovered.money', {
            amount: formatMoney(money.amount, money.currency, langCode),
            per: formatMoney(money.perPosition, money.currency, langCode),
          })}
        </ThemedText>
      ) : null}
      {canManage ? <ManagerValue value={value} hasMoney={money !== null} styles={styles} /> : null}
    </ThemedView>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: { gap: 12, padding: 16, borderRadius: 12, backgroundColor: colors.surface },
    count: { fontSize: 32, fontWeight: '700' },
    muted: { color: colors.textSecondary, fontSize: 14 },
    money: { fontSize: 16, fontWeight: '600' },
    error: { color: colors.error, fontSize: 14 },
    editor: { gap: 8 },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    button: {
      alignSelf: 'flex-start',
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: brand.primary,
    },
    pressed: { opacity: 0.6 },
    buttonText: { color: brand.primaryDark, fontWeight: '600', fontSize: 14 },
  });
