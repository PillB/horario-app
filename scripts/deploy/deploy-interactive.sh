#!/usr/bin/env bash
#
# Deploy from your own computer: asks for each deploy setting that is not already
# in the environment, then runs scripts/deploy/deploy.sh with them. Tokens and the
# database password are read without echo and never written to a file or to your
# shell history; they live only in this process and end with it.
#
#   bash scripts/deploy/deploy-interactive.sh
#
# Runs under bash whatever your login shell is (zsh on a Mac), so the prompts
# behave the same everywhere. It installs nothing: when a tool is missing it says
# which one and how to install it, and stops before asking for anything.
#
# Everything deploy.sh does and refuses stays the same (docs/manual-setup/DEPLOY_PRODUCTION.md).
# Overrides pass straight through, e.g. HORARIO_ALLOW_TEST_KEYS=1 for a first deploy
# on Clerk development keys.
#
# HORARIO_PROMPT_INPUT (tests only): where answers are read from instead of the terminal.

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
INPUT="${HORARIO_PROMPT_INPUT:-/dev/tty}"

die() { printf '\nSTOP: %s\n' "$*" >&2; exit 1; }
on() { [ "${!1:-}" = 1 ]; }

# Tools first, so nobody types a token only to hit a missing command.
missing_tools=()
command -v node >/dev/null || missing_tools+=("node (version 22: https://nodejs.org or 'brew install node@22')")
command -v git >/dev/null || missing_tools+=("git ('xcode-select --install' on a Mac)")
if ! on HORARIO_SKIP_MIGRATIONS; then
  command -v "${SUPABASE_BIN:-supabase}" >/dev/null 2>&1 \
    || missing_tools+=("supabase CLI ('brew install supabase/tap/supabase' on a Mac)")
fi
[ ${#missing_tools[@]} -eq 0 ] || die "install these first, then run this again:
$(printf '  - %s\n' "${missing_tools[@]}")
Nothing was asked and nothing was deployed."

# name | kind | where it comes from (shown in the prompt)
# kind: plain (shown, edges trimmed), secret (hidden, edges trimmed), exact (hidden, kept as typed:
# a database password may begin, end or be full of spaces, so only a pasted line ending is dropped)
settings=(
  "CLOUDFLARE_API_TOKEN|secret|Cloudflare API token (My Profile > API Tokens)"
  "CLOUDFLARE_ACCOUNT_ID|plain|Cloudflare account id of horario (Account home > Account details)"
  "HORARIO_PRODUCTION_ENV_FILE|plain|file with the Production variables, like ~/equipara-production.env"
)
if ! on HORARIO_SKIP_MIGRATIONS; then
  settings+=(
    "SUPABASE_ACCESS_TOKEN|secret|Supabase personal access token (Account > Access Tokens)"
    "SUPABASE_PROD_PROJECT_REF|plain|Supabase project ref of the database the site uses (Project Settings > General)"
    "SUPABASE_DB_PASSWORD|exact|that project's database password"
  )
fi
on HORARIO_SKIP_LIVE_CHECK || settings+=("HORARIO_PRODUCTION_URL|plain|the site's address, https://...")

# Only what is not already in the environment is asked for; with everything set
# (as in CI) no terminal is needed at all.
to_ask=()
for entry in "${settings[@]}"; do
  name="${entry%%|*}"
  [ -n "${!name:-}" ] || to_ask+=("$entry")
done

empty=()
if [ ${#to_ask[@]} -gt 0 ]; then
  [ -r "$INPUT" ] || die "there is no terminal to ask in ($INPUT). Set the settings in the environment and run scripts/deploy/deploy.sh instead. Nothing was deployed."
  exec 3< "$INPUT"
fi
for entry in "${to_ask[@]+"${to_ask[@]}"}"; do
  IFS='|' read -r name kind label <<< "$entry"
  printf '%s: ' "$label" >&2
  value=""
  if [ "$kind" = plain ]; then
    IFS= read -r -u 3 value || true
  else
    IFS= read -rs -u 3 value || true
    printf '(hidden)\n' >&2
  fi
  value="${value%$'\r'}"
  if [ "$kind" != exact ]; then
    # Tokens, ids and addresses never hold spaces; a pasted one often carries some at the edges.
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
  fi
  if [ -z "$value" ]; then
    empty+=("$name")
  else
    printf -v "$name" '%s' "$value"
    export "${name?}"
  fi
done
[ ${#to_ask[@]} -eq 0 ] || exec 3<&-
[ ${#empty[@]} -eq 0 ] || die "no value was given for: ${empty[*]}. Nothing was deployed."

# The Production variables (EXPO_PUBLIC_*, CLERK_*, ...; never the server secrets, which are
# Worker secrets) come from the owner's own file, one NAME=value per line; deploy.sh checks them.
ENV_PATH="${HORARIO_PRODUCTION_ENV_FILE/#\~/$HOME}"
[ -f "$ENV_PATH" ] && [ -r "$ENV_PATH" ] || die "cannot read the Production variables file $ENV_PATH. Nothing was deployed."
set -a
# shellcheck disable=SC1090
. "$ENV_PATH"
set +a

exec bash "$HERE/deploy.sh"
