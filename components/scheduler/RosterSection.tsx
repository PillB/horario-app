import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  View,
  Pressable,
  StyleSheet,
  Modal,
  Platform,
  SafeAreaView,
} from 'react-native';
import { ThemedText } from '@/components/ThemedText';
import { type Shift, type ShiftTemplate } from '@/utils/schedulerMetrics';
import { type Worker } from '@/types/scheduler';
import { type DemandForecast } from '@/services/demandForecast';
import { SectionCard } from './SectionCard';
import { WeekCalendar } from './WeekCalendar';
import { TextActionButton } from './TextActionButton';
import { CompliancePanel } from './CompliancePanel';
import { DemandFitCard } from './DemandFitCard';
import { LaborCostCard } from './LaborCostCard';
import { ConfirmRemoveButton } from './ConfirmRemoveButton';
import { PublishConfirm } from './PublishConfirm';
import { WeekActions } from './WeekActions';
import { ChangePersonSlot } from './ChangePerson';
import type { ReplacementLoad } from '@/hooks/useChangePerson';
import { useWeekHolidays } from '@/hooks/useWeekHolidays';
import { MessagesToSend, OutboxMessageActions, useRosterMessages, type OutboxSender } from './MessagesToSend';
import type { DbOutboxMessage } from '@/services/rosterService';
import { needsConfirm, publishCheckMessage, shiftPublishCheck, shiftsInWeek } from '@/utils/weekPublish';
import { useCompliance } from '@/hooks/useCompliance';
import type { BusinessLocation } from '@/utils/locationValidation';
import { addDaysToKey, isoWeekDates, todayKey } from '@/utils/dateKeys';
import { useT } from '@/contexts/LocaleContext';
import { Colors, brand, type ThemeColors } from '@/constants/Colors';
import { useColorScheme } from '@/hooks/useColorScheme';

type RosterShift = Shift & { template?: ShiftTemplate; worker?: Worker };
type StaffingGap = DemandForecast & { scheduled: number; gap: number };

type ViewMode = 'list' | 'calendar';

type Props = {
  /** The week's labor cost card (CHG-124) is for managers only; hidden until known. */
  canManage?: boolean;
  /** Roster writes that have answered (CHG-156): the messages reload after each one. */
  rosterWritesSettled?: number;
  publishCelebration: { badgeVisible: boolean; confettiBurst: boolean };
  rosterByDate: Record<string, RosterShift[]>;
  handlePublishShift: (shiftId: string) => void;
  handleUnpublishShift: (shiftId: string) => void;
  handleNotifyShift: (shiftId: string) => void;
  /** Why the last Publish of a shift was refused; shown under that shift's buttons. */
  rowNotice?: { shiftId: string; message: string } | null;
  onRemoveShift?: (shiftId: string) => void;
  /** False until the stored roster has loaded: the empty note waits for it. */
  rosterLoaded?: boolean;
  onSelectShiftForNotes?: (shift: RosterShift) => void;
  /**
   * The Monday of the week every card, the list and the calendar show (CHG-157),
   * chosen in the step's week picker. Without it the section keeps its own, from this week.
   */
  weekStart?: string;
  onWeekStartChange?: (weekStart: string) => void;
  staffingGaps: StaffingGap[];
  /** Demand targets and templates, for staffing against demand (CHG-142). */
  demandTargets?: readonly DemandForecast[];
  templates?: readonly ShiftTemplate[];
  /** Stored business locations, for labor-rule checks of the visible week. */
  scheduleLocations?: { locations: BusinessLocation[]; loaded: boolean };
  /** The team (with phones), for the messages to send (CHG-111). */
  workers?: Worker[];
  /** A message was recorded as sent: the roster reloads its "told" flags. */
  onMessagesSent?: () => void;
  /** Opens the team step with this person in the form, to add a phone. */
  onAddPhone?: (workerId: string) => void;
  /** Publishes or unpublishes shifts of one week in one request (CHG-110). */
  onSetWeekStatus?: (ids: string[], status: 'Draft' | 'Published', weekStart: string) => Promise<{ success: boolean; error?: string }>;
  /** "Change person" under each listed shift, for managers (CHG-158); both or neither. */
  onLoadReplacements?: (shift: Shift) => Promise<ReplacementLoad>;
  onChangePerson?: (shiftId: string, workerId: string) => Promise<{ success: boolean }>;
  /** Extra controls under a listed shift's buttons (attendance clock, CHG-111). */
  renderShiftExtra?: (shift: RosterShift) => React.ReactNode;
};

type RowStyles = ReturnType<typeof makeLocalStyles>;

/**
 * Publish / unpublish, send the shift's message, remove: the buttons under one
 * shift of the list. A published shift with a message waiting shows "Send on
 * WhatsApp" (or "Add a phone"); without one (already told, or no outbox on the
 * server yet) the plain "told" button stays (CHG-111).
 */
const ShiftRowActions = ({
  shift, local, onPublish, onUnpublish, onNotify, onRemove, message, workers, sender, onAddPhone,
}: {
  shift: RosterShift;
  local: RowStyles;
  onPublish: (shift: RosterShift) => void;
  onUnpublish: (shiftId: string) => void;
  onNotify: (shiftId: string) => void;
  onRemove?: (shiftId: string) => void;
  message: DbOutboxMessage | undefined;
  workers: ReadonlyMap<string, Worker>;
  sender: OutboxSender;
  onAddPhone?: (workerId: string) => void;
}) => {
  const { t } = useT();
  const who = shift.worker?.name ?? shift.workerId;
  const button = (label: string, a11y: string, hint: string, onPress: () => void, testID: string) => (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${a11y}: ${who}, ${shift.date}`}
      accessibilityHint={hint}
      style={({ pressed }) => [local.actionBtn, pressed && local.pressed]}
      testID={testID}
    >
      <ThemedText style={local.actionBtnText}>{label}</ThemedText>
    </Pressable>
  );
  const published = shift.status !== 'Draft';
  return (
    <View style={local.actionRow}>
      {published
        ? button(t('common.unpublish'), t('scheduler.roster.unpublishA11y'), t('scheduler.roster.unpublishHint'), () => onUnpublish(shift.id), `unpublish-shift-${shift.id}`)
        : button(t('common.publish'), t('scheduler.roster.publishA11y'), t('scheduler.roster.publishHint'), () => onPublish(shift), `publish-shift-${shift.id}`)}
      {published && message ? (
        <OutboxMessageActions message={message} workers={workers} sender={sender} onAddPhone={onAddPhone} compact />
      ) : null}
      {published && !message && !shift.notified
        ? button(t('common.notify'), t('scheduler.roster.notifyA11y'), t('scheduler.roster.notifyHint'), () => onNotify(shift.id), `notify-shift-${shift.id}`)
        : null}
      {onRemove ? (
        <ConfirmRemoveButton
          onConfirm={() => onRemove(shift.id)}
          accessibilityLabel={t('scheduler.remove.shiftA11y', { name: who, date: shift.date })}
          accessibilityHint={t('scheduler.remove.shiftHint')}
          testID={`remove-shift-${shift.id}`}
        />
      ) : null}
    </View>
  );
};



/** Shifts the list view shows before "Show all". */
const LIST_PREVIEW_COUNT = 6;

const NO_LOCATIONS = { locations: [] as BusinessLocation[], loaded: false };


/**
 * The reason a shift could not be published, under its buttons (F-9, CHG-109): the
 * screen's banner sits at the top, out of view in a long list, and hides after a
 * few seconds. Renders nothing for other rows.
 */
const ShiftRowNoticeText = ({
  notice,
  shiftId,
  color,
}: {
  notice: Props['rowNotice'];
  shiftId: string;
  color: string;
}) =>
  notice && notice.shiftId === shiftId ? (
    <ThemedText
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      style={[rowNoticeStyles.text, { color }]}
      testID={`shift-row-notice-${shiftId}`}
    >
      {notice.message}
    </ThemedText>
  ) : null;

/**
 * "Labor rule check: 1 violation(s). Publish anyway?" under the shift whose
 * Publish is waiting for an answer (CHG-110). Renders nothing for other rows.
 */
const ShiftPublishQuestion = ({
  pending,
  shiftId,
  onConfirm,
  onCancel,
}: {
  pending: { shiftId: string; message: string } | null;
  shiftId: string;
  onConfirm: (shiftId: string) => void;
  onCancel: () => void;
}) => {
  const { t } = useT();
  if (!pending || pending.shiftId !== shiftId) return null;
  return (
    <PublishConfirm
      message={pending.message}
      confirmLabel={t('weekActions.confirm.publishAnyway')}
      confirmHint={t('weekActions.confirm.publishAnywayHint')}
      cancelLabel={t('weekActions.confirm.review')}
      cancelHint={t('weekActions.confirm.reviewHint')}
      onConfirm={() => onConfirm(shiftId)}
      onCancel={onCancel}
      testID={`publish-confirm-${shiftId}`}
    />
  );
};

/** What the screen puts under a listed shift's buttons (CHG-111); nothing without a renderer. */
const ShiftExtra = ({ render, shift }: { render?: Props['renderShiftExtra']; shift: RosterShift }) => (render ? <>{render(shift)}</> : null);

/** While the share text is open it is what Print prints, not the calendar (one print region at a time). */
const calendarPrintId = (shareOpen: boolean): string | undefined => (shareOpen ? undefined : 'print-region');

const rowNoticeStyles = StyleSheet.create({ text: { fontSize: 13, lineHeight: 19, marginTop: 6 } });

/** By day, then start time, then name: the order a manager reads a week in (CHG-157). */
const sortByDayAndStart = (shifts: readonly RosterShift[]): RosterShift[] =>
  [...shifts].sort((a, b) =>
    a.date.localeCompare(b.date)
    || (a.template?.start ?? '').localeCompare(b.template?.start ?? '')
    || (a.worker?.name ?? '').localeCompare(b.worker?.name ?? ''));

/** Monday of the current week (weeks run Monday to Sunday everywhere, CHG-111). */
const currentWeekStartKey = (): string => isoWeekDates(todayKey())[0];

/** The week the parent chose, or the section's own from this week when it chose none. */
const useWeekState = (weekStart: string | undefined, onChange: ((week: string) => void) | undefined): [string, (week: string) => void] => {
  const [own, setOwn] = useState(currentWeekStartKey);
  return [weekStart ?? own, onChange ?? setOwn];
};

const makeLocalStyles = (colors: ThemeColors, isDark: boolean) =>
  StyleSheet.create({
    positiveBadge: {
      backgroundColor: colors.successSurface,
    },
    securedDot: {
      backgroundColor: colors.success,
    },
    badgeText: {
      color: colors.success,
    },
    draftStatus: {
      color: colors.warning,
    },
    publishedStatus: {
      color: isDark ? colors.tint : brand.primaryDeep,
    },
    actionChipText: {
      color: Colors.light.surface,
      fontSize: 13,
      fontWeight: '600',
    },
    disabledChipText: {
      color: isDark ? Colors.dark.textTertiary : Colors.light.textTertiary,
      fontSize: 13,
      fontWeight: '600',
    },
    mutedText: {
      color: colors.textSecondary,
    },
    statusPill: {
      backgroundColor: isDark ? colors.surfaceRaised : Colors.light.surface,
      borderRadius: 8,
      paddingHorizontal: 8,
      paddingVertical: 4,
      alignItems: 'flex-end',
    },
    statusPillText: {
      color: colors.text,
    },
    shiftRow: {
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
      justifyContent: 'space-between' as const,
      paddingVertical: 8,
      minHeight: 44,
    },
    shiftRowLeft: {
      flex: 1,
      gap: 2,
    },
    shiftWorkerName: {
      fontSize: 14,
      fontWeight: '600' as const,
      color: colors.text,
    },
    shiftTime: {
      fontSize: 12,
      color: colors.textSecondary,
    },
    listItem: {
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      paddingBottom: 8,
    },
    actionRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    actionBtn: {
      borderWidth: 1,
      borderColor: colors.tint,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 4,
      minHeight: 32,
      justifyContent: 'center',
    },
    actionBtnText: {
      color: colors.tintText,
      fontSize: 13,
      fontWeight: '600',
    },
    pressed: {
      opacity: 0.7,
    },
    ghostNameBar: {
      backgroundColor: isDark ? Colors.dark.border : Colors.light.border,
    },
    ghostTimeBar: {
      backgroundColor: isDark ? Colors.dark.border : Colors.light.border,
    },
    // View toggle row
    toggleRow: {
      flexDirection: 'row',
      marginBottom: 12,
      borderRadius: 8,
      overflow: 'hidden',
      borderWidth: 1,
      borderColor: colors.border,
      alignSelf: 'flex-start',
    },
    toggleBtn: {
      paddingHorizontal: 16,
      paddingVertical: 8,
      backgroundColor: isDark ? colors.surfaceRaised : Colors.light.surface,
    },
    toggleBtnActive: {
      backgroundColor: brand.primaryDark,
    },
    toggleBtnText: {
      fontSize: 14,
      fontWeight: '500',
      color: colors.text,
    },
    toggleBtnTextActive: {
      color: Colors.light.surface,
      fontWeight: '600',
    },
    // Maximize modal
    modalOverlay: {
      flex: 1,
      backgroundColor: isDark ? Colors.dark.background : Colors.light.background,
    },
    modalHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    closeBtn: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 8,
      backgroundColor: colors.surfaceRaised,
    },
    closeBtnText: {
      color: colors.text,
      fontSize: 14,
      fontWeight: '600',
    },
    modalBody: {
      flex: 1,
    },
    // Web portal fullscreen overlay
    webOverlay: {
      position: 'absolute' as const,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: isDark ? Colors.dark.background : Colors.light.background,
      zIndex: 9999,
    },
    webOverlayHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    webOverlayBody: {
      flex: 1,
    },
    printRegion: {
      flex: 1,
    },
  });

// Web-only portal component
type WebPortalProps = {
  children: React.ReactNode;
};

const WebFullscreenPortal: React.FC<WebPortalProps> = ({ children }) => {
  const [mounted, setMounted] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // Guard: must be web platform AND document must exist (SSR safety)
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;

    const div = document.createElement('div');
    div.style.position = 'fixed';
    div.style.top = '0';
    div.style.left = '0';
    div.style.right = '0';
    div.style.bottom = '0';
    div.style.zIndex = '9999';
    document.body.appendChild(div);
    containerRef.current = div;
    setMounted(true);

    return () => {
      if (div.parentNode) {
        div.parentNode.removeChild(div);
      }
      containerRef.current = null;
    };
  }, []);

  // SSR / non-web: never render portal
  if (Platform.OS !== 'web') return null;

  // Not yet mounted or document unavailable (SSR)
  if (!mounted || !containerRef.current) return null;

  // Guard: document must be available before requiring react-dom
  if (typeof document === 'undefined') return null;

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- web-only, must not load on native
    const ReactDOM = require('react-dom') as typeof import('react-dom');
    return ReactDOM.createPortal(children, containerRef.current);
  } catch {
    return null;
  }
};

// Print style injector (web only)
const usePrintStyles = (enabled: boolean) => {
  useEffect(() => {
    // Guard: must be web platform AND document must exist (SSR safety)
    if (!enabled || Platform.OS !== 'web' || typeof document === 'undefined') return;

    const styleEl = document.createElement('style');
    styleEl.setAttribute('data-horario-print', 'roster');
    styleEl.textContent = `
      @media print {
        body * { visibility: hidden !important; }
        #print-region, #print-region * { visibility: visible !important; }
        #print-region { position: absolute; left: 0; top: 0; width: 100%; }
      }
    `;
    document.head.appendChild(styleEl);

    return () => {
      if (styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
      }
    };
  }, [enabled]);
};

export const RosterSection = ({
  canManage,
  rosterWritesSettled,
  publishCelebration,
  rosterByDate,
  handlePublishShift,
  handleUnpublishShift,
  handleNotifyShift,
  rowNotice,
  onRemoveShift,
  rosterLoaded = true,
  onSelectShiftForNotes,
  weekStart,
  onWeekStartChange,
  staffingGaps,
  demandTargets,
  templates,
  scheduleLocations = NO_LOCATIONS,
  onSetWeekStatus,
  renderShiftExtra,
  workers,
  onMessagesSent,
  onAddPhone,
  onLoadReplacements,
  onChangePerson,
}: Props) => {
  const { t } = useT();
  const colorScheme = useColorScheme();
  const isDark = colorScheme === 'dark';
  const colors = Colors[colorScheme ?? 'light'];
  const local = makeLocalStyles(colors, isDark);

  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [showAllShifts, setShowAllShifts] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  // One week for every card, the list and the calendar (CHG-157); the screen's
  // week picker owns it, else this section does.
  const [weekStartKey, setWeekStartKey] = useWeekState(weekStart, onWeekStartChange);

  const allShifts = useMemo(() => Object.values(rosterByDate).flat(), [rosterByDate]);
  const compliance = useCompliance({
    shifts: allShifts,
    locations: scheduleLocations.locations,
    locationsLoaded: scheduleLocations.loaded,
    weekStart: weekStartKey,
  });
  const weekShifts = useMemo(() => shiftsInWeek(allShifts, weekStartKey), [allShifts, weekStartKey]);
  const holidays = useWeekHolidays(scheduleLocations.locations, weekStartKey);
  // The list is the chosen week, by day and start time (before CHG-157 it was the
  // next shifts from today, whatever week the cards above showed).
  const weekList = useMemo(() => sortByDayAndStart(weekShifts), [weekShifts]);
  const listedShifts = showAllShifts ? weekList : weekList.slice(0, LIST_PREVIEW_COUNT);

  // Messages to staff (CHG-111): from last week on, reloaded when the roster changes.
  const { outbox, sender, workersById, messageForShift } = useRosterMessages(allShifts, workers, addDaysToKey(currentWeekStartKey(), -7), onMessagesSent, rosterWritesSettled);
  // While the share text is open it is the page's print region, not the calendar.
  const [shareOpen, setShareOpen] = useState(false);
  // A single Publish the labor-rule check has doubts about waits for "Publish anyway" (CHG-110).
  const [pendingPublish, setPendingPublish] = useState<{ shiftId: string; message: string } | null>(null);
  const requestPublish = (shift: RosterShift) => {
    const check = shiftPublishCheck(shift, allShifts, scheduleLocations.locations, scheduleLocations.loaded);
    if (needsConfirm(check)) setPendingPublish({ shiftId: shift.id, message: publishCheckMessage(check, t) });
    else handlePublishShift(shift.id);
  };
  const confirmPublish = (shiftId: string) => {
    setPendingPublish(null);
    handlePublishShift(shiftId);
  };

  // Aggregate staffing gaps into a per-date coverage map for the calendar
  const coverageByDate = useMemo(() => {
    const result: Record<string, { scheduled: number; required: number }> = {};
    staffingGaps.forEach((gap) => {
      const existing = result[gap.date];
      if (!existing) {
        result[gap.date] = { scheduled: gap.scheduled, required: gap.required };
      } else {
        result[gap.date] = {
          scheduled: existing.scheduled + gap.scheduled,
          required: existing.required + gap.required,
        };
      }
    });
    return result;
  }, [staffingGaps]);

  // Inject print styles on web
  usePrintStyles(Platform.OS === 'web');

  const handleMaximize = () => setIsMaximized(true);
  const handleCloseMaximize = () => setIsMaximized(false);

  const calendarContent = (
    <View style={local.printRegion} nativeID={calendarPrintId(shareOpen)}>
      <WeekCalendar
        rosterByDate={rosterByDate}
        coverageByDate={coverageByDate}
        onMaximize={handleMaximize}
        weekStartKey={weekStartKey}
        onWeekStartChange={setWeekStartKey}
        shiftMarkers={compliance.markers}
        holidays={holidays}
      />
    </View>
  );

  const fullscreenContent = (
    <>
      <View style={local.modalHeader}>
        <Pressable
          onPress={handleCloseMaximize}
          style={local.closeBtn}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
        >
          <ThemedText style={local.closeBtnText}>{t('common.close')}</ThemedText>
        </Pressable>
      </View>
      <View style={local.modalBody}>
        {calendarContent}
      </View>
    </>
  );

  return (
    <SectionCard title={t('scheduler.roster.sectionTitle')}>
      {/* View mode toggle */}
      <View
        style={local.toggleRow}
        accessibilityRole="radiogroup"
        accessibilityLabel={t('scheduler.roster.viewModeA11y')}
      >
        <Pressable
          style={[local.toggleBtn, viewMode === 'list' && local.toggleBtnActive]}
          onPress={() => setViewMode('list')}
          accessibilityRole="radio"
          aria-checked={viewMode === 'list'}
          accessibilityLabel={t('scheduler.roster.listView')}
          accessibilityHint={t('scheduler.roster.listViewHint')}
          testID="roster-view-list"
        >
          <ThemedText
            style={[local.toggleBtnText, viewMode === 'list' && local.toggleBtnTextActive]}
          >
            {t('scheduler.roster.listView')}
          </ThemedText>
        </Pressable>
        <Pressable
          style={[local.toggleBtn, viewMode === 'calendar' && local.toggleBtnActive]}
          onPress={() => setViewMode('calendar')}
          accessibilityRole="radio"
          aria-checked={viewMode === 'calendar'}
          accessibilityLabel={t('scheduler.roster.calendarView')}
          accessibilityHint={t('scheduler.roster.calendarViewHint')}
          testID="roster-view-calendar"
        >
          <ThemedText
            style={[local.toggleBtnText, viewMode === 'calendar' && local.toggleBtnTextActive]}
          >
            {t('scheduler.roster.calendarView')}
          </ThemedText>
        </Pressable>
      </View>

      <CompliancePanel result={compliance} weekStart={weekStartKey} />

      <LaborCostCard
        visible={canManage}
        shifts={weekShifts}
        locations={scheduleLocations.locations}
        locationsLoaded={scheduleLocations.loaded}
        weekStart={weekStartKey}
      />

      <DemandFitCard
        visible={canManage}
        targets={demandTargets}
        shifts={weekShifts}
        templates={templates}
        weekStart={weekStartKey}
      />

      <WeekActions
        weekStart={weekStartKey}
        shifts={weekShifts}
        compliance={compliance}
        locations={scheduleLocations.locations}
        onSetWeekStatus={onSetWeekStatus}
        onShareOpenChange={setShareOpen}
      />

      <MessagesToSend outbox={outbox} weekStart={weekStartKey} workers={workersById} sender={sender} onAddPhone={onAddPhone} />

      {viewMode === 'calendar' ? (
        <>
          {calendarContent}

          {/* Maximized / fullscreen overlay */}
          {isMaximized && Platform.OS === 'web' ? (
            <WebFullscreenPortal>
              <View style={local.webOverlay}>
                <View style={local.webOverlayHeader}>
                  <Pressable
                    onPress={handleCloseMaximize}
                    style={local.closeBtn}
                    accessibilityRole="button"
                    accessibilityLabel={t('common.close')}
                  >
                    <ThemedText style={local.closeBtnText}>{t('common.close')}</ThemedText>
                  </Pressable>
                </View>
                <View style={local.webOverlayBody}>
                  {calendarContent}
                </View>
              </View>
            </WebFullscreenPortal>
          ) : isMaximized ? (
            <Modal
              visible={isMaximized}
              animationType="slide"
              onRequestClose={handleCloseMaximize}
              statusBarTranslucent
            >
              <SafeAreaView style={local.modalOverlay}>
                {fullscreenContent}
              </SafeAreaView>
            </Modal>
          ) : null}
        </>
      ) : (
        /* List view — the next shifts, with publish / notify / remove */
        <>
          {rosterLoaded && weekList.length === 0 ? (
            <ThemedText style={local.mutedText}>{t('weekPicker.listEmpty')}</ThemedText>
          ) : null}
          {listedShifts.map((shift) => (
            <View key={shift.id} style={local.listItem}>
              <Pressable
                onPress={() => onSelectShiftForNotes?.(shift)}
                accessibilityRole="button"
                // The name comes from the row's text (person, template, date, status); the hint says
                // what pressing does. A fixed label hid the row's words (WCAG 2.5.3, CHG-163).
                accessibilityHint={t('shiftNotes.openNotes')}
              >
                <View style={local.shiftRow}>
                  <View style={local.shiftRowLeft}>
                    <ThemedText style={local.shiftWorkerName}>
                      {shift.worker?.name ?? t('scheduler.roster.unassigned')}
                    </ThemedText>
                    <ThemedText style={[local.shiftTime, local.mutedText]}>
                      {shift.template?.name ? `${shift.template.name} · ${shift.date}` : shift.date}
                    </ThemedText>
                  </View>
                  <View style={local.statusPill}>
                    <ThemedText
                      style={[
                        local.statusPillText,
                        shift.status === 'Draft' ? local.draftStatus : local.publishedStatus,
                      ]}
                    >
                      {shift.status === 'Draft'
                        ? t('common.draft')
                        : shift.notified
                          ? `${t('common.published')} · ${t('common.notified')}`
                          : t('common.published')}
                    </ThemedText>
                  </View>
                </View>
              </Pressable>
              <ShiftRowActions
                shift={shift}
                local={local}
                onPublish={requestPublish}
                onUnpublish={handleUnpublishShift}
                onNotify={handleNotifyShift}
                onRemove={onRemoveShift}
                message={messageForShift(shift.id)}
                workers={workersById}
                sender={sender}
                onAddPhone={onAddPhone}
              />
              <ChangePersonSlot canManage={canManage} shift={shift} onLoad={onLoadReplacements} onChange={onChangePerson} />
              <ShiftExtra render={renderShiftExtra} shift={shift} />
              <ShiftPublishQuestion pending={pendingPublish} shiftId={shift.id} onConfirm={confirmPublish} onCancel={() => setPendingPublish(null)} />
              <ShiftRowNoticeText notice={rowNotice} shiftId={shift.id} color={colors.error} />
            </View>
          ))}
          {weekList.length > LIST_PREVIEW_COUNT ? (
            <TextActionButton
              label={showAllShifts ? t('scheduler.roster.showFewer') : t('weekPicker.showAllWeek', { n: String(weekList.length) })}
              onPress={() => setShowAllShifts((value) => !value)}
              accessibilityLabel={showAllShifts ? t('scheduler.roster.showFewer') : t('weekPicker.showAllWeek', { n: String(weekList.length) })}
              accessibilityHint={t('scheduler.roster.showAllHint')}
              testID="roster-show-all"
            />
          ) : null}
        </>
      )}
    </SectionCard>
  );
};