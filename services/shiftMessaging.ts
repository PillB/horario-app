/**
 * shiftMessaging.ts — messages saved with a roster shift.
 *
 * A message is stored through the secure proxy (`sendShiftMessage` action,
 * table `shift_messages`, status `pending`). Nothing delivers it: there is no
 * push, SMS or email channel yet (docs/architecture/STATE_MACHINES.md §14), so
 * the UI calls this "saving a message", never "notifying" or "sending".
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
  /** Saved, not delivered: no channel exists yet. */
  status: 'pending';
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
export async function sendShiftMessage(msg: Omit<ShiftMessage, 'id' | 'createdAt' | 'status'>): Promise<ShiftMessage> {
  const saved = await saveShiftMessage(msg.shiftId, msg.body);
  if (!saved.success) {
    throw new Error(saved.error);
  }
  return {
    ...msg,
    id: saved.message.id,
    createdAt: new Date(saved.message.createdAt).getTime(),
    status: 'pending',
  };
}
