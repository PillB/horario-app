/**
 * @jest-environment node
 *
 * scripts/deploy/deploy.sh end to end, in a throwaway git repository with fake
 * `vercel` and `supabase` commands and a local HTTP server standing in for the
 * staged deployment and the live site. Each refusal is checked by what did NOT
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
const GOOD_ENV = [
  'EXPO_PUBLIC_SUPABASE_URL="https://abcdefghij.supabase.co"',
  `EXPO_PUBLIC_SUPABASE_ANON_KEY="${['sb', 'publishable', 'abc'].join('_')}"`,
  `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY="${pk}"`,
  'EXPO_PUBLIC_APP_ENV="production"',
  'EXPO_PUBLIC_APP_ORIGIN="https://equipara.app"',
  'CLERK_JWKS_URL="https://clerk.equipara.app/.well-known/jwks.json"',
  'CLERK_AUTHORIZED_PARTIES="https://equipara.app"',
  'SUPABASE_SERVICE_ROLE_KEY=""',
].join('\n');
const HEALTH_OK = { status: 'ok', environment: 'production', commit: null, authConfigured: true, databaseConfigured: true, billing: 'off' };

const FAKE_VERCEL = `#!/usr/bin/env bash
set -e
echo "vercel $*" >> "$FAKE_LOG"
case "$1" in
  pull) mkdir -p .vercel && cp "$FAKE_ENV_FILE" .vercel/.env.production.local ;;
  build)
    mkdir -p .vercel/output/static
    if [ "\${FAKE_BUILD_NO_SHA:-}" = 1 ]; then unset HORARIO_DEPLOY_SHA; fi
    node scripts/deploy/deployment.js write .vercel/output/static >/dev/null ;;
  deploy)
    echo "Vercel CLI 68.9.0" >&2
    cp .vercel/output/static/deployment.json "$FAKE_STATE/staged.json"
    echo "$FAKE_STAGED_URL" ;;
  promote) [ "\${FAKE_PROMOTE_NOOP:-}" = 1 ] || cp "$FAKE_STATE/staged.json" "$FAKE_STATE/live.json" ;;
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
const setEnvFile = (text: string) => fs.writeFileSync(path.join(state, 'env'), text);

beforeAll(async () => {
  server = http.createServer((req, res) => {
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
  for (const dir of [work, state, bin, path.join(work, 'scripts', 'deploy')]) fs.mkdirSync(dir, { recursive: true });
  for (const name of ['deploy.sh', 'deployment.js']) {
    fs.copyFileSync(path.join(REPO, 'scripts', 'deploy', name), path.join(work, 'scripts', 'deploy', name));
  }
  fs.writeFileSync(path.join(work, 'README.md'), 'app\n');
  // The repository's CSP with the fixture's production Clerk host added, as the owner will (CHG-146: check-env reads it).
  const vercelJson = fs.readFileSync(path.join(REPO, 'vercel.json'), 'utf8')
    .replace('script-src ', 'script-src https://clerk.equipara.app ')
    .replace('connect-src ', 'connect-src https://clerk.equipara.app ');
  fs.writeFileSync(path.join(work, 'vercel.json'), vercelJson);
  fs.writeFileSync(path.join(bin, 'vercel'), FAKE_VERCEL, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'supabase'), FAKE_SUPABASE, { mode: 0o755 });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(tmp, 'origin.git')], { env: { ...process.env, ...GIT_ENV } });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  git('remote', 'add', 'origin', path.join(tmp, 'origin.git'));
  git('push', '-q', 'origin', 'main');
  setEnvFile(GOOD_ENV);
  setHealth(HEALTH_OK);
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

type Run = { code: number; out: string; err: string };
const run = (extra: Record<string, string | undefined> = {}): Promise<Run> => {
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...GIT_ENV,
    PATH: `${path.join(tmp, 'bin')}:${process.env.PATH}`,
    VERCEL_BIN: 'vercel',
    SUPABASE_BIN: 'supabase',
    VERCEL_TOKEN: 'token', VERCEL_ORG_ID: 'team_1', VERCEL_PROJECT_ID: 'prj_1',
    SUPABASE_ACCESS_TOKEN: 'sbp_1', SUPABASE_PROD_PROJECT_REF: 'abcdefghij', SUPABASE_DB_PASSWORD: 'pw',
    HORARIO_PRODUCTION_URL: `${base}/live`,
    HORARIO_LIVE_ATTEMPTS: '2', HORARIO_LIVE_INTERVAL_MS: '10',
    FAKE_LOG: log, FAKE_STATE: state, FAKE_ENV_FILE: path.join(state, 'env'), FAKE_STAGED_URL: `${base}/staged`,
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
  it('migrates, stages, checks, promotes and confirms the live commit, in that order', async () => {
    const sha = git('rev-parse', 'HEAD');
    const result = await run();
    expect(result.err).not.toContain('STOP');
    expect(result.code).toBe(0);
    expect(kinds()).toEqual([
      'vercel pull', 'vercel build', 'supabase link', 'supabase migration', 'supabase db', 'vercel deploy', 'vercel promote',
    ]);
    expect(calls()).toContain('vercel deploy --prebuilt --prod --skip-domain --archive=tgz --token=token');
    expect(calls()).toContain(`vercel promote ${base}/staged --yes --timeout=5m --token=token`);
    expect(JSON.parse(fs.readFileSync(path.join(state, 'live.json'), 'utf8')).commit).toBe(sha);
    expect(result.out).toContain(`Live: ${sha}`);
  });

  it('lists every missing setting at once and touches nothing', async () => {
    const result = await run({ VERCEL_TOKEN: undefined, SUPABASE_DB_PASSWORD: '', HORARIO_PRODUCTION_URL: undefined });
    expect(result.code).toBe(1);
    expect(result.err).toContain('VERCEL_TOKEN SUPABASE_DB_PASSWORD HORARIO_PRODUCTION_URL');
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
    setEnvFile(GOOD_ENV.replace(pk, `pk_test_${Buffer.from('clerk.equipara.app$').toString('base64')}`).replace('"production"', '"preview"'));
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.err).toContain('2 problem(s)');
    expect(result.err).toContain('pk_test_');
    expect(kinds()).toEqual(['vercel pull']);
  });

  it('refuses a build that does not name the commit, before migrating', async () => {
    const result = await run({ FAKE_BUILD_NO_SHA: '1' });
    expect(result.code).toBe(1);
    expect(result.err).toContain('names null');
    expect(kinds()).toEqual(['vercel pull', 'vercel build']);
  });

  it('does not deploy the app when a migration fails', async () => {
    const result = await run({ FAKE_MIGRATION_FAIL: '1' });
    expect(result.code).toBe(1);
    expect(result.err).toContain('the migration failed');
    expect(kinds()).not.toContain('vercel deploy');
  });

  it('does not give the domain to a staged deployment whose health check fails', async () => {
    setHealth({ ...HEALTH_OK, databaseConfigured: false });
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.err).toContain('database is not configured');
    expect(kinds()).toContain('vercel deploy');
    expect(kinds()).not.toContain('vercel promote');
    expect(fs.existsSync(path.join(state, 'live.json'))).toBe(false);
  });

  it('fails loudly when the live site does not serve the commit after promotion', async () => {
    const result = await run({ FAKE_PROMOTE_NOOP: '1' });
    expect(result.code).toBe(1);
    expect(result.err).toContain('does not serve');
  });
});
