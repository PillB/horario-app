/**
 * Client crashes reach the server as `client_error` app events (CHG-137), so a crash on a
 * manager's phone is counted in `app_events` instead of ending in that phone's console.
 *
 * Three sources: render errors caught by ErrorBoundary, uncaught errors (window `error` on
 * web, React Native's global handler on phones) and unhandled promise rejections on web.
 * What is sent is the error's name, its message cut to 120 characters with e-mail addresses
 * and long digit runs masked, and the first stack frame as file:line (no host, no query).
 * At most MAX_PER_SESSION reports per app session and one per distinct error, so a crash in a
 * render loop cannot flood the queue or the rate limiter.
 *
 * A fatal error on a phone ends the app right after React Native's handler runs, before the
 * queue's next flush (every 15 s), so its report is also stored on the device and sent again on
 * the next launches (review of PR 84). As Sentry's React Native SDK does, the previous handler
 * waits for the store and a send attempt, at most FATAL_WAIT_MS. The stored event keeps its id,
 * so the copies sent now and on later launches are stored once on the server.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

import { prepareEvent, trackEvent } from './analytics';
import { enqueue, flushNow, type TransportEvent } from './analyticsTransport';

export type ErrorSource = 'render' | 'uncaught' | 'promise';

const MAX_MESSAGE = 120;
export const MAX_PER_SESSION = 20;
export const PENDING_CRASH_KEY = 'horario:pending-crash-reports';
/** Stored fatal reports kept at once; the newest win. */
export const MAX_PENDING = 5;
/** Launches a stored report is sent on before it is dropped (the server ignores repeats). */
export const MAX_REPLAY_LAUNCHES = 3;
/** How long a fatal error waits for its report before the app's own crash handling runs. */
export const FATAL_WAIT_MS = 1000;

type PendingCrash = { event: TransportEvent; launches: number };

const seen = new Set<string>();
let sent = 0;

/** Masks what could identify a person in an error message before it leaves the device. */
export function maskMessage(message: string): string {
  return message
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '<email>')
    .replace(/\d{6,}/g, '<number>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MESSAGE);
}

/** The first frame of a stack as file:line, without the host or query: "scheduler.tsx:412". */
export function firstFrame(stack: string | undefined): string {
  if (!stack) return '';
  for (const line of stack.split('\n').slice(1, 8)) {
    const m = /([^/\\\s()?#]+\.(?:[cm]?jsx?|tsx?|bundle))(?:\?[^:\s)]*)?:(\d+)(?::\d+)?/.exec(line);
    if (m) return `${m[1]}:${m[2]}`;
  }
  return '';
}

export function errorProps(error: unknown, source: ErrorSource): { source: ErrorSource; name: string; message: string; frame: string } {
  if (error instanceof Error) {
    return { source, name: error.name.slice(0, 40) || 'Error', message: maskMessage(error.message), frame: firstFrame(error.stack) };
  }
  return { source, name: typeof error, message: maskMessage(String(error)), frame: '' };
}

/** The report's props when this error is new in the session and under the limit, else null. */
function claimReport(error: unknown, source: ErrorSource): ReturnType<typeof errorProps> | null {
  const props = errorProps(error, source);
  const key = `${props.name}|${props.message}|${props.frame}`;
  if (seen.has(key) || sent >= MAX_PER_SESSION) return null;
  seen.add(key);
  sent += 1;
  return props;
}

/** Sends one crash report; returns whether it was sent (false when a duplicate or over the limit). */
export function reportClientError(error: unknown, source: ErrorSource): boolean {
  try {
    const props = claimReport(error, source);
    if (!props) return false;
    void trackEvent('client_error', props);
    return true;
  } catch {
    return false; // Reporting must never be the second crash.
  }
}

async function readPending(): Promise<PendingCrash[]> {
  const raw = await AsyncStorage.getItem(PENDING_CRASH_KEY);
  const parsed: unknown = raw ? JSON.parse(raw) : [];
  return Array.isArray(parsed) ? (parsed as PendingCrash[]).filter((p) => typeof p?.event?.id === 'string') : [];
}

async function writePending(items: PendingCrash[]): Promise<void> {
  if (items.length === 0) await AsyncStorage.removeItem(PENDING_CRASH_KEY);
  else await AsyncStorage.setItem(PENDING_CRASH_KEY, JSON.stringify(items));
}

/**
 * For a fatal error: stores the report for the next launch and tries to send it now. Resolves
 * once both are done or FATAL_WAIT_MS has passed, and never rejects.
 */
export async function reportFatalError(error: unknown): Promise<void> {
  try {
    const props = claimReport(error, 'uncaught');
    const event = props ? prepareEvent('client_error', props) : null;
    if (!event) return;
    enqueue(event);
    const store = readPending().then((items) => writePending([...items, { event, launches: 0 }].slice(-MAX_PENDING)));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, FATAL_WAIT_MS);
    });
    await Promise.race([Promise.allSettled([store, flushNow()]), wait]);
    clearTimeout(timer);
  } catch {
    // Reporting must never be the second crash.
  }
}

/** Queues the fatal reports stored by earlier launches; returns how many were queued. */
export async function replayPendingCrashReports(): Promise<number> {
  try {
    const items = await readPending();
    items.forEach((p) => enqueue(p.event));
    await writePending(items.map((p) => ({ ...p, launches: p.launches + 1 })).filter((p) => p.launches < MAX_REPLAY_LAUNCHES));
    return items.length;
  } catch {
    return 0;
  }
}

type GlobalHandler = (error: unknown, isFatal?: boolean) => void;
type ErrorUtilsLike = { getGlobalHandler: () => GlobalHandler; setGlobalHandler: (h: GlobalHandler) => void };

/** Hooks the uncaught-error sources of this platform; returns the function that unhooks them. */
export function installGlobalErrorReporting(): () => void {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const onError = (e: ErrorEvent) => reportClientError(e.error ?? e.message, 'uncaught');
    const onRejection = (e: PromiseRejectionEvent) => reportClientError(e.reason, 'promise');
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }
  const utils = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
  if (!utils) return () => undefined;
  void replayPendingCrashReports();
  const previous = utils.getGlobalHandler();
  // The previous handler (React Native's red box or crash) still runs, after the report is queued,
  // or for a fatal error after it is stored (at most FATAL_WAIT_MS later).
  utils.setGlobalHandler((error, isFatal) => {
    if (!isFatal) {
      reportClientError(error, 'uncaught');
      previous(error, isFatal);
      return;
    }
    void reportFatalError(error).then(() => previous(error, isFatal));
  });
  return () => utils.setGlobalHandler(previous);
}

/** Tests only. */
export function resetErrorReportingForTests(): void {
  seen.clear();
  sent = 0;
}
