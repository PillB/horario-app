/**
 * The Horario MCP server (CHG-112): one tool, `horario_request`, that runs a
 * secure-proxy action for the person signed in to the connector.
 *
 * Why it exists: a Claude artifact (the app installed from Claude on Mac or
 * Windows, or opened in the Claude apps) runs in a frame whose Content
 * Security Policy blocks fetch to any other host. The artifact runtime's `mcp`
 * capability calls the viewer's connectors through claude.ai instead, with the
 * viewer's own OAuth token (services/proxyTransport.ts). This route is that
 * connector. It applies exactly the proxy's rules (runProxyAction: roles, rate
 * limit, plan gate, dispatch); only the authentication differs
 * (server/mcpAuth.ts).
 *
 * Transport: MCP Streamable HTTP, stateless, one JSON-RPC message per POST,
 * answered with application/json (no SSE stream, no session id). Claude
 * supports Streamable HTTP and needs a 401 with
 * `WWW-Authenticate: Bearer resource_metadata="…"` to start OAuth
 * (claude.com/docs/connectors/building/authentication, read 2026-12-01).
 */
import { runProxyAction } from '@/app/api/secure-proxy+api';
import { authenticateMcp, mcpMetadataUrl, mcpResourceUrl } from '@/server/mcpAuth';

export const runtime = 'nodejs';

export const MCP_TOOL_NAME = 'horario_request';
/** Newest first; an unknown requested version gets the newest. */
const PROTOCOL_VERSIONS: readonly string[] = ['2025-11-25', '2025-06-18', '2025-03-26'];
const LATEST_PROTOCOL = '2025-11-25';
const SERVER_INFO = { name: 'horario', title: 'Horario', version: '1.0.0' };

type JsonRpcId = string | number | null;
type JsonRpcRequest = { jsonrpc: '2.0'; id?: JsonRpcId; method: string; params?: unknown };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const TOOL = {
  name: MCP_TOOL_NAME,
  title: 'Horario request',
  description:
    'Runs one Horario action for the signed-in business, exactly as the Horario app does: read or change the team, shift templates, roster, availability, days off, demand targets, locations, attendance and requests. ' +
    'Input: {"request": {"action": "<proxy action>", ...its fields}}. Output: {"status": <HTTP status>, "body": <the answer>}. ' +
    'Writes change the real schedule; only admins of the business may write.',
  inputSchema: {
    type: 'object',
    properties: {
      request: {
        type: 'object',
        description: 'The proxy request: an "action" name and that action\'s fields.',
        properties: { action: { type: 'string' } },
        required: ['action'],
        additionalProperties: true,
      },
    },
    required: ['request'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: { status: { type: 'integer' }, body: {} },
    required: ['status', 'body'],
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });

const rpcResult = (id: JsonRpcId, result: unknown) => json({ jsonrpc: '2.0', id, result });
const rpcError = (id: JsonRpcId, code: number, message: string, status = 200) =>
  json({ jsonrpc: '2.0', id, error: { code, message } }, status);

/** Claude's own origins, in case its connector client sends one (not observed; claude.com may replace claude.ai). */
const CLAUDE_ORIGINS = new Set(['https://claude.ai', 'https://claude.com']);

/**
 * The MCP spec asks servers to validate Origin (DNS rebinding). A browser page
 * of another site carries its own Origin and is refused; a request without one
 * (a server, as claude.ai's connector client is) still needs a valid token.
 */
function originAllowed(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  if (CLAUDE_ORIGINS.has(origin)) return true;
  const resource = mcpResourceUrl();
  return resource !== null && new URL(resource).origin === origin;
}

function unauthorized(error: string): Response {
  const resource = mcpResourceUrl();
  const challenge = resource ? `Bearer resource_metadata="${mcpMetadataUrl(resource)}"` : 'Bearer';
  return json({ error }, 401, { 'WWW-Authenticate': challenge });
}

const parseMessage = (raw: unknown): JsonRpcRequest | null =>
  isRecord(raw) && raw.jsonrpc === '2.0' && typeof raw.method === 'string' ? (raw as JsonRpcRequest) : null;

type ToolCall = { ok: false; error: string } | { ok: true; result: unknown };

async function callTool(params: unknown, ctx: Parameters<typeof runProxyAction>[1]): Promise<ToolCall> {
  if (!isRecord(params) || params.name !== MCP_TOOL_NAME) return { ok: false, error: 'Unknown tool' };
  const args = params.arguments;
  if (!isRecord(args) || !isRecord(args.request) || typeof args.request.action !== 'string') {
    return { ok: false, error: 'arguments.request.action must be a string' };
  }
  const outcome = await runProxyAction(args.request as Record<string, unknown> & { action: string }, ctx);
  const envelope = { status: outcome.status, body: outcome.body };
  // The HTTP status rides inside the result, so a refusal keeps its coded body
  // (an MCP tool error would reach the page as a bare `tool_error`).
  return { ok: true, result: { content: [{ type: 'text', text: JSON.stringify(envelope) }], structuredContent: envelope, isError: false } };
}

export async function POST(request: Request): Promise<Response> {
  if (!originAllowed(request)) return json({ error: 'Origin not allowed' }, 403);

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return rpcError(null, -32700, 'Parse error', 400);
  }
  // JSON-RPC batches were removed from MCP in 2025-06-18.
  const message = parseMessage(raw);
  if (!message) return rpcError(null, -32600, 'Invalid request', 400);

  // Every method needs a token: the first 401 is what starts Claude's OAuth flow.
  const auth = await authenticateMcp(request);
  if (!auth.ok) {
    if (auth.status === 401) return unauthorized(auth.error);
    return json({ error: auth.error }, auth.status);
  }

  // A notification or a response from the client: accepted, nothing to answer.
  if (message.id === undefined) return new Response(null, { status: 202 });
  const id = message.id;

  switch (message.method) {
    case 'initialize': {
      const requested = isRecord(message.params) ? message.params.protocolVersion : undefined;
      const protocolVersion = typeof requested === 'string' && PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL;
      return rpcResult(id, { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: [TOOL] });
    case 'tools/call': {
      const outcome = await callTool(message.params, auth.ctx);
      return outcome.ok ? rpcResult(id, outcome.result) : rpcError(id, -32602, outcome.error);
    }
    default:
      return rpcError(id, -32601, 'Method not found');
  }
}

/** No server-to-client stream: Streamable HTTP lets a server answer GET with 405. */
export function GET(): Response {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}

export function DELETE(): Response {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}
