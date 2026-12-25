/**
 * SchedulerScreen — orchestration layer only.
 *
 * State, effects, handlers, and derived values live in useSchedulerHandlers.
 * Sub-components live in components/scheduler/.
 * Styles live in scheduler.styles.ts.
 * Pure utils live in utils/schedulerUtils.ts and utils/schedulerValidators.ts.
 * Types live in types/scheduler.ts.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View, Modal } from 'react-native';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import ConfettiBurst from '@/components/ConfettiBurst';
import { WellnessPrompt } from '@/components/WellnessPrompt';
import { WorkerSection } from '@/components/scheduler/WorkerSection';
import { ShiftTemplateSection } from '@/components/scheduler/ShiftTemplateSection';
import { DemandSection } from '@/components/scheduler/DemandSection';
import { RosterSection } from '@/components/scheduler/RosterSection';
import { WeekPicker } from '@/components/scheduler/WeekPicker';
import { usePlanningWeek } from '@/hooks/usePlanningWeek';
import { UpgradeBanner } from '@/components/UpgradeBanner';
import { PlanLimitNotice } from '@/components/PlanLimitNotice';
import { TimezoneBar } from '@/components/scheduler/TimezoneBar';
import { getBusinessTimeZone } from '@/utils/businessTimeZone';
import { ShiftNotesPanel } from '@/components/scheduler/ShiftNotesPanel';
import { SyncNotice } from '@/components/scheduler/SyncNotice';
import { SectionNav } from '@/components/scheduler/SectionNav';
import { PlaybookLibrary } from '@/components/scheduler/PlaybookLibrary';
import { AdvancedControls } from '@/components/scheduler/AdvancedControls';
import PosUploadSection from '@/components/scheduler/PosUploadSection';
import { ForecastEnhancementsCard } from '@/components/scheduler/ForecastEnhancementsCard';
import { SyncStatusBar } from '@/components/SyncStatusBar';
import { TeamTools, toDayShifts } from '@/components/scheduler/TeamTools';
import { SchedulerRequests } from '@/components/requests/StaffRequestsPanel';
import { LocationPicker } from '@/components/scheduler/LocationPicker';
import { ShiftMessagesPanel } from '@/components/scheduler/ShiftMessagesPanel';
import { AttendancePanel, ShiftClock } from '@/components/scheduler/AttendancePanel';
import { useRosterAttendance } from '@/hooks/useAttendance';
import { usePosData } from '@/hooks/usePosData';
import { useProLocks } from '@/hooks/useProLocks';
import { useActivationMilestone } from '@/hooks/useActivationMilestone';
import { useTimeToSchedule } from '@/hooks/useTimeToSchedule';
import { useSchedulerHandlers } from '@/hooks/useSchedulerHandlers';
import { makeSchedulerStyles } from '@/styles/scheduler.styles';
import { FREE_AUTO_ASSIGN_LIMIT } from '@/hooks/useUsageLimit';
import { useT } from '@/contexts/LocaleContext';
import { TourStep } from '@/components/TourStep';
import { Colors } from '@/constants/Colors';
import { useColorScheme } from '@/hooks/useColorScheme';

import { PageTitle } from '@/components/PageTitle';
import { StaffSchedule } from '@/components/staff/StaffSchedule';
import { useIdentity } from '@/contexts/IdentityContext';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { useViewerState } from '@/hooks/useViewer';

/** Country of the account's first location: the price list the plans screen shows. */
const firstCountry = (locations: readonly { countryCode?: string | null }[]): string | null => locations[0]?.countryCode ?? null;

/**
 * The Scheduler. A person on the team gets the published week to read (CHG-164);
 * a manager, or a role not known yet, gets the full screen.
 */
export default function SchedulerRoute() {
  const { accountId } = useIdentity();
  const { viewer, reload } = useViewerState(accountId);
  useRefreshOnFocus(() => void reload());
  if (viewer?.canManage === false) return <StaffSchedule accountId={accountId} viewer={viewer} />;
  return <SchedulerScreen canManage={viewer?.canManage === true} />;
}

function SchedulerScreen({ canManage }: { canManage: boolean }) {
  const { t } = useT();
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  const styles = makeSchedulerStyles(colors);

  const {
    // Data
    workers,
    shiftTemplates,
    roster,
    demandTargets,
    workersLoaded,
    templatesLoaded,
    rosterLoaded,
    rosterWritesSettled,
    syncStatus,
    retrySync,
    lastSyncedAt,
    autoAssignLocation,
    handleSaveBusinessLimits,
    handleImportPlaybookTemplates,
    accountId,
    forecastError,
    forecastModels,
    forecastNotices,

    // Wellness
    acknowledgeBreak,
    dismissPrompt,
    minutesActive,
    promptVisible,

    // Refs
    scrollViewRef,
    baselineTargetsRef,

    // Active step
    activeSection,
    goToSection,

    // UI state
    actionBanner,
    shiftRowNotice,
    workerRemoval,
    confirmWorkerRemoval,
    cancelWorkerRemoval,
    formerWorkers,
    handleRestoreWorker,
    publishCelebration,
    reduceMotionEnabled,
    availabilitySuccessPromptVisible,
    setAvailabilitySuccessPromptVisible,
    availabilityError,
    shiftError,
    targetError,
    fallbackError,
    fallbackMessage,
    workerError,
    templateError,
    workerSuccessMessage,
    templateSuccessMessage,

    // Form state
    availabilityForm,
    shiftForm,
    targetForm,
    fallbackForm,
    fallbackMode,
    setFallbackMode,
    workerForm,
    templateForm,

    // Form change handlers
    updateAvailabilityField,
    updateShiftField,
    updateTargetField,
    updateFallbackField,
    updateWorkerField,
    updateTemplateField,

    // Derived
    rosterByDate,
    scheduleLocations,
    staffingGaps,

    // Forecast UI
    forecastButtonLabel,
    forecastHelperText,
    forecastActionDisabled,

    // Navigation
    scrollToShiftSection,
    router,

    // Handlers
    handleAddWorker,
    handleAddTemplate,
    handleAvailabilitySubmit,
    handleShiftSubmit,
    handleTargetSubmit,
    handleFallbackSubmit,
    handlePublishShift,
    handleUnpublishShift,
    handleSetWeekStatus,
    handleNotifyShift,
    handleAddPhone,
    handleMessagesSent,
    handleRemoveWorker,
    handleEditWorker,
    editingWorkerId,
    cancelWorkerEdit,
    handleEditTemplate,
    editingTemplateId,
    cancelTemplateEdit,
    handleRemoveOverride,
    locations,
    selectedLocationId,
    selectLocation,
    handleRemoveAvailability,
    handleRemoveTemplate,
    handleRemoveShift,
    loadReplacements,
    handleChangePerson,
    runForecast,
    handleAutoAssign,
    applyAutoAssign,
    dismissAutoAssign,
    handlePosTargetsGenerated,

    // Auto-assign state
    autoAssignSuggestions,
    autoAssignShortfalls,
    autoAssignProof,
    autoAssignApplying,

    // Freemium
    usageCount,
    focusReloads,
  } = useSchedulerHandlers();

  // First-schedule milestone and time-to-schedule, measured on this device:
  // the target is defined once a template exists, reached on the first publish.
  // The week the roster step plans: picker, cards, list, calendar and the form's date (CHG-157).
  const planning = usePlanningWeek(roster, rosterLoaded, { date: shiftForm.date, setDate: updateShiftField('date') });

  const { activationState, markTargetDefined, markActivationReached, showSuccessFeedback, dismissSuccessFeedback } =
    useActivationMilestone();
  const { startSession, markSchedulePublished } = useTimeToSchedule();
  const publishedCount = roster.filter((shift) => shift.status === 'Published').length;
  const publishedSeenRef = React.useRef<number | null>(null);
  // The message is for the visit in which the first publish happened, not every later visit.
  const [activatedThisVisit, setActivatedThisVisit] = React.useState(false);
  useEffect(() => { startSession(); }, [startSession]);
  useEffect(() => {
    if (templatesLoaded && shiftTemplates.length > 0) void markTargetDefined();
  }, [templatesLoaded, shiftTemplates.length, markTargetDefined]);
  useEffect(() => {
    if (!rosterLoaded) return;
    const seen = publishedSeenRef.current;
    publishedSeenRef.current = publishedCount;
    // Only a publish made in this visit counts, not shifts that were already published.
    if (seen !== null && publishedCount > seen) {
      if (!activationState.activation_reached) setActivatedThisVisit(true);
      void markActivationReached();
      void markSchedulePublished();
    }
  }, [rosterLoaded, publishedCount, activationState.activation_reached, markActivationReached, markSchedulePublished]);

  // Uploaded sales history, for the forecast adjustments card on the demand step.
  const { sales: posSales, refresh: refreshPosSales } = usePosData(accountId);
  // Pro-only controls say so before the server refuses them (CHG-110); the plan is the server's.
  const proLocks = useProLocks();

  // The team step's day-off notice names each stored shift (CHG-156).
  const dayShifts = React.useMemo(() => toDayShifts(roster, shiftTemplates), [roster, shiftTemplates]);

  const [selectedShiftForNotes, setSelectedShiftForNotes] = React.useState<{
    shiftId: string;
    workerName: string;
    templateName: string;
    date: string;
  } | null>(null);

  // Role and hours of the shift whose notes are open, for its messages.
  const selectedShiftMessageContext = React.useMemo(() => {
    if (!selectedShiftForNotes) return null;
    const shift = roster.find((entry) => entry.id === selectedShiftForNotes.shiftId);
    const template = shift ? shiftTemplates.find((tpl) => tpl.id === shift.templateId) : undefined;
    if (!shift || !template) return null;
    return { date: shift.date, role: template.role, startTime: template.start, endTime: template.end };
  }, [roster, selectedShiftForNotes, shiftTemplates]);

  // [Finding 3] Banner text colours derived from theme-aware semantic tokens
  //   success: Colors[scheme].success on Colors[scheme].successSurface
  //   error:   Colors[scheme].error   on Colors[scheme].errorSurface
  const bannerSuccessTextColor = colors.success;
  const bannerErrorTextColor = colors.error;

  const handleSelectShiftForNotes = React.useCallback(
    (shift: { id: string; worker?: { name: string }; workerId: string; template?: { name: string }; templateId: string; date: string }) => {
      setSelectedShiftForNotes({
        shiftId: shift.id,
        workerName: shift.worker?.name ?? shift.workerId,
        templateName: shift.template?.name ?? shift.templateId,
        date: shift.date,
      });
    },
    []
  );

  // Attendance (CHG-111): one list shared by the shift rows and the panel.
  const { attendance, timeZone: attendanceZone } = useRosterAttendance(accountId, locations);
  // Bumped after an approved request changed shifts or days off: the stored lists and the Days off list reload (CHG-111).
  const [scheduleChanges, setScheduleChanges] = useState(0);
  const handleScheduleChanged = useCallback(() => {
    retrySync();
    setScheduleChanges((n) => n + 1);
  }, [retrySync]);
  const attendanceNames = React.useMemo(
    () => new Map([...workers, ...formerWorkers].map((w) => [w.id, w.name] as const)),
    [formerWorkers, workers],
  );
  const renderShiftClock = React.useCallback(
    (shift: { id: string; workerId: string; date: string; worker?: { name: string } }) => (
      <ShiftClock shift={shift} workerName={shift.worker?.name ?? shift.workerId} attendance={attendance} timeZone={attendanceZone} />
    ),
    [attendance, attendanceZone],
  );

  const assignPanel = (
        <View>
          <LocationPicker locations={locations} selectedId={selectedLocationId} onSelect={selectLocation} />
          <TourStep target="shift-assign-section">
          <ShiftTemplateSection
            part="assign"
            shiftTemplates={shiftTemplates}
            templatesLoaded={templatesLoaded}
            onRemoveTemplate={handleRemoveTemplate}
            templateForm={templateForm}
            updateTemplateField={updateTemplateField}
            handleAddTemplate={handleAddTemplate}
            templateError={templateError}
            templateSuccessMessage={templateSuccessMessage}
            shiftForm={shiftForm}
            updateShiftField={updateShiftField}
            handleShiftSubmit={handleShiftSubmit}
            shiftError={shiftError}
            handleAutoAssign={handleAutoAssign}
            applyAutoAssign={applyAutoAssign}
            dismissAutoAssign={dismissAutoAssign}
            autoAssignSuggestions={autoAssignSuggestions}
            autoAssignShortfalls={autoAssignShortfalls}
            autoAssignProof={autoAssignProof}
            autoAssignApplying={autoAssignApplying}
            workers={workers}
          />
          </TourStep>
        </View>
  );

  const rosterPanel = (
        <TourStep target="roster-section">
        <View>
        <RosterSection
          canManage={canManage}
          publishCelebration={publishCelebration}
          rosterByDate={rosterByDate}
          scheduleLocations={scheduleLocations}
          handlePublishShift={handlePublishShift}
          handleUnpublishShift={handleUnpublishShift}
          onSetWeekStatus={handleSetWeekStatus}
          handleNotifyShift={handleNotifyShift}
          workers={workers}
          onMessagesSent={handleMessagesSent}
          onAddPhone={handleAddPhone}
          rowNotice={shiftRowNotice}
          onRemoveShift={handleRemoveShift}
          onLoadReplacements={loadReplacements}
          onChangePerson={handleChangePerson}
          rosterLoaded={rosterLoaded}
          rosterWritesSettled={rosterWritesSettled}
          staffingGaps={staffingGaps}
          demandTargets={demandTargets}
          templates={shiftTemplates}
          onSelectShiftForNotes={handleSelectShiftForNotes}
          renderShiftExtra={renderShiftClock}
          weekStart={planning.weekStart}
          onWeekStartChange={planning.chooseWeek}
        />
        <AttendancePanel attendance={attendance} workers={workers} names={attendanceNames} timeZone={attendanceZone} />
        </View>
        </TourStep>
  );

  return (
    <ErrorBoundary>
    <PageTitle title={t('nav.scheduler')} />
    <ThemedView style={styles.screenContainer}>
      <ConfettiBurst running={publishCelebration.confettiBurst} disabled={reduceMotionEnabled} />
      <TimezoneBar timeZone={getBusinessTimeZone(autoAssignLocation)} />
      <TourStep target="scheduler-sections">
      <SectionNav
        active={activeSection}
        onSelect={goToSection}
        done={{
          workers: workers.length > 0,
          templates: shiftTemplates.length > 0,
          forecast: demandTargets.length > 0,
          shifts: roster.length > 0,
        }}
        counts={{ workers: workers.length, templates: shiftTemplates.length, shifts: roster.length }}
      />
      </TourStep>
      <SyncStatusBar
        status={syncStatus.loading ? 'saving' : syncStatus.errors.length === 0 && lastSyncedAt ? 'saved' : 'idle'}
        lastSyncedAt={lastSyncedAt}
        onRetry={retrySync}
      />
      <ScrollView ref={scrollViewRef} contentContainerStyle={styles.container}>
        {/* Over the plan's people limit every step is read-only: said before a write is refused (F-10). */}
        <PlanLimitNotice reloadSignal={focusReloads} />
        {/* The paid-plan prompt sits where auto-assign is used. */}
        {activeSection === 'shifts' ? (
          <UpgradeBanner autoAssignUsesLeft={FREE_AUTO_ASSIGN_LIMIT - usageCount} reloadSignal={focusReloads} countryCode={firstCountry(locations)} />
        ) : null}

        <SyncNotice
          loading={syncStatus.loading}
          errors={syncStatus.errors}
          truncated={syncStatus.truncated}
          onRetry={retrySync}
        />

        {showSuccessFeedback && activatedThisVisit ? (
          <ThemedView style={[styles.banner, styles.bannerSuccess]} accessibilityLiveRegion="polite" testID="activation-banner">
            <ThemedText style={[styles.bannerText, { color: bannerSuccessTextColor }]}>
              {activationState.time_to_activation_ms !== null
                ? t('scheduler.activation.reachedIn', { n: String(Math.max(1, Math.round(activationState.time_to_activation_ms / 60000))) })
                : t('scheduler.activation.reached')}
            </ThemedText>
            <ThemedText
              onPress={dismissSuccessFeedback}
              accessibilityRole="button"
              accessibilityLabel={t('common.dismiss')}
              accessibilityHint={t('scheduler.activation.dismissHint')}
              style={styles.linkText}
            >
              {t('common.dismiss')}
            </ThemedText>
          </ThemedView>
        ) : null}

        {actionBanner ? (
          <ThemedView
            style={[
              styles.banner,
              actionBanner.type === 'success' && styles.bannerSuccess,
              actionBanner.type === 'error' && styles.bannerError,
            ]}
            accessibilityRole={actionBanner.type === 'error' ? 'alert' : undefined}
            accessibilityLiveRegion={actionBanner.type === 'error' ? 'assertive' : 'polite'}
            testID="scheduler-action-banner"
          >
            {/* [Finding 3] Use semantic text colours for success/error banners */}
            <ThemedText
              style={[
                styles.bannerText,
                actionBanner.type === 'success' && { color: bannerSuccessTextColor },
                actionBanner.type === 'error' && { color: bannerErrorTextColor },
              ]}
            >
              {actionBanner.message}
            </ThemedText>
          </ThemedView>
        ) : null}

        {activeSection === 'workers' ? (
        <View>
          <TourStep target="workers-section">
          <WorkerSection
            workers={workers}
            workersLoaded={workersLoaded}
            onRemoveWorker={handleRemoveWorker}
            workerRemoval={workerRemoval}
            onConfirmRemoval={() => { void confirmWorkerRemoval(); }}
            onCancelRemoval={cancelWorkerRemoval}
            formerWorkers={formerWorkers}
            onRestoreWorker={(id) => { void handleRestoreWorker(id); }}
            onEditWorker={handleEditWorker}
            editingWorkerId={editingWorkerId}
            onCancelEdit={cancelWorkerEdit}
            onRemoveAvailability={handleRemoveAvailability}
            workerForm={workerForm}
            updateWorkerField={updateWorkerField}
            handleAddWorker={handleAddWorker}
            workerError={workerError}
            workerSuccessMessage={workerSuccessMessage}
            availabilityForm={availabilityForm}
            updateAvailabilityField={updateAvailabilityField}
            handleAvailabilitySubmit={handleAvailabilitySubmit}
            availabilitySuccessPromptVisible={availabilitySuccessPromptVisible}
            setAvailabilitySuccessPromptVisible={setAvailabilitySuccessPromptVisible}
            availabilityError={availabilityError}
            scrollToShiftSection={scrollToShiftSection}
            router={router}
          />
          </TourStep>
          <ErrorBoundary>
            <SchedulerRequests
              accountId={accountId}
              workers={workers}
              formerWorkers={formerWorkers}
              shiftTemplates={shiftTemplates}
              rosterByDate={rosterByDate}
              scheduleLocations={scheduleLocations}
              onScheduleChanged={handleScheduleChanged}
            />
          </ErrorBoundary>
          <ErrorBoundary>
            <TeamTools accountId={accountId} workers={workers} onImported={retrySync} reloadSignal={scheduleChanges} shifts={dayShifts} onRemoveShift={handleRemoveShift} />
          </ErrorBoundary>
        </View>
        ) : null}

        {activeSection === 'forecast' ? (
        <View>
          <TourStep target="demand-section">
          <DemandSection
            fallbackMode={fallbackMode}
            setFallbackMode={setFallbackMode}
            fallbackForm={fallbackForm}
            updateFallbackField={updateFallbackField}
            handleFallbackSubmit={handleFallbackSubmit}
            fallbackError={fallbackError}
            fallbackMessage={fallbackMessage}
            targetForm={targetForm}
            updateTargetField={updateTargetField}
            handleTargetSubmit={handleTargetSubmit}
            targetError={targetError}
            forecastButtonLabel={forecastButtonLabel}
            forecastHelperText={forecastHelperText}
            forecastActionDisabled={forecastActionDisabled}
            runForecast={runForecast}
            forecastLocked={proLocks.forecast}
            baselineTargetsRef={baselineTargetsRef}
            demandTargets={demandTargets}
            onRemoveOverride={handleRemoveOverride}
            roster={roster}
            shiftTemplates={shiftTemplates}
            forecastError={forecastError}
            forecastModels={forecastModels}
            forecastNotices={forecastNotices}
            onBulkSave={handlePosTargetsGenerated}
            reloadSignal={focusReloads}
          />
          </TourStep>
          <ErrorBoundary>
            <PosUploadSection
              onUploadComplete={() => { void refreshPosSales(); }}
              locked={proLocks.pos}
            />
          </ErrorBoundary>
          {posSales.length > 0 ? (
            <ErrorBoundary>
              <ForecastEnhancementsCard
                sales={posSales}
                baseForecast={demandTargets}
                roster={roster}
                shiftTemplates={shiftTemplates}
              />
            </ErrorBoundary>
          ) : null}
        </View>
        ) : null}

        {activeSection === 'templates' ? (
        <View>
          <TourStep target="shift-templates-section">
          <ShiftTemplateSection
            part="templates"
            shiftTemplates={shiftTemplates}
            templatesLoaded={templatesLoaded}
            onRemoveTemplate={handleRemoveTemplate}
            onEditTemplate={handleEditTemplate}
            editingTemplateId={editingTemplateId}
            onCancelEdit={cancelTemplateEdit}
            templateForm={templateForm}
            updateTemplateField={updateTemplateField}
            handleAddTemplate={handleAddTemplate}
            templateError={templateError}
            templateSuccessMessage={templateSuccessMessage}
            shiftForm={shiftForm}
            updateShiftField={updateShiftField}
            handleShiftSubmit={handleShiftSubmit}
            shiftError={shiftError}
            handleAutoAssign={handleAutoAssign}
            applyAutoAssign={applyAutoAssign}
            dismissAutoAssign={dismissAutoAssign}
            autoAssignSuggestions={autoAssignSuggestions}
            autoAssignShortfalls={autoAssignShortfalls}
            autoAssignProof={autoAssignProof}
            autoAssignApplying={autoAssignApplying}
            workers={workers}
          />
          </TourStep>
          <ErrorBoundary>
            <PlaybookLibrary onImportTemplates={handleImportPlaybookTemplates} />
          </ErrorBoundary>
        </View>
        ) : null}

        {/* With shifts on the roster it comes first; an empty roster starts with the form. */}
        {activeSection === 'shifts' ? (
          <>
            {/* One week for the whole step: cards, list, calendar and the form's date (CHG-157). */}
            <WeekPicker weekStart={planning.weekStart} today={planning.today} onChange={planning.chooseWeek} />
            {roster.length > 0 ? <>{rosterPanel}{assignPanel}</> : <>{assignPanel}{rosterPanel}</>}
            {/* Business limits for auto-assign; the stricter of these and the law applies. */}
            <ErrorBoundary>
              <AdvancedControls location={autoAssignLocation} onSave={handleSaveBusinessLimits} />
            </ErrorBoundary>
          </>
        ) : null}

        <WellnessPrompt
          visible={promptVisible}
          minutesActive={minutesActive}
          onDismiss={dismissPrompt}
          onTakeBreak={acknowledgeBreak}
        />
      </ScrollView>
      <Modal
        visible={selectedShiftForNotes !== null}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setSelectedShiftForNotes(null)}
      >
        {selectedShiftForNotes ? (
          <View style={styles.notesModalBody}>
          <ShiftNotesPanel
            shiftId={selectedShiftForNotes.shiftId}
            workerName={selectedShiftForNotes.workerName}
            templateName={selectedShiftForNotes.templateName}
            date={selectedShiftForNotes.date}
            onClose={() => setSelectedShiftForNotes(null)}
          />
          {selectedShiftMessageContext ? (
            <ScrollView style={styles.notesModalMessages}>
              <ErrorBoundary>
                <ShiftMessagesPanel shiftId={selectedShiftForNotes.shiftId} {...selectedShiftMessageContext} />
              </ErrorBoundary>
            </ScrollView>
          ) : null}
          </View>
        ) : null}
      </Modal>
    </ThemedView>
    </ErrorBoundary>
  );
}

// ── Re-exports for backward compatibility with existing tests ─────────────────
export { defaultTimezoneOffsetMinutes, getWeekdayFromDate } from '@/utils/schedulerUtils';
export { findCoveringAvailability } from '@/utils/schedulerValidators';
export type { Worker } from '@/types/scheduler';
export type { ShiftTemplate } from '@/utils/schedulerMetrics';