/**
 * @jest-environment node
 *
 * The checks a production deploy runs (scripts/deploy/deployment.js). Each
 * refusal is tested by breaking one setting of a configuration that passes, so
 * a check that stopped looking would fail here.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PRICE_ENV } from '@/server/paddle';

type HeadersJson = { all: Record<string, string>; immutable: { paths: string[]; headers: Record<string, string> } };
const REPO = path.join(__dirname, '..', '..');
const HEADERS: HeadersJson = JSON.parse(fs.readFileSync(path.join(REPO, 'worker', 'headers.json'), 'utf8'));

// eslint-disable-next-line @typescript-eslint/no-require-imports -- a CommonJS script run with plain node
const deploy = require('../deploy/deployment.js') as {
  SERVER_SECRETS: string[];
  parseDotenv: (text: string) => Record<string, string>;
  clerkKeyHost: (key: string) => { mode: string; host: string } | null;
  checkProductionEnv: (env: Record<string, string>, opts?: { allowTestKeys?: boolean; csp?: string | null }) => string[];
  cspFromHeaders: (headers: unknown) => string | null;
  checkHealth: (payload: unknown, opts: { checkoutEnabled: boolean; allowTestKeys?: boolean }) => string[];
  writeDeployment: (dir: string, env: Record<string, string>, now?: Date) => { commit: string | null };
  assetHeadersFile: (headers: HeadersJson) => string;
  versionUploadFrom: (text: string) => { versionId: string; previewUrl: string | null } | null;
  envFileFrom: (env: Record<string, string>) => string;
  wranglerConfig: (baseText: string, env: Record<string, string>, sha?: string | null) => {
    vars: Record<string, string>;
    routes?: { pattern: string; custom_domain: boolean }[];
    main: string;
  };
  waitForCommit: (
    base: string,
    sha: string,
    opts: { attempts: number; intervalMs: number; fetchImpl: typeof fetch; pause: () => Promise<void> },
  ) => Promise<{ code: number; seen: string | null; detail: string }>;
};

/**
 * A made-up key built from its parts at run time: the secret scanner (gitleaks, .gitleaks.toml)
 * matches these prefixes in the source, and an allowlist for the whole file would hide a real
 * key pasted here later.
 */
const fake = (...parts: string[]) => parts.join('_');
const pk = (mode: 'live' | 'test', host: string) => `pk_${mode}_${Buffer.from(`${host}$`).toString('base64')}`;
const jwt = (role: string) =>
  ['e30', Buffer.from(JSON.stringify({ role, iss: 'supabase' })).toString('base64url'), 'sig'].join('.');

const GOOD: Record<string, string> = {
  EXPO_PUBLIC_SUPABASE_URL: 'https://abcdefghij.supabase.co',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: jwt('anon'),
  EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: pk('live', 'clerk.equipara.app'),
  EXPO_PUBLIC_APP_ENV: 'production',
  EXPO_PUBLIC_APP_ORIGIN: 'https://equipara.app',
  EXPO_PUBLIC_SECURE_PROXY_URL: 'https://equipara.app/api/secure-proxy',
  CLERK_JWKS_URL: 'https://clerk.equipara.app/.well-known/jwks.json',
  CLERK_AUTHORIZED_PARTIES: 'https://equipara.app,https://www.equipara.app',
  // A Worker secret: never in the deploy's environment file, empty here.
  SUPABASE_SERVICE_ROLE_KEY: '',
};

const CHECKOUT_ON: Record<string, string> = {
  ...GOOD,
  EXPO_PUBLIC_CHECKOUT_ENABLED: '1',
  EXPO_PUBLIC_PADDLE_CLIENT_TOKEN: fake('live', 'x'.repeat(16)),
  EXPO_PUBLIC_PADDLE_ENV: 'production',
};

describe('the CSP against the Production environment (CHG-146)', () => {
  const repoCsp = deploy.cspFromHeaders(HEADERS);
  const withHost = (csp: string, host: string) =>
    csp.replace('script-src ', `script-src https://${host} `).replace('connect-src ', `connect-src https://${host} `);

  it('knows which look-alike domains are not ours, and never flags ours or a longer name', () => {
    expect(deploy.notOurDomain('horario.app')).toBe('horario.app');
    expect(deploy.notOurDomain('clerk.horario.app')).toBe('horario.app');
    expect(deploy.notOurDomain('WWW.Equipara.com.')).toBe('equipara.com');
    expect(deploy.notOurDomain('horario-app.vercel.app')).toBe('horario-app.vercel.app');
    expect(deploy.notOurDomain('equipara.app')).toBeNull();
    expect(deploy.notOurDomain('clerk.equipara.app')).toBeNull();
    expect(deploy.notOurDomain('equipara.dev')).toBeNull();
    expect(deploy.notOurDomain('myhorario.app')).toBeNull();
    expect(deploy.notOurDomain('notequipara.com')).toBeNull();
  });

  it('finds the CSP in worker/headers.json, and it no longer trusts clerk.horario.app', () => {
    expect(repoCsp).toMatch(/^default-src 'self'/);
    // horario.app belongs to another company (DEPLOY_PRODUCTION.md); its clerk host was in script-src.
    // The owner's own clerk.<domain> may be added later; check-env checks that one against the key.
    expect(repoCsp).not.toContain('clerk.horario.app');
  });

  it('refuses the repository CSP for a production Clerk host until that host is added', () => {
    const errors = deploy.checkProductionEnv(GOOD, { csp: repoCsp });
    expect(errors).toEqual([expect.stringContaining('does not allow https://clerk.equipara.app')]);
    expect(deploy.checkProductionEnv(GOOD, { csp: withHost(repoCsp!, 'clerk.equipara.app') })).toEqual([]);
  });

  it('accepts a development Clerk instance through the *.clerk.accounts.dev wildcard', () => {
    const dev = { ...GOOD, EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: pk('test', 'fond-cat-12.clerk.accounts.dev'), CLERK_JWKS_URL: 'https://fond-cat-12.clerk.accounts.dev/.well-known/jwks.json' };
    expect(deploy.checkProductionEnv(dev, { allowTestKeys: true, csp: repoCsp })).toEqual([]);
    // The wildcard needs a label before the suffix.
    const bare = { ...dev, EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: pk('test', 'clerk.accounts.dev'), CLERK_JWKS_URL: 'https://clerk.accounts.dev/.well-known/jwks.json' };
    expect(deploy.checkProductionEnv(bare, { allowTestKeys: true, csp: repoCsp }).join('\n')).toContain('does not allow https://clerk.accounts.dev');
  });

  it('refuses a Clerk host in the CSP that is not the configuration\'s own', () => {
    const csp = withHost(withHost(repoCsp!, 'clerk.equipara.app'), 'clerk.someone-else.com');
    expect(deploy.checkProductionEnv(GOOD, { csp })).toEqual([expect.stringContaining('https://clerk.someone-else.com')]);
  });

  it('refuses a Supabase project the CSP does not allow, and a missing CSP', () => {
    const csp = withHost(repoCsp!, 'clerk.equipara.app').replace(' https://*.supabase.co', '');
    expect(deploy.checkProductionEnv(GOOD, { csp }).join('\n')).toContain('https://abcdefghij.supabase.co in connect-src');
    expect(deploy.checkProductionEnv(GOOD, { csp: null })).toEqual([expect.stringContaining('no Content-Security-Policy')]);
  });
});

describe('checkProductionEnv', () => {
  it('accepts a complete production setup, with checkout off and on', () => {
    expect(deploy.checkProductionEnv(GOOD)).toEqual([]);
    expect(deploy.checkProductionEnv(CHECKOUT_ON)).toEqual([]);
  });

  // [what is wrong, the change, a word the message must contain]
  const BROKEN: [string, Record<string, string>, string][] = [
    ['a public variable left empty', { EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: '' }, 'EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY'],
    ['the Supabase URL missing', { EXPO_PUBLIC_SUPABASE_URL: '' }, 'EXPO_PUBLIC_SUPABASE_URL'],
    ['the JWKS URL missing', { CLERK_JWKS_URL: '' }, 'CLERK_JWKS_URL'],
    ['authorized parties missing', { CLERK_AUTHORIZED_PARTIES: '' }, 'CLERK_AUTHORIZED_PARTIES'],
    ['a staging app env', { EXPO_PUBLIC_APP_ENV: 'staging' }, 'EXPO_PUBLIC_APP_ENV'],
    ['an origin with a path', { EXPO_PUBLIC_APP_ORIGIN: 'https://equipara.app/app' }, 'EXPO_PUBLIC_APP_ORIGIN'],
    ['an http origin', { EXPO_PUBLIC_APP_ORIGIN: 'http://equipara.app' }, 'EXPO_PUBLIC_APP_ORIGIN'],
    ['a proxy on another origin', { EXPO_PUBLIC_SECURE_PROXY_URL: 'https://horario-app.vercel.app/api/secure-proxy' }, 'EXPO_PUBLIC_SECURE_PROXY_URL'],
    ['the origin not authorized in Clerk', { CLERK_AUTHORIZED_PARTIES: 'https://horario-app.vercel.app' }, 'CLERK_AUTHORIZED_PARTIES'],
    // Domains that are not ours (CHG-152): horario.app is another company's product, equipara.com is a
    // domain seller's listing, horario-app.vercel.app serves an unrelated app.
    ['the origin on horario.app', { EXPO_PUBLIC_APP_ORIGIN: 'https://horario.app', EXPO_PUBLIC_SECURE_PROXY_URL: '/api/secure-proxy', CLERK_AUTHORIZED_PARTIES: 'https://horario.app' }, 'not ours'],
    ['the origin on equipara.com', { EXPO_PUBLIC_APP_ORIGIN: 'https://www.equipara.com', EXPO_PUBLIC_SECURE_PROXY_URL: '/api/secure-proxy', CLERK_AUTHORIZED_PARTIES: 'https://www.equipara.com' }, 'not ours'],
    ['an authorized party on horario-app.vercel.app', { CLERK_AUTHORIZED_PARTIES: 'https://equipara.app,https://horario-app.vercel.app' }, 'horario-app.vercel.app'],
    ['a Clerk key on clerk.horario.app', { EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: pk('live', 'clerk.horario.app'), CLERK_JWKS_URL: 'https://clerk.horario.app/.well-known/jwks.json' }, 'clerk.horario.app'],
    ['a local Supabase', { EXPO_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321' }, 'EXPO_PUBLIC_SUPABASE_URL'],
    ['the service_role key as the public key', { EXPO_PUBLIC_SUPABASE_ANON_KEY: jwt('service_role') }, 'service_role'],
    ['a Clerk development key', { EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: pk('test', 'clerk.equipara.app') }, 'pk_test_'],
    ['a JWKS URL from another Clerk instance', { CLERK_JWKS_URL: 'https://fond-cat-12.clerk.accounts.dev/.well-known/jwks.json' }, 'publishable key belongs to'],
    ['something that is not a Clerk key', { EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: fake('sk', 'live', 'abc') }, 'publishable key'],
    ['dev auth left on', { HORARIO_INSECURE_DEV_AUTH: '1' }, 'HORARIO_INSECURE_DEV_AUTH'],
    ['a dev account id', { EXPO_PUBLIC_ACCOUNT_ID: 'e2e-account' }, 'EXPO_PUBLIC_ACCOUNT_ID'],
    ['a Supabase secret key in a public variable', { EXPO_PUBLIC_FORECAST_API_URL: fake('sb', 'secret', 'abc') }, 'EXPO_PUBLIC_FORECAST_API_URL'],
    ['a readable server secret copied into a public variable', { SUPABASE_SERVICE_ROLE_KEY: 'plain-value-123', EXPO_PUBLIC_EXTRA: 'plain-value-123' }, 'EXPO_PUBLIC_EXTRA'],
  ];

  it.each(BROKEN)('refuses %s', (_what, change, word) => {
    const errors = deploy.checkProductionEnv({ ...GOOD, ...change });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join('\n')).toContain(word);
  });

  const BROKEN_CHECKOUT: [string, Record<string, string>, string][] = [
    ['no client token', { EXPO_PUBLIC_PADDLE_CLIENT_TOKEN: '' }, 'EXPO_PUBLIC_PADDLE_CLIENT_TOKEN'],
    ['a sandbox client token', { EXPO_PUBLIC_PADDLE_CLIENT_TOKEN: 'test_0123' }, 'sandbox'],
    ['the sandbox checkout', { EXPO_PUBLIC_PADDLE_ENV: 'sandbox' }, 'EXPO_PUBLIC_PADDLE_ENV'],
    ['a live Paddle API key in a public variable', { EXPO_PUBLIC_PADDLE_CLIENT_TOKEN: 'pdl_live_apikey_abc' }, 'server secret'],
  ];

  it.each(BROKEN_CHECKOUT)('with checkout on, refuses %s', (_what, change, word) => {
    expect(deploy.checkProductionEnv({ ...CHECKOUT_ON, ...change }).join('\n')).toContain(word);
  });

  it('lists every problem at once, so one round of fixes is enough', () => {
    const errors = deploy.checkProductionEnv({ ...GOOD, EXPO_PUBLIC_APP_ENV: 'development', HORARIO_DEV_ACCOUNT_ID: 'x', CLERK_JWKS_URL: '' });
    expect(errors).toHaveLength(3);
  });

  it('accepts test keys only when told to, and still checks the rest', () => {
    const testing = { ...CHECKOUT_ON, EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: pk('test', 'fond-cat-12.clerk.accounts.dev'), CLERK_JWKS_URL: 'https://fond-cat-12.clerk.accounts.dev/.well-known/jwks.json', EXPO_PUBLIC_PADDLE_CLIENT_TOKEN: 'test_1', EXPO_PUBLIC_PADDLE_ENV: 'sandbox' };
    expect(deploy.checkProductionEnv(testing)).toHaveLength(3);
    expect(deploy.checkProductionEnv(testing, { allowTestKeys: true })).toEqual([]);
    expect(deploy.checkProductionEnv({ ...testing, CLERK_JWKS_URL: GOOD.CLERK_JWKS_URL }, { allowTestKeys: true }).join('\n')).toContain('publishable key belongs to');
  });

  it('accepts an unset proxy URL (the app falls back to /api/secure-proxy)', () => {
    const { EXPO_PUBLIC_SECURE_PROXY_URL: _drop, ...rest } = GOOD;
    expect(deploy.checkProductionEnv(rest)).toEqual([]);
  });

  it('decodes the Frontend API host from a Clerk publishable key', () => {
    expect(deploy.clerkKeyHost(pk('live', 'clerk.equipara.app'))).toEqual({ mode: 'live', host: 'clerk.equipara.app' });
    expect(deploy.clerkKeyHost('pk_live_bm90LWEta2V5')).toBeNull();
  });

  it('knows the Paddle secrets the server reads', () => {
    // PADDLE_API_KEY and PADDLE_WEBHOOK_SECRET are Secrets; the price ids are checked by /api/health.
    expect(deploy.SERVER_SECRETS).toEqual(expect.arrayContaining(['PADDLE_API_KEY', 'PADDLE_WEBHOOK_SECRET', 'SUPABASE_SERVICE_ROLE_KEY']));
    expect(Object.values(PRICE_ENV).every((name) => /^PADDLE_PRICE_/.test(name))).toBe(true);
  });
});

describe('parseDotenv', () => {
  it('reads a dotenv file, escapes and empty values included', () => {
    const text = [
      '# Created by Vercel CLI',
      'EXPO_PUBLIC_APP_ORIGIN="https://equipara.app"',
      'MULTI="line one\\nline two"',
      'SUPABASE_SERVICE_ROLE_KEY=""',
      "SINGLE='quoted'",
      'BARE=value # a comment',
      'export EXPORTED=1',
      'not a variable',
    ].join('\n');
    expect(deploy.parseDotenv(text)).toEqual({
      EXPO_PUBLIC_APP_ORIGIN: 'https://equipara.app',
      MULTI: 'line one\nline two',
      SUPABASE_SERVICE_ROLE_KEY: '',
      SINGLE: 'quoted',
      BARE: 'value',
      EXPORTED: '1',
    });
  });
});

describe('checkHealth', () => {
  const ok = { status: 'ok', environment: 'production', commit: null, authConfigured: true, databaseConfigured: true, billing: 'off' };

  it('passes a configured production deployment, and needs live billing only with checkout on', () => {
    expect(deploy.checkHealth(ok, { checkoutEnabled: false })).toEqual([]);
    expect(deploy.checkHealth({ ...ok, billing: 'live' }, { checkoutEnabled: true })).toEqual([]);
    expect(deploy.checkHealth(ok, { checkoutEnabled: true }).join()).toContain('billing');
    expect(deploy.checkHealth({ ...ok, billing: 'sandbox' }, { checkoutEnabled: true }).join()).toContain('sandbox');
  });

  // The documented test-key launch: check-env accepts sandbox keys, so the smoke check must too (review on PR 77).
  it('accepts sandbox billing only with the test-key override, and never billing that is off', () => {
    expect(deploy.checkHealth({ ...ok, billing: 'sandbox' }, { checkoutEnabled: true, allowTestKeys: true })).toEqual([]);
    expect(deploy.checkHealth({ ...ok, billing: 'off' }, { checkoutEnabled: true, allowTestKeys: true }).join()).toContain('billing');
  });

  it.each([
    ['a preview deployment', { environment: 'preview' }, 'preview'],
    ['auth not configured', { authConfigured: false }, 'auth'],
    ['the database not configured', { databaseConfigured: false }, 'database'],
  ])('refuses %s', (_what, change, word) => {
    expect(deploy.checkHealth({ ...ok, ...change }, { checkoutEnabled: false }).join()).toContain(word);
  });

  it('refuses an answer that is not JSON', () => {
    expect(deploy.checkHealth(null, { checkoutEnabled: false })).toHaveLength(1);
  });
});

describe('writeDeployment', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'horario-deploy-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const SHA = 'a'.repeat(40);
  const read = () => JSON.parse(fs.readFileSync(path.join(dir, 'deployment.json'), 'utf8'));

  it('names the deploy commit only (a Vercel Git build\'s commit no longer counts, CHG-155), else null', () => {
    deploy.writeDeployment(dir, { HORARIO_DEPLOY_SHA: SHA, VERCEL_GIT_COMMIT_SHA: 'b'.repeat(40) }, new Date('2026-12-11T00:00:00Z'));
    expect(read()).toEqual({ commit: SHA, built_at: '2026-12-11T00:00:00.000Z' });
    deploy.writeDeployment(dir, { VERCEL_GIT_COMMIT_SHA: 'B'.repeat(40) });
    expect(read().commit).toBeNull();
    deploy.writeDeployment(dir, { HORARIO_DEPLOY_SHA: 'B'.repeat(40) });
    expect(read().commit).toBe('b'.repeat(40));
    deploy.writeDeployment(dir, { HORARIO_DEPLOY_SHA: 'abc123' });
    expect(read().commit).toBeNull();
  });

  it('refuses a build folder that does not exist', () => {
    expect(() => deploy.writeDeployment(path.join(dir, 'missing'), {})).toThrow('run expo export first');
  });
});

describe('Workers deploy files (CHG-155)', () => {
  it('reads no CSP from headers without one', () => {
    expect(deploy.cspFromHeaders({ all: { 'X-Frame-Options': 'DENY' } })).toBeNull();
    expect(deploy.cspFromHeaders(null)).toBeNull();
    expect(deploy.cspFromHeaders({ all: { 'content-security-policy': "default-src 'self'" } })).toBe("default-src 'self'");
  });

  it('writes _headers with the security headers on every asset and one Cache-Control on hashed paths only', () => {
    const text = deploy.assetHeadersFile(HEADERS);
    const blocks = text.split('\n').filter((l) => l && !l.startsWith('#'));
    const all = blocks.slice(blocks.indexOf('/*') + 1, blocks.indexOf(HEADERS.immutable.paths[0]));
    expect(all.some((l) => l.startsWith('  Content-Security-Policy: '))).toBe(true);
    expect(all.some((l) => /cache-control/i.test(l))).toBe(false);
    for (const p of HEADERS.immutable.paths) expect(blocks).toContain(p);
    expect(text.match(/Cache-Control/g)).toHaveLength(HEADERS.immutable.paths.length);
  });

  it('reads the last version upload from wrangler\'s output file and ignores other lines', () => {
    const out = [
      '{"type":"wrangler-session","version":1}',
      'not json',
      '{"type":"version-upload","version":1,"version_id":"v-1","preview_url":"https://abc-equipara.x.workers.dev"}',
      '{"type":"version-upload","version":1,"version_id":"v-2","preview_url":"javascript:alert(1)"}',
    ].join('\n');
    expect(deploy.versionUploadFrom(out)).toEqual({ versionId: 'v-2', previewUrl: null });
    expect(deploy.versionUploadFrom(out.split('\n').slice(0, 3).join('\n'))).toEqual({
      versionId: 'v-1',
      previewUrl: 'https://abc-equipara.x.workers.dev',
    });
    expect(deploy.versionUploadFrom('{"type":"version-upload","version_id":""}')).toBeNull();
    expect(deploy.versionUploadFrom('')).toBeNull();
  });

  it('keeps only the app\'s names in the environment file, never a server secret', () => {
    const text = deploy.envFileFrom({
      EXPO_PUBLIC_APP_ENV: 'production',
      CLERK_JWKS_URL: 'https://clerk.equipara.app/.well-known/jwks.json',
      PADDLE_PRICE_PRO_MONTH: 'pri_1',
      HORARIO_INSECURE_DEV_AUTH: '1',
      SUPABASE_SERVICE_ROLE_KEY: fake('sb', 'secret', 'x'),
      PADDLE_API_KEY: fake('pdl', 'live', 'apikey', 'x'),
      PATH: '/usr/bin',
      GITHUB_TOKEN: 'ghs_x',
    });
    expect(deploy.parseDotenv(text)).toEqual({
      CLERK_JWKS_URL: 'https://clerk.equipara.app/.well-known/jwks.json',
      EXPO_PUBLIC_APP_ENV: 'production',
      HORARIO_INSECURE_DEV_AUTH: '1',
      PADDLE_PRICE_PRO_MONTH: 'pri_1',
    });
  });

  it('builds the upload config from wrangler.jsonc: vars, the commit and both custom domains, no secret', () => {
    const base = fs.readFileSync(path.join(REPO, 'wrangler.jsonc'), 'utf8');
    const config = deploy.wranglerConfig(base, { ...GOOD, SUPABASE_SERVICE_ROLE_KEY: fake('sb', 'secret', 'x') }, 'a'.repeat(40));
    expect(config.main).toBe('worker/index.ts');
    expect(config.vars.NODE_ENV).toBe('production');
    expect(config.vars.HORARIO_DEPLOY_SHA).toBe('a'.repeat(40));
    expect(config.vars.EXPO_PUBLIC_APP_ORIGIN).toBe('https://equipara.app');
    expect(config.vars).not.toHaveProperty('SUPABASE_SERVICE_ROLE_KEY');
    expect(config.routes).toEqual([
      { pattern: 'equipara.app', custom_domain: true },
      { pattern: 'www.equipara.app', custom_domain: true },
    ]);
    expect(deploy.wranglerConfig(base, { EXPO_PUBLIC_APP_ORIGIN: 'not a url' }).routes).toBeUndefined();
  });
});

describe('waitForCommit', () => {
  const SHA = 'c'.repeat(40);
  const answer = (body: unknown, status = 200) =>
    ({ status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) }) as unknown as Response;
  const pause = async () => undefined;

  it('waits through an older commit until the site names this one', async () => {
    const seen = [{ commit: 'd'.repeat(40) }, { commit: 'd'.repeat(40) }, { commit: SHA }];
    const fetchImpl = jest.fn(async () => answer(seen.shift()));
    const result = await deploy.waitForCommit('https://equipara.app/', SHA, { attempts: 5, intervalMs: 0, fetchImpl: fetchImpl as unknown as typeof fetch, pause });
    expect(result.code).toBe(0);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect((fetchImpl.mock.calls[0] as unknown[])[0]).toBe('https://equipara.app/deployment.json');
  });

  it('exits 1 when the site keeps another commit, 2 when it cannot be read', async () => {
    const other = await deploy.waitForCommit('https://equipara.app', SHA, { attempts: 2, intervalMs: 0, fetchImpl: (async () => answer({ commit: null })) as unknown as typeof fetch, pause });
    expect(other).toMatchObject({ code: 1, seen: null });
    const down = await deploy.waitForCommit('https://equipara.app', SHA, { attempts: 2, intervalMs: 0, fetchImpl: (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch, pause });
    expect(down.code).toBe(2);
    expect(down.detail).toContain('ECONNREFUSED');
    const html = await deploy.waitForCommit('https://equipara.app', SHA, { attempts: 1, intervalMs: 0, fetchImpl: (async () => answer('<html>', 200)) as unknown as typeof fetch, pause });
    expect(html.code).toBe(2);
  });

  it('says why when the version URL is refused', async () => {
    const result = await deploy.waitForCommit('https://abc-equipara.x.workers.dev', SHA, { attempts: 1, intervalMs: 0, fetchImpl: (async () => answer('Authentication Required', 401)) as unknown as typeof fetch, pause });
    expect(result.detail).toContain('Cloudflare Access');
  });
});
