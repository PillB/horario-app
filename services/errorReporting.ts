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
 */
import { Platform } from 'react-native';

import { trackEvent } from './analytics';

export type ErrorSource = 'render' | 'uncaught' | 'promise';

const MAX_MESSAGE = 120;
export const MAX_PER_SESSION = 20;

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

/** Sends one crash report; returns whether it was sent (false when a duplicate or over the limit). */
export function reportClientError(error: unknown, source: ErrorSource): boolean {
  try {
    const props = errorProps(error, source);
    const key = `${props.name}|${props.message}|${props.frame}`;
    if (seen.has(key) || sent >= MAX_PER_SESSION) return false;
    seen.add(key);
    sent += 1;
    void trackEvent('client_error', props);
    return true;
  } catch {
    return false; // Reporting must never be the second crash.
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
  const previous = utils.getGlobalHandler();
  // The previous handler (React Native's red box or crash) still runs, after the report is queued.
  utils.setGlobalHandler((error, isFatal) => {
    reportClientError(error, 'uncaught');
    previous(error, isFatal);
  });
  return () => utils.setGlobalHandler(previous);
}

/** Tests only. */
export function resetErrorReportingForTests(): void {
  seen.clear();
  sent = 0;
}
