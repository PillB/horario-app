/**
 * The text of one outbox message (CHG-111). The database stores what happened
 * (message_outbox.payload: the shifts as published, what the person was told
 * before a change, a note's text); the words are chosen when the message is
 * sent, in the language of whoever sends it: the app language for a manager
 * sending a wa.me link (the person's own language is not stored yet), Spanish
 * for an automatic provider (server/messaging/dispatcher.ts). Pure: no clock,
 * no device zone (dates are calendar keys, read in UTC like utils/weekShare.ts).
 *
 * Times are the templates' wall-clock times in the location's zone, printed as
 * stored; an end at or before the start ends the next day and says so.
 */
import { dayLabel } from '@/utils/weekShare';

export type OutboxKind = 'shift_published' | 'week_published' | 'shift_changed' | 'shift_cancelled' | 'note';

export const OUTBOX_KINDS: readonly OutboxKind[] = ['shift_published', 'week_published', 'shift_changed', 'shift_cancelled', 'note'];

/** One shift as the database snapshot names it (private.outbox_shift_json). */
export type OutboxShift = {
  id?: string;
  date: string;
  templateId?: string;
  templateName?: string;
  start?: string;
  end?: string;
  locationName?: string;
};

export type OutboxPayload = { shifts?: OutboxShift[]; from?: OutboxShift; text?: string };

export type Translate = (key: string, params?: Record<string, string>) => string;

export type MessageTextInput = {
  kind: OutboxKind;
  payload: OutboxPayload;
  /** The message's ISO week (Monday, 'YYYY-MM-DD'). */
  weekStart: string;
  workerName: string;
  t: Translate;
  /** BCP 47 language for day names. */
  langCode: string;
};

const isShift = (value: unknown): value is OutboxShift =>
  typeof value === 'object' && value !== null && typeof (value as OutboxShift).date === 'string';

/** The shifts of a payload read defensively: a row is data from the database, not trusted to be well formed. */
export const payloadShifts = (payload: OutboxPayload): OutboxShift[] =>
  Array.isArray(payload.shifts) ? payload.shifts.filter(isShift) : [];

/** "Monday, March 2 · 08:00–16:00 (ends next day) · AM · Downtown" */
export function shiftLine(shift: OutboxShift, t: Translate, langCode: string): string {
  const start = shift.start ?? '';
  const end = shift.end ?? '';
  const overnight = start !== '' && end !== '' && end <= start;
  const times = start && end ? `${start}–${end}${overnight ? ` ${t('outbox.text.nextDay')}` : ''}` : '';
  return [dayLabel(shift.date, langCode), times, shift.templateName ?? '', shift.locationName ?? ''].filter(Boolean).join(' · ');
}

/** The first word of the name: messages greet people the way a manager would. */
const greetingName = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

const bulletList = (shifts: OutboxShift[], t: Translate, langCode: string): string[] =>
  shifts.slice().sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? '').localeCompare(b.start ?? '')).map((s) => `• ${shiftLine(s, t, langCode)}`);

export function buildMessageText({ kind, payload, weekStart, workerName, t, langCode }: MessageTextInput): string {
  const name = greetingName(workerName);
  const shifts = payloadShifts(payload);
  switch (kind) {
    case 'week_published':
      return [t('outbox.text.week_published', { name, date: dayLabel(weekStart, langCode) }), ...bulletList(shifts, t, langCode)].join('\n');
    case 'shift_changed': {
      const lines = [t('outbox.text.shift_changed', { name })];
      if (isShift(payload.from)) lines.push(t('outbox.text.before', { shift: shiftLine(payload.from, t, langCode) }));
      if (shifts[0]) lines.push(t('outbox.text.now', { shift: shiftLine(shifts[0], t, langCode) }));
      return lines.join('\n');
    }
    case 'shift_cancelled':
      return [t(shifts.length > 1 ? 'outbox.text.shifts_cancelled' : 'outbox.text.shift_cancelled', { name }), ...bulletList(shifts, t, langCode)].join('\n');
    case 'note':
      return [t('outbox.text.note', { name }), ...bulletList(shifts, t, langCode), '', typeof payload.text === 'string' ? payload.text : ''].join('\n').trim();
    default:
      return [t('outbox.text.shift_published', { name }), ...bulletList(shifts, t, langCode)].join('\n');
  }
}

/** A `t` over a locale object (the server has no React context). Missing keys read as ''. */
export function translatorFor(locale: Record<string, unknown>): Translate {
  return (key, params) => {
    const value = key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), locale);
    if (typeof value !== 'string') return '';
    return params ? value.replace(/\{(\w+)\}/g, (whole, k: string) => params[k] ?? whole) : value;
  };
}
