/**
 * The "publish pending drafts" recommendation names buttons that exist (CHG-110).
 * Before, it told the manager to "filter by Draft status, and bulk-publish", and
 * the app had neither a Draft filter nor a bulk publish. The labels are read
 * from the English locale, so renaming a button without the text fails here.
 */
import { generateTacticalRecommendations } from '@/hooks/useLeaderInsights';
import type { SchedulerInsight } from '@/hooks/useSchedulerInsights';
import { en } from '@/locales/en';

const manyDrafts = { id: 'many-drafts', severity: 'warning', title: '', body: '', action: {}, impactEstimate: 'medium', impactPct: 30 } as unknown as SchedulerInsight;

describe('publish-drafts recommendation', () => {
  const action = generateTacticalRecommendations([], [], [manyDrafts], 0).find((r) => r.id === 'tac-publish-drafts')?.action ?? '';

  it('points to the real Publish and Share buttons of the week', () => {
    expect(action).toContain(`"${en.weekActions.publish_other.replace('{n}', 'N')}"`);
    expect(action).toContain(`"${en.weekActions.share.button}"`);
  });

  it('no longer mentions a filter or a bulk-publish that do not exist', () => {
    expect(action).not.toMatch(/filter by Draft|bulk-publish/i);
  });
});
