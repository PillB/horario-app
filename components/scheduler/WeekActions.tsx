/**
 * Publish, unpublish and share the roster week on screen (CHG-110).
 *
 * Publish week sends the week's draft shifts in one request (all or none). If
 * the labor-rule check of the week found violations, or some shifts could not
 * be checked, it asks first and names the counts; the manager may publish
 * anyway (a finding can be an accepted premium or a consent the app does not
 * know about). Share week builds a plain-text schedule of the week's published
 * shifts: the system share sheet where there is one, else the text is copied,
 * with a WhatsApp link and Print next to it.
 *
 * After a publish it says how many days the team has before the week starts
 * (CHG-141), so the first win names what it gives the staff. That time is
 * called time to plan only when it reaches the posting habit's notice goal;
 * shorter notice is stated as a plain count of days.
 */
import React, { useMemo, useState } from 'react';
import { Linking, Platform, Pressable, Share, StyleSheet, View, type StyleProp, type TextStyle } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { Colors, brand, type ThemeColors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import type { ComplianceResult } from '@/hooks/useCompliance';
import { useColorScheme } from '@/hooks/useColorScheme';
import { getBusinessTimeZone } from '@/utils/businessTimeZone';
import { daysBetweenKeys, todayKey } from '@/utils/dateKeys';
import type { BusinessLocation } from '@/utils/locationValidation';
import { noticeGoalFor } from '@/utils/postingHabit';
import { needsConfirm, publishCheckMessage, weekPublishCheck } from '@/utils/weekPublish';
import { buildWeekShareText, whatsAppLink, type ShareShift, type WeekShare } from '@/utils/weekShare';
import { PublishConfirm } from './PublishConfirm';
import { TextActionButton } from './TextActionButton';

type Status = 'Draft' | 'Published';
type T = (key: string, params?: Record<string, string>) => string;

type Props = {
  weekStart: string;
  /** The shifts of the visible week only. */
  shifts: readonly ShareShift[];
  compliance: ComplianceResult;
  locations: readonly BusinessLocation[];
  onSetWeekStatus?: (ids: string[], status: Status, weekStart: string) => Promise<{ success: boolean; error?: string }>;
  /** Told when the share text opens or closes: while open it is what Print prints. */
  onShareOpenChange?: (open: boolean) => void;
  /** Fixed "today" (YYYY-MM-DD) for tests; the business zone's date otherwise. */
  today?: string;
};

type Pending = { status: Status; ids: string[]; message: string } | null;
/** The week published from this screen. Its days are counted on each render, so a screen left open past midnight counts from the new day; translated when shown. */
type PublishNote = { weekStart: string } | null;
type Delivery = 'shared' | 'copied' | 'copyFailed' | 'cancelled';

type WebNavigator = { share?: (data: { text: string }) => Promise<void>; clipboard?: { writeText: (text: string) => Promise<void> } };
const webNavigator = (): WebNavigator | null => (typeof navigator === 'undefined' ? null : (navigator as unknown as WebNavigator));

export const copyText = async (text: string): Promise<Delivery> => {
  try {
    await webNavigator()?.clipboard?.writeText(text);
    return webNavigator()?.clipboard ? 'copied' : 'copyFailed';
  } catch {
    return 'copyFailed';
  }
};

/** The system share sheet (native, or the Web Share API), else a copy to the clipboard. */
export const deliverText = async (text: string): Promise<Delivery> => {
  if (Platform.OS !== 'web') {
    // A share sheet that fails to open leaves the text on screen to select and copy.
    const result = await Share.share({ message: text }).catch(() => null);
    return result && result.action !== Share.dismissedAction ? 'shared' : 'cancelled';
  }
  const share = webNavigator()?.share;
  if (share) {
    try {
      await share.call(navigator, { text });
      return 'shared';
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return 'cancelled';
    }
  }
  return copyText(text);
};

const DELIVERY_NOTICE: Partial<Record<Delivery, string>> = { copied: 'weekActions.share.copied', copyFailed: 'weekActions.share.copyFailed' };

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    box: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 12, gap: 8, marginBottom: 12 },
    title: { fontSize: 14, fontWeight: '600', color: colors.text },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    primary: { backgroundColor: brand.primaryDark, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, minHeight: 36, justifyContent: 'center' },
    primaryText: { color: Colors.light.surface, fontSize: 14, fontWeight: '600' },
    disabled: { opacity: 0.5 },
    pressed: { opacity: 0.7 },
    muted: { fontSize: 13, lineHeight: 19, color: colors.textSecondary },
    error: { fontSize: 13, lineHeight: 19, color: colors.error },
    note: { fontSize: 13, lineHeight: 19, color: colors.text },
    preview: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 10 },
    previewText: { fontSize: 13, lineHeight: 19, color: colors.text, fontFamily: Platform.OS === 'web' ? 'monospace' : undefined },
  });

/**
 * Whole days between today and the first day of the week, in calendar days of
 * the business zone (CHG-141). Null once the week has started: there is no
 * notice left to name.
 */
export const noticeDaysBefore = (weekStart: string, today: string): number | null => {
  const days = daysBetweenKeys(today, weekStart);
  return days > 0 ? days : null;
};

/**
 * The notice the posting habit asks for (utils/postingHabit.ts noticeGoalFor):
 * a week, or the law's notice when longer, or a fair-workweek notice that may
 * cover the business. Below it, the days are no head start to point out.
 */
export const planningNoticeDays = (locations: readonly BusinessLocation[]): number => {
  const goal = noticeGoalFor(locations);
  return Math.max(goal.days, goal.ifCoveredDays ?? 0);
};

/** "Time to plan" at or above the notice goal; below it, only how many days are left. */
const noticeText = (t: T, days: number | null, goalDays: number): string => {
  if (days === null) return '';
  if (days >= goalDays) return t('weekActions.notice', { n: String(days) });
  return days === 1 ? t('weekActions.daysLeft_one') : t('weekActions.daysLeft_other', { n: String(days) });
};

/** The fixed day of a test, or today in the first location's business zone, as the Home habit counts it. */
const todayIn = (today: string | undefined, locations: readonly BusinessLocation[]): string =>
  today ?? todayKey(getBusinessTimeZone(locations[0] ?? null));

/** The note of the visible week only: another week was published at another time. */
const noteFor = (note: PublishNote, weekStart: string, today: string): number | null =>
  (note && note.weekStart === weekStart ? noticeDaysBefore(weekStart, today) : null);

const PublishNoteLine = ({ text, style }: { text: string; style: StyleProp<TextStyle> }) =>
  text ? <ThemedText style={style} testID="week-notice">{text}</ThemedText> : null;

const publishLabel = (t: T, n: number) => (n === 1 ? t('weekActions.publish_one') : t('weekActions.publish_other', { n: String(n) }));

const publishButtonLabel = (t: T, drafts: number, checking: boolean, busy: boolean): string => {
  if (busy) return t('weekActions.working');
  return checking ? t('weekActions.checking') : publishLabel(t, drafts);
};

/** The text, what was left out, and the WhatsApp / Print / Copy / Close row. */
const SharePanel = ({ share, notice, onClose, styles, t }: { share: WeekShare; notice: string; onClose: () => void; styles: ReturnType<typeof makeStyles>; t: T }) => {
  const [copyNotice, setCopyNotice] = useState('');
  const isWeb = Platform.OS === 'web';
  return (
    <View style={styles.box} testID="week-share-panel">
      <ThemedText style={styles.muted}>{t('weekActions.share.onlyPublished')}</ThemedText>
      {share.draftsLeftOut > 0 ? <ThemedText style={styles.muted}>{t('weekActions.share.draftsLeftOut', { n: String(share.draftsLeftOut) })}</ThemedText> : null}
      {notice || copyNotice ? (
        <ThemedText accessibilityRole="alert" style={styles.muted} testID="week-share-notice">{copyNotice || notice}</ThemedText>
      ) : null}
      <View style={styles.preview} nativeID="print-region" accessibilityLabel={t('weekActions.share.previewA11y')}>
        <ThemedText selectable style={styles.previewText} testID="week-share-text">{share.text}</ThemedText>
      </View>
      <View style={styles.row}>
        <TextActionButton
          label={t('weekActions.share.whatsapp')}
          onPress={() => void Linking.openURL(whatsAppLink(share.text))}
          accessibilityLabel={t('weekActions.share.whatsapp')}
          accessibilityHint={t('weekActions.share.whatsappHint')}
          testID="week-share-whatsapp"
        />
        <TextActionButton
          label={t('weekActions.share.copy')}
          onPress={() => void copyText(share.text).then((d) => setCopyNotice(t(DELIVERY_NOTICE[d] ?? 'weekActions.share.copied')))}
          accessibilityLabel={t('weekActions.share.copy')}
          accessibilityHint={t('weekActions.share.copyHint')}
          testID="week-share-copy"
        />
        {isWeb ? (
          <TextActionButton
            label={t('weekActions.share.print')}
            onPress={() => window.print()}
            accessibilityLabel={t('weekActions.share.print')}
            accessibilityHint={t('weekActions.share.printHint')}
            testID="week-share-print"
          />
        ) : null}
        <TextActionButton
          label={t('weekActions.share.close')}
          onPress={onClose}
          accessibilityLabel={t('weekActions.share.close')}
          accessibilityHint={t('weekActions.share.closeHint')}
          testID="week-share-close"
        />
      </View>
    </View>
  );
};

export const WeekActions = ({ weekStart, shifts, compliance, locations, onSetWeekStatus, onShareOpenChange, today }: Props) => {
  const { t, langCode } = useT();
  const styles = makeStyles(Colors[useColorScheme() ?? 'light']);
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState<PublishNote>(null);
  const goalDays = useMemo(() => planningNoticeDays(locations), [locations]);
  const [share, setShare] = useState<{ share: WeekShare; notice: string } | null>(null);

  const draftIds = shifts.filter((s) => s.status === 'Draft').map((s) => s.id);
  const publishedIds = shifts.filter((s) => s.status === 'Published').map((s) => s.id);
  const checking = compliance.status === 'loading';

  const run = async (status: Status, ids: string[]) => {
    setPending(null);
    if (!onSetWeekStatus) return;
    setBusy(true);
    const result = await onSetWeekStatus(ids, status, weekStart);
    setBusy(false);
    setError(result.success ? '' : result.error ?? '');
    if (!result.success || status !== 'Published') { setNote(null); return; }
    setNote({ weekStart });
  };

  const askPublish = () => {
    const check = weekPublishCheck(compliance, draftIds);
    if (needsConfirm(check)) setPending({ status: 'Published', ids: draftIds, message: publishCheckMessage(check, t) });
    else void run('Published', draftIds);
  };

  const askUnpublish = () => setPending({ status: 'Draft', ids: publishedIds, message: t('weekActions.confirm.unpublish', { n: String(publishedIds.length) }) });

  const openShare = async () => {
    const built = buildWeekShareText({ weekStart, shifts, locations, t, langCode });
    setShare({ share: built, notice: '' });
    onShareOpenChange?.(true);
    if (built.shared === 0) return;
    const delivered = await deliverText(built.text);
    const key = DELIVERY_NOTICE[delivered];
    if (key) setShare({ share: built, notice: t(key) });
  };

  const closeShare = () => {
    setShare(null);
    onShareOpenChange?.(false);
  };

  const publishDisabled = busy || checking || draftIds.length === 0 || !onSetWeekStatus;
  return (
    <View style={styles.box} accessibilityLabel={t('weekActions.regionA11y')} testID="week-actions">
      <ThemedText style={styles.title}>{t('weekActions.title', { date: weekStart })}</ThemedText>
      <View style={styles.row}>
        {draftIds.length > 0 ? (
          <Pressable
            onPress={askPublish}
            disabled={publishDisabled}
            accessibilityRole="button"
            accessibilityState={{ disabled: publishDisabled }}
            accessibilityLabel={publishButtonLabel(t, draftIds.length, checking, busy)}
            accessibilityHint={t('weekActions.publishHint')}
            style={({ pressed }) => [styles.primary, publishDisabled && styles.disabled, pressed && styles.pressed]}
            testID="week-publish"
          >
            <ThemedText style={styles.primaryText}>{publishButtonLabel(t, draftIds.length, checking, busy)}</ThemedText>
          </Pressable>
        ) : (
          <ThemedText style={styles.muted}>{t(shifts.length === 0 ? 'weekActions.noShifts' : 'weekActions.noDrafts')}</ThemedText>
        )}
        <TextActionButton
          label={t('weekActions.share.button')}
          onPress={() => void openShare()}
          accessibilityLabel={t('weekActions.share.button')}
          accessibilityHint={t('weekActions.share.buttonHint')}
          testID="week-share"
        />
        {publishedIds.length > 0 && onSetWeekStatus ? (
          <TextActionButton
            label={t('weekActions.unpublish', { n: String(publishedIds.length) })}
            onPress={askUnpublish}
            accessibilityLabel={t('weekActions.unpublish', { n: String(publishedIds.length) })}
            accessibilityHint={t('weekActions.unpublishHint')}
            testID="week-unpublish"
          />
        ) : null}
      </View>
      {pending ? (
        <PublishConfirm
          message={pending.message}
          confirmLabel={pending.status === 'Published' ? t('weekActions.confirm.publishAnyway') : t('weekActions.confirm.unpublishConfirm')}
          confirmHint={pending.status === 'Published' ? t('weekActions.confirm.publishAnywayHint') : t('weekActions.confirm.unpublishConfirmHint')}
          cancelLabel={t('weekActions.confirm.review')}
          cancelHint={t('weekActions.confirm.reviewHint')}
          onConfirm={() => void run(pending.status, pending.ids)}
          onCancel={() => setPending(null)}
          testID="week-confirm"
        />
      ) : null}
      <PublishNoteLine text={noticeText(t, noteFor(note, weekStart, todayIn(today, locations)), goalDays)} style={styles.note} />
      {error ? <ThemedText accessibilityRole="alert" style={styles.error} testID="week-error">{error}</ThemedText> : null}
      {share ? <SharePanel share={share.share} notice={share.notice} onClose={closeShare} styles={styles} t={t} /> : null}
    </View>
  );
};
