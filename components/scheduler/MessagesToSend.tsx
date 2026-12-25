/**
 * "Messages to send (N)" on the roster step, and the send controls each
 * message has there and on its shift's row (CHG-111).
 *
 * Sending with the WhatsApp link: "Send on WhatsApp" opens wa.me with the
 * person's phone and the message filled in; WhatsApp cannot tell the app that
 * the manager pressed send, so the row then asks "Did you send it?". "Yes,
 * sent" records it (and marks its shifts as told) in one request; "Not yet"
 * keeps it. "Told in person" records it without a message. A person without a
 * phone gets "Add a phone", which opens the team step with them in the form.
 * Messages are written in the app language (stated under the title).
 */
import React, { useCallback, useMemo, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { Colors, type ThemeColors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useMessageOutbox, type MessageOutbox, type SendVia } from '@/hooks/useMessageOutbox';
import type { DbOutboxMessage } from '@/services/rosterService';
import type { Worker } from '@/types/scheduler';
import type { Shift } from '@/utils/schedulerMetrics';
import { addDaysToKey } from '@/utils/dateKeys';
import { buildMessageText, payloadShifts } from '@/utils/messageText';
import { whatsAppChatLink } from '@/utils/workerContactValidation';
import { PublishConfirm } from './PublishConfirm';
import { TextActionButton } from './TextActionButton';

type T = (key: string, params?: Record<string, string>) => string;

/** The person a message is for; the id when they are not in the list (removed meanwhile). */
const nameOf = (workers: ReadonlyMap<string, Worker>, message: DbOutboxMessage): string => workers.get(message.workerId)?.name ?? '';

/**
 * True when one of the message's shifts (or, for a change, what the person was
 * told before) falls in [from, from + 6]. The roster's week can start on a
 * Sunday; the database groups by ISO week, so the list goes by the shift dates.
 */
export const messageInWeek = (message: DbOutboxMessage, from: string): boolean => {
  const to = addDaysToKey(from, 6);
  const dates = [...payloadShifts(message.payload).map((s) => s.date), message.payload.from?.date].filter((d): d is string => typeof d === 'string');
  return dates.some((d) => d >= from && d <= to);
};

/** The text a message sends, in the app language. */
export const messageTextFor = (message: DbOutboxMessage, workerName: string, t: T, langCode: string): string =>
  buildMessageText({ kind: message.kind, payload: message.payload, weekStart: message.weekStart, workerName, t, langCode });

/**
 * Which message is open in WhatsApp and waiting for "Did you send it?", and
 * the last outcome per message. Shared by the list and the shift rows, so the
 * question shows wherever the manager pressed.
 */
export function useOutboxSender(outbox: MessageOutbox, onSent?: () => void) {
  const { t } = useT();
  const [opened, setOpened] = useState<{ id: string; text: string } | null>(null);
  const [notice, setNotice] = useState<{ id: string; text: string; tone: 'error' | 'success' } | null>(null);

  const open = useCallback(
    async (message: DbOutboxMessage, phone: string, text: string) => {
      setNotice(null);
      setOpened({ id: message.id, text });
      try {
        await Linking.openURL(whatsAppChatLink(phone, text));
      } catch {
        // Nothing opened, so there is nothing to ask "Did you send it?" about.
        setOpened(null);
        setNotice({ id: message.id, text: t('outbox.openFailed'), tone: 'error' });
      }
    },
    [t],
  );

  const confirm = useCallback(
    async (message: DbOutboxMessage, via: SendVia, name: string, text?: string) => {
      setOpened(null);
      const result = await outbox.confirmSent(message, via, text);
      if (!result.success) {
        setNotice({ id: message.id, text: t('outbox.saveFailed', { error: result.error }), tone: 'error' });
        return;
      }
      setNotice({ id: message.id, text: t(via === 'in_person' ? 'outbox.told' : 'outbox.sent', { name }), tone: 'success' });
      onSent?.();
    },
    [onSent, outbox, t],
  );

  const dismiss = useCallback(
    async (message: DbOutboxMessage) => {
      const result = await outbox.dismiss(message);
      if (!result.success) setNotice({ id: message.id, text: t('outbox.saveFailed', { error: result.error }), tone: 'error' });
    },
    [outbox, t],
  );

  return { opened, notice, open, confirm, dismiss, cancel: () => setOpened(null) };
}

export type OutboxSender = ReturnType<typeof useOutboxSender>;

type ActionsProps = {
  message: DbOutboxMessage;
  workers: ReadonlyMap<string, Worker>;
  sender: OutboxSender;
  onAddPhone?: (workerId: string) => void;
  /** On a shift row: only the send button (or "Add a phone"); the list has every control. */
  compact?: boolean;
};

type Styles = ReturnType<typeof makeStyles>;

/** "Send on WhatsApp" when the person has a phone, else "Add a phone" (and, in the list, why). */
function SendOrAddPhone({ message, name, phone, text, sender, onAddPhone, compact, styles }: {
  message: DbOutboxMessage; name: string; phone: string | null; text: string; sender: OutboxSender;
  onAddPhone?: (workerId: string) => void; compact: boolean; styles: Styles;
}) {
  const { t } = useT();
  const suffix = compact ? '-row' : '';
  if (phone) {
    return (
      <TextActionButton
        label={t('outbox.send')}
        onPress={() => void sender.open(message, phone, text)}
        accessibilityLabel={t('outbox.sendA11y', { name })}
        accessibilityHint={t('outbox.sendHint', { name })}
        testID={`outbox-send-${message.id}${suffix}`}
      />
    );
  }
  return (
    <>
      {compact ? null : <ThemedText style={styles.muted}>{t('outbox.noPhone', { name })}</ThemedText>}
      {onAddPhone ? (
        <TextActionButton
          label={t('outbox.addPhone')}
          onPress={() => onAddPhone(message.workerId)}
          accessibilityLabel={t('outbox.addPhoneA11y', { name })}
          accessibilityHint={t('outbox.addPhoneHint', { name })}
          testID={`outbox-add-phone-${message.id}${suffix}`}
        />
      ) : null}
    </>
  );
}

/** The list's extra controls: told in person, and dismiss for a note. */
function ListControls({ message, name, sender }: { message: DbOutboxMessage; name: string; sender: OutboxSender }) {
  const { t } = useT();
  return (
    <>
      <TextActionButton
        label={t('outbox.toldInPerson')}
        onPress={() => void sender.confirm(message, 'in_person', name)}
        accessibilityLabel={t('outbox.toldInPersonA11y', { name })}
        accessibilityHint={t('outbox.toldInPersonHint', { name })}
        testID={`outbox-told-${message.id}`}
      />
      {message.kind === 'note' ? (
        <TextActionButton
          label={t('outbox.dismiss')}
          onPress={() => void sender.dismiss(message)}
          accessibilityLabel={t('outbox.dismiss')}
          accessibilityHint={t('outbox.dismissHint')}
          testID={`outbox-dismiss-${message.id}`}
        />
      ) : null}
    </>
  );
}

/** The last outcome for this message ("Sent to Ana.", or why it was not saved). */
function SenderNotice({ message, sender, styles }: { message: DbOutboxMessage; sender: OutboxSender; styles: Styles }) {
  const notice = sender.notice?.id === message.id ? sender.notice : null;
  if (!notice) return null;
  const isError = notice.tone === 'error';
  return (
    <ThemedText
      style={isError ? styles.error : styles.muted}
      accessibilityRole={isError ? 'alert' : 'text'}
      accessibilityLiveRegion="polite"
      testID={`outbox-notice-${message.id}`}
    >
      {notice.text}
    </ThemedText>
  );
}

/** The controls of one message: send / add a phone / told in person / dismiss, then "Did you send it?". */
export function OutboxMessageActions({ message, workers, sender, onAddPhone, compact = false }: ActionsProps) {
  const { t, langCode } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const name = nameOf(workers, message);
  const text = messageTextFor(message, name, t, langCode);

  if (sender.opened?.id === message.id) {
    const sentText = sender.opened.text;
    return (
      <PublishConfirm
        message={t('outbox.confirmQuestion', { name })}
        confirmLabel={t('outbox.confirmYes')}
        confirmHint={t('outbox.confirmYesHint')}
        cancelLabel={t('outbox.confirmNo')}
        cancelHint={t('outbox.confirmNoHint')}
        onConfirm={() => void sender.confirm(message, 'whatsapp_link', name, sentText)}
        onCancel={sender.cancel}
        testID={`outbox-confirm-${message.id}${compact ? '-row' : ''}`}
      />
    );
  }

  return (
    <View style={styles.actions}>
      <SendOrAddPhone
        message={message}
        name={name}
        phone={workers.get(message.workerId)?.phone ?? null}
        text={text}
        sender={sender}
        onAddPhone={onAddPhone}
        compact={compact}
        styles={styles}
      />
      {compact ? null : <ListControls message={message} name={name} sender={sender} />}
      <SenderNotice message={message} sender={sender} styles={styles} />
    </View>
  );
}

const ROW_KINDS = new Set(['shift_published', 'week_published', 'shift_changed']);

/**
 * The roster step's outbox wiring: the pending messages (reloaded when the
 * roster changes), the shared send state, the people by id and the message a
 * shift row sends (its publish or change message; notes and cancellations are
 * sent from the list).
 */
export function useRosterMessages(
  shifts: readonly (Shift & { worker?: Worker })[],
  workers: readonly Worker[] | undefined,
  fromWeek: string,
  onSent?: () => void,
  /**
   * Roster writes that have answered. The roster changes before its save is sent, so the
   * reload it starts can run before the database has written the messages; this reloads
   * once more after the answer (CHG-156: 15 published shifts showed "Messages to send (0)").
   */
  writesSettled = 0,
) {
  const signature = useMemo(
    () => `${writesSettled}#` + shifts.map((s) => `${s.id}:${s.status}:${s.notified ? 1 : 0}:${s.date}:${s.workerId}:${s.templateId}`).sort().join('|'),
    [shifts, writesSettled],
  );
  const outbox = useMessageOutbox(fromWeek, signature);
  const sender = useOutboxSender(outbox, onSent);
  const workersById = useMemo(() => {
    const map = new Map<string, Worker>();
    shifts.forEach((s) => { if (s.worker) map.set(s.workerId, s.worker); });
    (workers ?? []).forEach((w) => map.set(w.id, w));
    return map;
  }, [shifts, workers]);
  const messageForShift = useCallback(
    (shiftId: string): DbOutboxMessage | undefined => outbox.messages.find((m) => ROW_KINDS.has(m.kind) && m.rosterIds.includes(shiftId)),
    [outbox.messages],
  );
  return { outbox, sender, workersById, messageForShift };
}

/** One message in the list: who, what kind, its text on demand, and its controls. */
function MessageItem({ message, workers, sender, onAddPhone }: Omit<ActionsProps, 'compact'>) {
  const { t, langCode } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [showText, setShowText] = useState(false);
  const name = nameOf(workers, message);
  return (
    <View style={styles.item} testID={`outbox-message-${message.id}`}>
      <ThemedText style={styles.itemTitle}>{`${name} · ${t(`outbox.kind.${message.kind}`)}`}</ThemedText>
      {message.status === 'failed' ? (
        <ThemedText style={styles.error}>{t('outbox.failedStatus', { error: message.lastError ?? '' })}</ThemedText>
      ) : null}
      {message.status === 'sending' ? <ThemedText style={styles.muted}>{t('outbox.sending')}</ThemedText> : null}
      <TextActionButton
        label={showText ? t('outbox.hideText') : t('outbox.showText')}
        onPress={() => setShowText((v) => !v)}
        accessibilityLabel={showText ? t('outbox.hideText') : t('outbox.showText')}
        accessibilityHint={t('outbox.showTextHint')}
        testID={`outbox-toggle-text-${message.id}`}
      />
      {showText ? (
        <ThemedText style={styles.preview} selectable testID={`outbox-text-${message.id}`}>
          {messageTextFor(message, name, t, langCode)}
        </ThemedText>
      ) : null}
      <OutboxMessageActions message={message} workers={workers} sender={sender} onAddPhone={onAddPhone} />
    </View>
  );
}

type Props = {
  outbox: MessageOutbox;
  /** First day of the week the roster shows, 'YYYY-MM-DD'. */
  weekStart: string;
  workers: ReadonlyMap<string, Worker>;
  sender: OutboxSender;
  onAddPhone?: (workerId: string) => void;
};

export function MessagesToSend({ outbox, weekStart, workers, sender, onAddPhone }: Props) {
  const { t, locale } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const thisWeek = useMemo(() => outbox.messages.filter((m) => messageInWeek(m, weekStart)), [outbox.messages, weekStart]);
  if (!outbox.available) return null;
  const otherWeeks = outbox.messages.length - thisWeek.length;

  return (
    <View style={styles.card} accessibilityRole="summary" accessibilityLabel={t('outbox.regionA11y')} testID="messages-to-send">
      <ThemedText style={styles.title}>{t('outbox.title', { n: String(thisWeek.length) })}</ThemedText>
      <ThemedText style={styles.muted}>{t('outbox.intro')}</ThemedText>
      <ThemedText style={styles.muted}>{t('outbox.language', { lang: locale.meta.langNameNative })}</ThemedText>
      {outbox.error ? (
        <View style={styles.actions}>
          <ThemedText style={styles.error} accessibilityRole="alert">{t('outbox.loadFailed', { error: outbox.error })}</ThemedText>
          <TextActionButton
            label={t('outbox.retry')}
            onPress={() => void outbox.reload()}
            accessibilityLabel={t('outbox.retry')}
            accessibilityHint={t('outbox.retryHint')}
            testID="outbox-retry"
          />
        </View>
      ) : null}
      {!outbox.loaded && !outbox.error ? <ThemedText style={styles.muted}>{t('outbox.loading')}</ThemedText> : null}
      {outbox.loaded && thisWeek.length === 0 ? <ThemedText style={styles.muted}>{t('outbox.empty')}</ThemedText> : null}
      {thisWeek.map((message) => (
        <MessageItem key={message.id} message={message} workers={workers} sender={sender} onAddPhone={onAddPhone} />
      ))}
      {otherWeeks > 0 ? <ThemedText style={styles.muted}>{t('outbox.otherWeeks', { n: String(otherWeeks) })}</ThemedText> : null}
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: { gap: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, marginVertical: 8 },
    title: { fontWeight: '700', fontSize: 16 },
    item: { gap: 6, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
    itemTitle: { fontWeight: '600' },
    actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
    preview: { fontSize: 14, padding: 8, borderRadius: 8, backgroundColor: colors.surface },
    muted: { color: colors.textSecondary, fontSize: 14 },
    error: { color: colors.error, fontSize: 14 },
  });
