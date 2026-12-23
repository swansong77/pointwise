#!/usr/bin/env bash
# Hybrid access: PointWise at one https address, https://<name>.tailXXXX.ts.net, on the home network AND through Tailscale.
#
#   bash deploy/hybrid.sh             switch an installed PointWise to hybrid access (or repeat: it changes nothing new)
#   bash deploy/hybrid.sh --refresh   renew the certificate and pick up a changed name or LAN address (weekly, from launchd)
#   bash deploy/hybrid.sh --status    show the name, the addresses and the certificate's expiry; change nothing
#   bash deploy/hybrid.sh --off       go back to the address it had before
#   --no-start                        write the settings and the certificate, but do not restart or reload anything
#
# Before: Tailscale installed and signed in on this machine; in the Tailscale admin console, DNS page, MagicDNS and HTTPS
# Certificates turned on. After: devices on the home network need the name to point at this machine's LAN address (a DNS
# entry in the router or Pi-hole, or a hosts-file line); Tailscale devices find it on their own. docs/DEPLOYMENT_HYBRID.md.
#
# What it changes in .env (the previous values are kept as PW_PREVIOUS_*, so --off can restore them):
#   PW_ACCESS=hybrid  PW_PUBLIC_URL=https://<name>  PW_SITE_ADDRESS=<name>  PW_TAILSCALE_HOST=<name>
#   PW_CADDYFILE=Caddyfile.hybrid  PW_BIND_PREFIX= (every network)  PW_HTTP_PORT=80  PW_HTTPS_PORT=443
#   PW_LAN_ADDRESS (this machine's LAN address, for the messages)  VAPID_SUBJECT
# and writes the certificate to deploy/certs (PW_CERT_DIR). Sign-ins are kept when the address does not change.
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

MODE=on START=1
while [ $# -gt 0 ]; do
  case "$1" in
    --refresh) MODE=refresh; shift ;;
    --status) MODE=status; shift ;;
    --off) MODE=off; shift ;;
    --no-start) START=0; shift ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
done

[ -f "$PW_ENV_FILE" ] || die "No settings file ($PW_ENV_FILE). Install first: bash deploy/install.sh --hybrid"
use_folder_env
KEYS="PW_PUBLIC_URL PW_SITE_ADDRESS PW_BIND_PREFIX PW_HTTP_PORT PW_HTTPS_PORT VAPID_SUBJECT PW_CADDYFILE PW_TAILSCALE_HOST"
CERTS="$(cert_dir)"

caddy_running() { [ -n "$(pw_compose ps -q --status running caddy 2>/dev/null || true)" ]; }

restart() {
  [ "$START" = "1" ] || { ok "Settings written (--no-start). Apply them with: bash deploy/deploy.sh --no-pull"; return 0; }
  check_docker
  pw_compose config -q || die "The settings are not valid (see the message above)."
  say "Restarting with the new address"
  # the web server's ports change, so it is stopped before checking that the new ones are free
  pw_compose stop caddy >/dev/null 2>&1 || true
  prepare_ports
  pw_compose up -d
  wait_healthy backend 300 || die "The API did not become healthy. See: docker compose -f docker-compose.prod.yml logs backend"
  wait_healthy frontend 180 || die "The web app did not become healthy. See: docker compose -f docker-compose.prod.yml logs frontend"
  wait_healthy caddy 60 || die "The web server did not start. See: docker compose -f docker-compose.prod.yml logs caddy"
}

# Tailscale's own HTTPS (deploy/tailscale.sh) would answer on the tailnet address in front of Caddy: turn it off
serve_off() {
  local cli; cli="$(ts_cli)" || return 0
  "$cli" serve --https=443 off >/dev/null 2>&1 || (command -v sudo >/dev/null 2>&1 && sudo -n "$cli" serve --https=443 off >/dev/null 2>&1) || true
}

status() {
  local name exp
  name="$(env_get PW_TAILSCALE_HOST)"
  echo "   Access:       $(env_get PW_ACCESS)"
  echo "   Address:      $(env_get PW_PUBLIC_URL)"
  echo "   LAN:          ${name:-?} → $(lan_ip) (home network devices need this DNS or hosts entry)"
  echo "   Tailscale:    ${name:-?} → $(ts_ip)"
  exp="$(cert_expiry "$CERTS")"
  echo "   Certificate:  ${exp:-none in $CERTS}"
}

case "$MODE" in
  status)
    status
    ;;

  off)
    [ "$(env_get PW_ACCESS)" = "hybrid" ] || die "This server is not set up for hybrid access; nothing to undo."
    [ -n "$(env_get PW_PREVIOUS_PW_PUBLIC_URL)" ] || die "The previous address was not recorded. Set PW_PUBLIC_URL and PW_SITE_ADDRESS in $PW_ENV_FILE by hand."
    for k in $KEYS; do env_set "$k" "$(env_get "PW_PREVIOUS_$k")"; done
    env_set PW_ACCESS "$(env_get PW_PREVIOUS_PW_ACCESS)"
    env_set PW_LAN_ADDRESS ""
    restart
    if [ "$START" = "1" ] && [ "$(env_get PW_ACCESS)" = "tailscale" ]; then ts_serve "$(env_get PW_HTTP_PORT)"; fi
    ok "PointWise is back at $(env_get PW_PUBLIC_URL) (the certificate in $CERTS is left in place; delete it if you like)"
    ;;

  refresh)
    [ "$(env_get PW_ACCESS)" = "hybrid" ] || die "This server is not set up for hybrid access (run bash deploy/hybrid.sh first)."
    NAME="$(ts_name)"
    if [ "$NAME" != "$(env_get PW_TAILSCALE_HOST)" ]; then
      warn "The Tailscale name changed from $(env_get PW_TAILSCALE_HOST) to $NAME: switching the address (members sign in again; update the LAN DNS entry)."
      ts_configure_hybrid "$NAME"
      ts_cert "$NAME" "$CERTS" || die "No certificate for $NAME."
      restart
    else
      env_set PW_LAN_ADDRESS "$(lan_ip)"
      before="$(cert_expiry "$CERTS")"
      ts_cert "$NAME" "$CERTS" || die "Could not renew the certificate for $NAME."
      after="$(cert_expiry "$CERTS")"
      if [ "$START" = "1" ] && caddy_running; then
        if [ "$before" != "$after" ]; then
          pw_compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --force >/dev/null 2>&1 \
            || die "The web server did not accept the new certificate. See: docker compose -f docker-compose.prod.yml logs caddy"
          ok "New certificate in use (valid until $after)"
        else
          ok "Certificate is current (valid until $after)"
        fi
      else
        ok "Certificate is ready (valid until $after)"
      fi
    fi
    status
    ;;

  on)
    NAME="$(ts_name)"
    WAS="$(env_get PW_ACCESS)"
    if [ "$WAS" != "hybrid" ]; then
      for k in $KEYS; do env_set "PW_PREVIOUS_$k" "$(env_get "$k")"; done
      env_set PW_PREVIOUS_PW_ACCESS "$WAS"
    fi
    say "Getting Tailscale's certificate for $NAME"
    ts_cert "$NAME" "$CERTS" || die "No certificate, so nothing was restarted. Fix the message above and run this again."
    ok "Certificate valid until $(cert_expiry "$CERTS")"
    ts_configure_hybrid "$NAME"
    ensure_vapid
    [ "$WAS" = "tailscale" ] && serve_off
    restart
    ok "PointWise is at https://$NAME on the home network and through Tailscale"
    status
    LAN="$(lan_ip)"
    echo "Home network: point $NAME at ${LAN:-the LAN address of this machine} in your router or Pi-hole DNS (or add"
    echo "   \"${LAN:-192.168.1.x} $NAME\" to each device's hosts file). Then http://${LAN:-192.168.1.x} also leads there."
    echo "Keep the certificate fresh: bash deploy/launchd/install-agents.sh --tscert (macOS) or deploy/systemd/install-timers.sh --tscert (Linux)."
    ;;
esac
