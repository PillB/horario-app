/**
 * The product is called Equipara (Pablo's pick, 2026-11-01; equipara.app and equipara.dev registered
 * 2026-12-12). "Horario" stays as the repository's internal name only (CHG-152). Before CHG-152 every
 * locale showed "Horario" as the brand, which is also the name of another company's scheduling
 * product at horario.app (setup finding HOR-03).
 *
 * In Spanish "horario" is also the ordinary word for a schedule, so three Spanish strings keep it as a
 * word, listed below by key with the reason. Any other "Horario" in a user-facing string fails here
 * with its locale and key.
 */
import { APP_NAME } from '@/components/PageTitle';
import { de } from '@/locales/de';
import { en } from '@/locales/en';
import { es } from '@/locales/es';
import { fr } from '@/locales/fr';
import { hi } from '@/locales/hi';
import { it as itLocale } from '@/locales/it';
import { sw } from '@/locales/sw';
import { tl } from '@/locales/tl';
import { zh } from '@/locales/zh';

const LOCALES: Record<string, unknown> = { en, es, de, fr, it: itLocale, zh, sw, tl, hi };

/** Spanish strings where "Horario" is the noun "schedule", not the brand. */
const SPANISH_WORD_USES: Record<string, string> = {
  'outbox.kind.week_published': 'Horario de la semana', // en: "Week schedule"
  'weekActions.share.title': 'Horario de la semana del {date}', // en: "Schedule for the week of {date}"
  'legal.privacy.data.schedule.title': 'Horario', // en: "Schedule"
};

function strings(value: unknown, prefix = ''): [string, string][] {
  if (typeof value === 'string') return [[prefix, value]];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => strings(v, prefix ? `${prefix}.${k}` : k));
}

describe('brand name', () => {
  it('is Equipara in the document title', () => {
    expect(APP_NAME).toBe('Equipara');
  });

  it.each(Object.keys(LOCALES))('%s: the app name is Equipara', (code) => {
    const appName = strings(LOCALES[code]).find(([key]) => key === 'auth.appName');
    expect(appName).toEqual(['auth.appName', 'Equipara']);
  });

  it.each(Object.keys(LOCALES))('%s: no user-facing string names the product Horario', (code) => {
    const offenders = strings(LOCALES[code])
      .filter(([, text]) => /\bHorario\b(?!s)/.test(text))
      .filter(([key, text]) => !(code === 'es' && SPANISH_WORD_USES[key] === text))
      .map(([key, text]) => `${code} ${key}: ${text.slice(0, 80)}`);
    expect(offenders).toEqual([]);
  });

  it('keeps the Spanish word uses where they are, so the exception list cannot go stale', () => {
    const found = Object.fromEntries(strings(es).filter(([key]) => key in SPANISH_WORD_USES));
    expect(found).toEqual(SPANISH_WORD_USES);
  });
});
