#!/usr/bin/env bash
# Switch an installed PointWise to private HTTPS through Tailscale (for the phone app and push notifications), or back again.
#
#   bash deploy/tailscale.sh          reach PointWise at this machine's https://name.tailXXXX.ts.net address, through Tailscale only
#   bash deploy/tailscale.sh --off    go back to the address it had before
#
# Before: install Tailscale on this machine and sign in; in the Tailscale admin console, DNS page, turn on MagicDNS and HTTPS
# Certificates. Nothing is opened to the internet: only devices signed in to your tailnet can reach the address.
#
# What it changes in .env (the previous values are kept as PW_PREVIOUS_*, so --off can restore them):
#   PW_PUBLIC_URL    https://<name>.ts.net
#   PW_SITE_ADDRESS  :80            (the web server speaks plain HTTP on this machine; Tailscale adds HTTPS in front)
#   PW_BIND_PREFIX   127.0.0.1:     (its ports are no longer reachable from your network, only through Tailscale)
#   PW_HTTP_PORT, PW_HTTPS_PORT     free local ports
#   PW_CADDYFILE, PW_TAILSCALE_HOST the web server's Tailscale settings (deploy/Caddyfile.tailscale): the web app is told the
#                                   https address the browser used, so sign-in redirects stay on https
# and creates push notification keys when there are none. Sign-ins are kept; people sign in again only if their browser asks.
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

OFF=0 START=1
while [ $# -gt 0 ]; do
  case "$1" in
    --off) OFF=1; shift ;;
    --no-start) START=0; shift ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
done

[ -f "$PW_ENV_FILE" ] || die "No settings file ($PW_ENV_FILE). Install first: bash deploy/install.sh --tailscale"
use_folder_env
check_docker
KEYS="PW_PUBLIC_URL PW_SITE_ADDRESS PW_BIND_PREFIX PW_HTTP_PORT PW_HTTPS_PORT VAPID_SUBJECT PW_CADDYFILE PW_TAILSCALE_HOST"

restart() {
  [ "$START" = "1" ] || { ok "Settings written (--no-start). Apply them with: bash deploy/deploy.sh --no-pull"; return 0; }
  pw_compose config -q || die "The settings are not valid (see the message above)."
  say "Restarting with the new address"
  prepare_ports_restart
  pw_compose up -d
  wait_healthy backend 300 || die "The API did not become healthy. See: docker compose -f docker-compose.prod.yml logs backend"
  wait_healthy frontend 180 || die "The web app did not become healthy. See: docker compose -f docker-compose.prod.yml logs frontend"
  wait_healthy caddy 60 || die "The web server did not start. See: docker compose -f docker-compose.prod.yml logs caddy"
}

# the web server's ports change, so it must be stopped before checking that the new ones are free
prepare_ports_restart() {
  pw_compose stop caddy >/dev/null 2>&1 || true
  prepare_ports
}

if [ "$OFF" = "1" ]; then
  [ "$(env_get PW_ACCESS)" = "tailscale" ] || die "This server is not set up for Tailscale access; nothing to undo."
  [ -n "$(env_get PW_PREVIOUS_PW_PUBLIC_URL)" ] || die "The previous address was not recorded. Set PW_PUBLIC_URL and PW_SITE_ADDRESS in $PW_ENV_FILE by hand."
  if CLI="$(ts_cli)"; then
    "$CLI" serve --https=443 off >/dev/null 2>&1 || (command -v sudo >/dev/null 2>&1 && sudo -n "$CLI" serve --https=443 off >/dev/null 2>&1) \
      || warn "Could not stop Tailscale's HTTPS here. Run: $CLI serve --https=443 off"
  fi
  for k in $KEYS; do env_set "$k" "$(env_get "PW_PREVIOUS_$k")"; done
  env_set PW_ACCESS ""
  restart
  ok "PointWise is back at $(env_get PW_PUBLIC_URL)"
  exit 0
fi

NAME="$(ts_name)"
if [ "$(env_get PW_ACCESS)" != "tailscale" ]; then
  for k in $KEYS; do env_set "PW_PREVIOUS_$k" "$(env_get "$k")"; done
fi
ts_configure "$NAME"
ensure_vapid
restart
[ "$START" = "1" ] && ts_serve "$(env_get PW_HTTP_PORT)"
ok "PointWise is at https://$NAME, for devices signed in to your tailnet"
echo "Phones: install Tailscale, sign in to the same tailnet, open https://$NAME, then follow docs/guides/07-phone-app.md."
