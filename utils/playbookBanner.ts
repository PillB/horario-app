/**
 * The one banner after a playbook import (CHG-110): how many templates were saved,
 * and which ones were already in the account (skipped by the server, not added again).
 */
export const playbookBanner = (
  results: readonly { outcome: 'added' | 'already_saved' | 'duplicate'; template: { name: string } }[],
  t: (key: string, params?: Record<string, string>) => string,
): { text: string; added: number } => {
  // A retry of a save whose answer was lost: those rows were added by that save.
  const added = results.filter((r) => r.outcome !== 'duplicate');
  const skipped = results.filter((r) => r.outcome === 'duplicate').map((r) => `"${r.template.name}"`).join(', ');
  if (added.length === 0) return { text: t('playbook.allSkipped', { names: skipped }), added: 0 };
  const saved = added.length === 1
    ? t('playbook.savedOne', { name: added[0].template.name })
    : t('playbook.savedMany', { n: String(added.length) });
  return { text: skipped ? `${saved} ${t('playbook.skipped', { names: skipped })}` : saved, added: added.length };
};
