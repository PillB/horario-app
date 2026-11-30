/**
 * Auto-assign reads the team, the templates and the roster as the Scheduler holds them.
 * Before all three have loaded completely, a run would see an empty or partial team and
 * report "no worker has this role" for shifts people can fill (found by the browser test
 * SC-5, CHG-110), or suggest a slot that is already taken. The run waits instead.
 */
export type ListState = { loading: boolean; loaded: boolean; error: string | null };

/** The translation key that says why a run cannot start yet, or null when it can. */
export const autoAssignNotReady = (lists: readonly ListState[]): string | null => {
  if (lists.some((l) => l.loading || !l.loaded)) return 'scheduler.msg.autoAssignLoading';
  if (lists.some((l) => l.error)) return 'scheduler.msg.autoAssignLoadFailed';
  return null;
};
