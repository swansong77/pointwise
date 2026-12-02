#!/usr/bin/env bash
# Checks a production settings file before an update: every key PointWise needs has a real value, nothing still says
# CHANGE_ME, the secrets are long enough, and hybrid access has its certificate. It only reads. Values are never printed.
#
#   bash deploy/check-env.sh                  the server's .env (PW_ENV_FILE for another file)
#
# Exits 1 when something must be fixed first. scripts/promote-to-prod.sh runs it on the server before shipping code.
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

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
