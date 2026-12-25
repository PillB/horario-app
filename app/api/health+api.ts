/**
 * GET /api/health — deployment health check.
 *
 * Reports which environment this deployment is, which commit it runs, and
 * whether auth, the database and billing are configured. It only reports
 * whether variables are present; it never returns their values. The deploy
 * script reads it on the staged deployment before giving it the domain
 * (scripts/deploy/deployment.js smoke).
 *
 * Env is read on every request (not at module load) so the response always
 * reflects the running function's configuration.
 */

import { readPaddleConfig } from '@/server/paddle';

export type HealthEnvironment = 'production' | 'preview' | 'development';

export type HealthPayload = {
  status: 'ok';
  environment: HealthEnvironment;
  commit: string | null;
  authConfigured: boolean;
  databaseConfigured: boolean;
  /** Paddle: live or sandbox when every key and price is valid, off otherwise. */
  billing: 'live' | 'sandbox' | 'off';
};

const SHORT_SHA_LENGTH = 7;

function isSet(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function resolveEnvironment(env: NodeJS.ProcessEnv): HealthEnvironment {
  // NODE_ENV: "production" is a var of the Worker (wrangler.jsonc); local servers
  // (`npx expo serve`, `expo start`) set their own (CHG-155, was VERCEL_ENV).
  const raw = env.NODE_ENV;
  if (raw === 'production') return raw;
  return 'development';
}

function billingMode(env: NodeJS.ProcessEnv): HealthPayload['billing'] {
  const paddle = readPaddleConfig(env);
  if (!paddle.ok) return 'off';
  return paddle.config.environment === 'production' ? 'live' : 'sandbox';
}

export function buildHealthPayload(env: NodeJS.ProcessEnv): HealthPayload {
  // The deploy sets it as a Worker var (deployment.js wrangler-config; was VERCEL_GIT_COMMIT_SHA).
  const sha = env.HORARIO_DEPLOY_SHA?.trim();
  const serverKey = env.SUPABASE_SERVICE_ROLE_KEY ?? env.SUPABASE_SERVICE_KEY;
  return {
    status: 'ok',
    environment: resolveEnvironment(env),
    commit: sha ? sha.slice(0, SHORT_SHA_LENGTH) : null,
    authConfigured: isSet(env.CLERK_JWKS_URL),
    databaseConfigured: isSet(env.EXPO_PUBLIC_SUPABASE_URL) && isSet(serverKey),
    billing: billingMode(env),
  };
}

export function GET(): Response {
  return Response.json(buildHealthPayload(process.env), {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}
