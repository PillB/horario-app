/**
 * The text of each outbox message (CHG-111), in English and Spanish. The
 * expected strings are written out by hand (2099-03-02 is a Monday); the
 * payloads have the shape private.outbox_shift_json writes.
 */
import { en } from '@/locales/en';
import { es } from '@/locales/es';
import { buildMessageText, payloadShifts, translatorFor, type OutboxKind, type OutboxPayload } from '@/utils/messageText';

const tEn = translatorFor(en as unknown as Record<string, unknown>);
const tEs = translatorFor(es as unknown as Record<string, unknown>);

const am = { id: 's1', date: '2099-03-02', templateName: 'AM', start: '08:00', end: '16:00', locationName: 'Centro' };
const night = { id: 's2', date: '2099-03-03', templateName: 'Night', start: '22:00', end: '06:00', locationName: '' };

const text = (kind: OutboxKind, payload: OutboxPayload, lang: 'en' | 'es' = 'en') =>
  buildMessageText({ kind, payload, weekStart: '2099-03-02', workerName: 'Ana Torres', t: lang === 'en' ? tEn : tEs, langCode: lang });

describe('buildMessageText', () => {
  it('a new shift, greeting by first name, with day, times, template and place', () => {
    expect(text('shift_published', { shifts: [am] })).toBe('Hi Ana, you have a new shift:\n• Monday, March 2 · 08:00–16:00 · AM · Centro');
  });

  it('a week, shifts in date order, an overnight shift marked', () => {
    expect(text('week_published', { shifts: [night, am] })).toBe(
      'Hi Ana, these are your shifts for the week of Monday, March 2:\n' +
        '• Monday, March 2 · 08:00–16:00 · AM · Centro\n' +
        '• Tuesday, March 3 · 22:00–06:00 (ends next day) · Night',
    );
  });

  it('a change says what was told before and what it is now', () => {
    expect(text('shift_changed', { from: am, shifts: [{ ...am, date: '2099-03-05' }] })).toBe(
      'Hi Ana, your shift changed.\nBefore: Monday, March 2 · 08:00–16:00 · AM · Centro\nNow: Thursday, March 5 · 08:00–16:00 · AM · Centro',
    );
  });

  it('one cancelled shift and several', () => {
    expect(text('shift_cancelled', { shifts: [am] })).toBe('Hi Ana, this shift is cancelled:\n• Monday, March 2 · 08:00–16:00 · AM · Centro');
    expect(text('shift_cancelled', { shifts: [am, night] }).split('\n')[0]).toBe('Hi Ana, these shifts are cancelled:');
  });

  it('a note names the shift and then the note', () => {
    expect(text('note', { text: 'Bring the keys', shifts: [am] })).toBe(
      'Hi Ana, a note about your shift:\n• Monday, March 2 · 08:00–16:00 · AM · Centro\n\nBring the keys',
    );
  });

  it('writes Spanish (tú, Latin American) when the app is in Spanish', () => {
    expect(text('week_published', { shifts: [am, night] }, 'es')).toBe(
      'Hola, Ana. Estos son tus turnos de la semana del lunes, 2 de marzo:\n' +
        '• lunes, 2 de marzo · 08:00–16:00 · AM · Centro\n' +
        '• martes, 3 de marzo · 22:00–06:00 (termina al día siguiente) · Night',
    );
    expect(text('shift_changed', { from: am, shifts: [night] }, 'es')).toBe(
      'Hola, Ana. Tu turno cambió.\nAntes: lunes, 2 de marzo · 08:00–16:00 · AM · Centro\nAhora: martes, 3 de marzo · 22:00–06:00 (termina al día siguiente) · Night',
    );
  });

  it('reads a malformed payload without throwing: entries without a date are left out', () => {
    const payload = { shifts: [am, { templateName: 'x' }, null, 'junk'] } as unknown as OutboxPayload;
    expect(payloadShifts(payload)).toEqual([am]);
    expect(text('shift_published', { shifts: 'nope' } as unknown as OutboxPayload)).toBe('Hi Ana, you have a new shift:');
  });
});

describe('translatorFor', () => {
  it('fills parameters and answers "" for a missing key', () => {
    expect(tEn('outbox.title', { n: '3' })).toBe('Messages to send (3)');
    expect(tEn('outbox.nothing.here')).toBe('');
  });

  it('has every message key in both languages', () => {
    const keys = ['shift_published', 'week_published', 'shift_changed', 'shift_cancelled', 'shifts_cancelled', 'note', 'before', 'now', 'nextDay'];
    const missing = keys.flatMap((k) => [['en', tEn], ['es', tEs]].filter(([, t]) => (t as typeof tEn)(`outbox.text.${k}`) === '').map(([lang]) => `${lang}:${k}`));
    expect(missing).toEqual([]);
  });
});
