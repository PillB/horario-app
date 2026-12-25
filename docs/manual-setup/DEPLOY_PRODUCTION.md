# Production deploys

Production deploys run from GitHub after CI passes on `main`, to Cloudflare Workers. The workflow is `.github/workflows/deploy.yml` and the steps are `scripts/deploy/deploy.sh`. **It is off** until the repository variable `HORARIO_DEPLOY_ENABLED` is `true`, so nothing below happens until you have done this page.

## What a deploy does

The app runs on **Cloudflare Workers** in the `horario` Cloudflare account (CHG-155, Pablo's pick on 2026-12-25; it was planned for Vercel). One Worker, `equipara`, serves the pages, the API routes and the files; `wrangler.jsonc` and `worker/` configure it.

1. Runs only for a commit that passed CI on `main` and is still `main`'s tip. An older commit is skipped, because the newer commit's own run deploys it.
2. Waits for approval if the `production` environment requires a reviewer.
3. Refuses to start when a setting is missing, listing every missing name at once.
4. Reads the Production variables (the GitHub environment's variables) and refuses ones that would build a broken or unsafe app. That covers a Clerk development key, a JWKS URL from a different Clerk instance than the publishable key, the Supabase service key in a public variable, a development switch left on, an origin that Clerk does not authorize, and a sandbox checkout.
5. Builds the app with the commit written into `/deployment.json`.
6. Runs the Supabase migrations on the production database.
7. Uploads a new **version** of the Worker that takes no traffic (`wrangler versions upload`). If its preview URL's `/deployment.json` names a different commit, or its `/api/health` does not report production with auth, database and (with checkout on) live billing configured, the deploy stops and the live site stays as it was.
8. Sends all traffic to that version (`wrangler versions deploy`), attaches `equipara.app` and `www.equipara.app` as custom domains, then waits until the domain serves the new commit.

Migrations run before the new app, so every migration has to keep the running version working (add columns with defaults, never rename or drop in the same release). If the app step fails after a migration, the migration stays.

## Accounts to create

| Account | What you need from it |
| --- | --- |
| **Cloudflare**, the `horario` account (it holds `equipara.app` and `equipara.dev`) | Open Workers & Pages once, so the account gets its `workers.dev` subdomain (version preview URLs live there). The account id (Account home > Account details). An API token: Manage Account > Account API Tokens > Create Token > template **Edit Cloudflare Workers**, account `horario` only, zone `equipara.app` only (custom domains need Zone > Workers Routes > Edit on that zone). |
| **Supabase**, a production project separate from dev | The project ref (Project Settings > General), the database password, and a personal access token (Account > Access Tokens). |
| **Clerk**, a production instance | It needs your domain and its DNS records. Then the `pk_live_` publishable key and the Frontend API URL (the JWKS URL is that URL plus `/.well-known/jwks.json`). See SETUP_CLERK.md. |
| **Paddle live** (only when you turn checkout on) | Paddle approves the live account first. Then run `scripts/paddle/setup.js` with the live API key for the catalog and webhook, and create a live client-side token. See SETUP_PADDLE.md. |
| **The domain** | Nothing to add by hand: the deploy attaches `equipara.app` and `www.equipara.app` to the Worker as custom domains, and Cloudflare creates their DNS records and certificates. The CSP in `worker/headers.json` allows Clerk's development hosts (`*.clerk.accounts.dev`) only. A production Clerk instance runs on `clerk.equipara.app`, so add `https://clerk.equipara.app` to `script-src` and `connect-src` there. The deploy refuses until you do, and refuses a `clerk.` host in the CSP that is not your publishable key's (CHG-146). |

## GitHub: secrets and variables

Settings > Environments > **production** (it already exists for manual migrations). Set "Deployment branches" to `main`. Adding yourself as a required reviewer makes every deploy wait for your approval; leaving it empty lets deploys run on their own.

Environment secrets:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | the Cloudflare API token |
| `CLOUDFLARE_ACCOUNT_ID` | the `horario` account id |
| `SUPABASE_ACCESS_TOKEN` | the Supabase personal access token |
| `SUPABASE_PROD_PROJECT_REF` | the production project ref |
| `SUPABASE_PROD_DB_PASSWORD` | the production database password |

Repository variables (Settings > Secrets and variables > Actions > Variables):

| Variable | Value |
| --- | --- |
| `HORARIO_PRODUCTION_URL` | your live site, `https://equipara.app` |
| `HORARIO_ALLOW_TEST_KEYS` | optional: `1` to launch on Clerk and Paddle test keys on purpose |
| `HORARIO_DEPLOY_ENABLED` | `true`, **set last**, once everything else here is done |

## The Production variables and the Worker's secrets

**Variables** (built into the app or read by the server; none is secret): Settings > Environments > production > **Environment variables**. The workflow passes every variable to the deploy, which keeps only these names and uploads them as the Worker's plain-text vars:

- `EXPO_PUBLIC_SUPABASE_URL`: the production project's `https://<ref>.supabase.co`
- `EXPO_PUBLIC_SUPABASE_ANON_KEY`: the anon (publishable) key, never the service key
- `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`: `pk_live_...`
- `EXPO_PUBLIC_APP_ENV`: `production`
- `EXPO_PUBLIC_APP_ORIGIN`: `https://equipara.app`
- `EXPO_PUBLIC_SECURE_PROXY_URL`: optional; if set, `https://equipara.app/api/secure-proxy`
- `CLERK_JWKS_URL`: `https://clerk.equipara.app/.well-known/jwks.json`
- `CLERK_AUTHORIZED_PARTIES`: `https://equipara.app`
- `HORARIO_PLATFORM_ADMIN_USER_IDS`: optional, the Clerk user ids allowed into the admin panel
- With checkout on: `EXPO_PUBLIC_CHECKOUT_ENABLED` = `1`, `EXPO_PUBLIC_PADDLE_CLIENT_TOKEN` (`live_...`), `EXPO_PUBLIC_PADDLE_ENV` = `production`, and the four `PADDLE_PRICE_ESENCIAL_MONTH`, `PADDLE_PRICE_ESENCIAL_YEAR`, `PADDLE_PRICE_PRO_MONTH`, `PADDLE_PRICE_PRO_YEAR`

**Secrets** live in the Worker only, never in GitHub or the build. Set each once from your Mac, in the repository folder (it asks for the value without showing it; the first one creates the Worker if it does not exist yet):

```sh
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY --name equipara
# with checkout on:
npx wrangler secret put PADDLE_API_KEY --name equipara
npx wrangler secret put PADDLE_WEBHOOK_SECRET --name equipara
```

Optional features take `EMAIL_API_KEY`, `WHATSAPP_API_TOKEN` the same way.

Must not exist in Production (the deploy refuses them): `HORARIO_INSECURE_DEV_AUTH`, `HORARIO_DEV_ACCOUNT_ID`, `HORARIO_DEV_PLATFORM_ADMIN`, `EXPO_PUBLIC_ACCOUNT_ID`, `EXPO_PUBLIC_USER_ID`. The Worker sets `NODE_ENV=production` itself (`wrangler.jsonc`), which turns the insecure dev mode off.

## Protect `main` before turning it on (CHG-146)

On 2026-12-17 `main` had no branch protection and no ruleset (GitHub API: `protected: false`, rulesets `[]`). Anyone with write access, or an agent with a token, can push or force-push straight to `main`. The deploy still waits for CI, but a direct push skips review, `migrate.yml` migrates the dev database on that push before CI has run, and a force-push can rewrite what was reviewed. In GitHub: Settings > Rules > Rulesets > New branch ruleset, target the default branch, then turn on:

- Restrict deletions, and Block force pushes.
- Require a pull request before merging (0 approvals is fine for one person; it still means every change went through a PR and its checks).
- Require status checks to pass: "Typecheck, lint, unit tests, web build", "Database isolation tests (local Supabase)" and "Browser tests (dev server, local Supabase)" from CI, and "CodeQL (JavaScript / TypeScript)" and "Secret scan (gitleaks, new commits)" from Security (the names GitHub lists once each has run).
- Bypass list: only yourself, so you can still fix a broken `main` by hand.

Also in Settings > Environments > `production`: Deployment branches "Selected branches: main", so no other branch can reach the production secrets. Required reviewers (yourself) is optional: it makes every production deploy and migration wait for your click, which is safer and slower.

## Turning it on

1. Do the sections above.
2. Set `HORARIO_DEPLOY_ENABLED` to `true`. The next push to `main` that passes CI deploys.

## Where it stands (checked 2026-12-25)

No deployment exists yet. `equipara.app` and `equipara.dev` are in the `horario` Cloudflare account with DNSSEC on; `equipara.dev` redirects to `equipara.app` and sends no mail; `equipara.app` has no records until the first deploy attaches the Worker (SETUP_DOMAINS.md). `horario.app`, `equipara.com` and `horario-app.vercel.app` belong to someone else, and `deployment.js check-env` refuses them (CHG-152). The dev Supabase project exists (`migrate.yml` migrates it on every merge).

So the first deploy needs, in this order:

1. **Cloudflare:** the workers.dev subdomain, the API token and the account id (above), and the Worker's secrets.
2. **A database:** for a first look, the dev Supabase project is enough (its migrations are already applied, so the deploy's `db push` changes nothing). Before real businesses sign up, create a separate production project.
3. **Clerk:** for a first look, the development instance's `pk_test_` key and its JWKS URL, deployed with `HORARIO_ALLOW_TEST_KEYS=1`. Before real businesses sign up, a production instance on `clerk.equipara.app` (SETUP_CLERK.md).
4. **The Production variables**, listed above.

## From your Mac

Paste this in Terminal. It updates `main`, installs the packages `package-lock.json` lists, then asks for the Cloudflare and Supabase settings and the path of a file with your Production variables (one `NAME=value` per line, the list above, no secrets), one at a time (tokens and the password are not shown or saved) and runs `scripts/deploy/deploy.sh`. It stops with the reason at the first problem; a stop before "Giving it the domain" leaves the live site as it was. It installs no tools: if `node`, `git` or the Supabase CLI is missing it says how to install it.

First deploy, on Clerk development keys:

```bash
cd ~/Documents/GitHub/horario-app \
  && git fetch origin main \
  && git checkout main \
  && git pull --ff-only origin main \
  && git log -1 --format='Will deploy: %h %s' \
  && npm ci \
  && HORARIO_ALLOW_TEST_KEYS=1 bash scripts/deploy/deploy-interactive.sh
```

Once Clerk production (and, with checkout on, Paddle live) is set up, the same block without `HORARIO_ALLOW_TEST_KEYS=1`.

The script's last line is `Live: <commit>`, printed only after your site serves that commit. To check again later (put your site's address in the first line):

```bash
SITE=https://equipara.app
cd ~/Documents/GitHub/horario-app && git fetch -q origin main \
  && echo "main: $(git rev-parse origin/main)" \
  && echo "live: $(curl -fsS "$SITE/deployment.json?v=$(date +%s)")"
```

## By hand, and rolling back

From a clean clone of `main`, with the same settings and the Production variables in your shell (`SUPABASE_DB_PASSWORD` instead of `SUPABASE_PROD_DB_PASSWORD`):

```sh
scripts/deploy/deploy.sh
```

It refuses a checkout that is not exactly `origin/main` or that has local changes. The quickest rollback is `npx wrangler rollback --name equipara` (or Workers & Pages > equipara > Deployments > Rollback), which puts the previous version back without a build. To deploy an older commit through the checks, check it out and run `HORARIO_DEPLOY_ANY_COMMIT=1 scripts/deploy/deploy.sh`. Migrations are never rolled back.

Other overrides, each printed when used: `HORARIO_SKIP_MIGRATIONS=1`, `HORARIO_SKIP_LIVE_CHECK=1`, `HORARIO_ALLOW_TEST_KEYS=1`.
