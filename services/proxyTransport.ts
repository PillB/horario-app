/**
 * The one way the app calls the secure proxy (CHG-112).
 *
 * On the web and native: POST to EXPO_PUBLIC_SECURE_PROXY_URL with the Clerk
 * session token, as every service did on its own before.
 *
 * In a Claude artifact (services/runtime.ts): the frame's Content Security
 * Policy blocks fetch to any other host, so the request goes through the
 * artifact runtime's `mcp` capability to the viewer's "Horario" connector
 * (app/api/mcp+api.ts), which runs the same proxy action with the viewer's
 * OAuth token. The connector answers `{ status, body }`; this returns it as a
 * `Response`, so every caller keeps its own status and error handling.
 *
 * A connector that is missing, signed out, refused or unreachable becomes a
 * coded refusal (CONNECTOR_*) that says what to do. A write whose outcome is
 * unknown (the connector timed out) is never retried here.
 */
import { getSessionToken } from '@/services/authToken';
import { artifactCapability, HORARIO_CONNECTOR, HORARIO_TOOL, isArtifactRuntime } from '@/services/runtime';
import { codedError, type ServerErrorCode } from '@/utils/serverErrors';

export const secureProxyUrl = (): string => process.env.EXPO_PUBLIC_SECURE_PROXY_URL ?? '/api/secure-proxy';

type McpCall = (server: string, tool: string, input?: unknown, options?: { cache?: false }) => Promise<{ payload?: unknown }>;
type McpNamespace = { callTool: McpCall };

/** 204, 205 and 304 cannot carry a body (the Response constructor throws). */
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

const jsonResponse = (body: unknown, status: number): Response =>
  NULL_BODY_STATUSES.has(status)
    ? new Response(null, { status })
    : new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const refusal = (code: ServerErrorCode, status: number): Response => jsonResponse(codedError(code), status);

/** The artifact runtime's error codes (mcp.d.ts, contract 0.2.99) mapped to what the person can do. */
const CONNECTOR_REFUSALS: Record<string, [ServerErrorCode, number]> = {
  server_not_connected: ['CONNECTOR_MISSING', 503],
  server_not_found: ['CONNECTOR_MISSING', 503],
  selection_required: ['CONNECTOR_AMBIGUOUS', 503],
  needs_reauth: ['CONNECTOR_REAUTH', 401],
  not_in_manifest: ['CONNECTOR_DENIED', 403],
  approval_required: ['CONNECTOR_DENIED', 403],
  not_granted: ['CONNECTOR_DENIED', 403],
  blocked_by_policy: ['CONNECTOR_BLOCKED', 403],
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The connector's `{ status, body }`, checked; null when the shape is wrong. */
export function connectorEnvelope(payload: unknown): { status: number; body: unknown } | null {
  if (!isRecord(payload)) return null;
  const { status, body } = payload;
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 200 || status > 599) return null;
  return { status, body: body ?? null };
}

async function viaConnector(body: Record<string, unknown>): Promise<Response> {
  const mcp = await artifactCapability<McpNamespace>('mcp');
  if (!mcp || typeof mcp.callTool !== 'function') return refusal('CONNECTOR_UNAVAILABLE', 503);
  try {
    // Never cached: a cached answer could replay an old list or skip a write.
    const result = await mcp.callTool(HORARIO_CONNECTOR, HORARIO_TOOL, { request: body }, { cache: false });
    const envelope = connectorEnvelope(result?.payload);
    if (!envelope) return refusal('CONNECTOR_UNAVAILABLE', 502);
    return jsonResponse(envelope.body, envelope.status);
  } catch (error) {
    const code = isRecord(error) && typeof error.code === 'string' ? error.code : 'upstream_error';
    const mapped = CONNECTOR_REFUSALS[code];
    if (mapped) return refusal(mapped[0], mapped[1]);
    // server_unavailable, upstream_error, tool_error, cancelled: the action may or may not have run.
    return refusal('CONNECTOR_UNAVAILABLE', 503);
  }
}

/** POSTs a proxy action and returns the proxy's answer. Rejects only on a network failure (web). */
export async function proxyFetch(body: Record<string, unknown>): Promise<Response> {
  if (isArtifactRuntime()) return viaConnector(body);
  const token = await getSessionToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(secureProxyUrl(), { method: 'POST', headers, body: JSON.stringify(body) });
}
