/**
 * @jest-environment node
 *
 * scripts/deploy/deploy-interactive.sh, the wrapper a person runs from their own
 * computer. It is copied into a temp directory next to a fake deploy.sh that
 * records the environment it was started with, so "deploy ran with these
 * settings" and "nothing was deployed" are both read from a file, not assumed.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO = path.resolve(__dirname, '..', '..');
const WRAPPER = path.join(REPO, 'scripts', 'deploy', 'deploy-interactive.sh');
const DOC = path.join(REPO, 'docs', 'manual-setup', 'DEPLOY_PRODUCTION.md');

const NAMES = [
  'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'HORARIO_PRODUCTION_ENV_FILE',
  'SUPABASE_ACCESS_TOKEN', 'SUPABASE_PROD_PROJECT_REF', 'SUPABASE_DB_PASSWORD',
  'HORARIO_PRODUCTION_URL',
];

let dir: string;
let record: string;
let fakeSupabase: string;
let envFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-interactive-'));
  fs.copyFileSync(WRAPPER, path.join(dir, 'deploy-interactive.sh'));
  record = path.join(dir, 'deploy-ran.env');
  // Records every setting it was given, one NAME=value per line, and nothing else.
  fs.writeFileSync(
    path.join(dir, 'deploy.sh'),
    `#!/usr/bin/env bash\nfor n in ${NAMES.join(' ')} HORARIO_ALLOW_TEST_KEYS EXPO_PUBLIC_APP_ENV; do printf '%s=%s\\n' "$n" "\${!n:-}"; done > "$RECORD"\n`,
  );
  envFile = path.join(dir, 'production.env');
  fs.writeFileSync(envFile, 'EXPO_PUBLIC_APP_ENV="production"\n');
  fakeSupabase = path.join(dir, 'supabase');
  fs.writeFileSync(fakeSupabase, '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function run(answers: string | null, env: Record<string, string> = {}) {
  const base: Record<string, string | undefined> = { ...process.env };
  for (const n of [...NAMES, 'HORARIO_SKIP_MIGRATIONS', 'HORARIO_SKIP_LIVE_CHECK', 'HORARIO_ALLOW_TEST_KEYS', 'EXPO_PUBLIC_APP_ENV']) delete base[n];
  let input = '/nonexistent/no-terminal';
  if (answers !== null) {
    input = path.join(dir, 'answers');
    fs.writeFileSync(input, answers);
  }
  const res = spawnSync('bash', [path.join(dir, 'deploy-interactive.sh')], {
    env: { ...base, RECORD: record, SUPABASE_BIN: fakeSupabase, HORARIO_PROMPT_INPUT: input, ...env },
    encoding: 'utf8',
  });
  const ran = fs.existsSync(record)
    ? Object.fromEntries(fs.readFileSync(record, 'utf8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
    : null;
  return { status: res.status, out: `${res.stdout}${res.stderr}`, ran };
}

const allSet = () => ({
  CLOUDFLARE_API_TOKEN: 'vt', CLOUDFLARE_ACCOUNT_ID: 'acct_1', HORARIO_PRODUCTION_ENV_FILE: envFile,
  SUPABASE_ACCESS_TOKEN: 'sbp_1', SUPABASE_PROD_PROJECT_REF: 'abcdefghij', SUPABASE_DB_PASSWORD: 'pw',
  HORARIO_PRODUCTION_URL: 'https://equipara.app',
});

test('with every setting in the environment it asks nothing and hands them to deploy.sh', () => {
  // run(null) points the prompt input at a path that does not exist, so a question would stop it.
  const r = run(null, { ...allSet(), HORARIO_ALLOW_TEST_KEYS: '1' });
  expect(r.out).not.toMatch(/Cloudflare API token|STOP/);
  expect(r.status).toBe(0);
  expect(r.ran).toEqual({ ...allSet(), HORARIO_ALLOW_TEST_KEYS: '1', EXPO_PUBLIC_APP_ENV: 'production' });
});

test('asks for each missing setting in order, trims pasted whitespace, and never prints a secret', () => {
  const answers = ['  vt-SECRET-1 ', 'acct_9', `${envFile} `, 'sbp_SECRET-2', 'refrefref1', 'pw-SECRET-3', 'https://site.example\t', ''].join('\n');
  const r = run(answers);
  expect(r.status).toBe(0);
  expect(r.ran).toEqual({
    CLOUDFLARE_API_TOKEN: 'vt-SECRET-1', CLOUDFLARE_ACCOUNT_ID: 'acct_9', HORARIO_PRODUCTION_ENV_FILE: envFile,
    SUPABASE_ACCESS_TOKEN: 'sbp_SECRET-2', SUPABASE_PROD_PROJECT_REF: 'refrefref1', SUPABASE_DB_PASSWORD: 'pw-SECRET-3',
    HORARIO_PRODUCTION_URL: 'https://site.example', HORARIO_ALLOW_TEST_KEYS: '', EXPO_PUBLIC_APP_ENV: 'production',
  });
  expect(r.out).not.toMatch(/SECRET/);
  expect(r.out.match(/\(hidden\)/g)).toHaveLength(3);
  const order = ['Cloudflare API token', 'Cloudflare account id', 'Production variables', 'Supabase personal access token', 'Supabase project ref', 'database password', "site's address"];
  const at = order.map((label) => r.out.indexOf(label));
  expect(at.every((i) => i >= 0)).toBe(true);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
});

test('keeps the database password exactly as typed, spaces included, but drops a pasted line ending', () => {
  const answers = ['vt', 'acct_9', envFile, 'sbp_1', 'refrefref1', ' correct horse battery staple \r', 'https://site.example', ''].join('\n');
  const r = run(answers);
  expect(r.status).toBe(0);
  expect(r.ran?.SUPABASE_DB_PASSWORD).toBe(' correct horse battery staple ');
  expect(r.out).not.toMatch(/horse/);
});

test('only the settings not already set are asked for', () => {
  const r = run('acct_only\n', { ...allSet(), CLOUDFLARE_ACCOUNT_ID: '' });
  expect(r.status).toBe(0);
  expect(r.out).not.toMatch(/Cloudflare API token/);
  expect(r.ran?.CLOUDFLARE_ACCOUNT_ID).toBe('acct_only');
});

test('a Production variables file that cannot be read stops it, and deploy.sh never runs', () => {
  const r = run(null, { ...allSet(), HORARIO_PRODUCTION_ENV_FILE: path.join(dir, 'missing.env') });
  expect(r.status).toBe(1);
  expect(r.out).toContain('cannot read the Production variables file');
  expect(r.ran).toBeNull();
});

test('empty answers stop it, naming every one, and deploy.sh never runs', () => {
  const r = run(['vt', '', envFile, '', 'ref', 'pw', 'https://x.example'].join('\n'));
  expect(r.status).toBe(1);
  expect(r.out).toContain('no value was given for: CLOUDFLARE_ACCOUNT_ID SUPABASE_ACCESS_TOKEN');
  expect(r.out).toContain('Nothing was deployed');
  expect(r.ran).toBeNull();
});

test('a missing Supabase CLI stops it before any question', () => {
  const r = run('vt\n', { SUPABASE_BIN: path.join(dir, 'no-such-supabase') });
  expect(r.status).toBe(1);
  expect(r.out).toContain('supabase CLI');
  expect(r.out).toContain('Nothing was asked and nothing was deployed');
  expect(r.out).not.toMatch(/Cloudflare API token/);
  expect(r.ran).toBeNull();
});

test('HORARIO_SKIP_MIGRATIONS=1 needs no Supabase CLI and asks nothing about Supabase', () => {
  const r = run(`vt\nacct\n${envFile}\nhttps://x.example\n`, { SUPABASE_BIN: path.join(dir, 'no-such-supabase'), HORARIO_SKIP_MIGRATIONS: '1' });
  expect(r.status).toBe(0);
  expect(r.out).not.toMatch(/Supabase/);
  expect(r.ran?.HORARIO_PRODUCTION_URL).toBe('https://x.example');
  expect(r.ran?.SUPABASE_DB_PASSWORD).toBe('');
});

test('with no terminal and settings missing it stops and points to deploy.sh', () => {
  const r = run(null);
  expect(r.status).toBe(1);
  expect(r.out).toContain('there is no terminal to ask in');
  expect(r.ran).toBeNull();
});

test('the paste blocks in the runbook are valid bash and run the wrapper from main', () => {
  const doc = fs.readFileSync(DOC, 'utf8');
  const section = doc.slice(doc.indexOf('## From your Mac'), doc.indexOf('## By hand, and rolling back'));
  const blocks = [...section.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
  expect(blocks).toHaveLength(2);
  for (const b of blocks) {
    const res = spawnSync('bash', ['-n'], { input: b, encoding: 'utf8' });
    expect({ block: b, err: res.stderr, status: res.status }).toEqual({ block: b, err: '', status: 0 });
  }
  expect(blocks[0]).toMatch(/git fetch origin main[\s\S]*git checkout main[\s\S]*git pull --ff-only origin main[\s\S]*npm ci[\s\S]*bash scripts\/deploy\/deploy-interactive\.sh/);
  expect(fs.existsSync(path.join(REPO, 'scripts', 'deploy', 'deploy-interactive.sh'))).toBe(true);
});
