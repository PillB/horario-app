/**
 * The messages still to send to staff (CHG-111): every queued, sending or
 * failed row of the message outbox from `fromWeek` on. The database writes them
 * when shifts are published or changed; this hook reads them again whenever the
 * roster changes (`rosterSignature`), so a publish shows its messages without
 * a separate refresh.
 *
 * `confirmSent` records a message as sent (the wa.me link, or told in person):
 * the row leaves the list at once and comes back if the server refuses, with
 * the server's sentence in `error`. `available: false` means the server has no
 * outbox yet (migration not applied); the roster then keeps its "told" button.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  confirmMessageSent,
  dismissMessage,
  fetchPendingMessages,
  type DbOutboxMessage,
} from '@/services/rosterService';

export type SendVia = 'whatsapp_link' | 'in_person';

export type OutboxActionResult = { success: true } | { success: false; error: string };

export function useMessageOutbox(fromWeek: string, rosterSignature: string) {
  const [messages, setMessages] = useState<DbOutboxMessage[]>([]);
  const [available, setAvailable] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const requestRef = useRef(0);

  const reload = useCallback(async () => {
    const request = ++requestRef.current;
    const result = await fetchPendingMessages(fromWeek);
    if (request !== requestRef.current) return;
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setMessages(result.messages);
    setAvailable(result.available);
    setTruncated(result.truncated);
    setError(null);
    setLoaded(true);
  }, [fromWeek]);

  useEffect(() => {
    void reload();
  }, [reload, rosterSignature]);

  useEffect(() => () => { requestRef.current += 1; }, []);

  /** Takes a message out of the list while its save runs; puts it back (and reloads) when refused. */
  const settle = useCallback(
    async (id: string, save: () => Promise<{ success: boolean; error?: string }>): Promise<OutboxActionResult> => {
      const removed = messages.find((m) => m.id === id);
      requestRef.current += 1; // a load in flight must not bring the row back
      setMessages((prev) => prev.filter((m) => m.id !== id));
      const result = await save();
      if (result.success) return { success: true };
      if (removed) setMessages((prev) => (prev.some((m) => m.id === id) ? prev : [...prev, removed]));
      void reload();
      return { success: false, error: result.error ?? '' };
    },
    [messages, reload],
  );

  const confirmSent = useCallback(
    (message: DbOutboxMessage, via: SendVia, text?: string) => settle(message.id, () => confirmMessageSent(message.id, via, text)),
    [settle],
  );

  const dismiss = useCallback((message: DbOutboxMessage) => settle(message.id, () => dismissMessage(message.id)), [settle]);

  return { messages, available, loaded, error, truncated, reload, confirmSent, dismiss };
}

export type MessageOutbox = ReturnType<typeof useMessageOutbox>;
