/**
 * Shares one read between the hooks that ask for the same list at the same time
 * (CHG-142).
 *
 * The Analytics tab mounts several data hooks that each load the roster, the
 * team, the templates and the demand overrides; one visit sent 26 proxy
 * requests for 10 distinct lists. A read joins another only when both started
 * in the same synchronous run (the effects of one React commit, or one focus
 * reload). The shared request therefore started after every write that had
 * already answered, so a joined read never returns data older than a read of
 * its own would. SWR and React Query dedupe over a time window (2 s by default
 * in SWR) and invalidate on their own writes; Horario's writes go through
 * several service modules, so a time window would serve a list read before a
 * save that one of them made. A read cannot start, wait for a write and be
 * joined within one synchronous run, so no invalidation is needed.
 *
 * Each caller gets its own copy of the outer array, so a caller that sorts or
 * filters in place cannot change what another caller sees. Row objects are
 * shared; no caller mutates them today.
 */

const joinable = new Map<string, Promise<unknown>>();
let closeScheduled = false;

const closeWindow = () => {
  joinable.clear();
  closeScheduled = false;
};

const copyLists = <T>(value: T): T => {
  if (Array.isArray(value)) return [...value] as T;
  if (value && typeof value === 'object') {
    const copy: Record<string, unknown> = { ...(value as Record<string, unknown>) };
    for (const [key, field] of Object.entries(copy)) {
      if (Array.isArray(field)) copy[key] = [...field];
    }
    return copy as T;
  }
  return value;
};

/**
 * Runs `load`, or joins a `load` with the same key that started in this
 * synchronous run and has not answered. `key` must name everything the result depends on (action and
 * filters); the session is the same within one synchronous run.
 */
export function coalesceRead<T>(key: string, load: () => Promise<T>): Promise<T> {
  const pending = joinable.get(key) as Promise<T> | undefined;
  if (pending) return pending.then(copyLists);
  const started = load();
  joinable.set(key, started);
  // Once it has answered, a new read asks again: only reads still in flight are shared.
  const forget = () => {
    if (joinable.get(key) === started) joinable.delete(key);
  };
  started.then(forget, forget);
  if (!closeScheduled) {
    closeScheduled = true;
    // A promise callback, not a timer: it runs once the code that is running now
    // (one React commit's effects, which start their reads synchronously) is done,
    // and test fake timers cannot hold it open.
    void Promise.resolve().then(closeWindow);
  }
  return started.then(copyLists);
}

/** For tests: forget every joinable read now. */
export function resetCoalescedReads(): void {
  closeWindow();
}
