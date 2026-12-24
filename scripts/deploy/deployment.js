#!/usr/bin/env node
/**
 * The checks behind a production deploy (scripts/deploy/deploy.sh and
 * .github/workflows/deploy.yml). Plain Node, no dependencies, so it runs before
 * `npm ci` and inside the deploy script's own test.
 *
 *   node scripts/deploy/deployment.js write <dir>
 *       Writes <dir>/deployment.json: the commit being built (HORARIO_DEPLOY_SHA,
 *       else VERCEL_GIT_COMMIT_SHA on Vercel's own Git builds) and the build time.
 *       vercel.json's buildCommand runs it after `expo export`, so every
 *       deployment serves /deployment.json naming its commit.
 *   node scripts/deploy/deployment.js check-env <dotenv file>
 *       Refuses a Production environment (as `vercel pull` wrote it) that would
 *       build a broken or unsafe app: every problem is printed, then exit 1.
 *   node scripts/deploy/deployment.js built <deployment.json> <sha>
 *       Exit 0 only when the built file names <sha>.
 *   node scripts/deploy/deployment.js deployment-url   (reads stdin)
 *       Prints the deployment URL from `vercel deploy` output (plain or JSON).
 *   node scripts/deploy/deployment.js smoke <sha> <deployment url> <dotenv file>
 *       The staged deployment, before it gets the domain: /deployment.json must
 *       name <sha>, and /api/health must say production with auth, database and
 *       (when checkout is on) live billing configured; sandbox billing passes only
 *       with HORARIO_ALLOW_TEST_KEYS=1, as check-env does.
 *   node scripts/deploy/deployment.js live-sha <sha> <site url>
 *       Waits until <site>/deployment.json names <sha>. Exit 0 same commit,
 *       1 another commit, 2 unreachable or unreadable.
 *
 * VERCEL_AUTOMATION_BYPASS_SECRET, when set, is sent as
 * x-vercel-protection-bypass so a protected deployment URL can be checked.
 * HORARIO_ALLOW_TEST_KEYS=1 lets check-env accept Clerk and Paddle test keys.
 * HORARIO_LIVE_ATTEMPTS / HORARIO_LIVE_INTERVAL_MS tune the waits.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SHA_RE = /^[0-9a-f]{40}$/;

/** Built into the client bundle at `expo export`: must be readable (Config, not Secret) in Vercel. */
const BUILD_REQUIRED = [
  'EXPO_PUBLIC_SUPABASE_URL',
  'EXPO_PUBLIC_SUPABASE_ANON_KEY',
  'EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY',
  'EXPO_PUBLIC_APP_ENV',
  'EXPO_PUBLIC_APP_ORIGIN',
];
/** Read by the API at run time; not secret, so they stay readable and are checked here. */
const SERVER_CONFIG_REQUIRED = ['CLERK_JWKS_URL', 'CLERK_AUTHORIZED_PARTIES'];
/**
 * Secrets the API reads at run time. Vercel keeps a Secret write-only, so
 * `vercel pull` brings it back empty; /api/health checks them on the staged
 * deployment instead (smoke).
 */
const SERVER_SECRETS = ['SUPABASE_SERVICE_ROLE_KEY', 'PADDLE_API_KEY', 'PADDLE_WEBHOOK_SECRET'];
/** Development switches that must never reach production. */
const FORBIDDEN_IN_PRODUCTION = [
  'HORARIO_INSECURE_DEV_AUTH',
  'HORARIO_DEV_ACCOUNT_ID',
  'HORARIO_DEV_PLATFORM_ADMIN',
  'EXPO_PUBLIC_ACCOUNT_ID',
  'EXPO_PUBLIC_USER_ID',
];
/** Prefixes of server-side secrets; none may sit in an EXPO_PUBLIC_ value. */
const SECRET_PREFIXES = ['sb_secret_', 'pdl_live_apikey_', 'pdl_sdbx_apikey_', 'sk_live_', 'sk_test_', 'whsec_'];

const isSet = (v) => typeof v === 'string' && v.trim().length > 0;

/** Parses a dotenv file as `vercel pull` writes it (KEY="value", JSON-style escapes). */
function parseDotenv(text) {
  const env = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m || line.startsWith('#')) continue;
    env[m[1]] = unquote(m[2]);
  }
  return env;
}

function unquote(value) {
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return JSON.parse(value);
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) return value.slice(1, -1);
  return value.replace(/\s+#.*$/, '');
}

function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** The Frontend API host a Clerk publishable key names (pk_live_<base64 of "host$">). */
function clerkKeyHost(key) {
  const m = /^pk_(live|test)_([A-Za-z0-9+/=_-]+)$/.exec(key || '');
  if (!m) return null;
  const decoded = Buffer.from(m[2], 'base64').toString('utf8');
  return decoded.endsWith('$') ? { mode: m[1], host: decoded.slice(0, -1) } : null;
}

/** The `role` claim of a Supabase JWT-style key, or null for the newer sb_publishable_ keys. */
function jwtRole(key) {
  const parts = (key || '').split('.');
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role || null;
  } catch {
    return null;
  }
}

function checkRequired(env, errors) {
  for (const name of BUILD_REQUIRED) {
    if (!isSet(env[name])) {
      errors.push(`${name} is missing or empty. EXPO_PUBLIC_ values are built into the app, so in Vercel they must be "Config" variables (a "Secret" comes back empty from vercel pull and the app would ship without it).`);
    }
  }
  for (const name of SERVER_CONFIG_REQUIRED) {
    if (!isSet(env[name])) errors.push(`${name} is missing or empty. Set it in Vercel (Production) as a "Config" variable; it is not secret.`);
  }
}

/**
 * Domains that look like this product's but belong to others (CHG-152). horario.app is Horário.app, a
 * scheduling product for salons (setup finding HOR-03); equipara.com is a domain seller's listing
 * (HOR-09); horario-app.vercel.app serves an unrelated app. Ours are equipara.app (main) and
 * equipara.dev (redirect only), registered 2026-12-12. A host on this list in the origin, the Clerk
 * authorized parties, the Clerk key or the JWKS URL would send users or tokens to someone else.
 */
const NOT_OUR_DOMAINS = ['horario.app', 'equipara.com', 'horario-app.vercel.app'];

function notOurDomain(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  return NOT_OUR_DOMAINS.find((d) => h === d || h.endsWith(`.${d}`)) || null;
}

function checkForeignHosts(env, errors) {
  const named = [
    ['EXPO_PUBLIC_APP_ORIGIN', [env.EXPO_PUBLIC_APP_ORIGIN]],
    ['CLERK_AUTHORIZED_PARTIES', (env.CLERK_AUTHORIZED_PARTIES || '').split(',')],
    ['CLERK_JWKS_URL', [env.CLERK_JWKS_URL]],
  ];
  for (const [name, values] of named) {
    for (const value of values) {
      const url = httpsUrl(String(value || '').trim());
      const owner = url && notOurDomain(url.hostname);
      if (owner) errors.push(`${name} names ${url.hostname}, which is not ours (${owner} belongs to someone else). Use equipara.app.`);
    }
  }
  const clerk = clerkKeyHost(env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY);
  const owner = clerk && notOurDomain(clerk.host);
  if (owner) errors.push(`EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY points at ${clerk.host}, which is not ours (${owner} belongs to someone else). Use the key of the Clerk instance on equipara.app.`);
}

function checkOrigin(env, errors) {
  const origin = (env.EXPO_PUBLIC_APP_ORIGIN || '').replace(/\/$/, '');
  const url = httpsUrl(origin);
  if (origin && (!url || url.origin !== origin)) {
    errors.push(`EXPO_PUBLIC_APP_ORIGIN must be an https origin with no path, like https://equipara.app (got "${origin}").`);
  }
  const proxy = env.EXPO_PUBLIC_SECURE_PROXY_URL;
  if (isSet(proxy) && proxy !== '/api/secure-proxy' && proxy !== `${origin}/api/secure-proxy`) {
    errors.push(`EXPO_PUBLIC_SECURE_PROXY_URL must be ${origin}/api/secure-proxy or be left unset (got "${proxy}"); the CSP allows only this origin.`);
  }
  const parties = (env.CLERK_AUTHORIZED_PARTIES || '').split(',').map((p) => p.trim().replace(/\/$/, ''));
  if (origin && isSet(env.CLERK_AUTHORIZED_PARTIES) && !parties.includes(origin)) {
    errors.push(`CLERK_AUTHORIZED_PARTIES must include ${origin}, or every signed-in request is refused.`);
  }
}

function checkSupabase(env, errors) {
  const url = httpsUrl(env.EXPO_PUBLIC_SUPABASE_URL);
  if (isSet(env.EXPO_PUBLIC_SUPABASE_URL) && (!url || /^(localhost|127\.|0\.0\.0\.0)/.test(url.hostname))) {
    errors.push(`EXPO_PUBLIC_SUPABASE_URL must be the production project's https URL (got "${env.EXPO_PUBLIC_SUPABASE_URL}").`);
  }
  if (jwtRole(env.EXPO_PUBLIC_SUPABASE_ANON_KEY) === 'service_role') {
    errors.push('EXPO_PUBLIC_SUPABASE_ANON_KEY holds the service_role key. It would be built into the public app and bypass every row-level security rule. Use the anon (publishable) key.');
  }
}

function checkClerk(env, errors, allowTestKeys) {
  const key = env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!isSet(key)) return;
  const parsed = clerkKeyHost(key);
  if (!parsed) {
    errors.push('EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY is not a Clerk publishable key (pk_live_... or pk_test_...).');
    return;
  }
  if (parsed.mode === 'test' && !allowTestKeys) {
    errors.push("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY is a development key (pk_test_). Production needs the production instance's pk_live_ key; set HORARIO_ALLOW_TEST_KEYS=1 to deploy with it on purpose.");
  }
  const jwks = httpsUrl(env.CLERK_JWKS_URL);
  if (isSet(env.CLERK_JWKS_URL) && !jwks) errors.push('CLERK_JWKS_URL must be an https URL.');
  if (jwks && jwks.host !== parsed.host) {
    errors.push(`CLERK_JWKS_URL is on ${jwks.host}, but the publishable key belongs to ${parsed.host}. Tokens from one Clerk instance fail against the other's keys, so every request would be refused.`);
  }
}

function checkPaddle(env, errors, allowTestKeys) {
  if (env.EXPO_PUBLIC_CHECKOUT_ENABLED !== '1') return;
  const token = env.EXPO_PUBLIC_PADDLE_CLIENT_TOKEN;
  if (!isSet(token)) errors.push('EXPO_PUBLIC_CHECKOUT_ENABLED is 1 but EXPO_PUBLIC_PADDLE_CLIENT_TOKEN is empty.');
  if (isSet(token) && token.startsWith('test_') && !allowTestKeys) {
    errors.push('EXPO_PUBLIC_PADDLE_CLIENT_TOKEN is a sandbox token (test_). Production checkout needs the live client token.');
  }
  if (env.EXPO_PUBLIC_PADDLE_ENV !== 'production' && !allowTestKeys) {
    errors.push(`EXPO_PUBLIC_CHECKOUT_ENABLED is 1 but EXPO_PUBLIC_PADDLE_ENV is "${env.EXPO_PUBLIC_PADDLE_ENV || ''}"; it must be "production" or buyers reach the sandbox checkout.`);
  }
}

function checkLeaks(env, errors) {
  for (const name of FORBIDDEN_IN_PRODUCTION) {
    if (isSet(env[name])) errors.push(`${name} is set. It is a development switch and must not exist in Production.`);
  }
  const secrets = SERVER_SECRETS.map((n) => env[n]).filter(isSet);
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith('EXPO_PUBLIC_') || !isSet(value)) continue;
    if (secrets.includes(value) || SECRET_PREFIXES.some((p) => value.startsWith(p))) {
      errors.push(`${name} holds a server secret. EXPO_PUBLIC_ values are readable by anyone who loads the app; move it to a variable without the prefix.`);
    }
  }
}

/** The Content-Security-Policy value vercel.json sends on every page, or null. */
function cspFromVercelJson(config) {
  for (const rule of (config && config.headers) || []) {
    for (const header of rule.headers || []) {
      if (String(header.key).toLowerCase() === 'content-security-policy') return String(header.value);
    }
  }
  return null;
}

/** The sources one CSP directive lists. */
function cspSources(csp, directive) {
  for (const part of csp.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name === directive) return sources;
  }
  return [];
}

/** True when a source list lets https://host through (exact host or a *.suffix wildcard). */
function cspAllowsHost(sources, host) {
  return sources.some((source) => {
    const m = /^https:\/\/([^/:]+)(?::\*)?\/?$/.exec(source);
    if (!m) return false;
    const pattern = m[1];
    return pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1 : host === pattern;
  });
}

/**
 * The page's CSP against the Production environment (CHG-146). The app loads Clerk's script from
 * the publishable key's Frontend API host and talks to it and to Supabase; a CSP that does not name
 * them breaks sign-in, and a CSP that names a custom host the configuration does not use lets a
 * domain nobody here controls run script on the page (vercel.json named clerk.horario.app, a domain
 * of another company, until CHG-146).
 */
function checkCsp(env, csp, errors) {
  if (!csp) {
    errors.push('vercel.json sends no Content-Security-Policy header. Restore it before deploying.');
    return;
  }
  const script = cspSources(csp, 'script-src');
  const connect = cspSources(csp, 'connect-src');
  const clerk = clerkKeyHost(env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY);
  if (clerk && !(cspAllowsHost(script, clerk.host) && cspAllowsHost(connect, clerk.host))) {
    errors.push(`The CSP in vercel.json does not allow https://${clerk.host} (the publishable key's Clerk host) in script-src and connect-src, so sign-in would not load. Add it to both.`);
  }
  const supabase = httpsUrl(env.EXPO_PUBLIC_SUPABASE_URL);
  if (supabase && !cspAllowsHost(connect, supabase.hostname)) {
    errors.push(`The CSP in vercel.json does not allow https://${supabase.hostname} in connect-src.`);
  }
  // A custom Clerk host (clerk.<domain>) in the CSP must be this configuration's own.
  for (const source of new Set([...script, ...connect])) {
    const m = /^https:\/\/(clerk\.[^/:*]+)/.exec(source);
    if (m && (!clerk || m[1] !== clerk.host)) {
      errors.push(`The CSP in vercel.json lets https://${m[1]} run script or receive requests, but the publishable key's Clerk host is ${clerk ? clerk.host : 'not set'}. Remove the host you do not own.`);
    }
  }
}

/** Every reason the given Production environment must not be deployed, in plain words. */
function checkProductionEnv(env, { allowTestKeys = false, csp } = {}) {
  const errors = [];
  checkRequired(env, errors);
  if (isSet(env.EXPO_PUBLIC_APP_ENV) && env.EXPO_PUBLIC_APP_ENV !== 'production') {
    errors.push(`EXPO_PUBLIC_APP_ENV is "${env.EXPO_PUBLIC_APP_ENV}"; it must be "production".`);
  }
  checkOrigin(env, errors);
  checkForeignHosts(env, errors);
  checkSupabase(env, errors);
  checkClerk(env, errors, allowTestKeys);
  checkPaddle(env, errors, allowTestKeys);
  checkLeaks(env, errors);
  if (csp !== undefined) checkCsp(env, csp, errors);
  return errors;
}

/** What /api/health must say on the staged deployment before it gets the domain. */
function checkHealth(payload, { checkoutEnabled, allowTestKeys = false }) {
  if (!payload || typeof payload !== 'object') return ['/api/health did not answer with JSON.'];
  const errors = [];
  if (payload.environment !== 'production') errors.push(`/api/health says environment "${payload.environment}", not "production".`);
  if (payload.authConfigured !== true) errors.push('/api/health says auth is not configured (CLERK_JWKS_URL is missing at run time).');
  if (payload.databaseConfigured !== true) errors.push('/api/health says the database is not configured (EXPO_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing at run time).');
  const billingOk = payload.billing === 'live' || (allowTestKeys && payload.billing === 'sandbox');
  if (checkoutEnabled && !billingOk) {
    errors.push(`Checkout is on, but /api/health says billing is "${payload.billing}". Set PADDLE_API_KEY (pdl_live_apikey_...), PADDLE_WEBHOOK_SECRET and the four PADDLE_PRICE_ ids in Vercel (Production).`);
  }
  return errors;
}

function readCommit(env) {
  const sha = (env.HORARIO_DEPLOY_SHA || env.VERCEL_GIT_COMMIT_SHA || '').trim().toLowerCase();
  return SHA_RE.test(sha) ? sha : null;
}

/** Writes <dir>/deployment.json. A build that knows no commit writes null, which a deploy refuses. */
function writeDeployment(dir, env = process.env, now = new Date()) {
  if (!fs.existsSync(dir)) throw new Error(`${dir} does not exist: run expo export first.`);
  const body = { commit: readCommit(env), built_at: now.toISOString() };
  fs.writeFileSync(path.join(dir, 'deployment.json'), `${JSON.stringify(body)}\n`);
  return body;
}

/** The deployment URL from `vercel deploy` output: a bare URL line or a JSON document. */
function deploymentUrlFrom(stdout) {
  const text = String(stdout || '').trim();
  try {
    const json = JSON.parse(text);
    const url = json.url || (json.deployment && json.deployment.url);
    if (typeof url === 'string') return url.startsWith('http') ? url : `https://${url}`;
  } catch {
    // Not JSON: the plain output prints the URL alone on a line.
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^https:\/\/\S+$|^http:\/\/(127\.0\.0\.1|localhost)[:/]\S*$/.test(l));
  return lines.length ? lines[lines.length - 1] : null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function bypassHeaders(env) {
  return isSet(env.VERCEL_AUTOMATION_BYPASS_SECRET) ? { 'x-vercel-protection-bypass': env.VERCEL_AUTOMATION_BYPASS_SECRET } : {};
}

/** GET a JSON document; { status, body } or { error }. */
async function getJson(url, headers, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(url, { headers: { ...headers, 'cache-control': 'no-cache' }, redirect: 'follow' });
    const text = await res.text();
    try {
      return { status: res.status, body: JSON.parse(text) };
    } catch {
      return { status: res.status, body: null, text: text.slice(0, 200) };
    }
  } catch (error) {
    return { error: error && error.message ? error.message : String(error) };
  }
}

function describe(result) {
  if (result.error) return `unreachable (${result.error})`;
  if (result.status === 401 || result.status === 403) {
    return `HTTP ${result.status}: the deployment is protected. Add the project's "Protection Bypass for Automation" secret as VERCEL_AUTOMATION_BYPASS_SECRET.`;
  }
  if (!result.body) return `HTTP ${result.status}, not JSON: ${result.text || ''}`;
  return `HTTP ${result.status}`;
}

/**
 * Polls <base>/deployment.json until it names `sha`.
 * @returns {Promise<{code: 0|1|2, seen: string|null, detail: string}>}
 */
async function waitForCommit(base, sha, { attempts = 30, intervalMs = 10_000, headers = {}, fetchImpl, pause = sleep } = {}) {
  const url = `${base.replace(/\/$/, '')}/deployment.json`;
  let last = { code: 2, seen: null, detail: 'not checked' };
  for (let i = 0; i < attempts; i += 1) {
    const result = await getJson(url, headers, fetchImpl);
    const seen = result.body && typeof result.body.commit !== 'undefined' ? result.body.commit : undefined;
    if (seen === sha) return { code: 0, seen, detail: `${url} names ${sha}` };
    last = seen === undefined
      ? { code: 2, seen: null, detail: `${url}: ${describe(result)}` }
      : { code: 1, seen, detail: `${url} names ${seen}, not ${sha}` };
    if (i < attempts - 1) await pause(intervalMs);
  }
  return last;
}

/** The staged deployment's commit and health, before promotion. */
async function smoke(sha, base, env, { fetchImpl, attempts = 6, intervalMs = 5_000, pause = sleep } = {}) {
  const headers = bypassHeaders(process.env);
  const commit = await waitForCommit(base, sha, { attempts, intervalMs, headers, fetchImpl, pause });
  if (commit.code !== 0) return [`The staged deployment does not serve ${sha}: ${commit.detail}.`];
  const health = await getJson(`${base.replace(/\/$/, '')}/api/health`, headers, fetchImpl);
  if (!health.body) return [`/api/health on the staged deployment: ${describe(health)}.`];
  return checkHealth(health.body, {
    checkoutEnabled: env.EXPO_PUBLIC_CHECKOUT_ENABLED === '1',
    allowTestKeys: process.env.HORARIO_ALLOW_TEST_KEYS === '1',
  });
}

const intEnv = (name, fallback) => {
  const n = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const readEnvFile = (file) => {
  if (!fs.existsSync(file)) throw new Error(`${file} does not exist: vercel pull did not write the Production environment.`);
  return parseDotenv(fs.readFileSync(file, 'utf8'));
};

const fail = (lines) => {
  for (const line of lines) console.error(`  - ${line}`);
  return 1;
};

const COMMANDS = {
  write: ([dir]) => {
    const body = writeDeployment(dir);
    console.log(`deployment.json: commit ${body.commit || 'unknown (null)'}`);
    return 0;
  },
  'check-env': ([file]) => {
    const vercelJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'vercel.json'), 'utf8'));
    const errors = checkProductionEnv(readEnvFile(file), {
      allowTestKeys: process.env.HORARIO_ALLOW_TEST_KEYS === '1',
      csp: cspFromVercelJson(vercelJson),
    });
    if (!errors.length) return 0;
    console.error(`REFUSED: Vercel's Production environment has ${errors.length} problem(s). Nothing was built or deployed.`);
    return fail(errors);
  },
  built: ([file, sha]) => {
    const body = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    if (body && body.commit === sha) return 0;
    console.error(`REFUSED: ${file} names ${body ? body.commit : 'nothing (missing)'}, not ${sha}. The buildCommand in vercel.json must run scripts/deploy/deployment.js write. Nothing was deployed.`);
    return 1;
  },
  'deployment-url': () => {
    const url = deploymentUrlFrom(fs.readFileSync(0, 'utf8'));
    if (!url) {
      console.error('Could not find the deployment URL in vercel deploy output.');
      return 1;
    }
    console.log(url);
    return 0;
  },
  smoke: async ([sha, base, file]) => {
    const errors = await smoke(sha, base, readEnvFile(file), { attempts: intEnv('HORARIO_LIVE_ATTEMPTS', 6), intervalMs: intEnv('HORARIO_LIVE_INTERVAL_MS', 5_000) });
    if (!errors.length) return 0;
    console.error(`REFUSED: the staged deployment ${base} is not ready, so it was not given the domain.`);
    return fail(errors);
  },
  'live-sha': async ([sha, base]) => {
    const result = await waitForCommit(base, sha, {
      attempts: intEnv('HORARIO_LIVE_ATTEMPTS', 30),
      intervalMs: intEnv('HORARIO_LIVE_INTERVAL_MS', 10_000),
      headers: bypassHeaders(process.env),
    });
    (result.code === 0 ? console.log : console.error)(result.detail);
    return result.code;
  },
};

async function main(argv) {
  const handler = COMMANDS[argv[0]];
  if (!handler) {
    console.error(`deployment.js: unknown command ${argv[0] || '(none)'}; one of ${Object.keys(COMMANDS).join(', ')}`);
    return 2;
  }
  return handler(argv.slice(1));
}

module.exports = {
  BUILD_REQUIRED,
  SERVER_CONFIG_REQUIRED,
  SERVER_SECRETS,
  FORBIDDEN_IN_PRODUCTION,
  parseDotenv,
  clerkKeyHost,
  notOurDomain,
  cspFromVercelJson,
  checkProductionEnv,
  checkHealth,
  writeDeployment,
  deploymentUrlFrom,
  waitForCommit,
  smoke,
  main,
};

if (require.main === module) {
  Promise.resolve(main(process.argv.slice(2))).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`deployment.js: ${error && error.message ? error.message : 'failed'}`);
      process.exitCode = 1;
    },
  );
}
