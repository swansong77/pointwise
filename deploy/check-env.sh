#!/usr/bin/env bash
# Checks a production settings file before an update: every key PointWise needs has a real value, nothing still says
# CHANGE_ME, the secrets are long enough, and hybrid access has its certificate. It only reads. Values are never printed.
#
#   bash deploy/check-env.sh [--branch NAME] [--env NAME]
#
# Exits 1 when something must be fixed first. scripts/promote-to-prod.sh runs it on the server before shipping code.
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

BRANCH="${PW_BRANCH:-main}" ENV_NAME="${PW_ENV_NAME:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --branch) BRANCH="${2:?--branch needs a value}"; shift 2 ;;
    --env) ENV_NAME="${2:?--env needs a value}"; shift 2 ;;
    *) die "Unknown option: $1" ;;
  esac
done
[ -n "$ENV_NAME" ] || ENV_NAME="$(resolve_env_name "$BRANCH" "")"

[ -f "$PW_ENV_FILE" ] || die "No settings file at $PW_ENV_FILE (install first: bash deploy/install.sh, or bash deploy/migrate.sh from the old machine)."
BAD=0
problem() { printf '\033[1;31mfail\033[0m %s\n' "$*" >&2; BAD=$((BAD + 1)); }

for k in $PW_REQUIRED_KEYS; do
  [ -n "$(env_get "$k")" ] || problem "$k is missing or empty"
done
# every key of the template is present (an empty optional one is fine)
for k in $(grep -oE '^[A-Z_][A-Z0-9_]*=' "$PW_ROOT/deploy/production.env.example" | tr -d '='); do
  grep -qE "^$k=" "$PW_ENV_FILE" || warn "$k is not in $PW_ENV_FILE (optional; its default is used)"
done
CM="$(grep -vE '^[[:space:]]*#' "$PW_ENV_FILE" | grep -E '^[A-Z_][A-Z0-9_]*=.*CHANGE_ME' | cut -d= -f1 | tr '\n' ' ' || true)"
[ -z "$CM" ] || problem "still the example value (CHANGE_ME): $CM"
for k in JWT_ACCESS_SECRET JWT_REFRESH_SECRET INTERNAL_API_SECRET NEXTAUTH_SECRET TOKEN_ENC_KEY LS_MASTER_KEY BS_MASTER_KEY; do
  v="$(env_get "$k")"
  [ -z "$v" ] || [ "${#v}" -ge 32 ] || problem "$k is shorter than 32 characters"
done
case "$(env_get PW_PUBLIC_URL)" in
  https://pointwise.example.com) problem "PW_PUBLIC_URL is still the example address" ;;
  http://*|https://*) ;;
  *) problem "PW_PUBLIC_URL must start with http:// or https://" ;;
esac
case "$(env_get BILLING_PROVIDER | tr '[:upper:]' '[:lower:]')" in
  ""|mock) ;;
  stripe)
    for k in STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET; do [ -n "$(env_get "$k")" ] || problem "BILLING_PROVIDER=stripe requires $k"; done
    [ -n "$(env_get STRIPE_PRICE_MONTH)$(env_get STRIPE_PRICE_YEAR)$(env_get STRIPE_PRICE_LIFETIME)" ] || problem "BILLING_PROVIDER=stripe requires at least one STRIPE_PRICE_* variable"
    ;;
  lemonsqueezy)
    for k in LEMONSQUEEZY_API_KEY LEMONSQUEEZY_WEBHOOK_SECRET LEMONSQUEEZY_STORE_ID; do [ -n "$(env_get "$k")" ] || problem "BILLING_PROVIDER=lemonsqueezy requires $k"; done
    [ -n "$(env_get LEMONSQUEEZY_VARIANT_MONTH)$(env_get LEMONSQUEEZY_VARIANT_YEAR)$(env_get LEMONSQUEEZY_VARIANT_LIFETIME)" ] || problem "BILLING_PROVIDER=lemonsqueezy requires at least one LEMONSQUEEZY_VARIANT_* variable"
    ;;
  *) problem "BILLING_PROVIDER must be mock, stripe, or lemonsqueezy" ;;
esac
# Non-production environments must never reuse live billing keys or collide with production URL/DB
OWN="$(env_get PW_ENVIRONMENT)"
[ -z "$OWN" ] || OWN="$(resolve_env_name "" "$OWN")"
[ -z "$OWN" ] || [ "$OWN" = "$ENV_NAME" ] || problem "$PW_ENV_FILE is for '$OWN' (PW_ENVIRONMENT), not '$ENV_NAME'"
if [ "$ENV_NAME" != "prod" ]; then
  # a plain .env that does not say what it is for is production's
  [ -n "$OWN" ] || [ "$(basename "$PW_ENV_FILE")" != .env ] || problem "$PW_ENV_FILE is production's settings file. '$ENV_NAME' needs its own, with PW_ENVIRONMENT=$ENV_NAME and its own secrets"
  PROD_FILE="${PW_DEPLOY_DIR:-$PW_ROOT}/.env"
  if [ -f "$PROD_FILE" ] && ! [ "$PROD_FILE" -ef "$PW_ENV_FILE" ]; then
    for k in PW_PUBLIC_URL POSTGRES_PASSWORD JWT_ACCESS_SECRET NEXTAUTH_SECRET TOKEN_ENC_KEY; do
      v="$(env_get "$k")"
      [ -z "$v" ] || [ "$v" != "$(PW_ENV_FILE="$PROD_FILE" env_get "$k")" ] || problem "$k is the same as in $PROD_FILE; '$ENV_NAME' needs its own"
    done
  fi
  case "$(env_get STRIPE_SECRET_KEY)" in
    sk_live_*|rk_live_*) problem "Non-production env '$ENV_NAME' (branch '$BRANCH') cannot use live Stripe key (sk_live_/rk_live_)" ;;
  esac
  if [ -n "${PW_PROD_PUBLIC_URL:-}" ] && [ "$(env_get PW_PUBLIC_URL)" = "$PW_PROD_PUBLIC_URL" ]; then
    problem "Non-production env '$ENV_NAME' PW_PUBLIC_URL matches production URL ($PW_PROD_PUBLIC_URL)"
  fi
  if [ "${PW_DB_NAME:-}" = "pointwise" ] && [ "${PW_ALLOW_SHARED_PROD_DB:-false}" != "true" ]; then
    problem "Non-production env '$ENV_NAME' cannot target production database 'pointwise' (set isolated PW_DB_NAME)"
  fi
fi
if [ "$(env_get PW_ACCESS)" = "hybrid" ]; then
  [ "$(env_get PW_PUBLIC_URL)" = "https://$(env_get PW_TAILSCALE_HOST)" ] || problem "hybrid access: PW_PUBLIC_URL is not https://\$PW_TAILSCALE_HOST (run bash deploy/hybrid.sh --refresh)"
  [ "$(env_get PW_CADDYFILE)" = "Caddyfile.hybrid" ] || problem "hybrid access: PW_CADDYFILE is not Caddyfile.hybrid"
  d="$(cert_dir)"
  if [ -s "$d/ts.crt" ] && [ -s "$d/ts.key" ]; then
    openssl x509 -checkend 604800 -noout -in "$d/ts.crt" >/dev/null 2>&1 || warn "The certificate in $d expires within a week (bash deploy/hybrid.sh --refresh)"
  else
    problem "hybrid access: no certificate in $d (bash deploy/hybrid.sh --refresh)"
  fi
fi
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  pw_compose config -q >/dev/null 2>&1 || problem "docker compose rejects the settings (run: docker compose -f docker-compose.prod.yml config)"
fi

[ "$BAD" = 0 ] || die "$BAD problem(s) in $PW_ENV_FILE. Nothing was changed."
ok "Settings are complete ($PW_ENV_FILE, address $(env_get PW_PUBLIC_URL))"
