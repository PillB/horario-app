/**
 * The text a manager sends to staff (CHG-110). The expected texts are written
 * out by hand from the inputs; the labels come from the real English and
 * Spanish locale files, as the app shows them.
 */
import { en } from '@/locales/en';
import { es } from '@/locales/es';
import type { Worker } from '@/types/scheduler';
import type { BusinessLocation } from '@/utils/locationValidation';
import type { ShiftTemplate } from '@/utils/schedulerMetrics';
import { buildWeekShareText, dayLabel, whatsAppLink, type ShareShift } from '@/utils/weekShare';

const translator = (table: Record<string, unknown>) => (key: string, params: Record<string, string> = {}) => {
  const value = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], table);
  if (typeof value !== 'string') throw new Error(`missing locale key ${key}`);
  return value.replace(/\{(\w+)\}/g, (_, name: string) => params[name] ?? `{${name}}`);
};
const tEn = translator(en as unknown as Record<string, unknown>);
const tEs = translator(es as unknown as Record<string, unknown>);

const place = (id: string, name: string, timeZone: string): BusinessLocation => ({
  id, name, countryCode: 'PE', regionCode: null, cityCode: null, jurisdictionCode: 'PE', timeZone, industry: 'food_service',
  employerHeadcount: null, locationsCount: null, detectedHint: null, overrides: [], confirmedBy: 'u', confirmedAt: '2026-10-20T00:00:00Z',
});
const MIRAFLORES = place('00000000-0000-0000-0000-00000000a001', 'Miraflores', 'America/Lima');
const BARRANCO = place('00000000-0000-0000-0000-00000000a002', 'Barranco', 'America/Lima');
const MADRID = place('00000000-0000-0000-0000-00000000a003', 'Madrid', 'Europe/Madrid');

const worker = (id: string, name: string): Worker => ({ id, displayId: id, name, role: 'Cook', skills: [], availability: [] });
const ANA = worker('w1', 'Ana');
const BEN = worker('w2', 'Ben');
const MORNING: ShiftTemplate = { id: 't1', name: 'Morning', role: 'Cook', start: '08:00', end: '16:00', coverage: 1 };
const NIGHT: ShiftTemplate = { id: 't2', name: 'Night', role: 'Cook', start: '22:00', end: '06:00', coverage: 1 };

const s = (id: string, date: string, who: Worker, template: ShiftTemplate, status: 'Draft' | 'Published' = 'Published', location = ''): ShareShift => ({
  id, date, workerId: who.id, templateId: template.id, location, status, template, worker: who,
});

// Sunday 2026-11-29 to Saturday 2026-12-05.
const WEEK = '2026-11-29';

describe('buildWeekShareText', () => {
  it('lists the published shifts of the week by day, earliest first, with the place and zone once', () => {
    const result = buildWeekShareText({
      weekStart: WEEK,
      locations: [MIRAFLORES],
      t: tEn,
      langCode: 'en',
      shifts: [
        s('a', '2026-11-30', BEN, NIGHT),
        s('b', '2026-11-30', ANA, MORNING),
        s('c', '2026-12-02', ANA, MORNING, 'Draft'),
        s('d', '2026-12-05', BEN, MORNING),
        // Outside the week: the Sunday after and the Saturday before.
        s('e', '2026-12-06', ANA, MORNING),
        s('f', '2026-11-28', ANA, MORNING),
      ],
    });
    expect(result.text).toBe(
      [
        'Schedule for the week of Sunday, November 29',
        'Miraflores',
        'Times in America/Lima',
        '',
        'Monday, November 30',
        '• Ana · Morning · 08:00–16:00',
        '• Ben · Night · 22:00–06:00 (ends next day)',
        '',
        'Saturday, December 5',
        '• Ben · Morning · 08:00–16:00',
      ].join('\n'),
    );
    expect(result).toMatchObject({ shared: 3, draftsLeftOut: 1 });
  });

  it('names the place on each line when the week spans places, and says times are local when it spans zones', () => {
    const result = buildWeekShareText({
      weekStart: WEEK,
      locations: [BARRANCO, MADRID],
      t: tEn,
      langCode: 'en',
      shifts: [s('a', '2026-11-30', ANA, MORNING, 'Published', BARRANCO.id), s('b', '2026-11-30', BEN, MORNING, 'Published', MADRID.id)],
    });
    expect(result.text.split('\n')).toEqual([
      'Schedule for the week of Sunday, November 29',
      'Times are local to each location',
      '',
      'Monday, November 30',
      '• Ana · Morning · 08:00–16:00 · Barranco',
      '• Ben · Morning · 08:00–16:00 · Madrid',
    ]);
  });

  it('is written in Spanish for a Spanish-speaking manager (Peru launch)', () => {
    const result = buildWeekShareText({ weekStart: WEEK, locations: [MIRAFLORES], t: tEs, langCode: 'es', shifts: [s('a', '2026-12-01', ANA, NIGHT)] });
    expect(result.text.split('\n')).toEqual([
      'Horario de la semana del domingo, 29 de noviembre',
      'Miraflores',
      'Horas en America/Lima',
      '',
      'martes, 1 de diciembre',
      '• Ana · Night · 22:00–06:00 (termina al día siguiente)',
    ]);
  });

  it('says so when nothing of the week is published, and counts the drafts left out', () => {
    const result = buildWeekShareText({ weekStart: WEEK, locations: [], t: tEn, langCode: 'en', shifts: [s('a', '2026-11-30', ANA, MORNING, 'Draft')] });
    expect(result.text.split('\n')).toEqual(['Schedule for the week of Sunday, November 29', '', 'No published shifts this week yet.']);
    expect(result).toMatchObject({ shared: 0, draftsLeftOut: 1 });
  });

  it('never prints a location id, but keeps old free-text places', () => {
    const result = buildWeekShareText({
      weekStart: WEEK,
      locations: [BARRANCO, MADRID],
      t: tEn,
      langCode: 'en',
      shifts: [s('a', '2026-11-30', ANA, MORNING, 'Published', '00000000-0000-0000-0000-00000000dead'), s('b', '2026-11-30', BEN, MORNING, 'Published', 'Main Floor')],
    });
    expect(result.text).not.toMatch(/dead/);
    expect(result.text).toContain('• Ben · Morning · 08:00–16:00 · Main Floor');
    expect(result.text).toContain('• Ana · Morning · 08:00–16:00\n');
  });
});

describe('dayLabel and whatsAppLink', () => {
  it('reads a date key as that calendar day whatever the device zone (UTC formatting)', () => {
    // 2026-03-08 is a Sunday everywhere; a device in UTC-10 must not show Saturday.
    expect(dayLabel('2026-03-08', 'en')).toBe('Sunday, March 8');
  });

  it('encodes the whole text, line breaks and accents included', () => {
    expect(whatsAppLink('Hola María\n• 08:00–16:00')).toBe('https://wa.me/?text=Hola%20Mar%C3%ADa%0A%E2%80%A2%2008%3A00%E2%80%9316%3A00');
  });
});
