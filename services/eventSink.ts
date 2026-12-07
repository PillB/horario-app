/**
 * Sends the app's analytics events to the server (CHG-123): the transport posts each batch to
 * the secure proxy's `logEvents` action with the session token, which stores them in
 * `app_events` under the session's account. Before CHG-123 `configureTransport` was never
 * called, so events stayed on the device and nothing was measured in production.
 */
import { configureTransport, stopTransport, type PreparedRequest, type TransportEvent } from './analyticsTransport';
import { AUTH_ENABLED, getSessionToken } from './authToken';

const SECURE_PROXY_URL = process.env.EXPO_PUBLIC_SECURE_PROXY_URL ?? '/api/secure-proxy';
const FLUSH_EVERY_MS = 15_000;

/** The request for one batch; null while signed out, so the batch waits instead of being refused. */
export async function prepareEvents(events: TransportEvent[]): Promise<PreparedRequest | null> {
  const token = await getSessionToken();
  if (AUTH_ENABLED && !token) return null;
  return {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: { action: 'logEvents', events: events.map(({ id, event, props, ts }) => ({ id, event, props, ts })) },
  };
}

/** Starts sending; returns the function that stops it. */
export function startEventSink(): () => void {
  configureTransport({ endpointUrl: SECURE_PROXY_URL, flushIntervalMs: FLUSH_EVERY_MS, batchSize: 25, prepare: prepareEvents });
  return stopTransport;
}
