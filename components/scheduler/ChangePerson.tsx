/**
 * "Change person" under one listed shift (CHG-158, UX walkthrough 2026-12-20): a sick
 * day left the manager no way to give a shift to someone else short of removing it and
 * adding another. The button lists everyone with the shift's role: who can take it
 * (fewest hours that week first) and, for the others, the rule they would break, as
 * auto-assign checks it. Pressing a name saves the change.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { Colors, type ThemeColors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import type { ReplacementLoad } from '@/hooks/useChangePerson';
import type { ReplacementOption } from '@/services/replacements';
import type { Shift } from '@/utils/schedulerMetrics';

type State =
  | { kind: 'closed' }
  | { kind: 'loading' }
  | { kind: 'error'; error: string }
  | { kind: 'open'; options: ReplacementOption[]; notice?: string }
  | { kind: 'saving'; workerId: string };

type Props = {
  shift: Shift & { worker?: { name: string }; template?: { role: string } };
  onLoad: (shift: Shift) => Promise<ReplacementLoad>;
  onChange: (shiftId: string, workerId: string) => Promise<{ success: boolean }>;
};

const hoursText = (hours: number) => (Number.isInteger(hours) ? String(hours) : hours.toFixed(1));

export const ChangePerson = ({ shift, onLoad, onChange }: Props) => {
  const { t } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  const styles = makeStyles(colors);
  const [state, setState] = useState<State>({ kind: 'closed' });
  const who = shift.worker?.name ?? shift.workerId;

  const toggle = async () => {
    if (state.kind !== 'closed') return setState({ kind: 'closed' });
    setState({ kind: 'loading' });
    const loaded = await onLoad(shift);
    setState(loaded.ok ? { kind: 'open', options: loaded.options } : { kind: 'error', error: loaded.error });
  };
  const pick = async (workerId: string, name: string) => {
    setState({ kind: 'saving', workerId });
    // Checked again on the press: another shift may have been given out since the list opened, and the
    // server refuses an overlap but not a rest or hour limit (Codex review, PR 104).
    const now = await onLoad(shift);
    if (!now.ok) return setState({ kind: 'error', error: now.error });
    const { options } = now;
    if (!options.some((o) => o.worker.id === workerId && o.reason === null)) {
      return setState({ kind: 'open', options, notice: t('changePerson.noLonger', { name }) });
    }
    const result = await onChange(shift.id, workerId);
    // On failure the list stays open: the banner says why, the manager can pick again.
    setState(result.success ? { kind: 'closed' } : { kind: 'open', options });
  };

  return (
    <View>
      <Pressable
        onPress={() => void toggle()}
        accessibilityRole="button"
        accessibilityLabel={t('changePerson.a11y', { name: who, date: shift.date })}
        accessibilityHint={t('changePerson.hint')}
        aria-expanded={state.kind !== 'closed'}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
        testID={`change-person-${shift.id}`}
      >
        <ThemedText style={styles.buttonText}>
          {state.kind === 'closed' ? t('changePerson.button') : t('changePerson.close')}
        </ThemedText>
      </Pressable>
      <Body state={state} shift={shift} styles={styles} onPick={pick} />
    </View>
  );
};

/** The control under a listed shift: managers only, and only when both callbacks are given. */
export const ChangePersonSlot = ({
  canManage, shift, onLoad, onChange,
}: Omit<Props, 'onLoad' | 'onChange'> & { canManage?: boolean; onLoad?: Props['onLoad']; onChange?: Props['onChange'] }) =>
  canManage && onLoad && onChange ? <ChangePerson shift={shift} onLoad={onLoad} onChange={onChange} /> : null;

const Body = ({
  state, shift, styles, onPick,
}: {
  state: State;
  shift: Props['shift'];
  styles: ReturnType<typeof makeStyles>;
  onPick: (workerId: string, name: string) => void;
}) => {
  const { t } = useT();
  if (state.kind === 'closed') return null;
  if (state.kind === 'loading') return <ThemedText style={styles.muted}>{t('changePerson.loading')}</ThemedText>;
  if (state.kind === 'saving') return <ThemedText style={styles.muted}>{t('changePerson.saving')}</ThemedText>;
  if (state.kind === 'error') return <ThemedText style={styles.error}>{t('changePerson.loadFailed', { error: state.error })}</ThemedText>;
  const free = state.options.filter((o) => o.reason === null);
  return (
    <View style={styles.panel} testID={`change-person-list-${shift.id}`}>
      {state.notice ? <ThemedText accessibilityRole="alert" style={styles.error}>{state.notice}</ThemedText> : null}
      <ThemedText style={styles.title}>{t('changePerson.title')}</ThemedText>
      {free.length === 0 ? (
        <ThemedText style={styles.muted}>{t('changePerson.nobody', { role: shift.template?.role ?? '' })}</ThemedText>
      ) : null}
      {shift.status === 'Published' && free.length > 0 ? (
        <ThemedText style={styles.muted}>{t('changePerson.publishedNote')}</ThemedText>
      ) : null}
      {state.options.map((option) =>
        option.reason === null ? (
          <Pressable
            key={option.worker.id}
            onPress={() => onPick(option.worker.id, option.worker.name)}
            accessibilityRole="button"
            accessibilityLabel={t('changePerson.pickA11y', { name: option.worker.name })}
            accessibilityHint={t('changePerson.pickHint')}
            style={({ pressed }) => [styles.option, pressed && styles.pressed]}
            testID={`change-person-pick-${option.worker.id}`}
          >
            <ThemedText style={styles.name}>{option.worker.name}</ThemedText>
            <ThemedText style={styles.muted}>{t('changePerson.free', { hours: hoursText(option.weekHours) })}</ThemedText>
          </Pressable>
        ) : (
          <View key={option.worker.id} style={styles.optionOff} testID={`change-person-off-${option.worker.id}`}>
            <ThemedText style={styles.muted}>{option.worker.name}</ThemedText>
            <ThemedText style={styles.muted}>{t(`changePerson.reasons.${option.reason}`)}</ThemedText>
          </View>
        ),
      )}
    </View>
  );
};

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    button: {
      alignSelf: 'flex-start',
      borderWidth: 1,
      borderColor: colors.tint,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 4,
      minHeight: 32,
      justifyContent: 'center',
      marginTop: 8,
    },
    buttonText: { color: colors.tintText, fontSize: 13, fontWeight: '600' },
    pressed: { opacity: 0.7 },
    panel: { marginTop: 8, gap: 6, borderLeftWidth: 3, borderLeftColor: colors.tint, paddingLeft: 10 },
    title: { fontWeight: '600' },
    option: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      gap: 8,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 8,
      minHeight: 44,
      alignItems: 'center',
    },
    optionOff: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, paddingHorizontal: 12, paddingVertical: 4 },
    name: { fontWeight: '600' },
    muted: { color: colors.textSecondary, fontSize: 13 },
    error: { color: colors.error, fontSize: 13 },
  });
