/**
 * ShiftMessageActions.tsx — save a message with a roster shift.
 *
 * Every button stores a message through the secure proxy (status `pending`).
 * Nothing is delivered: no push, SMS or email channel exists, so the buttons
 * say "save", never "notify" or "send" (red team M1, CHG-110). Before, "Notify
 * eligible staff" and "Confirm replacement" only stored a row, and "Confirm
 * replacement" stored the schedule-change text.
 */

import React, {
  useState,
  useCallback,
  useRef,
  useEffect,
} from 'react';
import {
  View,
  Pressable,
  Modal,
  ScrollView,
  StyleSheet,
  Animated,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
} from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { newUuid } from '@/utils/schedulingValidation';
import { useT } from '@/contexts/LocaleContext';
import {
  PRESET_TEMPLATES,
  sendShiftMessage,
  templateById,
  type ShiftMessage,
  type MessageTemplate,
} from '@/services/shiftMessaging';

// ─── Types ────────────────────────────────────────────────────────────────────

type Props = {
  shiftId: string;
  date: string;
  role: string;
  startTime: string;
  endTime: string;
  onMessageSent?: (msg: ShiftMessage) => void;
};

type SheetMode = 'template_picker' | 'free_text';

type T = ReturnType<typeof useT>['t'];

// ─── Confirmation Toast ───────────────────────────────────────────────────────

function ConfirmationToast({ visible, text }: { visible: boolean; text: string }): React.ReactElement {
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible) {
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: true }),
        Animated.delay(1400),
        Animated.timing(opacity, { toValue: 0, duration: 400, useNativeDriver: true }),
      ]).start();
    }
  }, [visible, opacity]);

  return (
    <Animated.View style={[styles.toast, { opacity }]} pointerEvents="none">
      <ThemedText style={styles.toastText}>{text}</ThemedText>
    </Animated.View>
  );
}

// ─── Template Row ─────────────────────────────────────────────────────────────

type TemplateRowProps = {
  template: MessageTemplate;
  onSelect: (template: MessageTemplate) => void;
  disabled: boolean;
  t: T;
};

function TemplateRow({ template, onSelect, disabled, t }: TemplateRowProps): React.ReactElement {
  const handlePress = useCallback(() => {
    onSelect(template);
  }, [onSelect, template]);
  const label = t(template.labelKey);

  return (
    <Pressable
      style={({ pressed }) => [
        styles.templateRow,
        pressed && styles.templateRowPressed,
        disabled && styles.templateRowDisabled,
      ]}
      onPress={handlePress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={t('shiftMessages.actions.templateHint')}
    >
      <View style={styles.templateRowInner}>
        <ThemedText style={styles.templateLabel}>{label}</ThemedText>
        <ThemedText style={styles.templateBody} numberOfLines={2}>
          {t(template.bodyKey)}
        </ThemedText>
      </View>
      <ThemedText style={styles.templateChevron}>›</ThemedText>
    </Pressable>
  );
}

// ─── Action button ────────────────────────────────────────────────────────────

type ActionButtonProps = {
  label: string;
  hint: string;
  onPress: () => void;
  disabled: boolean;
  tone: object;
  testID: string;
};

function ActionButton({ label, hint, onPress, disabled, tone, testID }: ActionButtonProps): React.ReactElement {
  return (
    <Pressable
      style={({ pressed }) => [styles.actionButton, tone, pressed && styles.actionButtonPressed, disabled && styles.actionButtonDisabled]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      testID={testID}
    >
      <ThemedText style={styles.actionButtonText}>{label}</ThemedText>
    </Pressable>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function ShiftMessageActions({
  shiftId,
  date,
  role,
  startTime,
  endTime,
  onMessageSent,
}: Props): React.ReactElement {
  const { t } = useT();
  const [sheetVisible, setSheetVisible] = useState(false);
  const [sheetMode, setSheetMode] = useState<SheetMode>('template_picker');
  const [freeText, setFreeText] = useState('');
  const [sending, setSending] = useState(false);
  const [toastVisible, setToastVisible] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingNoteRef = useRef<{ body: string; id: string } | null>(null);

  // ── Helpers ──

  const showToast = useCallback(() => {
    if (toastTimer.current !== null) {
      clearTimeout(toastTimer.current);
    }
    setToastVisible(true);
    toastTimer.current = setTimeout(() => {
      setToastVisible(false);
      toastTimer.current = null;
    }, 2000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) {
        clearTimeout(toastTimer.current);
      }
    };
  }, []);

  const buildBaseMessage = useCallback(
    (
      type: ShiftMessage['type'],
      body: string,
      templateId?: string,
    ): Omit<ShiftMessage, 'id' | 'createdAt' | 'status'> => ({ shiftId, date, role, type, body, templateId }),
    [shiftId, date, role],
  );

  const dispatchMessage = useCallback(
    async (payload: Omit<ShiftMessage, 'id' | 'createdAt' | 'status'>): Promise<void> => {
      setSending(true);
      setErrorText(null);
      // The note keeps its id until it is saved, so a retry after a lost answer is the same note (CHG-111).
      if (pendingNoteRef.current?.body !== payload.body) pendingNoteRef.current = { body: payload.body, id: newUuid() };
      try {
        const saved = await sendShiftMessage(payload, pendingNoteRef.current.id);
        pendingNoteRef.current = null;
        onMessageSent?.(saved);
        showToast();
        setSheetVisible(false);
        setFreeText('');
        setSheetMode('template_picker');
      } catch (err: unknown) {
        setErrorText(err instanceof Error && err.message ? err.message : t('shiftMessages.saveFailed'));
      } finally {
        setSending(false);
      }
    },
    [onMessageSent, showToast, t],
  );

  const saveTemplate = useCallback(
    (template: MessageTemplate | undefined) => {
      if (template === undefined) return;
      void dispatchMessage(buildBaseMessage(template.type, t(template.bodyKey), template.id));
    },
    [buildBaseMessage, dispatchMessage, t],
  );

  // ── Button handlers ──

  const handleOpenSheet = useCallback(() => {
    setSheetMode('template_picker');
    setErrorText(null);
    setSheetVisible(true);
  }, []);

  const handleShiftOpen = useCallback(() => saveTemplate(templateById('tpl_shift_available')), [saveTemplate]);

  const handleReplacementFound = useCallback(() => saveTemplate(templateById('tpl_replacement_confirmed')), [saveTemplate]);

  // ── Sheet handlers ──

  const handleCloseSheet = useCallback(() => {
    if (sending) return;
    setSheetVisible(false);
    setFreeText('');
    setSheetMode('template_picker');
    setErrorText(null);
  }, [sending]);

  const handleOpenFreeText = useCallback(() => {
    setSheetMode('free_text');
    setErrorText(null);
  }, []);

  const handleBackToTemplates = useCallback(() => {
    setSheetMode('template_picker');
    setErrorText(null);
  }, []);

  const handleSendFreeText = useCallback(() => {
    const trimmed = freeText.trim();
    if (trimmed.length === 0) return;
    void dispatchMessage(buildBaseMessage('coverage_request', trimmed));
  }, [freeText, buildBaseMessage, dispatchMessage]);

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <View style={styles.container}>

      {/* ── Action Buttons ── */}
      <View style={styles.buttonRow}>
        <ActionButton
          label={t('shiftMessages.actions.compose')}
          hint={t('shiftMessages.actions.composeHint')}
          onPress={handleOpenSheet}
          disabled={sending}
          tone={styles.actionButtonCoverage}
          testID="shift-message-compose"
        />
        <ActionButton
          label={t('shiftMessages.actions.shiftOpen')}
          hint={t('shiftMessages.actions.saveHint')}
          onPress={handleShiftOpen}
          disabled={sending}
          tone={styles.actionButtonBroadcast}
          testID="shift-message-shift-open"
        />
        <ActionButton
          label={t('shiftMessages.actions.replacementFound')}
          hint={t('shiftMessages.actions.saveHint')}
          onPress={handleReplacementFound}
          disabled={sending}
          tone={styles.actionButtonConfirm}
          testID="shift-message-replacement-found"
        />
      </View>

      {errorText !== null && !sheetVisible ? (
        <ThemedText style={styles.inlineError} accessibilityRole="alert">{errorText}</ThemedText>
      ) : null}

      {/* ── Toast ── */}
      <ConfirmationToast visible={toastVisible} text={t('shiftMessages.saved')} />

      {/* ── Bottom Sheet Modal ── */}
      <Modal
        visible={sheetVisible}
        animationType="slide"
        transparent
        onRequestClose={handleCloseSheet}
        statusBarTranslucent
      >
        <Pressable
          style={styles.backdrop}
          onPress={handleCloseSheet}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
          accessibilityHint={t('shiftMessages.sheet.closeHint')}
        />

        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.sheetWrapper}
        >
          <View style={styles.sheet}>

            {/* Sheet Header */}
            <View style={styles.sheetHeader}>
              {sheetMode === 'free_text' ? (
                <Pressable
                  onPress={handleBackToTemplates}
                  accessibilityRole="button"
                  accessibilityLabel={t('shiftMessages.sheet.back')}
                  accessibilityHint={t('shiftMessages.sheet.backHint')}
                >
                  <ThemedText style={styles.sheetBackText}>{`‹ ${t('shiftMessages.sheet.back')}`}</ThemedText>
                </Pressable>
              ) : (
                <View />
              )}
              <ThemedText style={styles.sheetTitle}>
                {sheetMode === 'template_picker' ? t('shiftMessages.sheet.title') : t('shiftMessages.sheet.customTitle')}
              </ThemedText>
              <Pressable
                onPress={handleCloseSheet}
                disabled={sending}
                accessibilityRole="button"
                accessibilityLabel={t('common.close')}
                accessibilityHint={t('shiftMessages.sheet.closeHint')}
              >
                <ThemedText style={styles.sheetCloseText}>✕</ThemedText>
              </Pressable>
            </View>

            {/* Shift context summary */}
            <View style={styles.contextBadge}>
              <ThemedText style={styles.contextText}>
                {role} · {date} · {startTime}–{endTime}
              </ThemedText>
              <ThemedText style={styles.contextText}>{t('shiftMessages.notDelivered')}</ThemedText>
            </View>

            {/* Error */}
            {errorText !== null && (
              <View style={styles.errorBanner}>
                <ThemedText style={styles.errorText} accessibilityRole="alert">{errorText}</ThemedText>
              </View>
            )}

            {/* ── Template Picker ── */}
            {sheetMode === 'template_picker' && (
              <ScrollView
                style={styles.templateList}
                contentContainerStyle={styles.templateListContent}
                keyboardShouldPersistTaps="handled"
              >
                {PRESET_TEMPLATES.map((template) => (
                  <TemplateRow
                    key={template.id}
                    template={template}
                    onSelect={saveTemplate}
                    disabled={sending}
                    t={t}
                  />
                ))}

                {/* Free-text option */}
                <Pressable
                  style={({ pressed }) => [
                    styles.templateRow,
                    styles.freeTextRow,
                    pressed && styles.templateRowPressed,
                    sending && styles.templateRowDisabled,
                  ]}
                  onPress={handleOpenFreeText}
                  disabled={sending}
                  accessibilityRole="button"
                  accessibilityLabel={t('shiftMessages.sheet.custom')}
                  accessibilityHint={t('shiftMessages.sheet.customHint')}
                >
                  <View style={styles.templateRowInner}>
                    <ThemedText style={styles.templateLabel}>{t('shiftMessages.sheet.custom')}</ThemedText>
                    <ThemedText style={styles.templateBody}>{t('shiftMessages.sheet.customHint')}</ThemedText>
                  </View>
                  <ThemedText style={styles.templateChevron}>›</ThemedText>
                </Pressable>
              </ScrollView>
            )}

            {/* ── Free Text Composer ── */}
            {sheetMode === 'free_text' && (
              <View style={styles.freeTextComposer}>
                <TextInput
                  style={styles.freeTextInput}
                  multiline
                  placeholder={t('shiftMessages.sheet.placeholder')}
                  placeholderTextColor="#6B7280"
                  value={freeText}
                  onChangeText={setFreeText}
                  editable={!sending}
                  autoFocus
                  returnKeyType="default"
                  maxLength={500}
                  accessibilityLabel={t('shiftMessages.sheet.inputA11y')}
                />
                <ThemedText style={styles.charCount}>{freeText.length}/500</ThemedText>

                <Pressable
                  style={({ pressed }) => [
                    styles.sendButton,
                    pressed && styles.sendButtonPressed,
                    (sending || freeText.trim().length === 0) && styles.sendButtonDisabled,
                  ]}
                  onPress={handleSendFreeText}
                  disabled={sending || freeText.trim().length === 0}
                  accessibilityRole="button"
                  accessibilityLabel={t('shiftMessages.sheet.save')}
                  accessibilityHint={t('shiftMessages.actions.saveHint')}
                >
                  {sending ? (
                    <ActivityIndicator accessibilityLabel={t('common.loading')} color="#FFFFFF" size="small" />
                  ) : (
                    <ThemedText style={styles.sendButtonText}>{t('shiftMessages.sheet.save')}</ThemedText>
                  )}
                </Pressable>
              </View>
            )}

            {/* Saving indicator (template flow) */}
            {sending && sheetMode === 'template_picker' && (
              <View style={styles.sendingOverlay}>
                <ActivityIndicator accessibilityLabel={t('common.loading')} color="#0D9488" size="large" />
                <ThemedText style={styles.sendingText}>{t('shiftMessages.saving')}</ThemedText>
              </View>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  // Container
  container: {
    position: 'relative',
  },

  // Action buttons
  buttonRow: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  actionButton: {
    flex: 1,
    minWidth: 100,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionButtonCoverage: {
    backgroundColor: '#B45309', // amber 700: white text passes 4.5:1
  },
  actionButtonBroadcast: {
    backgroundColor: '#0F766E', // teal 700: white text passes 4.5:1
  },
  actionButtonConfirm: {
    backgroundColor: '#115E59', // teal 800
  },
  actionButtonPressed: {
    opacity: 0.78,
  },
  actionButtonDisabled: {
    opacity: 0.5,
  },
  actionButtonText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  inlineError: {
    marginTop: 8,
    fontSize: 13,
    color: '#B91C1C',
  },

  // Toast
  toast: {
    position: 'absolute',
    bottom: 48,
    alignSelf: 'center',
    backgroundColor: '#0F766E', // brand.primaryDark: white text is 5.47:1 (fill teal was 3.74:1)
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 24,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 6,
    elevation: 6,
    zIndex: 100,
  },
  toastText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },

  // Modal backdrop
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },

  // Sheet wrapper (KeyboardAvoidingView)
  sheetWrapper: {
    justifyContent: 'flex-end',
  },

  // Bottom sheet
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingBottom: Platform.OS === 'ios' ? 36 : 24,
    maxHeight: '85%',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -3 },
    shadowOpacity: 0.12,
    shadowRadius: 12,
    elevation: 16,
  },

  // Sheet header
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  sheetBackText: {
    fontSize: 15,
    color: '#0F766E',
    fontWeight: '500',
    minWidth: 80,
  },
  sheetTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
    textAlign: 'center',
    flex: 1,
  },
  sheetCloseText: {
    fontSize: 18,
    color: '#94A3B8',
    minWidth: 32,
    textAlign: 'right',
  },

  // Context badge
  contextBadge: {
    marginHorizontal: 20,
    marginVertical: 8,
    backgroundColor: '#F0FDFA',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  contextText: {
    fontSize: 12,
    color: '#115E59',
    fontWeight: '500',
  },

  // Error banner
  errorBanner: {
    marginHorizontal: 20,
    marginBottom: 8,
    backgroundColor: '#FEF2F2',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  errorText: {
    fontSize: 13,
    color: '#DC2626',
  },

  // Template list
  templateList: {
    flex: 1,
  },
  templateListContent: {
    paddingHorizontal: 16,
    paddingBottom: 16,
    gap: 8,
  },
  templateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    padding: 14,
    minHeight: 60,
  },
  freeTextRow: {
    borderStyle: 'dashed',
    borderColor: '#CBD5E1',
  },
  templateRowPressed: {
    backgroundColor: '#F0FDFA',
    borderColor: '#0D9488',
  },
  templateRowDisabled: {
    opacity: 0.5,
  },
  templateRowInner: {
    flex: 1,
    gap: 2,
  },
  templateLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0F172A',
  },
  templateBody: {
    fontSize: 12,
    color: '#64748B',
    lineHeight: 16,
  },
  templateChevron: {
    fontSize: 20,
    color: '#94A3B8',
    paddingLeft: 8,
  },

  // Free text composer
  freeTextComposer: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 8,
    gap: 10,
  },
  freeTextInput: {
    flex: 1,
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    padding: 12,
    fontSize: 14,
    color: '#0F172A',
    backgroundColor: '#F8FAFC',
    minHeight: 120,
    textAlignVertical: 'top',
  },
  charCount: {
    fontSize: 12,
    color: '#94A3B8',
    textAlign: 'right',
  },

  // Send button
  sendButton: {
    backgroundColor: '#0F766E', // brand.primaryDark, as the toast
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    minHeight: 48,
    justifyContent: 'center',
  },
  sendButtonPressed: {
    opacity: 0.85,
  },
  sendButtonDisabled: {
    backgroundColor: '#CBD5E1',
  },
  sendButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },

  // Sending overlay
  sendingOverlay: {
    padding: 20,
    alignItems: 'center',
    gap: 12,
  },
  sendingText: {
    fontSize: 14,
    color: '#64748B',
  },
});