#!/usr/bin/env bash
# A quick health check of a development machine. It only reads; it never changes or starts anything.
#
#   bash scripts/doctor.sh          (or: make doctor)
#
# Checks: tools and versions, the settings files and the secrets they must share, installed packages and generated Prisma
# clients, the sync-platform copies, Postgres, Redis, migrations, the ports, a browser for PointWise Sync, and the running
# apps. Exits with 1 when something must be fixed; warnings are things worth knowing.
set -uo pipefail
# shellcheck source=scripts/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
cd "$PW_ROOT"

FAILS=0 WARNS=0
pass() { ok "$*"; }
bad()  { printf "${C_R}fail${C_0} %s\n" "$*"; FAILS=$((FAILS + 1)); }
meh()  { printf "${C_Y}warn${C_0} %s\n" "$*"; WARNS=$((WARNS + 1)); }
section() { printf "\n${C_B}%s${C_0}\n" "$*"; }

section "Tools"
if command -v node >/dev/null 2>&1; then
  m="$(node_major)"
  if [ "$m" = "$PW_NODE_MAJOR" ]; then pass "Node.js $(node -v)"
  elif [ "$m" -ge 20 ]; then meh "Node.js $(node -v); the Docker images use $PW_NODE_MAJOR (.nvmrc: nvm use)"
  else bad "Node.js $(node -v) is too old; install $PW_NODE_MAJOR"; fi
else meh "Node.js is not installed (needed for Path B, the tests and PointWise Sync; not for bash start.sh)"; fi
for t in git openssl curl; do command -v "$t" >/dev/null 2>&1 && pass "$t" || bad "$t is missing"; done
DOCKER=0
if ! command -v docker >/dev/null 2>&1; then bad "Docker is not installed"
elif ! docker info >/dev/null 2>&1; then bad "Docker is not running (start Docker Desktop)"
elif ! docker compose version >/dev/null 2>&1; then bad "Docker Compose v2 is missing"
else DOCKER=1; pass "Docker $(docker --version | sed 's/Docker version //; s/,.*//'), Compose $(docker compose version --short)"; fi

section "Settings"
check_secret() { # file key [min length]
  local v; v="$(file_get "$1" "$2")"
  if [ -z "$v" ]; then return 0; fi
  [ "${#v}" -ge "${3:-32}" ] || bad "$2 in $1 is shorter than ${3:-32} characters"
}
if [ -f .env ]; then
  pass ".env"
  for k in JWT_ACCESS_SECRET JWT_REFRESH_SECRET TOKEN_ENC_KEY; do check_secret .env "$k"; done
  for k in LS_MASTER_KEY BS_MASTER_KEY; do check_secret .env "$k"; done
  tz="$(file_get .env TZ)"; case "$tz" in ''|*/*|UTC) ;; *) bad "TZ=$tz in .env is not an IANA zone name (America/New_York)";; esac
  if grep -qE '^JWT_ACCESS_SECRET=dev-' .env; then meh ".env uses the public development secrets (fine on this computer; bash start.sh --fresh-secrets for random ones)"; fi
else
  meh ".env is missing (bash start.sh or bash scripts/setup.sh writes it)"
fi
if [ -f backend/.env ] || [ -f frontend/.env.local ]; then
  [ -f backend/.env ] && pass "backend/.env" || bad "backend/.env is missing (cp backend/.env.example backend/.env)"
  [ -f frontend/.env.local ] && pass "frontend/.env.local" || bad "frontend/.env.local is missing (cp frontend/.env.example frontend/.env.local)"
  for k in DATABASE_URL REDIS_URL JWT_ACCESS_SECRET JWT_REFRESH_SECRET INTERNAL_API_SECRET TOKEN_ENC_KEY; do
    [ -n "$(file_get backend/.env "$k")" ] || bad "backend/.env has no $k"
  done
  for k in NEXTAUTH_URL NEXTAUTH_SECRET API_INTERNAL_URL INTERNAL_API_SECRET; do
    [ -n "$(file_get frontend/.env.local "$k")" ] || bad "frontend/.env.local has no $k"
  done
  for k in JWT_ACCESS_SECRET JWT_REFRESH_SECRET TOKEN_ENC_KEY; do check_secret backend/.env "$k"; done
  if [ -f backend/.env ] && [ -f frontend/.env.local ]; then
    if [ "$(file_get backend/.env INTERNAL_API_SECRET)" = "$(file_get frontend/.env.local INTERNAL_API_SECRET)" ]; then pass "INTERNAL_API_SECRET matches between the API and the web app"
    else bad "INTERNAL_API_SECRET differs between backend/.env and frontend/.env.local (Google/Apple sign-in fails)"; fi
  fi
  if [ -f .env ] && [ -f backend/.env ] && [ -n "$(file_get .env TOKEN_ENC_KEY)" ] && [ "$(file_get .env TOKEN_ENC_KEY)" != "$(file_get backend/.env TOKEN_ENC_KEY)" ]; then
    meh "TOKEN_ENC_KEY differs between .env and backend/.env: secrets saved by the Docker stack cannot be read by the API on your machine"
  fi
else
  pass "No backend/.env or frontend/.env.local (fine for bash start.sh; bash scripts/setup.sh writes them for Path B)"
fi

section "Packages"
for p in $PW_PACKAGES; do
  case "$(install_state "$p")" in
    yes|unknown) pass "$p: installed" ;;
    stale) meh "$p: installed from an older package-lock.json, or incomplete (cd $p && npm ci)" ;;
    no) meh "$p: not installed (bash scripts/setup.sh, or cd $p && npm ci)" ;;
  esac
done
for p in backend loyaltysync benefitsync; do
  if [ -d "$p/node_modules" ]; then
    if [ -f "$p/node_modules/.prisma/client/index.js" ]; then pass "$p: Prisma client generated (after a schema change: cd $p && npx prisma generate)"
    else bad "$p: Prisma client not generated (cd $p && npx prisma generate)"; fi
  fi
done
if (cd sync-platform && node scripts/sync-into.js ../loyaltysync --check && node scripts/sync-into.js ../benefitsync --check && node scripts/sync-into.js ../sync-runner --check) >/dev/null 2>&1; then
  pass "sync-platform copies in loyaltysync, benefitsync and sync-runner are current"
else bad "sync-platform copies are out of date (cd sync-platform && npm run sync:all)"; fi
if [ -f extension-companion/dist/manifest.json ] && [ -f extension-companion/dist-firefox/manifest.json ]; then
  pass "extension-companion: built (dist/ & dist-firefox/)"
else
  meh "extension-companion is not built yet (make companion-build)"
fi

section "Postgres and Redis"
if [ "$DOCKER" = 1 ]; then
  s="$(svc_state postgres)"
  if [ "$s" = healthy ]; then
    pass "postgres is healthy"
    dbs="$(psql_dev postgres "select string_agg(datname, ' ' order by datname) from pg_database where not datistemplate" 2>/dev/null)"
    for db in pointwise pointwise_test; do case " $dbs " in *" $db "*) pass "database $db exists" ;; *) meh "database $db is missing (bash scripts/setup.sh creates it)";; esac; done
    if [ -f backend/.env ] && [ -d backend/node_modules ]; then
      if out="$(cd backend && npx prisma migrate status 2>&1)"; then pass "API migrations are all applied"
      else
        case "$out" in *"not yet been applied"*|*"have not yet"*) meh "API migrations are pending (make db-migrate)";; *) bad "prisma migrate status failed: $(printf '%s' "$out" | tail -n 2 | tr '\n' ' ')";; esac
      fi
    fi
  else bad "postgres is $s (make infra, or bash start.sh)"; fi
  s="$(svc_state redis)"
  if [ "$s" = healthy ] && [ "$(dc exec -T redis redis-cli ping 2>/dev/null | tr -d '\r')" = PONG ]; then pass "redis answers PONG"
  else bad "redis is $s (make infra, or bash start.sh)"; fi
fi

section "Ports"
if command -v lsof >/dev/null 2>&1; then
  for entry in 3000:web 4000:API 4100:LoyaltySync 4200:BenefitSync 5432:Postgres 6379:Redis 1025:MailHog-SMTP 8025:MailHog 5050:pgAdmin; do
    port="${entry%%:*}" name="${entry#*:}"
    who="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | awk 'NR==2{print $1}')"
    if [ -z "$who" ]; then continue; fi
    if [ "$DOCKER" = 1 ] && dc ps --format '{{.Ports}}' 2>/dev/null | grep -q ":$port->"; then pass "$port ($name): this Docker stack"
    else case "$who" in node|Node) pass "$port ($name): node on this computer";; com.docke*|docker*|vpnkit*) meh "$port ($name): another Docker container";; *) meh "$port ($name): taken by $who (lsof -nP -iTCP:$port -sTCP:LISTEN)";; esac; fi
  done
else meh "lsof is missing; ports not checked"; fi

section "Browser for PointWise Sync"
if [ -d "/Applications/Google Chrome.app" ]; then pass "Google Chrome"
elif [ -n "${PLAYWRIGHT_CHROMIUM_PATH:-}" ] && [ -x "$PLAYWRIGHT_CHROMIUM_PATH" ]; then pass "PLAYWRIGHT_CHROMIUM_PATH=$PLAYWRIGHT_CHROMIUM_PATH"
elif [ -d sync-runner/node_modules ] && (cd sync-runner && node -e "require('fs').accessSync(require('playwright-core').chromium.executablePath())") 2>/dev/null; then pass "Playwright's Chromium"
else meh "No browser for PointWise Sync (install Google Chrome, or: cd sync-runner && npx playwright-core install chromium)"; fi

section "Running apps"
probe() { curl -fsS --max-time 5 -o /dev/null "$1" 2>/dev/null; }
probe http://localhost:4000/health && pass "API http://localhost:4000/health" || meh "API is not answering on :4000 (make dev-api, or bash start.sh)"
probe http://localhost:3000/login && pass "web app http://localhost:3000" || meh "web app is not answering on :3000 (make dev-web, or bash start.sh)"
for e in 4100:LoyaltySync 4200:BenefitSync; do probe "http://localhost:${e%%:*}/health" && pass "${e#*:} http://localhost:${e%%:*}" || meh "${e#*:} is not running (bash start.sh runs it)"; done

echo
if [ "$FAILS" -gt 0 ]; then printf "${C_R}%s problem(s)${C_0}, %s warning(s). Fix the problems above (docs/guides/01-local-development.md, \"When something goes wrong\").\n" "$FAILS" "$WARNS"; exit 1; fi
printf "${C_G}No problems${C_0}, %s warning(s).\n" "$WARNS"
