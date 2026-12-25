#!/usr/bin/env bash
#
# Deploy Equipara to production on Cloudflare Workers (CHG-155, was Vercel): Supabase
# migrations, then the Worker, uploaded as a version and checked before it takes traffic.
# .github/workflows/deploy.yml runs it after CI passes on main; the owner can run it by hand
# from a clean clone, with the Production variables exported in the shell:
#
#   set -a; . ~/equipara-production.env; set +a; scripts/deploy/deploy.sh
#
# Steps (each one stops the deploy with the reason when it fails):
#   1. refuse unless every setting below is present (all missing names listed at once);
#   2. refuse a checkout that is not exactly origin/main, or that has local changes;
#   3. write the Production environment from this shell (deployment.js env-file) and refuse it
#      when it would build a broken or unsafe app (check-env: test keys, a service key in a
#      public variable, a JWKS URL from another Clerk instance, dev switches, a CSP that does
#      not allow the configured hosts...);
#   4. `expo export -p web` with HORARIO_DEPLOY_SHA, then deployment.js write, and refuse
#      unless dist/client/deployment.json names this commit;
#   5. `supabase db push` on the production project (migrations go first, so the new API never
#      runs against an old schema; every migration must therefore keep the running app working);
#   6. `wrangler versions upload`: a new version of the Worker that takes no traffic yet, with
#      its own preview URL;
#   7. smoke check that URL: it serves this commit, and /api/health says production with auth,
#      database and (when checkout is on) live billing (the Worker secrets are set);
#   8. `wrangler versions deploy <version>@100%`, `wrangler triggers deploy` (the custom domains
#      equipara.app and www.equipara.app), then wait until HORARIO_PRODUCTION_URL serves this commit.
#
# Settings (environment):
#   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID       Workers access, the "horario" account
#   SUPABASE_ACCESS_TOKEN, SUPABASE_PROD_PROJECT_REF, SUPABASE_DB_PASSWORD   production database
#   HORARIO_PRODUCTION_URL                            the live site, like https://equipara.app
#   EXPO_PUBLIC_*, CLERK_*, PADDLE_PRICE_*            the Production variables (check-env lists them)
# Overrides, each said out loud when used:
#   HORARIO_DEPLOY_ANY_COMMIT=1   deploy what is checked out (a rollback)
#   HORARIO_SKIP_MIGRATIONS=1     deploy the app without running migrations
#   HORARIO_ALLOW_TEST_KEYS=1     accept Clerk and Paddle test keys in Production
#   HORARIO_SKIP_LIVE_CHECK=1     do not wait for the live site to serve the commit
# Tools: WRANGLER_BIN (default: npx wrangler, the version in package.json), EXPO_BIN (default:
# npx expo), SUPABASE_BIN (default: supabase).
#
# Docs: docs/manual-setup/DEPLOY_PRODUCTION.md (what to create before the first run).

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
CHECK="node $HERE/deployment.js"
read -r -a WRANGLER <<< "${WRANGLER_BIN:-npx wrangler}"
read -r -a EXPO <<< "${EXPO_BIN:-npx expo}"
read -r -a SUPABASE <<< "${SUPABASE_BIN:-supabase}"
WORK=".deploy"
ENV_FILE="$WORK/production.env"
CONFIG="wrangler.production.json"

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nSTOP: %s\n' "$*" >&2; exit 1; }
on() { [ "${!1:-}" = 1 ]; }

cd "$ROOT"
command -v node >/dev/null || die "node is not installed. Nothing was deployed."
command -v git >/dev/null || die "git is not installed. Nothing was deployed."

# 1. Settings: list every missing one at once, so a first setup is one round.
need=(CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID)
on HORARIO_SKIP_MIGRATIONS || need+=(SUPABASE_ACCESS_TOKEN SUPABASE_PROD_PROJECT_REF SUPABASE_DB_PASSWORD)
on HORARIO_SKIP_LIVE_CHECK || need+=(HORARIO_PRODUCTION_URL)
missing=()
for name in "${need[@]}"; do
  [ -n "${!name:-}" ] || missing+=("$name")
done
[ ${#missing[@]} -eq 0 ] || die "these settings are not set: ${missing[*]}
See docs/manual-setup/DEPLOY_PRODUCTION.md for where each one comes from. Nothing was deployed."
export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID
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
  changes="$(git status --porcelain --untracked-files=normal -- . ":!$WORK" ":!$CONFIG" ':!scratch')"
  [ -z "$changes" ] || die "this checkout has local changes, so the site would not be $(git rev-parse --short HEAD):
$changes
Commit or discard them, or set HORARIO_DEPLOY_ANY_COMMIT=1 on purpose. Nothing was deployed."
fi
SHA="$(git rev-parse HEAD)"
say "Deploying $(git log -1 --format='%h %s (%cd)' --date=short HEAD)"

# 3. The Production environment, refused before anything is built.
say "Checking the Production environment"
rm -rf "$WORK" dist
$CHECK env-file "$ENV_FILE"
on HORARIO_ALLOW_TEST_KEYS && say "Test keys ALLOWED (HORARIO_ALLOW_TEST_KEYS=1)."
$CHECK check-env "$ENV_FILE" || die "fix the variables above (GitHub: Settings, Environments, production, Variables)."

# 4. Build, and make sure the build knows its commit.
say "Building $SHA"
HORARIO_DEPLOY_SHA="$SHA" "${EXPO[@]}" export -p web || die "the web export failed. Nothing was deployed."
HORARIO_DEPLOY_SHA="$SHA" $CHECK write dist/client
$CHECK built dist/client/deployment.json "$SHA" || die "the build does not name this commit."

# 5. Migrations, before any new code can reach the database.
if on HORARIO_SKIP_MIGRATIONS; then
  say "Migrations SKIPPED (HORARIO_SKIP_MIGRATIONS=1): the app goes out against the schema as it is."
else
  say "Migrating the production database"
  "${SUPABASE[@]}" link --project-ref "$SUPABASE_PROD_PROJECT_REF"
  "${SUPABASE[@]}" migration list
  "${SUPABASE[@]}" db push || die "the migration failed. The app was not deployed; the live site still runs the previous version."
fi

# 6. A new version that takes no traffic yet.
say "Uploading a new version (not live yet)"
HORARIO_DEPLOY_SHA="$SHA" $CHECK wrangler-config "$ENV_FILE" "$CONFIG"
WRANGLER_OUTPUT_FILE_PATH="$WORK/wrangler-upload.ndjson" \
  "${WRANGLER[@]}" versions upload --config "$CONFIG" --tag "${SHA:0:12}" --message "$SHA" \
  || die "wrangler versions upload failed. The live site still runs the previous version (migrations, if any, have run)."
read -r VERSION STAGED <<< "$($CHECK version-upload "$WORK/wrangler-upload.ndjson")" \
  || die "no version or preview URL from the upload (above)."
say "Version $VERSION at $STAGED"

# 7. Smoke check before it takes traffic.
$CHECK smoke "$SHA" "$STAGED" "$ENV_FILE" \
  || die "the uploaded version failed its checks, so it was not deployed. The live site still runs the previous version."

# 8. Send all traffic to it, attach the domains, then confirm the live site.
say "Deploying version $VERSION"
"${WRANGLER[@]}" versions deploy "$VERSION@100%" --config "$CONFIG" --message "$SHA" --yes \
  || die "wrangler versions deploy failed. The live site still runs the previous version."
"${WRANGLER[@]}" triggers deploy --config "$CONFIG" \
  || die "the version is live, but the custom domains could not be attached (above). Check Workers & Pages, equipara, Settings, Domains & Routes."
if on HORARIO_SKIP_LIVE_CHECK; then
  say "Live check SKIPPED (HORARIO_SKIP_LIVE_CHECK=1): nothing confirmed which commit the site serves."
else
  say "Checking that $HORARIO_PRODUCTION_URL serves $SHA"
  $CHECK live-sha "$SHA" "$HORARIO_PRODUCTION_URL" \
    || die "version $VERSION was deployed, but $HORARIO_PRODUCTION_URL does not serve $SHA yet (above). Check the custom domain in Cloudflare."
fi
say "Live: $SHA"
