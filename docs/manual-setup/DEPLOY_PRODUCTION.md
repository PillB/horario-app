# Production deploys

Production deploys run from GitHub after CI passes on `main`, the way PillB/pyarcana deploys. The workflow is `.github/workflows/deploy.yml` and the steps are `scripts/deploy/deploy.sh`. **It is off** until the repository variable `HORARIO_DEPLOY_ENABLED` is `true`, so nothing below happens until you have done this page.

## What a deploy does

1. Runs only for a commit that passed CI on `main` and is still `main`'s tip. An older commit is skipped, because the newer commit's own run deploys it.
2. Waits for approval if the `production` environment requires a reviewer.
3. Refuses to start when a setting is missing, listing every missing name at once.
4. Reads Vercel's Production variables and refuses ones that would build a broken or unsafe app. That covers a Clerk development key, a JWKS URL from a different Clerk instance than the publishable key, the Supabase service key in a public variable, a development switch left on, an origin that Clerk does not authorize, and a sandbox checkout.
5. Builds the app with the commit written into `/deployment.json`.
6. Runs the Supabase migrations on the production database.
7. Uploads a production deployment **without** the domain. If its `/deployment.json` names a different commit, or its `/api/health` does not report production with auth, database and (with checkout on) live billing configured, the deploy stops and the live site stays as it was.
8. Gives that deployment the domain, then waits until your domain serves the new commit.

Migrations run before the new app, so every migration has to keep the running version working (add columns with defaults, never rename or drop in the same release). If the app step fails after a migration, the migration stays.

## Accounts to create

| Account | What you need from it |
| --- | --- |
| **Vercel** (the existing `horario-app` project) | An access token: Account Settings > Tokens, scoped to the team that owns the project. The team id and project id: Project Settings > General (or `.vercel/project.json` after `vercel link`). Optional: Deployment Protection > "Protection Bypass for Automation", only if deployment URLs are protected. |
| **Supabase**, a production project separate from dev | The project ref (Project Settings > General), the database password, and a personal access token (Account > Access Tokens). |
| **Clerk**, a production instance | It needs your domain and its DNS records. Then the `pk_live_` publishable key and the Frontend API URL (the JWKS URL is that URL plus `/.well-known/jwks.json`). See SETUP_CLERK.md. |
| **Paddle live** (only when you turn checkout on) | Paddle approves the live account first. Then run `scripts/paddle/setup.js` with the live API key for the catalog and webhook, and create a live client-side token. See SETUP_PADDLE.md. |
| **Your domain** | Added to the Vercel project and pointed there by DNS. The CSP in `vercel.json` already expects `horario.app` and `clerk.horario.app`; a different domain means editing that header too. |

## GitHub: secrets and variables

Settings > Environments > **production** (it already exists for manual migrations). Set "Deployment branches" to `main`. Adding yourself as a required reviewer makes every deploy wait for your approval; leaving it empty lets deploys run on their own.

Environment secrets:

| Secret | Value |
| --- | --- |
| `VERCEL_TOKEN` | the Vercel access token |
| `VERCEL_ORG_ID` | the team id (`team_...`) |
| `VERCEL_PROJECT_ID` | the project id (`prj_...`) |
| `SUPABASE_ACCESS_TOKEN` | the Supabase personal access token |
| `SUPABASE_PROD_PROJECT_REF` | the production project ref |
| `SUPABASE_PROD_DB_PASSWORD` | the production database password |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | optional, only if deployment URLs are protected |

Repository variables (Settings > Secrets and variables > Actions > Variables):

| Variable | Value |
| --- | --- |
| `HORARIO_PRODUCTION_URL` | your live site, like `https://horario.app` |
| `HORARIO_ALLOW_TEST_KEYS` | optional: `1` to launch on Clerk and Paddle test keys on purpose |
| `HORARIO_DEPLOY_ENABLED` | `true`, **set last**, once everything else here is done |

## Vercel: Production environment variables

Settings > Environment Variables, target **Production**. Variables built into the app must be the **Config** type, because a **Secret** comes back empty to the build and the app would ship without it.

Config:

- `EXPO_PUBLIC_SUPABASE_URL`: the production project's `https://<ref>.supabase.co`
- `EXPO_PUBLIC_SUPABASE_ANON_KEY`: the anon (publishable) key, never the service key
- `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`: `pk_live_...`
- `EXPO_PUBLIC_APP_ENV`: `production`
- `EXPO_PUBLIC_APP_ORIGIN`: your live site, like `https://horario.app`
- `EXPO_PUBLIC_SECURE_PROXY_URL`: optional; if set, `<origin>/api/secure-proxy`
- `CLERK_JWKS_URL`: `https://clerk.<your domain>/.well-known/jwks.json`
- `CLERK_AUTHORIZED_PARTIES`: your origin, comma-separated if there are more
- `HORARIO_PLATFORM_ADMIN_USER_IDS`: optional, the Clerk user ids allowed into the admin panel
- With checkout on: `EXPO_PUBLIC_CHECKOUT_ENABLED` = `1`, `EXPO_PUBLIC_PADDLE_CLIENT_TOKEN` (`live_...`), `EXPO_PUBLIC_PADDLE_ENV` = `production`, and the four `PADDLE_PRICE_ESENCIAL_MONTH`, `PADDLE_PRICE_ESENCIAL_YEAR`, `PADDLE_PRICE_PRO_MONTH`, `PADDLE_PRICE_PRO_YEAR`

Secret:

- `SUPABASE_SERVICE_ROLE_KEY`
- With checkout on: `PADDLE_API_KEY` (`pdl_live_apikey_...`), `PADDLE_WEBHOOK_SECRET`
- Optional features: `EMAIL_API_KEY` and `EMAIL_FROM`; `WHATSAPP_API_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_NAME`

Must not exist in Production (the deploy refuses them): `HORARIO_INSECURE_DEV_AUTH`, `HORARIO_DEV_ACCOUNT_ID`, `HORARIO_DEV_PLATFORM_ADMIN`, `EXPO_PUBLIC_ACCOUNT_ID`, `EXPO_PUBLIC_USER_ID`.

## Turning it on

1. Do the three sections above.
2. Stop Vercel's own Git deploys of `main`, so only the checked path reaches production. Merge a one-line change to `vercel.json`: `"git": { "deploymentEnabled": { "main": false } }`. Pull request previews keep working. Until this is done, Vercel deploys `main` to production on its own, without waiting for CI.
3. Set `HORARIO_DEPLOY_ENABLED` to `true`. The next push to `main` that passes CI deploys.

## By hand, and rolling back

From a clean clone of `main`, with the same settings in your shell (`SUPABASE_DB_PASSWORD` instead of `SUPABASE_PROD_DB_PASSWORD`):

```sh
scripts/deploy/deploy.sh
```

It refuses a checkout that is not exactly `origin/main` or that has local changes. The quickest rollback is Vercel's Instant Rollback (Deployments > the previous production deployment > Promote), which needs no build. To deploy an older commit through the checks, check it out and run `HORARIO_DEPLOY_ANY_COMMIT=1 scripts/deploy/deploy.sh`. Migrations are never rolled back.

Other overrides, each printed when used: `HORARIO_SKIP_MIGRATIONS=1`, `HORARIO_SKIP_LIVE_CHECK=1`, `HORARIO_ALLOW_TEST_KEYS=1`.
