import React, { useState, useEffect, useCallback } from 'react';
import {
  Modal,
  View,
  Pressable,
  TextInput,
  StyleSheet,
  Share,
  Alert,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ThemedText } from '@/components/ThemedText';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useT } from '@/contexts/LocaleContext';
import { labelInName } from '@/utils/labelInName';

/**
 * TeamInviteModal — the team code kept on this device.
 *
 * Joining a team with a code is not built: no screen accepts the code and no
 * account is linked by it (CLAUDE.md §11 item 15). The modal says so and keeps
 * only what is true: the code, a way to share or replace it, and where people
 * are really added (the Scheduler's Team step). The old "Join Team" path
 * stored any six characters and said "You've joined the team!" (red team H3).
 */
export type TeamInviteModalProps = {
  visible: boolean;
  onClose: () => void;
};

const INVITE_CODE_KEY = 'horario.inviteCode';

const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function generateCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += CHARS.charAt(Math.floor(Math.random() * CHARS.length));
  }
  return code;
}

export function TeamInviteModal({ visible, onClose }: TeamInviteModalProps): React.JSX.Element {
  const colorScheme = useColorScheme() ?? 'light';
  const { t } = useT();

  const [inviteCode, setInviteCode] = useState<string>('');
  const [workerEmail, setWorkerEmail] = useState<string>('');
  const [codeCopied, setCodeCopied] = useState<boolean>(false);

  const loadOrCreateCode = useCallback(async (): Promise<void> => {
    try {
      const existing = await AsyncStorage.getItem(INVITE_CODE_KEY);
      if (existing && existing.length === 6) {
        setInviteCode(existing);
      } else {
        const newCode = generateCode();
        await AsyncStorage.setItem(INVITE_CODE_KEY, newCode);
        setInviteCode(newCode);
      }
    } catch {
      setInviteCode(generateCode());
    }
  }, []);

  const regenerateCode = useCallback(async (): Promise<void> => {
    try {
      const newCode = generateCode();
      await AsyncStorage.setItem(INVITE_CODE_KEY, newCode);
      setInviteCode(newCode);
      setCodeCopied(false);
    } catch {
      Alert.alert(t('teamInvite.errorTitle'), t('teamInvite.errorRegenerate'));
    }
  }, [t]);

  useEffect(() => {
    if (visible) {
      void loadOrCreateCode();
      setWorkerEmail('');
      setCodeCopied(false);
    }
  }, [visible, loadOrCreateCode]);

  const handleCopyCode = useCallback(async (): Promise<void> => {
    try {
      await Share.share({ message: t('teamInvite.shareMessage', { code: inviteCode }) });
      setCodeCopied(true);
    } catch {
      Alert.alert(t('teamInvite.errorTitle'), t('teamInvite.errorShare'));
    }
  }, [inviteCode, t]);

  const dark = colorScheme === 'dark';
  const dynamicStyles = {
    overlay: { backgroundColor: 'rgba(0,0,0,0.55)' },
    card: { backgroundColor: dark ? '#1C1C1E' : '#FFFFFF', shadowColor: dark ? '#000' : '#333' },
    codeBox: { backgroundColor: dark ? '#2C2C2E' : '#F2F2F7', borderColor: dark ? '#3A3A3C' : '#D1D1D6' },
    codeText: { color: dark ? '#FFD60A' : '#1C1C1E' },
    primaryButton: { backgroundColor: '#0F766E' },
    secondaryButton: { backgroundColor: dark ? '#3A3A3C' : '#E5E5EA' },
    closeIconButton: { backgroundColor: dark ? '#2C2C2E' : '#F2F2F7' },
    divider: { backgroundColor: dark ? '#3A3A3C' : '#E5E5EA' },
    copiedText: { color: dark ? '#34C759' : '#15803D' },
    emailInput: {
      backgroundColor: dark ? '#2C2C2E' : '#F2F2F7',
      borderColor: dark ? '#3A3A3C' : '#D1D1D6',
      color: dark ? '#FFFFFF' : '#1C1C1E',
    },
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView style={styles.keyboardAvoid} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={[styles.overlay, dynamicStyles.overlay]}>
          <View style={[styles.card, dynamicStyles.card]} accessibilityRole="none" accessible={false}>
            <View style={styles.header}>
              <ThemedText style={styles.title} accessibilityRole="header">
                {t('teamInvite.title')}
              </ThemedText>
              <Pressable
                style={({ pressed }) => [styles.closeIconButton, dynamicStyles.closeIconButton, pressed && styles.buttonPressed]}
                onPress={onClose}
                accessibilityRole="button"
                accessibilityLabel={t('teamInvite.closeA11y')}
                accessibilityHint={t('teamInvite.closeHint')}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <ThemedText style={styles.closeIcon}>✕</ThemedText>
              </Pressable>
            </View>

            <View style={styles.body}>
              <ThemedText style={styles.subtitle} testID="team-code-not-built">
                {t('teamInvite.notBuilt')}
              </ThemedText>

              <ThemedText style={styles.sectionLabel}>{t('teamInvite.codeLabel')}</ThemedText>
              <View style={[styles.codeBox, dynamicStyles.codeBox]}>
                <ThemedText
                  style={[styles.codeText, dynamicStyles.codeText]}
                  accessibilityLabel={`${t('teamInvite.codeLabel')}: ${inviteCode.split('').join(' ')}`}
                  testID="team-code"
                >
                  {inviteCode || '------'}
                </ThemedText>
              </View>

              {codeCopied ? (
                <ThemedText style={[styles.copiedFeedback, dynamicStyles.copiedText]}>{t('teamInvite.codeShared')}</ThemedText>
              ) : null}

              <View style={styles.buttonRow}>
                <Pressable
                  style={({ pressed }) => [styles.button, styles.buttonFlex, dynamicStyles.primaryButton, pressed && styles.buttonPressed]}
                  onPress={() => { void handleCopyCode(); }}
                  accessibilityRole="button"
                  accessibilityLabel={labelInName(t('teamInvite.copyCode'), t('teamInvite.copyA11y'))}
                  accessibilityHint={t('teamInvite.copyHint')}
                >
                  <ThemedText style={styles.buttonTextLight}>{t('teamInvite.copyCode')}</ThemedText>
                </Pressable>

                <View style={styles.buttonGap} />

                <Pressable
                  style={({ pressed }) => [styles.button, styles.buttonFlex, dynamicStyles.secondaryButton, pressed && styles.buttonPressed]}
                  onPress={() => { void regenerateCode(); }}
                  accessibilityRole="button"
                  accessibilityLabel={labelInName(t('teamInvite.regenerate'), t('teamInvite.regenerateA11y'))}
                  accessibilityHint={t('teamInvite.regenerateHint')}
                >
                  <ThemedText style={styles.buttonTextSecondary}>{t('teamInvite.regenerate')}</ThemedText>
                </Pressable>
              </View>

              <View style={[styles.divider, dynamicStyles.divider]} />

              <ThemedText style={styles.sectionLabel}>{t('teamInvite.workerEmailLabel')}</ThemedText>
              <TextInput
                style={[styles.input, dynamicStyles.emailInput]}
                placeholder={t('teamInvite.workerEmailPlaceholder')}
                placeholderTextColor={dark ? '#8E8E93' : '#6B7280'}
                value={workerEmail}
                onChangeText={setWorkerEmail}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={t('teamInvite.emailInputA11y')}
                accessibilityHint={t('teamInvite.emailNote')}
                maxLength={254}
              />
              <ThemedText style={styles.emailNote}>{t('teamInvite.emailNote')}</ThemedText>
            </View>

            <Pressable
              style={({ pressed }) => [styles.button, styles.buttonFullWidth, dynamicStyles.secondaryButton, pressed && styles.buttonPressed]}
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={t('teamInvite.close')}
              accessibilityHint={t('teamInvite.closeHint')}
            >
              <ThemedText style={styles.buttonTextSecondary}>{t('teamInvite.close')}</ThemedText>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  keyboardAvoid: {
    flex: 1,
  },
  overlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  card: {
    width: '100%',
    maxWidth: 340,
    borderRadius: 20,
    paddingTop: 20,
    paddingBottom: 20,
    paddingHorizontal: 20,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.18,
    shadowRadius: 24,
    elevation: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    flex: 1,
    paddingRight: 8,
    letterSpacing: -0.3,
  },
  closeIconButton: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeIcon: {
    fontSize: 14,
    fontWeight: '600',
  },
  body: {
    marginTop: 8,
    marginBottom: 12,
  },
  subtitle: {
    fontSize: 13,
    opacity: 0.65,
    lineHeight: 18,
    marginBottom: 16,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    opacity: 0.55,
    marginBottom: 4,
  },
  codeBox: {
    borderRadius: 12,
    borderWidth: 1.5,
    paddingVertical: 16,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  codeText: {
    fontSize: 32,
    fontWeight: '800',
    letterSpacing: 8,
    fontVariant: ['tabular-nums'],
    fontFamily: Platform.OS === 'ios' ? 'Courier New' : 'monospace',
  },
  copiedFeedback: {
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: 8,
  },
  buttonRow: {
    flexDirection: 'row',
    marginTop: 4,
    marginBottom: 16,
  },
  buttonGap: {
    width: 8,
  },
  buttonFlex: {
    flex: 1,
  },
  buttonFullWidth: {
    width: '100%',
  },
  button: {
    borderRadius: 10,
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonPressed: {
    opacity: 0.72,
  },
  buttonTextLight: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  buttonTextSecondary: {
    fontSize: 14,
    fontWeight: '600',
    opacity: 0.8,
  },
  divider: {
    height: 1,
    marginVertical: 14,
    borderRadius: 1,
  },
  input: {
    borderRadius: 10,
    borderWidth: 1.5,
    paddingVertical: 10,
    paddingHorizontal: 12,
    fontSize: 14,
    marginBottom: 4,
  },
  emailNote: {
    fontSize: 11,
    opacity: 0.7,
    marginTop: 4,
    lineHeight: 15,
  },
});