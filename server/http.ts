/**
 * Shared HTTP helpers for the server API routes: CORS and JSON responses.
 */

// Allowed origins for CORS. Wildcard is intentionally avoided — each origin
// is echoed back only when it matches, preventing cross-origin data leaks.
const allowedOrigins = (): Set<string> => {
  const origins = [
    process.env.EXPO_PUBLIC_APP_ORIGIN, // e.g. https://equipara.app
    process.env.EXPO_PUBLIC_SECURE_PROXY_URL?.startsWith('http')
      ? new URL(process.env.EXPO_PUBLIC_SECURE_PROXY_URL).origin
      : undefined,
  ];
  if (process.env.NODE_ENV !== 'production') {
    origins.push('http://localhost:8081', 'http://localhost:3000');
  }
  return new Set(origins.filter((o): o is string => Boolean(o)));
};

/**
 * CORS headers for an allowed origin; only `Vary: Origin` for any other. Before CHG-146 a refused
 * origin got `Access-Control-Allow-Origin: null`, which a sandboxed iframe or a data: page matches,
 * because browsers send their origin as the string "null" (PortSwigger, "CORS vulnerability with
 * trusted null origin"; OWASP CORS cheat sheet). Leaving the header out is the refusal.
 */
export function corsHeaders(requestOrigin: string | null): Record<string, string> {
  if (!requestOrigin || !allowedOrigins().has(requestOrigin)) return { Vary: 'Origin' };
  return {
    'Access-Control-Allow-Origin': requestOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Request-Id',
    'Access-Control-Expose-Headers': 'X-Request-Id',
    Vary: 'Origin',
  };
}

/**
 * Largest JSON body the API routes read. The biggest legitimate request is a batch of 1000 rows
 * (sales, days off, shifts) of a few hundred bytes each, well under 1 MiB; anything larger is
 * refused before it is parsed (OWASP API4:2023, unrestricted resource consumption).
 */
export const MAX_JSON_BODY_BYTES = 1024 * 1024;

export type JsonBody = { ok: true; value: unknown } | { ok: false; status: 400 | 413; error: string };

/**
 * Reads and parses a JSON body, stopping as soon as it passes `maxBytes`, also when the client
 * sends no Content-Length (chunked). A declared length over the limit is refused unread.
 */
export async function readJsonBody(request: Request, maxBytes: number = MAX_JSON_BODY_BYTES): Promise<JsonBody> {
  const tooLarge: JsonBody = { ok: false, status: 413, error: `Request body is larger than ${Math.round(maxBytes / 1024)} KB` };
  const declared = Number(request.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) return tooLarge;
  if (!request.body) return { ok: false, status: 400, error: 'Invalid request payload' };
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return tooLarge;
      }
      chunks.push(value);
    }
  } catch {
    // The client dropped the connection or the stream failed: answer as a bad request, never throw.
    return { ok: false, status: 400, error: 'Invalid request payload' };
  }
  try {
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { ok: false, status: 400, error: 'Invalid request payload' };
  }
}

export function jsonResponse(body: unknown, status: number, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...corsHeaders(origin) },
  });
}

export function optionsResponse(origin: string | null): Response {
  return new Response(null, { status: 204, headers: corsHeaders(origin) });
}
