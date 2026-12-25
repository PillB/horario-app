/**
 * @jest-environment node
 *
 * scripts/deploy/deploy.sh end to end, in a throwaway git repository with fake
 * `expo`, `wrangler` and `supabase` commands and a local HTTP server standing in for
 * the uploaded version's URL and the live site (Cloudflare Workers, CHG-165). Each refusal is checked by what did NOT
 * run: the fakes log every call, so "nothing was deployed" is a fact here.
 */
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

jest.setTimeout(60_000);

const REPO = path.resolve(__dirname, '..', '..');
const GIT_ENV = {
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_NOSYSTEM: '1', HOME: os.tmpdir(),
};

const pk = `pk_live_${Buffer.from('clerk.equipara.app$').toString('base64')}`;
/** The Production variables, as the GitHub environment "production" gives them to the job. */
const GOOD_ENV: Record<string, string> = {
  EXPO_PUBLIC_SUPABASE_URL: 'https://abcdefghij.supabase.co',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: ['sb', 'publishable', 'abc'].join('_'),
  EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: pk,
  EXPO_PUBLIC_APP_ENV: 'production',
  EXPO_PUBLIC_APP_ORIGIN: 'https://equipara.app',
  CLERK_JWKS_URL: 'https://clerk.equipara.app/.well-known/jwks.json',
  CLERK_AUTHORIZED_PARTIES: 'https://equipara.app',
};
const HEALTH_OK = { status: 'ok', environment: 'production', commit: null, authConfigured: true, databaseConfigured: true, billing: 'off' };

const FAKE_EXPO = `#!/usr/bin/env bash
set -e
echo "expo $*" >> "$FAKE_LOG"
if [ "\${FAKE_BUILD_FAIL:-}" = 1 ]; then echo "metro failed" >&2; exit 1; fi
mkdir -p dist/client dist/server
echo '<html></html>' > dist/server/index.html
`;
const FAKE_WRANGLER = `#!/usr/bin/env bash
set -e
echo "wrangler $*" >> "$FAKE_LOG"
case "$1 $2" in
  "versions upload")
    cp dist/client/deployment.json "$FAKE_STATE/staged.json"
    cp wrangler.production.json "$FAKE_STATE/uploaded-config.json"
    echo '{"type":"wrangler-session","version":1}' >> "$WRANGLER_OUTPUT_FILE_PATH"
    echo '{"type":"version-upload","version":1,"worker_name":"equipara","version_id":"v-123","preview_url":"'"$FAKE_STAGED_URL"'"}' >> "$WRANGLER_OUTPUT_FILE_PATH" ;;
  "versions deploy") [ "\${FAKE_PROMOTE_NOOP:-}" = 1 ] || cp "$FAKE_STATE/staged.json" "$FAKE_STATE/live.json" ;;
esac
`;
const FAKE_SUPABASE = `#!/usr/bin/env bash
echo "supabase $*" >> "$FAKE_LOG"
if [ "$1 $2" = "db push" ] && [ "\${FAKE_MIGRATION_FAIL:-}" = 1 ]; then echo "migration failed" >&2; exit 1; fi
exit 0
`;

let tmp: string;
let work: string;
let state: string;
let log: string;
let server: http.Server;
let base: string;

const git = (...args: string[]) => execFileSync('git', args, { cwd: work, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' }).trim();
const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);
const setHealth = (body: object) => fs.writeFileSync(path.join(state, 'health.json'), JSON.stringify(body));

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/staged/') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<html></html>');
      return;
    }
    const file = { '/staged/deployment.json': 'staged.json', '/staged/api/health': 'health.json', '/live/deployment.json': 'live.json' }[req.url || ''];
    const full = file && path.join(state, file);
    if (!full || !fs.existsSync(full)) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(fs.readFileSync(full));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'horario-deploy-sh-'));
  work = path.join(tmp, 'work');
  state = path.join(tmp, 'state');
  log = path.join(tmp, 'calls.log');
  const bin = path.join(tmp, 'bin');
  for (const dir of [work, state, bin, path.join(work, 'scripts', 'deploy'), path.join(work, 'worker')]) fs.mkdirSync(dir, { recursive: true });
  for (const name of ['deploy.sh', 'deployment.js']) {
    fs.copyFileSync(path.join(REPO, 'scripts', 'deploy', name), path.join(work, 'scripts', 'deploy', name));
  }
  fs.copyFileSync(path.join(REPO, 'wrangler.jsonc'), path.join(work, 'wrangler.jsonc'));
  fs.writeFileSync(path.join(work, '.gitignore'), 'dist/\n.deploy/\nwrangler.production.json\n');
  fs.writeFileSync(path.join(work, 'README.md'), 'app\n');
  // The repository's CSP with the fixture's production Clerk host added, as the owner will (CHG-146: check-env reads it).
  const headers = fs.readFileSync(path.join(REPO, 'worker', 'headers.json'), 'utf8')
    .replace('script-src ', 'script-src https://clerk.equipara.app ')
    .replace('connect-src ', 'connect-src https://clerk.equipara.app ');
  fs.writeFileSync(path.join(work, 'worker', 'headers.json'), headers);
  fs.writeFileSync(path.join(bin, 'expo'), FAKE_EXPO, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'wrangler'), FAKE_WRANGLER, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'supabase'), FAKE_SUPABASE, { mode: 0o755 });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(tmp, 'origin.git')], { env: { ...process.env, ...GIT_ENV } });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  git('remote', 'add', 'origin', path.join(tmp, 'origin.git'));
  git('push', '-q', 'origin', 'main');
  setHealth(HEALTH_OK);
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

type Run = { code: number; out: string; err: string };
const run = (extra: Record<string, string | undefined> = {}): Promise<Run> => {
  // The runner's own app variables must not leak into the Production environment under test.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(EXPO_PUBLIC_|CLERK_|PADDLE_PRICE_|HORARIO_)/.test(k)));
  const env: Record<string, string | undefined> = {
    ...inherited,
    ...GIT_ENV,
    PATH: `${path.join(tmp, 'bin')}:${process.env.PATH}`,
    WRANGLER_BIN: 'wrangler',
    EXPO_BIN: 'expo',
    SUPABASE_BIN: 'supabase',
    CLOUDFLARE_API_TOKEN: 'token', CLOUDFLARE_ACCOUNT_ID: '12bafcc50c6eab61141d36cb48df3ab9',
    ...GOOD_ENV,
    SUPABASE_ACCESS_TOKEN: 'sbp_1', SUPABASE_PROD_PROJECT_REF: 'abcdefghij', SUPABASE_DB_PASSWORD: 'pw',
    HORARIO_PRODUCTION_URL: `${base}/live`,
    HORARIO_LIVE_ATTEMPTS: '2', HORARIO_LIVE_INTERVAL_MS: '10',
    FAKE_LOG: log, FAKE_STATE: state, FAKE_STAGED_URL: `${base}/staged`,
    ...extra,
  };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  return new Promise((resolve) => {
    execFile('bash', [path.join(work, 'scripts', 'deploy', 'deploy.sh')], { cwd: work, env: env as NodeJS.ProcessEnv }, (error, out, err) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out, err });
    });
  });
};

const kinds = () => calls().map((c) => c.split(' ').slice(0, 2).join(' '));

describe('deploy.sh', () => {
  it('builds, migrates, uploads a version, checks it, deploys it and confirms the live commit, in that order', async () => {
    const sha = git('rev-parse', 'HEAD');
    const result = await run();
    expect(result.err).not.toContain('STOP');
    expect(result.code).toBe(0);
    expect(kinds()).toEqual([
      'expo export', 'supabase link', 'supabase migration', 'supabase db', 'wrangler versions', 'wrangler versions', 'wrangler triggers',
    ]);
    expect(calls()).toContain(`wrangler versions upload --config wrangler.production.json --tag ${sha.slice(0, 12)} --message ${sha}`);
    expect(calls()).toContain(`wrangler versions deploy v-123@100% --config wrangler.production.json --message ${sha} --yes`);
    expect(calls()).toContain('wrangler triggers deploy --config wrangler.production.json');
    expect(JSON.parse(fs.readFileSync(path.join(state, 'live.json'), 'utf8')).commit).toBe(sha);
    expect(result.out).toContain(`Live: ${sha}`);
  });

  it('uploads the Production variables, the commit and both custom domains, and no secret', async () => {
    const sha = git('rev-parse', 'HEAD');
    // Built from parts at run time: gitleaks matches these prefixes in the source (.gitleaks.toml).
    const serviceKey = ['sb', 'secret', 'must', 'not', 'upload'].join('_');
    const paddleKey = ['pdl', 'live', 'apikey', 'x'].join('_');
    const result = await run({ SUPABASE_SERVICE_ROLE_KEY: serviceKey, PADDLE_API_KEY: paddleKey });
    expect(result.code).toBe(0);
    const uploaded = JSON.parse(fs.readFileSync(path.join(state, 'uploaded-config.json'), 'utf8'));
    expect(uploaded.vars).toMatchObject({ ...GOOD_ENV, NODE_ENV: 'production', HORARIO_DEPLOY_SHA: sha });
    expect(uploaded.routes).toEqual([
      { pattern: 'equipara.app', custom_domain: true },
      { pattern: 'www.equipara.app', custom_domain: true },
    ]);
    const text = JSON.stringify(uploaded);
    expect(text).not.toContain(serviceKey);
    expect(text).not.toContain(paddleKey);
  });

  it('lists every missing setting at once and touches nothing', async () => {
    const result = await run({ CLOUDFLARE_API_TOKEN: undefined, SUPABASE_DB_PASSWORD: '', HORARIO_PRODUCTION_URL: undefined });
    expect(result.code).toBe(1);
    expect(result.err).toContain('CLOUDFLARE_API_TOKEN SUPABASE_DB_PASSWORD HORARIO_PRODUCTION_URL');
    expect(calls()).toEqual([]);
  });

  it('refuses a checkout behind origin/main, and deploys it only as a declared rollback', async () => {
    fs.writeFileSync(path.join(work, 'README.md'), 'app v2\n');
    git('commit', '-q', '-am', 'second');
    git('push', '-q', 'origin', 'main');
    git('reset', '-q', '--hard', 'HEAD~1');
    const refused = await run();
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('origin/main is at');
    expect(refused.err).toContain('second');
    expect(calls()).toEqual([]);

    const rollback = await run({ HORARIO_DEPLOY_ANY_COMMIT: '1' });
    expect(rollback.code).toBe(0);
    expect(rollback.out).toContain('Commit check SKIPPED');
    expect(JSON.parse(fs.readFileSync(path.join(state, 'live.json'), 'utf8')).commit).toBe(git('rev-parse', 'HEAD'));
  });

  it('refuses a checkout with local changes, untracked files included', async () => {
    fs.writeFileSync(path.join(work, 'new-page.tsx'), 'export {}\n');
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.err).toContain('new-page.tsx');
    expect(calls()).toEqual([]);
  });

  it('refuses a broken Production environment before building or migrating', async () => {
    const result = await run({
      EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from('clerk.equipara.app$').toString('base64')}`,
      EXPO_PUBLIC_APP_ENV: 'preview',
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('2 problem(s)');
    expect(result.err).toContain('pk_test_');
    expect(calls()).toEqual([]);
  });

  it('refuses a development switch in the Production environment', async () => {
    const result = await run({ HORARIO_INSECURE_DEV_AUTH: '1' });
    expect(result.code).toBe(1);
    expect(result.err).toContain('HORARIO_INSECURE_DEV_AUTH is set');
    expect(calls()).toEqual([]);
  });

  it('stops when the web export fails, before migrating', async () => {
    const result = await run({ FAKE_BUILD_FAIL: '1' });
    expect(result.code).toBe(1);
    expect(result.err).toContain('the web export failed');
    expect(kinds()).toEqual(['expo export']);
  });

  it('does not deploy the app when a migration fails', async () => {
    const result = await run({ FAKE_MIGRATION_FAIL: '1' });
    expect(result.code).toBe(1);
    expect(result.err).toContain('the migration failed');
    expect(kinds()).not.toContain('wrangler versions');
  });

  it('does not deploy an uploaded version whose health check fails', async () => {
    setHealth({ ...HEALTH_OK, databaseConfigured: false });
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.err).toContain('database is not configured');
    expect(calls().some((c) => c.startsWith('wrangler versions upload'))).toBe(true);
    expect(calls().some((c) => c.startsWith('wrangler versions deploy'))).toBe(false);
    expect(fs.existsSync(path.join(state, 'live.json'))).toBe(false);
  });

  it('fails loudly when the live site does not serve the commit after the deploy', async () => {
    const result = await run({ FAKE_PROMOTE_NOOP: '1' });
    expect(result.code).toBe(1);
    expect(result.err).toContain('does not serve');
  });
});
