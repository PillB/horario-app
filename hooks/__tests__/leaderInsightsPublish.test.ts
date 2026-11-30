/**
 * The "publish pending drafts" recommendation names buttons that exist (CHG-110).
 * Before, it told the manager to "filter by Draft status, and bulk-publish", and
 * the app had neither a Draft filter nor a bulk publish. The labels are read
 * from each locale, so renaming a button without the text fails here; the
 * recommendation is a locale key, so a Spanish screen names the Spanish buttons.
 */
import { generateTacticalRecommendations, type InsightText } from '@/hooks/useLeaderInsights';
import type { SchedulerInsight } from '@/hooks/useSchedulerInsights';
import { en } from '@/locales/en';
import { es } from '@/locales/es';

const textIn = (locale: unknown, text: InsightText | undefined): string => {
  if (typeof text === 'string' || text === undefined) return text ?? '';
  const value = text.key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], locale);
  return typeof value === 'string' ? value : '';
};

const manyDrafts = { id: 'many-drafts', severity: 'warning', title: '', body: '', action: {}, impactEstimate: 'medium', impactPct: 30 } as unknown as SchedulerInsight;

describe('publish-drafts recommendation', () => {
  const rec = generateTacticalRecommendations([], [], [manyDrafts], 0).find((r) => r.id === 'tac-publish-drafts');
  const action = textIn(en, rec?.action);

  it('points to the real Publish and Share buttons of the week', () => {
    expect(action).toContain(`"${en.weekActions.publish_other.replace('{n}', 'N')}"`);
    expect(action).toContain(`"${en.weekActions.share.button}"`);
  });

  it('names the Spanish buttons in Spanish', () => {
    const spanish = textIn(es, rec?.action);
    expect(spanish).toContain(`"${es.weekActions.publish_other.replace('{n}', 'N')}"`);
    expect(spanish).toContain(`"${es.weekActions.share.button}"`);
    expect(textIn(es, rec?.title)).toBe('Publica los turnos en borrador pendientes');
  });

  it('no longer mentions a filter or a bulk-publish that do not exist', () => {
    expect(action).not.toMatch(/filter by Draft|bulk-publish/i);
  });
});
