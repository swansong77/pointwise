#!/usr/bin/env bash
# First install of PointWise on a server you run yourself. Safe to run again: it keeps an existing .env.
#
#   bash deploy/install.sh                                   asks what it needs
#   bash deploy/install.sh --domain pointwise.example.com --admin-email you@example.com --yes
#   bash deploy/install.sh --private-address http://192.168.1.20 --admin-email you@example.com --yes
#   bash deploy/install.sh --tailscale --admin-email you@example.com --yes      private HTTPS for phones, nothing on the internet
#   bash deploy/install.sh --hybrid --admin-email you@example.com --yes         the same https name on the home network and Tailscale
#
# Options
#   --domain HOST            a public name that points at this server; HTTPS certificates are automatic
#   --private-address URL    an address that is not on the internet, e.g. http://192.168.1.20 (no HTTPS)
#   --tailscale              reach it only through Tailscale, at this machine's https://name.tailXXXX.ts.net address (needed for
#                            the phone app and push); Tailscale must be installed and signed in, with HTTPS certificates on
#   --hybrid                 one https address (https://name.tailXXXX.ts.net) on the home network AND through Tailscale, with
#                            Tailscale's certificate; home devices need a DNS or hosts entry (docs/DEPLOYMENT_HYBRID.md)
#   --admin-email EMAIL      the person who will administer this server (created if they have no account yet)
#   --timezone ZONE          the time zone for the app's clocks, an IANA name (default America/New_York, which follows EDT/EST)
#   --yes                    do not ask questions; use the options and defaults
#   --no-start               write .env and check it, but do not start anything
#
# Environment (instead of options, handy for scripts and tests; passwords are never read from the command line)
#   PW_ADMIN_PASSWORD        the administrator's password (a strong one is generated and shown once when this is unset)
#   SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASSWORD SMTP_SECURE MAIL_FROM    turn on e-mail
#   PW_PUBLIC_URL PW_SITE_ADDRESS PW_HTTP_PORT PW_HTTPS_PORT             set the address and ports directly
#   PW_TIMEZONE              the time zone (same as --timezone)
#   PW_DEPLOY_BRANCH         the branch this server follows when it is not main (deploy.sh then updates it from there)
#   PW_ENVIRONMENT           staging or preview-<name>: a second PointWise, in a folder of its own, next to production
#   PW_ENV_FILE COMPOSE_PROJECT_NAME                         use another settings file or Docker project
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

DOMAIN="" PRIVATE="" TAILSCALE=0 HYBRID=0 ADMIN_EMAIL="" TIMEZONE="${PW_TIMEZONE:-}" YES=0 START=1
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:?--domain needs a value}"; shift 2 ;;
    --private-address) PRIVATE="${2:?--private-address needs a value}"; shift 2 ;;
    --tailscale) TAILSCALE=1; shift ;;
    --hybrid) HYBRID=1; shift ;;
    --admin-email) ADMIN_EMAIL="${2:?--admin-email needs a value}"; shift 2 ;;
    --timezone) TIMEZONE="${2:?--timezone needs a value}"; shift 2 ;;
    --yes|-y) YES=1; shift ;;
    --no-start) START=0; shift ;;
    -h|--help) sed -n '2,30p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
done
[ "$TAILSCALE$HYBRID" != "11" ] || die "Choose one of --tailscale and --hybrid."
interactive() { [ "$YES" = "0" ] && [ -t 0 ]; }
ask() { local prompt=$1 default=${2:-} reply; read -r -p "$prompt${default:+ [$default]}: " reply; printf '%s' "${reply:-$default}"; }

say "Checking this machine"
check_docker
need openssl "Install it with your package manager (apt install openssl)."
ok "Docker $(docker --version | sed 's/Docker version //; s/,.*//') and Compose are ready"

# ── settings file ───────────────────────────────────────────────────────────────
NEW_ENV=0
if [ -f "$PW_ENV_FILE" ]; then
  ok "Using the existing settings file ($PW_ENV_FILE). Delete it to start over."
else
  NEW_ENV=1
  say "Creating $PW_ENV_FILE with fresh secrets"
  umask 077
  cp "$PW_ROOT/deploy/production.env.example" "$PW_ENV_FILE"
  for k in POSTGRES_PASSWORD JWT_ACCESS_SECRET JWT_REFRESH_SECRET INTERNAL_API_SECRET NEXTAUTH_SECRET TOKEN_ENC_KEY CREDENTIAL_ENC_KEY; do env_set "$k" "$(rand_hex 32)"; done
  BACKUP_PASSPHRASE_NEW="$(rand_hex 16)"
  env_set BACKUP_PASSPHRASE "$BACKUP_PASSPHRASE_NEW"
  chmod 600 "$PW_ENV_FILE"
  [ -z "${PW_DEPLOY_BRANCH:-}" ] || { valid_branch_name "$PW_DEPLOY_BRANCH" || die "Not a branch name: $PW_DEPLOY_BRANCH"; env_set PW_DEPLOY_BRANCH "$PW_DEPLOY_BRANCH"; }
  if [ -n "${PW_ENVIRONMENT:-}" ]; then
    env_set PW_ENVIRONMENT "$(resolve_env_name "" "$PW_ENVIRONMENT")"
    # the sync services' local ports are production's when it runs here too
    env_set PW_LS_HOST_PORT "$(free_port_from 4101 4199)"
    env_set PW_BS_HOST_PORT "$(free_port_from 4201 4299)"
  fi

  # the address
  if [ "$HYBRID" = "1" ]; then
    TS_NAME="$(ts_name)"
    ts_cert "$TS_NAME" "$(cert_dir)" || die "No certificate for $TS_NAME (see above). Delete $PW_ENV_FILE and run this again once it works."
    ts_configure_hybrid "$TS_NAME"
    ok "PointWise will be reached at https://$TS_NAME, on the home network ($(lan_ip)) and through Tailscale"
  elif [ "$TAILSCALE" = "1" ]; then
    TS_NAME="$(ts_name)"
    ts_configure "$TS_NAME"
    ok "PointWise will be reached at https://$TS_NAME, through Tailscale only"
  elif [ -n "${PW_PUBLIC_URL:-}" ]; then
    env_set PW_PUBLIC_URL "$PW_PUBLIC_URL"
    env_set PW_SITE_ADDRESS "${PW_SITE_ADDRESS:-$(printf '%s' "$PW_PUBLIC_URL" | sed -E 's#^https?://##; s#/.*$##')}"
  else
    [ -n "$DOMAIN$PRIVATE" ] || { interactive && DOMAIN="$(ask 'Public name for PointWise (for example pointwise.example.com), or press Enter to use a private address')"; }
    if [ -z "$DOMAIN" ] && [ -z "$PRIVATE" ]; then
      interactive && PRIVATE="$(ask 'Private address (for example http://192.168.1.20)')"
    fi
    if [ -n "$DOMAIN" ]; then
      DOMAIN="$(printf '%s' "$DOMAIN" | sed -E 's#^https?://##; s#/.*$##')"
      env_set PW_PUBLIC_URL "https://$DOMAIN"
      env_set PW_SITE_ADDRESS "$DOMAIN"
    elif [ -n "$PRIVATE" ]; then
      case "$PRIVATE" in http://*|https://*) ;; *) PRIVATE="http://$PRIVATE" ;; esac
      env_set PW_PUBLIC_URL "${PRIVATE%/}"
      # Caddy listens on port 80 inside its container; a port in the address is mapped on the host instead (PW_HTTP_PORT)
      env_set PW_SITE_ADDRESS "$(printf '%s' "${PRIVATE%/}" | sed -E 's#:[0-9]+$##')"
      PRIVATE_PORT="$(printf '%s' "${PRIVATE%/}" | sed -nE 's#^https?://[^/:]+:([0-9]+)$#\1#p')"
      [ -n "$PRIVATE_PORT" ] && [ -z "${PW_HTTP_PORT:-}" ] && PW_HTTP_PORT="$PRIVATE_PORT"
    else
      die "Say where PointWise will be reached: --domain pointwise.example.com, or --private-address http://192.168.1.20"
    fi
  fi
  if [ "$TAILSCALE$HYBRID" = "00" ]; then
    [ -n "${PW_HTTP_PORT:-}" ] && env_set PW_HTTP_PORT "$PW_HTTP_PORT"
    [ -n "${PW_HTTPS_PORT:-}" ] && env_set PW_HTTPS_PORT "$PW_HTTPS_PORT"
  fi

  # the time zone
  if [ -z "$TIMEZONE" ] && interactive; then
    while :; do
      TIMEZONE="$(ask 'Time zone (an IANA name such as America/Chicago)' "$PW_DEFAULT_TZ")"
      valid_tz "$TIMEZONE" && break
      warn "Unknown time zone: $TIMEZONE. Use a name such as America/New_York, America/Chicago or Europe/London."
    done
  fi

  # e-mail (optional)
  if [ -n "${SMTP_HOST:-}" ]; then
    env_set MAIL_DISABLED false
    for k in SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASSWORD SMTP_SECURE; do [ -n "${!k:-}" ] && env_set "$k" "${!k}"; done
    [ -n "${MAIL_FROM:-}" ] && env_set MAIL_FROM "\"$MAIL_FROM\""
  fi
fi

use_folder_env
[ -n "$(env_get PW_PUBLIC_URL)" ] || die "PW_PUBLIC_URL is empty in $PW_ENV_FILE."
if [ "$TAILSCALE" = "1" ] && [ "$NEW_ENV" = "0" ] && [ "$(env_get PW_ACCESS)" != "tailscale" ]; then
  die "This server already has its settings. To switch it to Tailscale, run: bash deploy/tailscale.sh"
fi
if [ "$HYBRID" = "1" ] && [ "$NEW_ENV" = "0" ] && [ "$(env_get PW_ACCESS)" != "hybrid" ]; then
  die "This server already has its settings. To switch it to hybrid access, run: bash deploy/hybrid.sh"
fi
ensure_vapid
ensure_sync_keys
ensure_timezone "$TIMEZONE"
case "$(env_get PW_PUBLIC_URL)" in https://pointwise.example.com) die "$PW_ENV_FILE still has the example address. Set PW_PUBLIC_URL and PW_SITE_ADDRESS to your own." ;; esac
grep -v '^#' "$PW_ENV_FILE" | grep -q CHANGE_ME && die "$PW_ENV_FILE still has CHANGE_ME values. Replace them (or delete the file and run the installer again)."
pw_compose config -q || die "The settings are not valid (see the message above)."
ok "Settings are valid: $(env_get PW_PUBLIC_URL), time zone $(env_get TZ)"

[ "$START" = "1" ] || { say "Not starting (--no-start). Run: bash deploy/deploy.sh"; exit 0; }

# ── start ───────────────────────────────────────────────────────────────────────
say "Building and starting PointWise (the first build takes several minutes)"
# build first: the worker, scheduler and notification service reuse the API image, and starting them before it exists makes Docker try
# (and fail, noisily) to download it
case "$PW_BACKEND_IMAGE" in pointwise/backend:*) PREBUILT=0 ;; *) PREBUILT=1 ;; esac
if [ "$PREBUILT" = 1 ]; then pw_compose pull; else pw_compose build; fi
prepare_ports
pw_compose up -d
say "Waiting for the database, API and web app"
wait_healthy postgres 120 || die "The database did not become healthy. See: docker compose -f docker-compose.prod.yml logs postgres"
wait_healthy backend 300 || die "The API did not become healthy. See: docker compose -f docker-compose.prod.yml logs backend"
wait_healthy frontend 180 || die "The web app did not become healthy. See: docker compose -f docker-compose.prod.yml logs frontend"
wait_healthy loyaltysync 180 || warn "LoyaltySync did not become healthy (PointWise works without it). See: docker compose -f docker-compose.prod.yml logs loyaltysync"
wait_healthy benefitsync 180 || warn "BenefitSync did not become healthy (PointWise works without it). See: docker compose -f docker-compose.prod.yml logs benefitsync"
wait_healthy caddy 60 || die "The web server did not start. See: docker compose -f docker-compose.prod.yml logs caddy"
if [ "$(env_get PW_ACCESS)" = "tailscale" ]; then ts_serve "$(env_get PW_HTTP_PORT)"; fi

# ── administrator ───────────────────────────────────────────────────────────────
ADMIN_PASSWORD_SHOWN=""
if [ -z "$ADMIN_EMAIL" ] && interactive; then ADMIN_EMAIL="$(ask 'Your e-mail address (you will be the administrator)')"; fi
if [ -n "$ADMIN_EMAIL" ]; then
  if [ -z "${PW_ADMIN_PASSWORD:-}" ]; then PW_ADMIN_PASSWORD="$(rand_password)"; ADMIN_PASSWORD_SHOWN="$PW_ADMIN_PASSWORD"; fi
  export PW_ADMIN_PASSWORD
  bash "$PW_ROOT/deploy/make-admin.sh" "$ADMIN_EMAIL"
fi

# ── done ────────────────────────────────────────────────────────────────────────
echo
ok "PointWise is running at $(env_get PW_PUBLIC_URL)"
if [ -n "$ADMIN_EMAIL" ]; then
  echo "   Administrator:  $ADMIN_EMAIL"
  [ -n "$ADMIN_PASSWORD_SHOWN" ] && echo "   Password:       $ADMIN_PASSWORD_SHOWN   (shown once: change it after signing in, Settings, and store it in a password manager)"
fi
if [ "$(env_get PUBLIC_SIGNUP)" = "false" ]; then
  echo "   Sign-up:        closed (private server). Invite household members from Household, or add accounts with deploy/make-admin.sh."
  echo "                   To let anyone with the address sign up, set PUBLIC_SIGNUP=true in $PW_ENV_FILE and run this installer again."
  [ -z "$ADMIN_EMAIL" ] && warn "No administrator yet: run  PW_ADMIN_PASSWORD='a long password' bash deploy/make-admin.sh you@example.com"
fi
if [ "$NEW_ENV" = "1" ]; then
  echo
  warn "Save these now. They cannot be recovered if lost:"
  echo "   $PW_ENV_FILE   holds every secret (copy it to a password manager or an encrypted drive)"
  echo "   Backup passphrase: $BACKUP_PASSPHRASE_NEW   (without it a backup file cannot be read)"
  echo "   LS_MASTER_KEY / BS_MASTER_KEY in $PW_ENV_FILE encrypt what members connect in LoyaltySync and BenefitSync"
fi
echo
echo "Next: open the address above and follow docs/guides/02-self-host-install.md, part 5 (first sign-in)."
echo "LoyaltySync and BenefitSync are on: members connect loyalty programs and card issuers in Settings → Integrations"
echo "(they sign in on the services' own pages at $(env_get PW_PUBLIC_URL)/loyaltysync/ and /benefitsync/; PointWise never sees a password)."
if [ "$(env_get PW_ACCESS)" = "hybrid" ]; then
  echo "Home network: point $(env_get PW_TAILSCALE_HOST) at $(lan_ip) in your router or Pi-hole DNS (docs/DEPLOYMENT_HYBRID.md)."
  echo "Certificate renewal: bash deploy/launchd/install-agents.sh --tscert (macOS) or sudo bash deploy/systemd/install-timers.sh --tscert."
fi
if [ "$(env_get PW_ACCESS)" = "tailscale" ]; then
  echo "Phones: install Tailscale on each phone, sign in to the same tailnet, open the address, then follow docs/guides/07-phone-app.md."
fi
