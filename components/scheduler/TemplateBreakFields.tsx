/**
 * The break in the shift template form (CHG-128): its length, then, once it has
 * minutes, when it starts and whether it is paid. An empty start shows the suggested time as its placeholder,
 * and saving with it empty uses that time (utils/shiftBreak.ts, readBreakForm).
 */
import React from 'react';
import { StyleSheet, Switch, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { Colors, brand } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import { schedulerStyles } from '@/styles/scheduler.styles';
import { plannedBreak, suggestBreakStart, type BreakForm, type TemplateBreakFields as BreakFields } from '@/utils/shiftBreak';
import { InputField } from './InputField';

type Props = {
  form: BreakForm & { start: string; end: string };
  update: (key: keyof BreakForm) => (value: string) => void;
};

const styles = StyleSheet.create({
  paidRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 44 },
  paidText: { flex: 1, gap: 2 },
  hint: { fontSize: 13 },
});

/** The placeholder for an empty break start: the time a save would use, else HH:MM. */
export const breakStartPlaceholder = (form: Props['form']): string => {
  const minutes = Number(form.breakMinutes);
  return (Number.isInteger(minutes) && minutes > 0 && suggestBreakStart(form.start.trim(), form.end.trim(), minutes)) || '13:00';
};

/** The break line under a template in the list, or null when it plans none. */
export const breakSummary = (
  template: { start: string; end: string } & BreakFields,
  t: (key: string, params?: Record<string, string>) => string,
): string | null => {
  const b = plannedBreak(template);
  if (!b) return null;
  return t(b.paid ? 'scheduler.templates.listBreakPaid' : 'scheduler.templates.listBreak', { minutes: String(b.minutes), start: b.start });
};

export const TemplateBreakFields = ({ form, update }: Props) => {
  const { t } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  const paid = form.breakPaid === 'true';
  const hasBreak = Number(form.breakMinutes) > 0;

  return (
    <View testID="template-break-fields">
      <View style={schedulerStyles.inlineInputs}>
        <InputField
          label={t('scheduler.templates.breakMinutesLabel')}
          value={form.breakMinutes}
          placeholder="0"
          keyboardType="numeric"
          onChangeText={update('breakMinutes')}
          accessibilityLabel={t('scheduler.templates.breakMinutesA11y')}
          accessibilityHint={t('scheduler.templates.breakMinutesA11yHint')}
          testID="template-break-minutes"
        />
        {hasBreak ? (
          <InputField
            label={t('scheduler.templates.breakStartLabel')}
            value={form.breakStart}
            placeholder={breakStartPlaceholder(form)}
            onChangeText={update('breakStart')}
            accessibilityLabel={t('scheduler.templates.breakStartA11y')}
            accessibilityHint={t('scheduler.templates.breakStartA11yHint')}
            testID="template-break-start"
          />
        ) : null}
      </View>
      {hasBreak ? (
        <View style={styles.paidRow}>
          <View style={styles.paidText}>
            <ThemedText>{t('scheduler.templates.breakPaidLabel')}</ThemedText>
            <ThemedText style={[styles.hint, { color: colors.textSecondary }]}>{t('scheduler.templates.breakPaidA11yHint')}</ThemedText>
          </View>
          <Switch
            value={paid}
            onValueChange={(on) => update('breakPaid')(on ? 'true' : 'false')}
            trackColor={{ false: colors.border, true: brand.primaryLight }}
            thumbColor={paid ? brand.primary : colors.textSecondary}
            accessibilityLabel={t('scheduler.templates.breakPaidLabel')}
            accessibilityHint={t('scheduler.templates.breakPaidA11yHint')}
            // react-native-web renders Switch as a checkbox input with role="switch" that carries the name
            // and the checked state itself; a role or aria-checked here went on the wrapper and made a
            // switch inside a switch (axe nested-interactive, CHG-162).
            aria-label={t('scheduler.templates.breakPaidLabel')}
            testID="template-break-paid"
          />
        </View>
      ) : null}
    </View>
  );
};
