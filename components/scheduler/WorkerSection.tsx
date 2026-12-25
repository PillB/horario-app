import React, { useEffect, useRef } from 'react';
import {
  View,
  Pressable,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Keyboard, type TextInputInstance } from 'react-native';
import { type ImperativeRouter } from 'expo-router';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { type Worker } from '@/types/scheduler';
import { AvailabilityLabel, weekdayLabel } from './AvailabilityLabel';
import { SectionCard } from './SectionCard';
import { InputField } from './InputField';
import { WorkerIdPicker } from './WorkerIdPicker';
import { WorkerContactFields } from './WorkerContactFields';
import { WorkerLaborFields } from './WorkerLaborFields';
import { WorkerRemovalConfirm } from './WorkerRemovalConfirm';
import { FormerStaffList } from './FormerStaffList';
import { ConfirmRemoveButton } from './ConfirmRemoveButton';
import { TextActionButton } from './TextActionButton';
import type { WorkerFormState, WorkerRemoval } from '@/hooks/useSchedulerHandlers';
import type { FormerWorker } from '@/hooks/useWorkers';
import { schedulerStyles as styles } from '@/styles/scheduler.styles';
import { useT } from '@/contexts/LocaleContext';
import { Colors, brand, type ThemeColors } from '@/constants/Colors';
import { useColorScheme } from '@/hooks/useColorScheme';
import { TourStep } from '@/components/TourStep';

type AvailabilityFormState = {
  workerId: string;
  day: string;
  from: string;
  to: string;
};

type Props = {
  workers: Worker[];
  /** False until the stored workers have loaded: the empty state waits for it. */
  workersLoaded?: boolean;
  onRemoveWorker?: (workerId: string) => void;
  /** A person with shifts waiting for the remove confirm, shown under their row (F-11). */
  workerRemoval?: WorkerRemoval | null;
  onConfirmRemoval?: () => void;
  onCancelRemoval?: () => void;
  /** People removed after they had worked, listed folded under the team with Restore (CHG-110). */
  formerWorkers?: readonly FormerWorker[];
  onRestoreWorker?: (workerId: string) => void;
  /** Loads the worker into the form below for editing. */
  onEditWorker?: (workerId: string) => void;
  /** The worker the form is editing, or null when it adds a new one. */
  editingWorkerId?: string | null;
  onCancelEdit?: () => void;
  onRemoveAvailability?: (workerId: string, slotId: string) => void;
  workerForm: WorkerFormState;
  updateWorkerField: <K extends keyof WorkerFormState>(key: K) => (value: WorkerFormState[K]) => void;
  handleAddWorker: () => void;
  workerError: string | null;
  workerSuccessMessage: string | null;
  availabilityForm: AvailabilityFormState;
  updateAvailabilityField: (key: keyof AvailabilityFormState) => (value: string) => void;
  handleAvailabilitySubmit: () => void;
  availabilitySuccessPromptVisible: boolean;
  setAvailabilitySuccessPromptVisible: (v: boolean) => void;
  availabilityError: string | null;
  scrollToShiftSection: () => void;
  router: ImperativeRouter;
};

const makeLocalStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    roleText: {
      color: colors.textSecondary,
    },
    badgeText: {
      color: brand.primaryDeep,
    },
    bannerText: {
      color: colors.success,
    },
    bannerMutedText: {
      color: colors.textSecondary,
    },
    dismissText: {
      color: brand.primaryDeep,
    },
    ghostEmptyCtaText: {
      color: colors.textSecondary,
    },
    // Name above, hours and actions below: side by side, seven availability
    // chips squeezed the name into a one-letter column (CHG-098).
    workerRow: {
      gap: 8,
      paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    workerHead: {
      gap: 4,
    },
    workerSlots: {
      justifyContent: 'flex-start',
      alignItems: 'center',
    },
    slotRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
  });

const WEEK_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/** Monday first, then by start time: slots are stored in the order they were added. */
const sortSlots = <T extends { day: string; from: string }>(slots: readonly T[]): T[] =>
  [...slots].sort(
    (x, y) => WEEK_DAYS.indexOf(x.day as (typeof WEEK_DAYS)[number]) - WEEK_DAYS.indexOf(y.day as (typeof WEEK_DAYS)[number]) || x.from.localeCompare(y.from),
  );

export const WorkerSection = ({
  workers,
  workersLoaded = true,
  onRemoveWorker,
  workerRemoval,
  onConfirmRemoval,
  onCancelRemoval,
  formerWorkers,
  onRestoreWorker,
  onEditWorker,
  editingWorkerId = null,
  onCancelEdit,
  onRemoveAvailability,
  workerForm,
  updateWorkerField,
  handleAddWorker,
  workerError,
  workerSuccessMessage,
  availabilityForm,
  updateAvailabilityField,
  handleAvailabilitySubmit,
  availabilitySuccessPromptVisible,
  setAvailabilitySuccessPromptVisible,
  availabilityError,
  scrollToShiftSection,
  router,
}: Props) => {
  const { t } = useT();
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  const localStyles = makeLocalStyles(colors);

  // Focus refs for worker form fields
  const nameRef = useRef<TextInputInstance | null>(null);
  const roleRef = useRef<TextInputInstance | null>(null);
  const skillsRef = useRef<TextInputInstance | null>(null);

  // Editing starts from a row that can be far above the form: bring the form into view.
  useEffect(() => {
    if (editingWorkerId) nameRef.current?.focus();
  }, [editingWorkerId]);

  // Focus refs for availability form fields
  const selectedDays = availabilityForm.day.split(',').map((d) => d.trim()).filter(Boolean);
  const toggleDay = (day: string) => {
    const next = selectedDays.includes(day)
      ? selectedDays.filter((d) => d !== day)
      : WEEK_DAYS.filter((d) => d === day || selectedDays.includes(d));
    updateAvailabilityField('day')(next.join(','));
  };
  const fromRef = useRef<TextInputInstance | null>(null);
  const toRef = useRef<TextInputInstance | null>(null);

  // [8] Determine whether Add Worker button should be treated as disabled
  const isAddWorkerDisabled =
    !workerForm.name.trim() && !workerForm.role.trim() && !workerForm.skills.trim();

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={{ flex: 1 }}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <SectionCard
          title={t('scheduler.workers.sectionTitle')}
          subtitle={t('scheduler.workers.sectionSubtitle')}
          tooltip={t('scheduler.workers.tooltip')}
        >
          {workers.map((worker) => (
            <View key={worker.id} style={localStyles.workerRow}>
              <View style={localStyles.workerHead}>
                <ThemedText type="defaultSemiBold">{worker.name}</ThemedText>
                {/* [1][6] role text: textSecondary passes AA in both light and dark mode */}
                <ThemedText style={localStyles.roleText}>{worker.role}</ThemedText>
                <View style={styles.tagRow}>
                  {worker.skills.map((skill) => (
                    <View key={`${worker.id}-${skill}`} style={styles.tag}>
                      {/* [2] badge text: brand.primaryDeep on primarySurface → 5.87:1 AA */}
                      <ThemedText style={localStyles.badgeText}>{skill}</ThemedText>
                    </View>
                  ))}
                </View>
              </View>
              <View style={[styles.availabilityList, localStyles.workerSlots]}>
                {sortSlots(worker.availability).map((slot, index) => (
                  <View key={slot.id ?? `${worker.id}-${index}`} style={localStyles.slotRow}>
                    <AvailabilityLabel day={slot.day} from={slot.from} to={slot.to} />
                    {onRemoveAvailability && slot.id ? (
                      <ConfirmRemoveButton
                        compactLabel="×"
                        onConfirm={() => onRemoveAvailability(worker.id, slot.id as string)}
                        accessibilityLabel={t('scheduler.remove.slotA11y', { day: weekdayLabel(slot.day, t), from: slot.from, to: slot.to })}
                        accessibilityHint={t('scheduler.remove.slotHint')}
                        testID={`remove-slot-${slot.id}`}
                      />
                    ) : null}
                  </View>
                ))}
                {onEditWorker ? (
                  <TextActionButton
                    label={t('scheduler.edit.edit')}
                    onPress={() => onEditWorker(worker.id)}
                    accessibilityLabel={t('scheduler.edit.workerA11y', { name: worker.name })}
                    accessibilityHint={t('scheduler.edit.hint')}
                    testID={`edit-worker-${worker.id}`}
                  />
                ) : null}
                {onRemoveWorker ? (
                  <ConfirmRemoveButton
                    onConfirm={() => onRemoveWorker(worker.id)}
                    accessibilityLabel={t('scheduler.remove.workerA11y', { name: worker.name })}
                    accessibilityHint={t('scheduler.remove.workerHint')}
                    testID={`remove-worker-${worker.id}`}
                  />
                ) : null}
              </View>
              <WorkerRemovalConfirm pending={workerRemoval} workerId={worker.id} onConfirm={onConfirmRemoval} onCancel={onCancelRemoval} />
            </View>
          ))}
          {workersLoaded && workers.length === 0 && (
            <View>
              <View style={styles.ghostEmptyCta}>
                {/* [10] ghostEmptyCtaText: textSecondary minimum for AA compliance */}
                <ThemedText style={localStyles.ghostEmptyCtaText}>
                  {t('scheduler.workers.emptyTitle')}
                </ThemedText>
              </View>
              <ThemedText style={styles.ghostEmptyNote}>
                {t('scheduler.workers.emptyDesc')}
              </ThemedText>
            </View>
          )}
          <FormerStaffList formerWorkers={formerWorkers} onRestore={onRestoreWorker} />
        </SectionCard>

        <SectionCard
          title={editingWorkerId ? t('scheduler.edit.workerTitle') : t('scheduler.workers.addCardTitle')}
          subtitle={editingWorkerId ? t('scheduler.edit.workerSubtitle') : t('scheduler.workers.addCardSubtitle')}
          tooltip={t('scheduler.workers.addCardTooltip')}
        >
          {/* [11] InputField placeholder colour is handled inside InputField component;
              confirm it uses Colors[scheme].textTertiary (#64748B, 4.35:1) at minimum */}
          <InputField
            ref={nameRef}
            label={t('scheduler.workers.nameLabel')}
            value={workerForm.name}
            placeholder={t('scheduler.workers.namePlaceholder')}
            onChangeText={updateWorkerField('name')}
            accessibilityLabel={t('scheduler.workers.nameA11y')}
            accessibilityHint={t('scheduler.workers.nameA11yHint')}
            testID="worker-name-input"
            returnKeyType="next"
            onSubmitEditing={() => roleRef.current?.focus()}
            blurOnSubmit={false}
          />
          <InputField
            ref={roleRef}
            label={t('scheduler.workers.roleLabel')}
            value={workerForm.role}
            placeholder={t('scheduler.workers.rolePlaceholder')}
            onChangeText={updateWorkerField('role')}
            accessibilityLabel={t('scheduler.workers.roleA11y')}
            accessibilityHint={t('scheduler.workers.roleA11yHint')}
            testID="worker-role-input"
            returnKeyType="next"
            onSubmitEditing={() => skillsRef.current?.focus()}
            blurOnSubmit={false}
          />
          <InputField
            ref={skillsRef}
            label={t('scheduler.workers.skillsLabel')}
            value={workerForm.skills}
            placeholder={t('scheduler.workers.skillsPlaceholder')}
            onChangeText={updateWorkerField('skills')}
            accessibilityLabel={t('scheduler.workers.skillsA11y')}
            accessibilityHint={t('scheduler.workers.skillsA11yHint')}
            returnKeyType="done"
            onSubmitEditing={() => Keyboard.dismiss()}
          />
          <WorkerContactFields workerForm={workerForm} updateWorkerField={updateWorkerField} />
          <WorkerLaborFields workerForm={workerForm} updateWorkerField={updateWorkerField} />
          {/* [3] primaryButton background must be brand.primary (#0D9488) or brand.primaryDark —
              never brand.accent (#F59E0B) with white text (only 2.25:1).
              [8] pressed state: opacity + darker background for clear visual feedback;
              disabled state: reduced opacity (0.5) when all fields empty */}
          <Pressable
            onPress={handleAddWorker}
            style={({ pressed }) => [
              styles.primaryButton,
              pressed && { opacity: 0.75, backgroundColor: brand.primaryDark },
              isAddWorkerDisabled && { opacity: 0.5 },
            ]}
            accessibilityRole="button"
            accessibilityLabel={editingWorkerId ? t('scheduler.edit.save') : t('scheduler.workers.addButtonA11y')}
            accessibilityHint={editingWorkerId ? t('scheduler.edit.saveHint') : t('scheduler.workers.addButtonHint')}
            accessibilityState={{ disabled: isAddWorkerDisabled }}
            testID="add-worker-btn"
          >
            <ThemedText style={styles.primaryButtonText}>
              {editingWorkerId ? t('scheduler.edit.save') : t('scheduler.workers.addButton')}
            </ThemedText>
          </Pressable>
          {editingWorkerId && onCancelEdit ? (
            <TextActionButton
              label={t('common.cancel')}
              onPress={onCancelEdit}
              accessibilityLabel={t('common.cancel')}
              accessibilityHint={t('scheduler.edit.cancelHint')}
              testID="cancel-worker-edit"
            />
          ) : null}
          {workerError ? (
            <ThemedText style={styles.errorText}>{workerError}</ThemedText>
          ) : null}
          {workerSuccessMessage ? (
            <ThemedText style={styles.successText} testID="worker-success-msg">
              {workerSuccessMessage}
            </ThemedText>
          ) : null}
        </SectionCard>

        <TourStep target="availability-section">
        <SectionCard
          title={t('scheduler.availability.sectionTitle')}
          subtitle={t('scheduler.availability.sectionSubtitle')}
          tooltip={t('scheduler.availability.tooltip')}
        >
          <WorkerIdPicker
            label={t('scheduler.availability.workerIdLabel')}
            value={availabilityForm.workerId}
            workers={workers}
            onChangeText={updateAvailabilityField('workerId')}
          />
          {/* Days are picked, not typed; several can be added with the same hours. */}
          <ThemedText type="defaultSemiBold">{t('scheduler.availability.dayLabel')}</ThemedText>
          <View
            style={styles.toggleRow}
            role="group"
            aria-label={t('scheduler.availability.dayLabel')}
          >
            {WEEK_DAYS.map((day) => {
              const checked = selectedDays.includes(day);
              const label = t(`weekday.${day.toLowerCase()}`);
              return (
                <Pressable
                  key={day}
                  onPress={() => toggleDay(day)}
                  accessibilityRole="checkbox"
                  aria-checked={checked}
                  accessibilityLabel={label}
                  accessibilityHint={t('scheduler.availability.sectionSubtitle')}
                  testID={`availability-day-${day}`}
                  style={({ pressed }) => [
                    styles.toggleChip,
                    checked && styles.toggleChipActive,
                    pressed && { opacity: 0.75 },
                  ]}
                >
                  <ThemedText style={[styles.toggleChipText, checked && styles.toggleChipTextActive]}>
                    {label}
                  </ThemedText>
                </Pressable>
              );
            })}
          </View>
          <View style={styles.inlineInputs}>
            <InputField
              ref={fromRef}
              label={t('scheduler.availability.fromLabel')}
              value={availabilityForm.from}
              placeholder={t('scheduler.availability.fromPlaceholder')}
              onChangeText={updateAvailabilityField('from')}
              returnKeyType="next"
              onSubmitEditing={() => toRef.current?.focus()}
              blurOnSubmit={false}
            />
            <InputField
              ref={toRef}
              label={t('scheduler.availability.toLabel')}
              value={availabilityForm.to}
              placeholder={t('scheduler.availability.toPlaceholder')}
              onChangeText={updateAvailabilityField('to')}
              returnKeyType="done"
              onSubmitEditing={() => Keyboard.dismiss()}
            />
          </View>
          {/* [9] pressed state + accessibilityRole/Label added for visual and screen-reader feedback */}
          <Pressable
            onPress={handleAvailabilitySubmit}
            style={({ pressed }) => [
              styles.primaryButton,
              pressed && { opacity: 0.75 },
            ]}
            accessibilityRole="button"
            accessibilityLabel={t('scheduler.availability.addButton')}
          >
            <ThemedText style={styles.primaryButtonText}>
              {t('scheduler.availability.addButton')}
            </ThemedText>
          </Pressable>
          {availabilitySuccessPromptVisible ? (
            <ThemedView style={[styles.banner, styles.bannerSuccess, styles.dismissibleBanner]}>
              <View style={styles.bannerHeader}>
                {/* [5] bannerText: Colors[scheme].success (#15803D light / #34D399 dark) → passes AA
                    on their respective successSurface backgrounds */}
                <ThemedText style={localStyles.bannerText}>
                  {t('scheduler.availability.savedTitle')}
                </ThemedText>
                {/* [12] dismissText: brand.primaryDeep (#115E59) on successSurface → ~5.59:1 AA */}
                <Pressable
                  onPress={() => setAvailabilitySuccessPromptVisible(false)}
                  accessibilityRole="button"
                  accessibilityLabel={t('common.dismiss')}
                  accessibilityHint={t('scheduler.availability.savedTitle')}
                >
                  <ThemedText style={localStyles.dismissText}>{t('common.dismiss')}</ThemedText>
                </Pressable>
              </View>
              {/* [4][7] mutedText inside banner: textSecondary for AA on successSurface in both modes */}
              <ThemedText style={localStyles.bannerMutedText}>
                {t('scheduler.availability.savedNext')}
              </ThemedText>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('scheduler.availability.assignNow')}
                accessibilityHint={t('scheduler.availability.assignNowHint')}
                onPress={() => {
                  scrollToShiftSection();
                  setAvailabilitySuccessPromptVisible(false);
                  router.setParams({ section: 'shifts' });
                }}
                style={({ pressed }) => [
                  styles.secondaryButton,
                  styles.tightButton,
                  pressed && { opacity: 0.75 },
                ]}
              >
                <ThemedText style={styles.primaryButtonText}>
                  {t('scheduler.availability.assignNow')}
                </ThemedText>
              </Pressable>
            </ThemedView>
          ) : null}
          {availabilityError ? (
            <ThemedText style={styles.errorText}>{availabilityError}</ThemedText>
          ) : null}
        </SectionCard>
        </TourStep>
      </ScrollView>
    </KeyboardAvoidingView>
  );
};