/**
 * shiftMessaging.ts — messages saved with a roster shift.
 *
 * A note is queued through the secure proxy (`sendShiftMessage` action, the
 * database function enqueue_note, table `message_outbox`, kind `note`, status
 * `queued`; CHG-111). It reaches the person when the manager sends it from
 * "Messages to send" on the roster step (a wa.me link), so the notes UI says
 * "save", and the outbox says "send".
 *
 * Removed in CHG-110 (red team M1): `getShiftMessages`, which read Supabase
 * REST directly with the anon key and bypassed the proxy, and `claimCoverage`,
 * which posted to a route that does not exist. Neither had a caller; the
 * panel lists messages with `fetchShiftMessages` (services/rosterService.ts).
 * The author is the session's user, recorded by the server; the client no
 * longer sends a placeholder derived from the anon key.
 *
 * Never import server-only modules here; this runs on the client.
 */

import { saveShiftMessage } from './rosterService';

// ─── Core Types ───────────────────────────────────────────────────────────────

export type ShiftMessage = {
  id: string;
  shiftId: string;
  templateId?: string;
  date: string;
  role: string;
  type: 'broadcast' | 'coverage_request' | 'swap_request';
  body: string;
  createdAt: number;
  /** Queued in the message outbox until the manager sends it (CHG-111). */
  status: 'queued';
};

/** A preset message. `labelKey` / `bodyKey` are locale keys; the body is saved in the manager's language. */
export type MessageTemplate = {
  id: string;
  labelKey: string;
  bodyKey: string;
  type: ShiftMessage['type'];
};

// ─── Preset Templates ─────────────────────────────────────────────────────────

const template = (id: string, name: string, type: ShiftMessage['type']): MessageTemplate => ({
  id,
  labelKey: `shiftMessages.template.${name}.label`,
  bodyKey: `shiftMessages.template.${name}.body`,
  type,
});

export const PRESET_TEMPLATES: readonly MessageTemplate[] = [
  template('tpl_need_replacement', 'needReplacement', 'coverage_request'),
  template('tpl_shift_available', 'shiftAvailable', 'broadcast'),
  template('tpl_urgent_coverage', 'urgentCoverage', 'coverage_request'),
  template('tpl_reminder_tomorrow', 'reminderTomorrow', 'broadcast'),
  template('tpl_schedule_change', 'scheduleChange', 'broadcast'),
  template('tpl_replacement_confirmed', 'replacementConfirmed', 'broadcast'),
];

export const templateById = (id: string): MessageTemplate | undefined => PRESET_TEMPLATES.find((t) => t.id === id);

// ─── sendShiftMessage ─────────────────────────────────────────────────────────

/**
 * Saves a message with the shift through the secure proxy. Resolves with the
 * stored message (server id and time); rejects with the server's error text.
 */
export async function sendShiftMessage(msg: Omit<ShiftMessage, 'id' | 'createdAt' | 'status'>, messageId?: string): Promise<ShiftMessage> {
  const saved = await saveShiftMessage(msg.shiftId, msg.body, messageId);
  if (!saved.success) {
    throw new Error(saved.error);
  }
  return {
    ...msg,
    id: saved.message.id,
    createdAt: new Date(saved.message.createdAt).getTime(),
    status: 'queued',
  };
}
