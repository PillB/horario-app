/**
 * Content that was English on every screen now follows the language (CHG-110):
 * the playbook library (what an import saves as template names and roles), and
 * the sales-adjusted forecast reasons. English stays exactly as it was.
 */
import { localizePlaybooks, PLAYBOOKS } from '@/components/scheduler/PlaybookLibrary';
import { reasonText } from '@/components/scheduler/ForecastEnhancementsCard';
import { en } from '@/locales/en';
import { es } from '@/locales/es';
import { applyForecastEnhancements } from '@/services/forecastEngine';
import { formatMessage } from '@/utils/serverErrors';

/** t() over a locale, as useLocale resolves it: '' for a missing key. */
const tFor = (...locales: unknown[]) => (key: string, params?: Record<string, string>): string => {
  for (const locale of locales) {
    const value = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], locale);
    if (typeof value === 'string') return formatMessage(value, params);
  }
  return '';
};
const tEn = tFor(en);
const tEs = tFor(es, en);

describe('playbook library', () => {
  it('keeps every English title, name and role as written in the source', () => {
    expect(localizePlaybooks(PLAYBOOKS, tEn)).toEqual(PLAYBOOKS);
  });

  it('gives every playbook and template a Spanish text, so an import saves Spanish names and roles', () => {
    const spanish = localizePlaybooks(PLAYBOOKS, tFor(es));
    const untranslated = spanish.flatMap((pb) => [
      ...(pb.title ? [] : [`${pb.id}.title`]),
      ...(pb.description ? [] : [`${pb.id}.description`]),
      ...pb.templates.flatMap((tpl) => ['name', 'role', 'description'].filter((f) => !tpl[f as 'name']).map((f) => `${tpl.id}.${f}`)),
    ]);
    expect(untranslated).toEqual([]);
    const first = spanish[0].templates[0];
    expect({ name: first.name, role: first.role }).toEqual({ name: 'Preparación de mañana', role: 'Cocina' });
  });
});

describe('sales-adjusted forecast reasons', () => {
  const sales = Array.from({ length: 21 }, (_, i) => ({
    date: `2026-01-${String(i + 1).padStart(2, '0')}`,
    revenue: 1000 + 40 * i + (i % 7 === 5 ? 600 : 0),
    covers: null,
  }));
  const hours = Object.fromEntries(sales.map((s) => [s.date, 24]));
  const [rec] = applyForecastEnhancements([{ date: '2026-01-24', role: 'Cook', required: 3 }], sales, hours);

  it('renders each locale key in English exactly as the English reason', () => {
    expect(rec.reasonKeys.map((reason) => tEn(reason.key, reason.params))).toEqual(rec.reasons);
    expect(rec.reasonKeys.length).toBeGreaterThanOrEqual(4);
  });

  it('says the reasons in Spanish, with the weekday in Spanish', () => {
    expect(reasonText({ key: 'forecastReasons.seasonalityAverage', params: { day: 'Mon' } }, tEs)).toBe('Estacionalidad (Lun): ×1,00 (día promedio).');
    for (const reason of rec.reasonKeys) {
      const text = reasonText(reason, tEs);
      expect(text).not.toBe(tEn(reason.key, reason.params));
      expect(text).not.toMatch(/\{\w+\}/);
    }
  });
});
