/**
 * Where this build runs (CHG-112).
 *
 * `EXPO_PUBLIC_RUNTIME=artifact` is set only by `npm run build:artifact`
 * (scripts/artifact/build.js): the web bundle then runs inside a Claude
 * artifact, a sandboxed frame on claude.ai, in the Claude desktop app (where
 * it can be installed as a Mac or Windows app) and in the Claude mobile apps.
 * That frame refuses every network request to another host, so the app cannot
 * reach the secure proxy, Clerk or Paddle; it talks to the server through the
 * viewer's "Horario" connector instead (services/proxyTransport.ts).
 *
 * Expo inlines `process.env.EXPO_PUBLIC_*` at build time, so this is a
 * constant in a bundle. It is read through a function so tests can switch it.
 */
export type AppRuntime = 'web' | 'artifact';

export const appRuntime = (): AppRuntime => (process.env.EXPO_PUBLIC_RUNTIME === 'artifact' ? 'artifact' : 'web');

export const isArtifactRuntime = (): boolean => appRuntime() === 'artifact';

/** The connector's display name in claude.ai; the viewer must name it exactly this. */
export const HORARIO_CONNECTOR = 'Horario';
/** The one tool the Horario MCP server exposes (app/api/mcp+api.ts). */
export const HORARIO_TOOL = 'horario_request';

type ClaudeRuntime = { use?: (name: string) => Promise<unknown> };

/**
 * A capability namespace of the artifact runtime (`claude.use(name)`), or null
 * outside an artifact, when the view does not serve it, or when it fails to
 * load. Never throws.
 */
export async function artifactCapability<T>(name: string): Promise<T | null> {
  if (!isArtifactRuntime()) return null;
  const claude = (globalThis as { claude?: ClaudeRuntime }).claude;
  if (typeof claude?.use !== 'function') return null;
  try {
    return ((await claude.use(name)) as T | null) ?? null;
  } catch {
    return null;
  }
}
