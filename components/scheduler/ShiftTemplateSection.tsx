import React, { useEffect, useRef } from 'react';
import {
  View,
  Pressable,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Keyboard, type TextInputInstance } from 'react-native';
import { ThemedText } from '@/components/ThemedText';
import { ShortfallProofNote } from '@/components/scheduler/ShortfallProofNote';
import type { ShortfallProof } from '@/utils/autoAssignProof';
import { ThemedView } from '@/components/ThemedView';
import { type ShiftTemplate } from '@/utils/schedulerMetrics';
import { type AssignedShift, type CoverageShortfall } from '@/services/shiftAssigner';
import { type Worker } from '@/types/scheduler';
import { SectionCard } from './SectionCard';
import { InputField } from './InputField';
import { WorkerIdPicker } from './WorkerIdPicker';
import { TemplateIdPicker } from './TemplateIdPicker';
import { TemplateBreakFields, breakSummary } from './TemplateBreakFields';
import type { BreakForm } from '@/utils/shiftBreak';
import { ConfirmRemoveButton } from './ConfirmRemoveButton';
import { TextActionButton } from './TextActionButton';
import { schedulerStyles as styles } from '@/styles/scheduler.styles';
import { useT } from '@/contexts/LocaleContext';
import { Colors, type ThemeColors } from '@/constants/Colors';
import { useColorScheme } from '@/hooks/useColorScheme';
import { labelInName } from '@/utils/labelInName';

type ShiftFormState = {
  workerId: string;
  templateId: string;
  date: string;
};

type TemplateFormState = BreakForm & {
  name: string;
  role: string;
  start: string;
  end: string;
  coverage: string;
};

type Props = {
  shiftTemplates: ShiftTemplate[];
  /** False until the stored templates have loaded: the empty state waits for it. */
  templatesLoaded?: boolean;
  onRemoveTemplate?: (templateId: string) => void;
  /** Loads the template into the form below for editing. */
  onEditTemplate?: (templateId: string) => void;
  /** The template the form is editing, or null when it adds a new one. */
  editingTemplateId?: string | null;
  onCancelEdit?: () => void;
  templateForm: TemplateFormState;
  updateTemplateField: (key: keyof TemplateFormState) => (value: string) => void;
  handleAddTemplate: () => void;
  templateError: string | null;
  templateSuccessMessage: string | null;
  shiftForm: ShiftFormState;
  updateShiftField: (key: keyof ShiftFormState) => (value: string) => void;
  handleShiftSubmit: () => void;
  shiftError: string | null;
  handleAutoAssign: () => void;
  applyAutoAssign: () => void;
  /** Drops the suggestions without saving them. */
  dismissAutoAssign?: () => void;
  autoAssignSuggestions: AssignedShift[] | null;
  /** Templates the last auto-assign run could not fully cover (partial or none). */
  autoAssignShortfalls?: CoverageShortfall[] | null;
  /** What the solver proved about those gaps (CHG-113). */
  autoAssignProof?: ShortfallProof | null;
  autoAssignApplying: boolean;
  workers: Worker[];
  /**
   * Which cards to render: the template list and form, the shift assignment
   * form (manual and auto-assign), or both (default).
   */
  part?: 'templates' | 'assign' | 'all';
};

// Local override styles that require live theme values for contrast compliance
const makeLocalStyles = (colors: ThemeColors, colorScheme: 'light' | 'dark') =>
  StyleSheet.create({
    // [1][3] Fix: mutedText upgraded to textSecondary (≥6.86:1 on light, ≥4.6:1 on dark)
    // for informational role/time lines — textTertiary (4.35:1) does not meet AA for body text
    mutedText: {
      color: colors.textSecondary,
      fontSize: 13,
    },
    // [5] Fix: ghost empty-state CTA/note text uses textSecondary for ≥4.5:1 in both modes
    ghostEmptyCtaText: {
      color: colors.textSecondary,
      fontSize: 14,
      fontWeight: '600',
    },
    ghostEmptyNote: {
      color: colors.textSecondary,
      fontSize: 13,
    },
    // [6] Fix: successText explicitly bound to scheme-correct token
    // light: #15803D (5.44:1 on white) ✅; dark: #34D399 (~7.5:1 on #1E293B) ✅
    successText: {
      color: colors.success,
      fontSize: 13,
      marginTop: 4,
    },
    // [7] Fix: errorText explicitly bound to scheme-correct token
    // light: #DC2626 (4.64:1 on white) ✅; dark: #F87171 (~6.9:1 on #1E293B) ✅
    errorText: {
      color: colors.error,
      fontSize: 13,
      marginTop: 4,
    },
    // The shared secondaryButton is filled with colors.text, so its label is
    // the surface colour (teal on near-black was about 2:1, QA 2026-10-28).
    secondaryButtonText: {
      color: colors.surface,
      fontWeight: '600',
      fontSize: 15,
    },
    // [4][8] Fix: disabledButton uses Slate 300 background (#CBD5E1) with dark text for ≥13:1.
    // No extra opacity: at 0.45 the label faded to about 3:1 (QA 2026-10-28).
    disabledButton: {
      backgroundColor: colorScheme === 'dark' ? colors.border : '#CBD5E1',
    },
    // [4] Fix: disabled button label uses dark text to ensure contrast on light disabled bg
    disabledButtonText: {
      color: colorScheme === 'dark' ? colors.textSecondary : colors.text,
      fontWeight: '600',
      fontSize: 15,
    },
    // [3] Fix: suggestion items inside bannerSuccess need a higher-contrast muted text
    // dark mode: Colors.dark.textSecondary #94A3B8 (~5.27:1 on #064E3B) ✅
    bannerMutedText: {
      color: colorScheme === 'dark' ? colors.textSecondary : colors.textSecondary,
      fontSize: 13,
    },
    // [10] Fix: ghost skeleton bars use border colour (#E2E8F0 on white = ≥1.5:1 decorative)
    ghostBar: {
      backgroundColor: colors.border,
    },
    templateActions: {
      alignItems: 'flex-end',
      gap: 6,
    },
  });

type LocalStyles = ReturnType<typeof makeLocalStyles>;

/** The pending auto-assign suggestions with Apply and Dismiss (nothing when there are none). */
function AutoAssignSuggestions({
  suggestions,
  applying,
  onApply,
  onDismiss,
  workers,
  shiftTemplates,
  local,
}: {
  suggestions: AssignedShift[] | null;
  applying: boolean;
  onApply: () => void;
  onDismiss?: () => void;
  workers: Worker[];
  shiftTemplates: ShiftTemplate[];
  local: LocalStyles;
}) {
  const { t } = useT();
  if (!suggestions || suggestions.length === 0) return null;
  const nameOf = (list: { id: string; name: string }[], id: string) => list.find((item) => item.id === id)?.name ?? id;
  return (
    <ThemedView style={[styles.banner, styles.bannerSuccess, styles.dismissibleBanner]}>
      <ThemedText style={styles.bannerText}>
        {t('scheduler.shifts.suggestions', { n: String(suggestions.length) })}
      </ThemedText>
      {suggestions.map((s) => (
        <ThemedText key={`${s.templateId}-${s.workerId}-${s.date}`} style={local.bannerMutedText}>
          {t('scheduler.shifts.suggestionItem', {
            worker: nameOf(workers, s.workerId),
            template: nameOf(shiftTemplates, s.templateId),
            date: s.date,
          })}
        </ThemedText>
      ))}
      <Pressable
        accessibilityRole="button"
        accessibilityHint={t('scheduler.shifts.autoAssignHint')}
        testID="apply-auto-assign"
        accessibilityLabel={t('scheduler.shifts.applyButton')}
        onPress={onApply}
        disabled={applying}
        accessibilityState={{ disabled: applying }}
        style={[styles.primaryButton, applying && local.disabledButton]}
      >
        <ThemedText style={applying ? local.disabledButtonText : styles.primaryButtonText}>
          {applying ? t('scheduler.shifts.applyingButton') : t('scheduler.shifts.applyButton')}
        </ThemedText>
      </Pressable>
      {onDismiss ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('scheduler.shifts.dismissSuggestions')}
          accessibilityHint={t('scheduler.shifts.dismissSuggestionsHint')}
          testID="dismiss-auto-assign"
          onPress={onDismiss}
          disabled={applying}
          accessibilityState={{ disabled: applying }}
          style={[styles.secondaryButton, applying && local.disabledButton]}
        >
          <ThemedText style={applying ? local.disabledButtonText : local.secondaryButtonText}>
            {t('scheduler.shifts.dismissSuggestions')}
          </ThemedText>
        </Pressable>
      ) : null}
    </ThemedView>
  );
}

export const ShiftTemplateSection = ({
  shiftTemplates,
  templatesLoaded = true,
  onRemoveTemplate,
  onEditTemplate,
  editingTemplateId = null,
  onCancelEdit,
  templateForm,
  updateTemplateField,
  handleAddTemplate,
  templateError,
  templateSuccessMessage,
  shiftForm,
  updateShiftField,
  handleShiftSubmit,
  shiftError,
  handleAutoAssign,
  applyAutoAssign,
  dismissAutoAssign,
  autoAssignSuggestions,
  autoAssignShortfalls,
  autoAssignProof,
  autoAssignApplying,
  workers,
  part = 'all',
}: Props) => {
  const { t } = useT();
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  const local = makeLocalStyles(colors, colorScheme ?? 'light');

  // Focus refs for template form fields
  const templateNameRef = useRef<TextInputInstance | null>(null);
  useEffect(() => {
    if (editingTemplateId) templateNameRef.current?.focus();
  }, [editingTemplateId]);
  const templateRoleRef = useRef<TextInputInstance | null>(null);
  const templateStartRef = useRef<TextInputInstance | null>(null);
  const templateEndRef = useRef<TextInputInstance | null>(null);
  const templateCoverageRef = useRef<TextInputInstance | null>(null);

  // Focus ref for shift date field
  const shiftDateRef = useRef<TextInputInstance | null>(null);

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={{ flex: 1 }}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {part !== 'assign' ? (
        <>
        <SectionCard
          title={t('scheduler.templates.sectionTitle')}
          subtitle={t('scheduler.templates.sectionSubtitle')}
          tooltip={t('scheduler.templates.tooltip')}
        >
          {shiftTemplates.map((template) => (
            <View key={template.id} style={styles.rowBetween}>
              <View>
                <ThemedText type="defaultSemiBold">{template.name}</ThemedText>
                {/* [1] Fix: informational role/time text upgraded to textSecondary (≥6.86:1) */}
                <ThemedText style={local.mutedText}>
                  {template.role} • {template.start} - {template.end}
                  {breakSummary(template, t) ? ` • ${breakSummary(template, t)}` : ''}
                </ThemedText>
              </View>
              <View style={local.templateActions}>
                <ThemedText style={styles.badgeText}>
                  {t('scheduler.templates.needed', { n: String(template.coverage) })}
                </ThemedText>
                {onEditTemplate ? (
                  <TextActionButton
                    label={t('scheduler.edit.edit')}
                    onPress={() => onEditTemplate(template.id)}
                    accessibilityLabel={t('scheduler.edit.templateA11y', { name: template.name })}
                    accessibilityHint={t('scheduler.edit.hint')}
                    testID={`edit-template-${template.id}`}
                  />
                ) : null}
                {onRemoveTemplate ? (
                  <ConfirmRemoveButton
                    onConfirm={() => onRemoveTemplate(template.id)}
                    accessibilityLabel={t('scheduler.remove.templateA11y', { name: template.name })}
                    accessibilityHint={t('scheduler.remove.templateHint')}
                    testID={`remove-template-${template.id}`}
                  />
                ) : null}
              </View>
            </View>
          ))}
          {templatesLoaded && shiftTemplates.length === 0 && (
            <View>
              {/* [5] Fix: ghost empty-state text uses textSecondary for ≥4.5:1 in both modes */}
              <View style={styles.ghostEmptyCta}>
                <ThemedText style={local.ghostEmptyCtaText}>
                  {t('scheduler.templates.emptyTitle')}
                </ThemedText>
              </View>
              <ThemedText style={local.ghostEmptyNote}>
                {t('scheduler.templates.emptyDesc')}
              </ThemedText>
            </View>
          )}
        </SectionCard>

        <SectionCard
          title={editingTemplateId ? t('scheduler.edit.templateTitle') : t('scheduler.templates.addCardTitle')}
          subtitle={editingTemplateId ? t('scheduler.edit.templateSubtitle') : t('scheduler.templates.addCardSubtitle')}
          tooltip={t('scheduler.templates.addCardTooltip')}
        >
          <View style={styles.inlineInputs}>
            <InputField
              ref={templateNameRef}
              label={t('scheduler.templates.nameLabel')}
              value={templateForm.name}
              placeholder={t('scheduler.templates.namePlaceholder')}
              onChangeText={updateTemplateField('name')}
              accessibilityLabel={t('scheduler.templates.nameA11y')}
              accessibilityHint={t('scheduler.templates.nameA11yHint')}
              returnKeyType="next"
              onSubmitEditing={() => templateRoleRef.current?.focus()}
              blurOnSubmit={false}
            />
            <InputField
              ref={templateRoleRef}
              label={t('scheduler.templates.roleLabel')}
              value={templateForm.role}
              placeholder={t('scheduler.templates.rolePlaceholder')}
              onChangeText={updateTemplateField('role')}
              accessibilityLabel={t('scheduler.templates.roleA11y')}
              accessibilityHint={t('scheduler.templates.roleA11yHint')}
              returnKeyType="next"
              onSubmitEditing={() => templateStartRef.current?.focus()}
              blurOnSubmit={false}
            />
          </View>
          <View style={styles.inlineInputs}>
            {/* [9] Fix: time placeholders '09:00' / '17:00' — InputField must use textTertiary
                (#64748B, 4.35:1) minimum for placeholder colour; no change needed here as the
                placeholder text prop itself is correct — ensure InputField applies textTertiary. */}
            <InputField
              ref={templateStartRef}
              label={t('scheduler.templates.startLabel')}
              value={templateForm.start}
              placeholder="09:00"
              onChangeText={updateTemplateField('start')}
              accessibilityLabel={t('scheduler.templates.startA11y')}
              accessibilityHint={t('scheduler.templates.startA11yHint')}
              returnKeyType="next"
              onSubmitEditing={() => templateEndRef.current?.focus()}
              blurOnSubmit={false}
            />
            <InputField
              ref={templateEndRef}
              label={t('scheduler.templates.endLabel')}
              value={templateForm.end}
              placeholder="17:00"
              onChangeText={updateTemplateField('end')}
              accessibilityLabel={t('scheduler.templates.endA11y')}
              accessibilityHint={t('scheduler.templates.endA11yHint')}
              returnKeyType="next"
              onSubmitEditing={() => templateCoverageRef.current?.focus()}
              blurOnSubmit={false}
            />
            <InputField
              ref={templateCoverageRef}
              label={t('scheduler.templates.coverageLabel')}
              value={templateForm.coverage}
              placeholder={t('scheduler.templates.coveragePlaceholder')}
              onChangeText={updateTemplateField('coverage')}
              accessibilityLabel={t('scheduler.templates.coverageA11y')}
              accessibilityHint={t('scheduler.templates.coverageA11yHint')}
              returnKeyType="done"
              onSubmitEditing={() => Keyboard.dismiss()}
            />
          </View>
          <TemplateBreakFields form={templateForm} update={updateTemplateField} />
          <Pressable
            onPress={handleAddTemplate}
            style={styles.primaryButton}
            accessibilityRole="button"
            accessibilityLabel={editingTemplateId ? t('scheduler.edit.save') : t('scheduler.templates.addButtonA11y')}
            accessibilityHint={editingTemplateId ? t('scheduler.edit.saveHint') : t('scheduler.templates.addButtonHint')}
            testID="add-template-btn"
          >
            <ThemedText style={styles.primaryButtonText}>
              {editingTemplateId ? t('scheduler.edit.save') : t('scheduler.templates.addButton')}
            </ThemedText>
          </Pressable>
          {editingTemplateId && onCancelEdit ? (
            <TextActionButton
              label={t('common.cancel')}
              onPress={onCancelEdit}
              accessibilityLabel={t('common.cancel')}
              accessibilityHint={t('scheduler.edit.cancelHint')}
              testID="cancel-template-edit"
            />
          ) : null}
          {/* [7] Fix: errorText uses scheme-aware colors.error token */}
          {templateError ? (
            <ThemedText style={local.errorText}>{templateError}</ThemedText>
          ) : null}
          {/* [6] Fix: successText uses scheme-aware colors.success token */}
          {templateSuccessMessage ? (
            <ThemedText style={local.successText}>{templateSuccessMessage}</ThemedText>
          ) : null}
        </SectionCard>
        </>
        ) : null}

        {part !== 'templates' ? (
        <SectionCard
          title={t('scheduler.shifts.sectionTitle')}
          subtitle={t('scheduler.shifts.sectionSubtitle')}
          tooltip={t('scheduler.shifts.tooltip')}
        >
          <WorkerIdPicker
            label={t('scheduler.shifts.workerLabel')}
            value={shiftForm.workerId}
            workers={workers}
            onChangeText={updateShiftField('workerId')}
          />
          <TemplateIdPicker
            label={t('scheduler.shifts.templateLabel')}
            value={shiftForm.templateId}
            templates={shiftTemplates}
            onChangeText={updateShiftField('templateId')}
          />
          <InputField
            ref={shiftDateRef}
            label={t('scheduler.shifts.dateLabel')}
            value={shiftForm.date}
            placeholder={t('scheduler.shifts.datePlaceholder')}
            onChangeText={updateShiftField('date')}
            returnKeyType="done"
            onSubmitEditing={() => Keyboard.dismiss()}
          />
          <View style={styles.inlineActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={labelInName(t('scheduler.shifts.saveButton'), t('scheduler.shifts.saveButtonA11y'))}
              onPress={handleShiftSubmit}
              style={[styles.primaryButton, styles.actionButton]}
            >
              <ThemedText style={styles.primaryButtonText}>
                {t('scheduler.shifts.saveButton')}
              </ThemedText>
            </Pressable>
            {/* [2] Fix: secondaryButton now uses secondaryButtonText with dark/teal colour
                instead of primaryButtonText (white) which would fail on a light/outlined bg */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={labelInName(t('scheduler.shifts.autoAssignButton'), t('scheduler.shifts.autoAssignA11y'))}
              accessibilityHint={t('scheduler.shifts.autoAssignHint')}
              onPress={handleAutoAssign}
              // A run while Apply saves would replace the suggestions being saved.
              disabled={autoAssignApplying}
              accessibilityState={{ disabled: autoAssignApplying }}
              testID="run-auto-assign"
              style={[styles.secondaryButton, styles.actionButton, autoAssignApplying && local.disabledButton]}
            >
              <ThemedText style={autoAssignApplying ? local.disabledButtonText : local.secondaryButtonText}>
                {t('scheduler.shifts.autoAssignButton')}
              </ThemedText>
            </Pressable>
          </View>
          {/* [7] Fix: errorText uses scheme-aware colors.error token */}
          {shiftError ? (
            <ThemedText style={local.errorText}>{shiftError}</ThemedText>
          ) : null}

          {autoAssignShortfalls && autoAssignShortfalls.length > 0 ? (
            <ThemedView
              testID="auto-assign-shortfalls"
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              style={[styles.banner, styles.bannerWarning, styles.dismissibleBanner]}
            >
              <ThemedText style={styles.bannerText}>
                {t('scheduler.shifts.shortfallTitle', { n: String(autoAssignShortfalls.length) })}
              </ThemedText>
              {autoAssignShortfalls.map((gap) => {
                const templateName = shiftTemplates.find((tpl) => tpl.id === gap.templateId)?.name ?? gap.templateId;
                return (
                  <ThemedText key={`${gap.templateId}-${gap.date}`} style={local.bannerMutedText}>
                    {t('scheduler.shifts.shortfallItem', {
                      template: templateName,
                      date: gap.date,
                      assigned: String(gap.assigned),
                      required: String(gap.required),
                      missing: String(gap.missing),
                      reason: t(`scheduler.shifts.shortfallReasons.${gap.reasonCode}`),
                    })}
                  </ThemedText>
                );
              })}
              <ShortfallProofNote proof={autoAssignProof} />
            </ThemedView>
          ) : null}

          <AutoAssignSuggestions
            suggestions={autoAssignSuggestions}
            applying={autoAssignApplying}
            onApply={applyAutoAssign}
            onDismiss={dismissAutoAssign}
            workers={workers}
            shiftTemplates={shiftTemplates}
            local={local}
          />
        </SectionCard>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
};