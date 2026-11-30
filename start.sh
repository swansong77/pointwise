#!/usr/bin/env bash
# PointWise on this computer, in one step: checks the machine, writes .env, builds and starts every service (the web app,
# the API and its workers, LoyaltySync, BenefitSync and their fictional demo providers), waits until each one is healthy,
# checks that PointWise can reach both sync services, and prints where everything is.
#
#   bash start.sh                    build what changed and start everything
#   bash start.sh --no-build         start with the images you already have (faster)
#   bash start.sh --no-demo-providers   leave out the fictional mock loyalty program and mock card issuer
#   bash start.sh --fresh-secrets    write a new .env with random secrets instead of the development defaults
#   bash start.sh --timezone ZONE    set the app's time zone (an IANA name; default America/New_York, which follows EDT/EST)
#   bash start.sh --status           only check what is running
#   bash start.sh --stop             stop everything (data is kept)
#   bash start.sh --reset            stop and DELETE all local data (databases, backups); asks first, or add --yes
#
# This is the development stack (sample accounts with public passwords, every port open on this computer). A real install
# uses deploy/install.sh (docs/guides/02-self-host-install.md). Works with the bash that ships with macOS.
set -euo pipefail
cd "$(dirname "$0")"

BUILD=1 DEMO=1 FRESH=0 MODE=up YES=0 TIMEZONE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --no-build) BUILD=0 ;;
    --no-demo-providers) DEMO=0 ;;
    --fresh-secrets) FRESH=1 ;;
    --timezone) TIMEZONE="${2:?--timezone needs a value, e.g. America/Chicago}"; shift ;;
    --status) MODE=status ;;
    --stop) MODE=stop ;;
    --reset) MODE=reset ;;
    --yes|-y) YES=1 ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1 (try --help)" >&2; exit 2 ;;
  esac
  shift
done

say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m ok\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mwarn\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mfail\033[0m %s\n' "$*" >&2; exit 1; }

ENV_FILE=.env
env_get() { [ -f "$ENV_FILE" ] && grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true; }
env_set() {
  local tmp; tmp="$(mktemp)"
  KEY="$1" VAL="$2" awk 'BEGIN{k=ENVIRON["KEY"]; v=ENVIRON["VAL"]; d=0} $0 ~ "^" k "=" {print k "=" v; d=1; next} {print} END{if(!d) print k "=" v}' "$ENV_FILE" > "$tmp"
  cat "$tmp" > "$ENV_FILE"; rm -f "$tmp"
}
rand_hex() { openssl rand -hex "${1:-32}"; }
sync_key() { printf 'lsk_%s_%s' "$1$(openssl rand -hex 4)" "$(openssl rand -hex 24)"; }
# an IANA zone name (America/New_York, UTC); abbreviations such as EDT do not follow daylight saving time and are refused
valid_tz() {
  printf '%s' "$1" | grep -Eq '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$' || return 1
  case "$1" in UTC|Etc/UTC) return 0 ;; esac
  printf '%s' "$1" | grep -q / || return 1
  if [ -d /usr/share/zoneinfo ]; then [ -f "/usr/share/zoneinfo/$1" ]; else return 0; fi
}

# ── 1. the machine ─────────────────────────────────────────────────────────────
say "Checking this computer"
command -v docker >/dev/null 2>&1 || die "Docker is not installed. Install Docker Desktop (Mac, Windows) or Docker Engine (Linux): https://docs.docker.com/get-docker/"
docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start Docker Desktop (or: sudo systemctl start docker) and run this again."
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is missing (the 'docker compose' command). Update Docker."
ok "Docker $(docker --version | sed 's/Docker version //; s/,.*//'), Compose $(docker compose version --short 2>/dev/null)"

if [ "$MODE" = "stop" ]; then say "Stopping (your data is kept)"; docker compose stop; ok "Stopped. Start again with: bash start.sh --no-build"; exit 0; fi
if [ "$MODE" = "reset" ]; then
  if [ "$YES" != "1" ]; then
    printf 'This deletes every local database (PointWise, LoyaltySync, BenefitSync) and local backups. Type "delete" to go on: '
    read -r answer; [ "$answer" = "delete" ] || die "Nothing was deleted."
  fi
  docker compose down -v --remove-orphans
  ok "Everything was stopped and the local data deleted. Start fresh with: bash start.sh"
  exit 0
fi

# ── 2. settings (.env) ─────────────────────────────────────────────────────────
if [ "$MODE" = "up" ]; then
  if [ ! -f "$ENV_FILE" ] || [ "$FRESH" = "1" ]; then
    command -v openssl >/dev/null 2>&1 || [ "$FRESH" = "0" ] || die "openssl is needed for --fresh-secrets."
    [ -f "$ENV_FILE" ] && cp "$ENV_FILE" "$ENV_FILE.bak.$(date +%Y%m%d%H%M%S)" && warn "Kept your previous settings as $ENV_FILE.bak.*"
    cp .env.example "$ENV_FILE"
    if [ "$FRESH" = "1" ]; then
      for k in JWT_ACCESS_SECRET JWT_REFRESH_SECRET INTERNAL_API_SECRET NEXTAUTH_SECRET TOKEN_ENC_KEY LS_MASTER_KEY BS_MASTER_KEY LOYALTYSYNC_WEBHOOK_SECRET BENEFITSYNC_WEBHOOK_SECRET; do env_set "$k" "$(rand_hex 32)"; done
      env_set LOYALTYSYNC_API_KEY "$(sync_key pwls)"
      env_set BENEFITSYNC_API_KEY "$(sync_key pwbs)"
      env_set LS_ADMIN_KEY "$(sync_key lsadm)"
      env_set BS_ADMIN_KEY "$(sync_key bsadm)"
      warn "New secrets: an existing local database was encrypted with the old ones. If sign-in or connections fail, run: bash start.sh --reset"
    fi
    chmod 600 "$ENV_FILE"
    ok "Wrote $ENV_FILE ($([ "$FRESH" = "1" ] && echo 'random secrets' || echo 'development defaults'))"
  else
    ok "Using your $ENV_FILE"
  fi
  # the time zone: --timezone, else what .env has, else the default (an .env from before this setting gets it added)
  if [ -n "$TIMEZONE" ]; then
    valid_tz "$TIMEZONE" || die "Unknown time zone: $TIMEZONE. Use a name such as America/New_York, America/Chicago or Europe/London."
    env_set TZ "$TIMEZONE"
  elif [ -z "$(env_get TZ)" ]; then
    env_set TZ America/New_York
  fi
  valid_tz "$(env_get TZ)" || die "TZ=$(env_get TZ) in $ENV_FILE is not a time zone name. Use one such as America/New_York, or run: bash start.sh --timezone America/New_York"
  ok "Time zone: $(env_get TZ) (change it with --timezone, or TZ in $ENV_FILE)"
  if [ "$DEMO" = "0" ]; then
    env_set LS_MOCK_PROVIDER_URL ""
    env_set BS_MOCK_ISSUER_URL ""
    ok "Demo providers off (LS_MOCK_PROVIDER_URL= and BS_MOCK_ISSUER_URL= in $ENV_FILE)"
  fi
  DEMO_ON=1
  grep -qE '^LS_MOCK_PROVIDER_URL=$' "$ENV_FILE" 2>/dev/null && grep -qE '^BS_MOCK_ISSUER_URL=$' "$ENV_FILE" 2>/dev/null && DEMO_ON=0

  # ports this stack publishes, unless they already belong to it
  busy=""
  for p in 3000 4000 4100 4200 4199 4299 5432 6379 8025 5050; do
    if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then
      docker compose ps --format '{{.Ports}}' 2>/dev/null | grep -q ":$p->" || busy="$busy $p"
    fi
  done
  [ -z "$busy" ] || die "These ports are taken by something else:$busy. Stop it (lsof -nP -iTCP:<port> -sTCP:LISTEN shows what) and run this again."

  # ── 3. build and start ───────────────────────────────────────────────────────
  if [ "$BUILD" = "1" ]; then
    say "Building (the first build takes 5–15 minutes; later ones reuse the cache)"
    docker compose build
  fi
  say "Starting"
  if [ "$DEMO_ON" = "1" ]; then docker compose up -d --remove-orphans; else docker compose up -d --remove-orphans --scale loyaltysync-mock=0 --scale benefitsync-mock=0; fi
fi
[ "$MODE" = "status" ] && { DEMO_ON=1; grep -qE '^LS_MOCK_PROVIDER_URL=$' "$ENV_FILE" 2>/dev/null && DEMO_ON=0; }

# ── 4. wait until everything is healthy ────────────────────────────────────────
state() {
  local id; id="$(docker compose ps -q "$1" 2>/dev/null | head -n 1)"
  [ -n "$id" ] || { echo missing; return; }
  docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo missing
}
wait_for() {
  local svc=$1 limit=$2 waited=0 s
  while [ "$waited" -lt "$limit" ]; do
    s="$(state "$svc")"
    case "$s" in
      healthy|running) ok "$svc is $s"; return 0 ;;
      exited|dead) warn "$svc stopped. Its log: docker compose logs $svc"; return 1 ;;
      missing) [ "$MODE" = "status" ] && { warn "$svc is not running"; return 1; } ;;
    esac
    sleep 3; waited=$((waited + 3))
  done
  warn "$svc is still '$s' after ${limit}s. Its log: docker compose logs $svc"; return 1
}
say "Waiting for the services"
LIMIT=300; [ "$MODE" = "status" ] && LIMIT=3
FAILED=""
for svc in postgres redis backend frontend loyaltysync benefitsync; do wait_for "$svc" "$LIMIT" || FAILED="$FAILED $svc"; done
for svc in worker scheduler notification-service loyaltysync-worker benefitsync-worker; do wait_for "$svc" 30 || FAILED="$FAILED $svc"; done
if [ "$DEMO_ON" = "1" ]; then for svc in loyaltysync-mock benefitsync-mock; do wait_for "$svc" 60 || FAILED="$FAILED $svc"; done; fi

# ── 5. PointWise ↔ sync services ───────────────────────────────────────────────
say "Checking that PointWise reaches LoyaltySync and BenefitSync"
json_field() { sed -n "s/.*\"$1\":\([^,}]*\).*/\1/p" | head -n 1; }
TOKEN=""
if command -v curl >/dev/null 2>&1; then
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    TOKEN="$(curl -fsS --max-time 10 -H 'Content-Type: application/json' -d '{"email":"demo@pointwise.local","password":"Demo12345!"}' http://localhost:4000/api/v1/auth/login 2>/dev/null | sed -n 's/.*"accessToken":"\([^"]*\)".*/\1/p')" || true
    [ -n "$TOKEN" ] && break
    sleep 3
  done
  if [ -z "$TOKEN" ]; then
    warn "Could not sign in as the demo member to check the connections (is the API up? docker compose logs backend)"
  else
    for svc in loyaltysync benefitsync; do
      body="$(curl -fsS --max-time 20 -H "Authorization: Bearer $TOKEN" "http://localhost:4000/api/v1/integrations/$svc" 2>/dev/null || echo '{}')"
      # the service's own flag is the first field; each connector also has "enabled" (on or off)
      enabled="false"
      case "$body" in '{"enabled":true'*) enabled="true" ;; esac
      n="$(printf '%s' "$body" | grep -o '"tier":"[A-Z]*","kinds":\[[^]]*\],"actions":\[[^]]*\],"name":"[^"]*","enabled":true' | wc -l | tr -d ' ')"
      off="$(printf '%s' "$body" | grep -o '"enabled":false' | wc -l | tr -d ' ')"
      if [ "$enabled" = "true" ] && [ "$n" -gt 0 ]; then ok "$svc: connected to PointWise, $n connector(s) on, $off more to turn on with bash sync.sh setup"
      elif [ "$enabled" = "true" ]; then ok "$svc: connected to PointWise (no connectors yet: add Google/Microsoft OAuth clients, or turn the demo providers on)"
      else warn "$svc: PointWise does not see it. Check $(printf %s "$svc" | tr a-z A-Z)_URL in $ENV_FILE and: docker compose logs $svc"; FAILED="$FAILED $svc-link"; fi
    done
  fi
else
  warn "curl is not installed, so the connection check was skipped."
fi

# ── 6. where everything is ─────────────────────────────────────────────────────
echo
if [ -n "$FAILED" ]; then warn "Not everything is healthy:$FAILED (see the messages above)"; else ok "PointWise is running"; fi
cat <<EOF

  Web app            http://localhost:3000
  API reference      http://localhost:4000/api/docs
  LoyaltySync        http://localhost:4100/health      (consent pages open from Settings → Integrations)
  BenefitSync        http://localhost:4200/health
  Test e-mail        http://localhost:8025             (MailHog: every message the app sends)
  Database admin     http://localhost:5050             (pgAdmin)

  Sample accounts    demo@pointwise.local / Demo12345!      admin@pointwise.local / Admin12345!
EOF
if [ "$DEMO_ON" = "1" ]; then
cat <<EOF

  Try the sync services (fictional providers, nothing real is contacted):
    1. Sign in as the demo member, open Settings → Integrations.
    2. LoyaltySync: choose "Mock Airline (demo) — Account pages", pick a loyalty account, Continue.
       On LoyaltySync's page sign in with  demo / demo-pass   (mfa / mfa-pass asks for code 123456; captcha shows a CAPTCHA)
    3. BenefitSync: choose "Mock Bank (demo)", Continue, tick "also add offers I approve", sign in with  demo / demo-pass.
       Its offers appear in Offers → Automation; approving one sends it to BenefitSync.
EOF
fi
cat <<EOF

  Your real accounts   bash sync.sh setup     pick your programs, turn each on (you see its terms), pair this Mac
                       then connect each membership in Settings → Integrations   (docs/sync-recipes-and-runner.md)
EOF
cat <<EOF

  Next steps         docs/guides/01-local-development.md      (tests, changing code, the sync services)
  Stop / start       bash start.sh --stop      bash start.sh --no-build
  Logs               docker compose logs -f backend loyaltysync benefitsync
EOF
[ -z "$FAILED" ]
