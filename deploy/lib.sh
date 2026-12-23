#!/usr/bin/env bash
# Shared by install.sh, deploy.sh and make-admin.sh. Source it; do not run it.
#   PW_ENV_FILE          the settings file (default: .env in the project folder)
#   COMPOSE_PROJECT_NAME the Docker project name (default: pointwise)

PW_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PW_ENV_FILE="${PW_ENV_FILE:-$PW_ROOT/.env}"
PW_COMPOSE_FILE="$PW_ROOT/docker-compose.prod.yml"

say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m ok\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mwarn\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mfail\033[0m %s\n' "$*" >&2; exit 1; }

need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required but was not found. $2"; }

# docker compose against the production file and settings, from any folder
pw_compose() {
  docker compose \
    --project-directory "$PW_ROOT" \
    ${COMPOSE_PROJECT_NAME:+-p "$COMPOSE_PROJECT_NAME"} \
    --env-file "$PW_ENV_FILE" \
    -f "$PW_COMPOSE_FILE" "$@"
}

# ── branches and environments ──────────────────────────────────────────────────
# One folder holds one environment: its code, its settings file, its Docker project, its databases and its image names.
# A folder is production unless its settings file says PW_ENVIRONMENT=<name> (docs/v2/DEPLOYMENT_FRAMEWORK.md).

# Only plain names: a branch ends up in shell commands here, over SSH and in CI.
valid_branch_name() {
  printf '%s' "${1:-}" | LC_ALL=C grep -Eq '^[A-Za-z0-9][A-Za-z0-9._/-]*$' || return 1
  case "$1" in *..*|*//*|*/|*.|*.lock|*/.*) return 1 ;; esac
}

# Branch resolution priority: 1) CLI argument, 2) DEPLOY_BRANCH env var, 3) main.
# (deploy.sh asks the settings file's PW_DEPLOY_BRANCH before falling back to main.)
resolve_deploy_branch() {
  local cli="${1:-}"
  if [ -n "$cli" ]; then
    printf '%s' "$cli"
  elif [ -n "${DEPLOY_BRANCH:-}" ]; then
    printf '%s' "$DEPLOY_BRANCH"
  else
    printf 'main'
  fi
}

# A short name for a branch. feature/<name> gives <name>; any branch whose name does not survive that (other prefixes, capitals,
# more than 40 characters) gets a checksum, so two branches never share an environment.
sanitize_slug() {
  local full s
  full="$(printf '%s' "${1:-}" | sed -E 's#^origin/##; s#^refs/heads/##')"
  s="$(printf '%s' "$full" | sed -E 's#^feature/##' | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//')"
  if [ "$full" != "feature/$s" ] || [ "${#s}" -gt 40 ]; then
    s="$(printf '%s' "$s" | cut -c1-31 | sed -E 's/-+$//')-$(printf '%08x' "$(printf '%s' "$full" | cksum | cut -d' ' -f1)")"
  fi
  printf '%s' "${s#-}"
}

resolve_env_name() {
  local branch="${1:-main}" explicit="${2:-}" e
  if [ -n "$explicit" ]; then
    e="$(printf '%s' "$explicit" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9-]+/-/g; s/^-+//; s/-+$//')"
    case "$e" in
      "") die "Not an environment name: $explicit" ;;
      production) e=prod ;;
    esac
    [ "${#e}" -le 48 ] || die "The environment name is too long (48 characters at most): $e"
    printf '%s' "$e"
    return 0
  fi
  case "$branch" in
    main|origin/main) printf 'prod' ;;
    develop|origin/develop) printf 'staging' ;;
    pointwise-v2|origin/pointwise-v2) printf 'preview-pointwise-v2' ;;
    *) printf 'preview-%s' "$(sanitize_slug "$branch")" ;;
  esac
}

# The environment this folder (or an explicitly chosen settings file) belongs to; "" when it has no settings yet.
folder_env() {
  local dir="${PW_DEPLOY_DIR:-$PW_ROOT}" own
  if [ -f "$dir/.pw-production" ]; then printf 'prod'; return 0; fi
  own="$(env_get PW_ENVIRONMENT)"
  if [ -n "$own" ]; then resolve_env_name "" "$own"
  elif [ -f "$PW_ENV_FILE" ] && [ "$(basename "$PW_ENV_FILE")" = .env ]; then printf 'prod'
  fi
}

# Sets the Compose project, database names, image names and settings file of an environment. A value already in the environment
# wins, then the settings file, then the default. prod keeps the names existing servers have.
configure_env_isolation() {
  local branch="${1:-main}" explicit_env="${2:-}" env_file_explicit="${3:-0}" suffix="" project=pointwise-prod svc var
  PW_BRANCH="$branch"
  PW_ENV_NAME="$(resolve_env_name "$branch" "$explicit_env")"
  if [ "$PW_ENV_NAME" != "prod" ]; then
    suffix="_$(printf '%s' "$PW_ENV_NAME" | tr '-' '_')"
    project="pointwise-${PW_ENV_NAME}"
    if [ "$env_file_explicit" != "1" ] && [ "$(env_get PW_ENVIRONMENT)" = "" ]; then
      # never production's .env: without a file of its own the deploy stops
      if [ -f "$PW_ROOT/deploy/env/$PW_ENV_NAME.env" ]; then PW_ENV_FILE="$PW_ROOT/deploy/env/$PW_ENV_NAME.env"
      else PW_ENV_FILE="$PW_ROOT/.env.$PW_ENV_NAME"; fi
    fi
  fi
  setting() { local v="${!1:-}"; [ -n "$v" ] || v="$(env_get "$1")"; printf '%s' "${v:-$2}"; }
  COMPOSE_PROJECT_NAME="$(setting COMPOSE_PROJECT_NAME "$project")"
  PW_DB_NAME="$(setting PW_DB_NAME "pointwise$suffix")"
  LS_DB_NAME="$(setting LS_DB_NAME "loyaltysync$suffix")"
  BS_DB_NAME="$(setting BS_DB_NAME "benefitsync$suffix")"
  # images built here are named after the environment, so building a preview cannot replace what production restarts with
  for svc in backend frontend loyaltysync benefitsync; do
    var="$(image_var "$svc")"
    export "$var=$(setting "$var" "pointwise/$svc:$PW_ENV_NAME")"
  done
  export PW_BRANCH PW_ENV_NAME COMPOSE_PROJECT_NAME PW_ENV_FILE PW_DB_NAME LS_DB_NAME BS_DB_NAME
}

# backend → PW_BACKEND_IMAGE
image_var() { printf 'PW_%s_IMAGE' "$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]')"; }

# For the scripts that work on what is installed here (backup, restore, administrators, address): this folder's environment.
# With a name, stops unless this folder is that environment.
use_folder_env() {
  local want="${1:-}" have f found=""
  if [ ! -f "$PW_ENV_FILE" ]; then
    # a preview folder may keep its settings as .env.<name>
    for f in "$PW_ROOT"/.env.staging "$PW_ROOT"/.env.preview-*; do
      [ -f "$f" ] || continue
      [ -z "$found" ] || die "This folder has several settings files; choose one with PW_ENV_FILE=..."
      found="$f"
    done
    [ -n "$found" ] || die "No settings file at $PW_ENV_FILE. Run deploy/install.sh first."
    PW_ENV_FILE="$found"
  fi
  have="$(folder_env)"
  [ -n "$have" ] || case "$(basename "$PW_ENV_FILE")" in .env.staging|.env.preview-*) have="$(basename "$PW_ENV_FILE")"; have="${have#.env.}" ;; *) have=prod ;; esac
  if [ -n "$want" ]; then
    want="$(resolve_env_name "" "$want")"
    [ "$want" = "$have" ] || die "This folder ($PW_ROOT) is '$have', not '$want'. Run this in the folder of '$want'."
  fi
  configure_env_isolation "$(env_get PW_DEPLOY_BRANCH)" "$have" 1
}

# the value of KEY in the settings file ("" when absent); quotes are removed. Always succeeds, so X="$(env_get KEY)" is safe
# under set -e with pipefail.
env_get() {
  [ -f "$PW_ENV_FILE" ] || return 0
  { grep -E "^$1=" "$PW_ENV_FILE" || true; } | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'
}

# set KEY to VALUE in the settings file (replaces the line, or adds it). The value is passed through the environment so it
# can hold any character.
env_set() {
  local key=$1 tmp
  tmp="$(mktemp)"
  KEY="$key" VAL="$2" awk 'BEGIN{k=ENVIRON["KEY"]; v=ENVIRON["VAL"]; done=0}
    $0 ~ "^" k "=" { print k "=" v; done=1; next } { print }
    END{ if(!done) print k "=" v }' "$PW_ENV_FILE" > "$tmp"
  cat "$tmp" > "$PW_ENV_FILE"
  rm -f "$tmp"
}

# "<table> <rows>" for every table of a database, sorted. deploy/migrate.sh compares it before and after a move.
PW_COUNT_SQL="select table_name || ' ' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name"

rand_hex() { openssl rand -hex "${1:-32}"; }

# a password that satisfies the sign-up rules (10+ characters, a letter and a non-letter), easy to read aloud
rand_password() { printf '%s-%s' "$(openssl rand -base64 24 | tr -dc 'a-zA-Z' | cut -c1-12)" "$(openssl rand -hex 3)"; }

# ── the sync services (LoyaltySync, BenefitSync) ────────────────────────────────
# An API key for a sync service: lsk_<prefix>_<secret> (the services store only its hash).
rand_sync_key() { printf 'lsk_%s_%s' "$1$(openssl rand -hex 4)" "$(openssl rand -hex 24)"; }

# Adds whatever sync-service secret is missing (first install, or a server installed before the services existed). Existing
# values are never changed: the master keys encrypt what members connected, and a new one would make that unreadable.
ensure_sync_keys() {
  local added=0
  [ -n "$(env_get LS_MASTER_KEY)" ] || { env_set LS_MASTER_KEY "$(rand_hex 32)"; added=1; }
  [ -n "$(env_get BS_MASTER_KEY)" ] || { env_set BS_MASTER_KEY "$(rand_hex 32)"; added=1; }
  [ -n "$(env_get LS_ADMIN_KEY)" ] || { env_set LS_ADMIN_KEY "$(rand_sync_key lsadm)"; added=1; }
  [ -n "$(env_get BS_ADMIN_KEY)" ] || { env_set BS_ADMIN_KEY "$(rand_sync_key bsadm)"; added=1; }
  [ -n "$(env_get LOYALTYSYNC_API_KEY)" ] || { env_set LOYALTYSYNC_API_KEY "$(rand_sync_key pwls)"; added=1; }
  [ -n "$(env_get LOYALTYSYNC_WEBHOOK_SECRET)" ] || { env_set LOYALTYSYNC_WEBHOOK_SECRET "$(rand_hex 32)"; added=1; }
  [ -n "$(env_get BENEFITSYNC_API_KEY)" ] || { env_set BENEFITSYNC_API_KEY "$(rand_sync_key pwbs)"; added=1; }
  [ -n "$(env_get BENEFITSYNC_WEBHOOK_SECRET)" ] || { env_set BENEFITSYNC_WEBHOOK_SECRET "$(rand_hex 32)"; added=1; }
  if [ "$added" = "1" ]; then
    chmod 600 "$PW_ENV_FILE" 2>/dev/null || true
    ok "LoyaltySync and BenefitSync keys added to $PW_ENV_FILE (keep LS_MASTER_KEY and BS_MASTER_KEY safe: they encrypt members' connections)"
  fi
}

# ── time zone ───────────────────────────────────────────────────────────────────
PW_DEFAULT_TZ=America/New_York
# true for an IANA time zone name (America/New_York, Europe/London, UTC). Checked against this machine's zone list when it
# has one; abbreviations such as EDT or EST are not zones (they do not follow daylight saving time) and are refused.
valid_tz() {
  local tz=$1
  printf '%s' "$tz" | grep -Eq '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$' || return 1
  case "$tz" in UTC|Etc/UTC) return 0 ;; esac
  printf '%s' "$tz" | grep -q / || return 1
  if [ -d /usr/share/zoneinfo ]; then [ -f "/usr/share/zoneinfo/$tz" ]; else return 0; fi
}

# makes sure TZ is set: to $1 when given, else keeps the file's value, else the default. Changing it later is safe: the
# database stores UTC, and TZ only changes the clocks the app shows and the default hour for scheduled syncs.
ensure_timezone() {
  local want=${1:-} have
  have="$(env_get TZ)"
  if [ -n "$want" ]; then
    valid_tz "$want" || die "Unknown time zone: $want. Use a name such as America/New_York, America/Chicago or Europe/London."
    [ "$want" = "$have" ] || env_set TZ "$want"
    ok "Time zone: $want"
  elif [ -n "$have" ]; then
    valid_tz "$have" || die "TZ=$have in $PW_ENV_FILE is not a time zone name. Use one such as America/New_York."
  else
    env_set TZ "$PW_DEFAULT_TZ"
    ok "Time zone: $PW_DEFAULT_TZ (the default; change TZ in $PW_ENV_FILE)"
  fi
}

# wait until a service's container reports healthy (or give up after $2 seconds)
wait_healthy() {
  local svc=$1 timeout=${2:-240} waited=0 id status
  while [ "$waited" -lt "$timeout" ]; do
    id="$(pw_compose ps -q "$svc" 2>/dev/null || true)"
    if [ -n "$id" ]; then
      status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo missing)"
      [ "$status" = "healthy" ] || [ "$status" = "running" ] && { ok "$svc is $status"; return 0; }
      [ "$status" = "exited" ] || [ "$status" = "dead" ] && return 1
    fi
    sleep 3
    waited=$((waited + 3))
  done
  return 1
}

# ── push notifications (VAPID keys) ─────────────────────────────────────────────

b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

# A P-256 key pair in the base64url form web-push expects (public: 65-byte point, private: 32 bytes), made with openssl alone.
gen_vapid() {
  local pem
  pem="$(mktemp)"
  openssl ecparam -name prime256v1 -genkey -noout -out "$pem" 2>/dev/null
  VAPID_PRIV="$(openssl ec -in "$pem" -outform DER 2>/dev/null | tail -c +8 | head -c 32 | b64url)"
  VAPID_PUB="$(openssl ec -in "$pem" -pubout -outform DER 2>/dev/null | tail -c 65 | b64url)"
  rm -f "$pem"
}

# Push notifications need a key pair. Creates one when the settings have none (an existing pair is never replaced: a new one would
# cancel every phone's subscription). The subject is the https address when there is one, as Apple's push service expects.
ensure_vapid() {
  if [ -z "$(env_get VAPID_PUBLIC_KEY)" ] || [ -z "$(env_get VAPID_PRIVATE_KEY)" ]; then
    gen_vapid
    if [ "${#VAPID_PUB}" -ne 87 ] || [ "${#VAPID_PRIV}" -ne 43 ]; then
      warn "Could not create push notification keys with this openssl; push stays off (everything else works)."
      return 0
    fi
    env_set VAPID_PUBLIC_KEY "$VAPID_PUB"
    env_set VAPID_PRIVATE_KEY "$VAPID_PRIV"
    ok "Created keys for push notifications"
  fi
  if [ -z "$(env_get VAPID_SUBJECT)" ]; then
    case "$(env_get PW_PUBLIC_URL)" in https://*) env_set VAPID_SUBJECT "$(env_get PW_PUBLIC_URL)" ;; esac
  fi
}

# ── Tailscale (private HTTPS for phones) ────────────────────────────────────────

# the Tailscale command on this machine: Linux, the Mac app, or Windows' tailscale.exe seen from WSL
ts_cli() {
  local c
  for c in tailscale tailscale.exe /Applications/Tailscale.app/Contents/MacOS/Tailscale; do
    if command -v "$c" >/dev/null 2>&1 || [ -x "$c" ]; then echo "$c"; return 0; fi
  done
  return 1
}

# This machine's name on the tailnet (name.tailXXXX.ts.net), after checking that Tailscale runs and HTTPS certificates are on.
# PW_TS_NAME overrides the lookup (tests, or a machine where the CLI is elsewhere).
ts_name() {
  if [ -n "${PW_TS_NAME:-}" ]; then printf '%s' "${PW_TS_NAME%.}"; return 0; fi
  local cli json name
  cli="$(ts_cli)" || die "Tailscale was not found. Install it (https://tailscale.com/download), sign in, then run this again."
  json="$("$cli" status --json 2>/dev/null | tr -d '\n')" || true
  printf '%s' "$json" | grep -Eq '"BackendState": *"Running"' || die "Tailscale is installed but not connected. Open it, sign in, then run this again."
  name="$(printf '%s' "$json" | sed -nE 's/.*"Self": *\{[^}]*"DNSName": *"([^"]+)".*/\1/p')"
  name="${name%.}"
  [ -n "$name" ] || die "Could not read this machine's Tailscale name. Turn on MagicDNS in the Tailscale admin console (DNS page)."
  printf '%s' "$json" | grep -Eq '"CertDomains": *\[ *"' || die "HTTPS certificates are off for your tailnet. In the Tailscale admin console, DNS page: turn on MagicDNS, then under HTTPS Certificates choose Enable HTTPS. Then run this again."
  printf '%s' "$name"
}

# Puts Tailscale's HTTPS (a real certificate for the ts.net name) in front of the web server's local port. The setting persists
# across restarts. Linux needs root (or a Tailscale operator) for this; the command is shown when it cannot be run here.
ts_serve() {
  local port=$1 cli
  cli="$(ts_cli)" || { warn "Tailscale was not found; run on this machine: tailscale serve --bg --https=443 http://127.0.0.1:$port"; return 0; }
  if "$cli" serve --bg --https=443 "http://127.0.0.1:$port" >/dev/null 2>&1; then
    ok "Tailscale serves https://$(ts_name) from this machine"
  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null && sudo "$cli" serve --bg --https=443 "http://127.0.0.1:$port" >/dev/null 2>&1; then
    ok "Tailscale serves https://$(ts_name) from this machine"
  else
    warn "Could not set up Tailscale's HTTPS from here. Run this once on this machine (with sudo on Linux):"
    echo "   $cli serve --bg --https=443 http://127.0.0.1:$port"
  fi
}

# Settings for reaching PointWise only through Tailscale: the https ts.net address, Caddy on plain HTTP bound to this machine alone
# (Tailscale adds HTTPS in front), and free local ports.
ts_configure() {
  local name=$1 hp sp
  env_set PW_ACCESS tailscale
  env_set PW_PUBLIC_URL "https://$name"
  env_set PW_SITE_ADDRESS ":80"
  env_set PW_BIND_PREFIX "127.0.0.1:"
  env_set PW_CADDYFILE Caddyfile.tailscale
  env_set PW_TAILSCALE_HOST "$name"
  hp="${PW_HTTP_PORT:-}"
  [ -n "$hp" ] || hp="$(free_port_from 8080 8099)" || die "No free port between 8080 and 8099. Set PW_HTTP_PORT to a free port and run this again."
  sp="${PW_HTTPS_PORT:-}"
  [ -n "$sp" ] || sp="$(free_port_from 8443 8499)" || die "No free port between 8443 and 8499. Set PW_HTTPS_PORT to a free port and run this again."
  env_set PW_HTTP_PORT "$hp"
  env_set PW_HTTPS_PORT "$sp"
  # the push subject follows the address
  env_set VAPID_SUBJECT "https://$name"
}

# ── hybrid access: one https name on the home network and through Tailscale ─────
# PointWise answers at https://<name>.tailXXXX.ts.net everywhere. Tailscale devices reach the name through MagicDNS (100.x);
# devices on the home network reach the same name at this machine's LAN address (a DNS entry in the router, Pi-hole or a
# hosts file). Caddy listens on every network with the certificate Tailscale issues for the name (tailscale cert), so cookies,
# sign-in, passkeys and push behave the same on both. Plain http (http://192.168.1.x) is redirected to the name.

# this machine's address on the home network (the interface of the default route), "" when it cannot be told
lan_ip() {
  if [ -n "${PW_LAN_IP:-}" ]; then printf '%s' "$PW_LAN_IP"; return 0; fi
  local ifc ip=""
  if [ "$(uname -s)" = Darwin ]; then
    ifc="$(route -n get default 2>/dev/null | awk '/interface:/{print $2}')"
    [ -n "$ifc" ] && ip="$(ipconfig getifaddr "$ifc" 2>/dev/null || true)"
  elif command -v ip >/dev/null 2>&1; then
    ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<NF;i++) if($i=="src"){print $(i+1); exit}}')"
  fi
  printf '%s' "$ip"
}

# this machine's Tailscale IPv4 address ("" when Tailscale is not running)
ts_ip() {
  if [ -n "${PW_TS_IP:-}" ]; then printf '%s' "$PW_TS_IP"; return 0; fi
  local cli; cli="$(ts_cli)" || return 0
  "$cli" ip -4 2>/dev/null | head -n 1 || true
}

# where the certificate for the name is kept (mounted read-only into Caddy at /certs). A relative PW_CERT_DIR is inside the
# PointWise folder (PW_DEPLOY_DIR when the scripts run from a staged copy, as scripts/promote-to-prod.sh does).
cert_dir() {
  local d; d="$(env_get PW_CERT_DIR)"; d="${d:-./deploy/certs}"
  case "$d" in /*) printf '%s' "$d" ;; *) printf '%s/%s' "${PW_DEPLOY_DIR:-$PW_ROOT}" "${d#./}" ;; esac
}

# Gets (or renews) Tailscale's certificate for NAME into DIR/ts.crt and DIR/ts.key. Tailscale reuses a certificate until it
# is close to expiry, so this is cheap to repeat. Linux needs root (or a Tailscale operator); sudo is tried without a prompt.
# PW_TS_CERT_CMD replaces the command (tests).
ts_cert() {
  local name=$1 dir=$2 cli
  mkdir -p "$dir"; chmod 700 "$dir"
  if [ -n "${PW_TS_CERT_CMD:-}" ]; then
    $PW_TS_CERT_CMD --cert-file "$dir/ts.crt" --key-file "$dir/ts.key" "$name" >/dev/null 2>&1 || return 1
  else
    cli="$(ts_cli)" || { warn "Tailscale was not found, so there is no certificate for $name."; return 1; }
    if ! "$cli" cert --cert-file "$dir/ts.crt" --key-file "$dir/ts.key" "$name" >/dev/null 2>&1; then
      if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null && sudo "$cli" cert --cert-file "$dir/ts.crt" --key-file "$dir/ts.key" "$name" >/dev/null 2>&1; then
        sudo chown "$(id -u):$(id -g)" "$dir/ts.crt" "$dir/ts.key"
      else
        warn "Could not get the certificate for $name. Run this once on this machine (with sudo on Linux), then try again:"
        echo "   $cli cert --cert-file $dir/ts.crt --key-file $dir/ts.key $name"
        return 1
      fi
    fi
  fi
  chmod 600 "$dir/ts.key"; chmod 644 "$dir/ts.crt"
  [ -s "$dir/ts.crt" ] && [ -s "$dir/ts.key" ]
}

# the day the certificate in DIR stops being valid ("" when there is none)
cert_expiry() { [ -f "$1/ts.crt" ] || return 0; openssl x509 -noout -enddate -in "$1/ts.crt" 2>/dev/null | cut -d= -f2 || true; }

# Settings for hybrid access at https://NAME. Caddy listens on ports 80 and 443 on every network (the firewall from
# deploy/server-prep.sh keeps them to the home network and the tailnet).
ts_configure_hybrid() {
  local name=$1
  env_set PW_ACCESS hybrid
  env_set PW_PUBLIC_URL "https://$name"
  env_set PW_SITE_ADDRESS "$name"
  env_set PW_TAILSCALE_HOST "$name"
  env_set PW_CADDYFILE Caddyfile.hybrid
  env_set PW_BIND_PREFIX ""
  env_set PW_HTTP_PORT "${PW_HTTP_PORT:-80}"
  env_set PW_HTTPS_PORT "${PW_HTTPS_PORT:-443}"
  env_set PW_LAN_ADDRESS "$(lan_ip)"
  env_set VAPID_SUBJECT "https://$name"
}

# The settings keys a production .env must have with a real value (deploy/check-env.sh, scripts/promote-to-prod.sh)
PW_REQUIRED_KEYS="PW_PUBLIC_URL PW_SITE_ADDRESS TZ POSTGRES_PASSWORD JWT_ACCESS_SECRET JWT_REFRESH_SECRET INTERNAL_API_SECRET NEXTAUTH_SECRET TOKEN_ENC_KEY BACKUP_PASSPHRASE LS_MASTER_KEY BS_MASTER_KEY LS_ADMIN_KEY BS_ADMIN_KEY LOYALTYSYNC_API_KEY LOYALTYSYNC_WEBHOOK_SECRET BENEFITSYNC_API_KEY BENEFITSYNC_WEBHOOK_SECRET VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY"

check_docker() {
  need docker "Install Docker Engine: https://docs.docker.com/engine/install/"
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required (the 'docker compose' command). https://docs.docker.com/compose/install/"
  docker info >/dev/null 2>&1 || die "Docker is installed but this user cannot use it. Add the user to the docker group (sudo usermod -aG docker \$USER) and sign in again."
}

# ── ports ──────────────────────────────────────────────────────────────────────

# is something on this machine already listening on this TCP port? (lsof sees this user's listeners; connecting sees everyone's)
port_busy() {
  local p=$1
  if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then return 0; fi
  (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null
}

# the name of the program using a port, when it can be told (best effort, for the message)
port_user() {
  command -v lsof >/dev/null 2>&1 || return 0
  lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | awk 'NR==2 {print $1}'
}

# the first free port from $1 up to $2
free_port_from() {
  local p=$1 end=$2
  while [ "$p" -le "$end" ]; do
    port_busy "$p" || { echo "$p"; return 0; }
    p=$((p + 1))
  done
  return 1
}

# Makes sure the web server can bind its ports, before anything is started.
#   an http:// address never uses HTTPS, so a busy HTTPS port is moved out of the way instead of stopping the install
#   an https address needs 80 and 443 (certificates): a busy one stops the install with what to do
#   the HTTP port is needed either way
# Skipped when this stack's own web server is already running (its ports are "busy" because they are ours).
prepare_ports() {
  [ -z "$(pw_compose ps -q --status running caddy 2>/dev/null || true)" ] || return 0
  local hp sp new who
  hp="$(env_get PW_HTTP_PORT)"; hp="${hp:-80}"
  sp="$(env_get PW_HTTPS_PORT)"; sp="${sp:-443}"
  # Tailscale access: Caddy speaks plain HTTP on this machine only and Tailscale adds HTTPS, so it is the http case
  # hybrid access (an https address with Tailscale's certificate) is the https case: it needs ports 80 and 443
  case "$(env_get PW_ACCESS):$(env_get PW_PUBLIC_URL)" in
    tailscale:*|*:http://*)
      if port_busy "$sp"; then
        new="$(free_port_from 8443 8499)" || die "Port $sp is in use and no free port was found between 8443 and 8499. Set PW_HTTPS_PORT in $PW_ENV_FILE to a free port."
        env_set PW_HTTPS_PORT "$new"
        ok "Port $sp is in use on this machine. An http:// address does not use HTTPS, so the HTTPS port is set to $new instead."
      fi
      ;;
    *)
      for p in "$sp"; do
        if port_busy "$p"; then
          who="$(port_user "$p")"
          die "Port $p is already in use${who:+ by $who}. A public https address needs ports 80 and 443 for its certificate. Stop what uses it, or use a private address instead (--private-address http://...)."
        fi
      done
      ;;
  esac
  if port_busy "$hp"; then
    who="$(port_user "$hp")"
    die "Port $hp is already in use${who:+ by $who}. Pick another: set PW_HTTP_PORT to a free port (for example 8080) and put the same port in PW_PUBLIC_URL (for example http://192.168.1.20:8080) in $PW_ENV_FILE, then run this again."
  fi
}
