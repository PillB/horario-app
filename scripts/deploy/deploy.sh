#!/usr/bin/env bash
#
# Deploy Horario to production: Supabase migrations, then the Vercel app, staged
# and checked before it gets the domain. .github/workflows/deploy.yml runs it
# after CI passes on main; the owner can run it by hand from a clean clone:
#
#   scripts/deploy/deploy.sh
#
# Steps (each one stops the deploy with the reason when it fails):
#   1. refuse unless every setting below is present (all missing names listed at once);
#   2. refuse a checkout that is not exactly origin/main, or that has local changes;
#   3. `vercel pull` the Production environment and refuse it when it would build a
#      broken or unsafe app (deployment.js check-env: test keys, a service key in a
#      public variable, a JWKS URL from another Clerk instance, dev switches...);
#   4. `vercel build --prod` with HORARIO_DEPLOY_SHA, and refuse unless the build's
#      deployment.json names this commit;
#   5. `supabase db push` on the production project (migrations go first, so the new
#      API never runs against an old schema; every migration must therefore keep the
#      running app working, as CHG-124 and CHG-128 do);
#   6. `vercel deploy --prebuilt --prod --skip-domain`: a production deployment that
#      does not have the domain yet;
#   7. smoke check that deployment: it serves this commit, and /api/health says
#      production with auth, database and (when checkout is on) live billing;
#   8. `vercel promote` it, then wait until HORARIO_PRODUCTION_URL serves this commit.
#
# Settings (environment):
#   VERCEL_TOKEN, VERCEL_ORG_ID, VERCEL_PROJECT_ID   Vercel access and project
#   SUPABASE_ACCESS_TOKEN, SUPABASE_PROD_PROJECT_REF, SUPABASE_DB_PASSWORD   production database
#   HORARIO_PRODUCTION_URL                           the live site, like https://equipara.app
#   VERCEL_AUTOMATION_BYPASS_SECRET (optional)       to check a protected deployment URL
# Overrides, each said out loud when used:
#   HORARIO_DEPLOY_ANY_COMMIT=1   deploy what is checked out (a rollback)
#   HORARIO_SKIP_MIGRATIONS=1     deploy the app without running migrations
#   HORARIO_ALLOW_TEST_KEYS=1     accept Clerk and Paddle test keys in Production
#   HORARIO_SKIP_LIVE_CHECK=1     do not wait for the live site to serve the commit
# Tools: VERCEL_BIN (default: npx --yes vercel@68.9.0), SUPABASE_BIN (default: supabase).
#
# Docs: docs/manual-setup/DEPLOY_PRODUCTION.md (what to create before the first run).

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
CHECK="node $HERE/deployment.js"
VERCEL_VERSION="68.9.0"
read -r -a VERCEL <<< "${VERCEL_BIN:-npx --yes vercel@$VERCEL_VERSION}"
read -r -a SUPABASE <<< "${SUPABASE_BIN:-supabase}"

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nSTOP: %s\n' "$*" >&2; exit 1; }
on() { [ "${!1:-}" = 1 ]; }

cd "$ROOT"
command -v node >/dev/null || die "node is not installed. Nothing was deployed."
command -v git >/dev/null || die "git is not installed. Nothing was deployed."

# 1. Settings: list every missing one at once, so a first setup is one round.
need=(VERCEL_TOKEN VERCEL_ORG_ID VERCEL_PROJECT_ID)
on HORARIO_SKIP_MIGRATIONS || need+=(SUPABASE_ACCESS_TOKEN SUPABASE_PROD_PROJECT_REF SUPABASE_DB_PASSWORD)
on HORARIO_SKIP_LIVE_CHECK || need+=(HORARIO_PRODUCTION_URL)
missing=()
for name in "${need[@]}"; do
  [ -n "${!name:-}" ] || missing+=("$name")
done
[ ${#missing[@]} -eq 0 ] || die "these settings are not set: ${missing[*]}
See docs/manual-setup/DEPLOY_PRODUCTION.md for where each one comes from. Nothing was deployed."
export VERCEL_ORG_ID VERCEL_PROJECT_ID
if [ -n "${HORARIO_PRODUCTION_URL:-}" ]; then
  case "$HORARIO_PRODUCTION_URL" in
    https://* | http://127.0.0.1:*) ;;
    *) die "HORARIO_PRODUCTION_URL must start with https:// (got \"$HORARIO_PRODUCTION_URL\"). Nothing was deployed." ;;
  esac
fi

# 2. The commit: exactly origin/main as GitHub has it.
git rev-parse --git-dir >/dev/null 2>&1 || die "$ROOT is not a git checkout, so the commit being deployed is unknown. Nothing was deployed."
if on HORARIO_DEPLOY_ANY_COMMIT; then
  say "Commit check SKIPPED (HORARIO_DEPLOY_ANY_COMMIT=1): deploying $(git log -1 --format='%h %s' HEAD) as it is."
else
  git fetch -q origin main || die "could not fetch origin/main to check the commit. Nothing was deployed."
  if [ "$(git rev-parse HEAD)" != "$(git rev-parse FETCH_HEAD)" ]; then
    die "this checkout is at $(git log -1 --format='%h %s' HEAD), but origin/main is at $(git log -1 --format='%h %s' FETCH_HEAD).
Deploying it would put another version live. Pull main first, or set HORARIO_DEPLOY_ANY_COMMIT=1 for a rollback on purpose. Nothing was deployed."
  fi
  changes="$(git status --porcelain --untracked-files=normal -- . ':!.vercel' ':!scratch')"
  [ -z "$changes" ] || die "this checkout has local changes, so the site would not be $(git rev-parse --short HEAD):
$changes
Commit or discard them, or set HORARIO_DEPLOY_ANY_COMMIT=1 on purpose. Nothing was deployed."
fi
SHA="$(git rev-parse HEAD)"
say "Deploying $(git log -1 --format='%h %s (%cd)' --date=short HEAD)"

# 3. The Production environment, refused before anything is built.
say "Reading Vercel's Production environment"
rm -rf .vercel/output
"${VERCEL[@]}" pull --yes --environment=production --token="$VERCEL_TOKEN"
ENV_FILE=".vercel/.env.production.local"
on HORARIO_ALLOW_TEST_KEYS && say "Test keys ALLOWED (HORARIO_ALLOW_TEST_KEYS=1)."
$CHECK check-env "$ENV_FILE" || die "fix the variables above in Vercel (Settings, Environment Variables, Production)."

# 4. Build, and make sure the build knows its commit.
say "Building $SHA"
HORARIO_DEPLOY_SHA="$SHA" "${VERCEL[@]}" build --prod --token="$VERCEL_TOKEN"
$CHECK built .vercel/output/static/deployment.json "$SHA" || die "the build does not name this commit."

# 5. Migrations, before any new code can reach the database.
if on HORARIO_SKIP_MIGRATIONS; then
  say "Migrations SKIPPED (HORARIO_SKIP_MIGRATIONS=1): the app goes out against the schema as it is."
else
  say "Migrating the production database"
  "${SUPABASE[@]}" link --project-ref "$SUPABASE_PROD_PROJECT_REF"
  "${SUPABASE[@]}" migration list
  "${SUPABASE[@]}" db push || die "the migration failed. The app was not deployed; the live site still runs the previous version."
fi

# 6. A production deployment without the domain.
say "Uploading a production deployment (not live yet)"
out="$("${VERCEL[@]}" deploy --prebuilt --prod --skip-domain --archive=tgz --token="$VERCEL_TOKEN")" \
  || die "vercel deploy failed. The live site still runs the previous version (migrations, if any, have run)."
STAGED="$(printf '%s' "$out" | $CHECK deployment-url)" || die "no deployment URL in the vercel output:
$out"
say "Staged at $STAGED"

# 7. Smoke check before it gets the domain.
$CHECK smoke "$SHA" "$STAGED" "$ENV_FILE" \
  || die "the staged deployment failed its checks, so it was not given the domain. The live site still runs the previous version."

# 8. Promote, then confirm the live site.
say "Giving it the domain"
"${VERCEL[@]}" promote "$STAGED" --yes --timeout=5m --token="$VERCEL_TOKEN"
if on HORARIO_SKIP_LIVE_CHECK; then
  say "Live check SKIPPED (HORARIO_SKIP_LIVE_CHECK=1): nothing confirmed which commit the site serves."
else
  say "Checking that $HORARIO_PRODUCTION_URL serves $SHA"
  $CHECK live-sha "$SHA" "$HORARIO_PRODUCTION_URL" \
    || die "the deployment was promoted, but $HORARIO_PRODUCTION_URL does not serve $SHA yet (above). Check the domain in Vercel."
fi
say "Live: $SHA"
