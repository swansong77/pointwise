#!/usr/bin/env bash
# One-command setup for developing PointWise with the apps on this computer (Guide 1, "Path B": the API and the web app run
# with hot reload on your machine, Postgres, Redis and MailHog run in Docker). Safe to run again at any time: it never
# overwrites a settings file and skips what is already done.
#
#   bash scripts/setup.sh                       everything below
#   bash scripts/setup.sh --only backend,frontend   install only these packages (default: all six)
#   bash scripts/setup.sh --skip-browsers       do not download Playwright's Chromium (PointWise Sync, sync service tests)
#   bash scripts/setup.sh --skip-db             do not start Docker services, migrate or seed (dependencies and settings only)
#   bash scripts/setup.sh --skip-seed           migrate, but do not add sample data
#   bash scripts/setup.sh --fresh-secrets       a NEW .env gets random secrets even if a local database already exists
#
# What it does
#   1. checks Node.js (the version in .nvmrc), npm, Docker with Compose v2, git and openssl
#   2. settings: .env (from .env.example), backend/.env and frontend/.env.local, with the same shared secrets in all three.
#      A new .env gets random secrets when there is no local database yet (otherwise the development defaults, which the
#      existing data is encrypted with)
#   3. npm ci in each package not yet installed from its current package-lock.json; prisma generate
#   4. Playwright's Chromium for PointWise Sync and the sync services' browser tests (skipped when it is already there)
#   5. starts postgres, redis and mailhog, waits until they are healthy, creates the pointwise_test database
#   6. applies the API's migrations, builds it, and seeds sample data when the database has no members yet
#
# Then: make dev-api and make dev-web (two terminals), or see `make help`. To run everything in Docker instead: bash start.sh
set -euo pipefail
# shellcheck source=scripts/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
cd "$PW_ROOT"

ONLY="" BROWSERS=1 DB=1 SEED=1 FRESH=0
while [ $# -gt 0 ]; do
  case "$1" in
    --only) ONLY="$(printf '%s' "${2:?--only needs a list, e.g. backend,frontend}" | tr ',' ' ')"; shift ;;
    --skip-browsers) BROWSERS=0 ;;
    --skip-db) DB=0 ;;
    --skip-seed) SEED=0 ;;
    --fresh-secrets) FRESH=1 ;;
    -h|--help) sed -n '2,23p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
  shift
done
PACKAGES="${ONLY:-$PW_PACKAGES}"
for p in $PACKAGES; do [ -f "$p/package.json" ] || die "--only: $p is not one of: $PW_PACKAGES"; done
wants() { case " $PACKAGES " in *" $1 "*) return 0 ;; esac; return 1; }

# ── 1. tools ───────────────────────────────────────────────────────────────────
say "1/6 Checking this computer"
command -v node >/dev/null 2>&1 || die "Node.js $PW_NODE_MAJOR is needed: https://nodejs.org, or with nvm: nvm install (reads .nvmrc), or: brew install node@$PW_NODE_MAJOR"
command -v npm >/dev/null 2>&1 || die "npm is needed (it comes with Node.js)."
major="$(node_major)"
if [ "$major" -lt 20 ]; then die "Node.js $(node -v) is too old. Install Node.js $PW_NODE_MAJOR (nvm install, or https://nodejs.org)."
elif [ "$major" != "$PW_NODE_MAJOR" ]; then warn "Node.js $(node -v): the Docker images use $PW_NODE_MAJOR (.nvmrc). It will probably work; if something odd happens, run: nvm use"
else ok "Node.js $(node -v), npm $(npm -v)"; fi
command -v git >/dev/null 2>&1 || die "git is needed."
command -v openssl >/dev/null 2>&1 || die "openssl is needed (macOS has it; Linux: apt install openssl)."
if [ "$DB" = 1 ]; then
  command -v docker >/dev/null 2>&1 || die "Docker is needed for Postgres and Redis: https://docs.docker.com/get-docker/ (or run with --skip-db)"
  docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start Docker Desktop (or: sudo systemctl start docker)."
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 (the 'docker compose' command) is missing. Update Docker."
  ok "Docker $(docker --version | sed 's/Docker version //; s/,.*//'), Compose $(docker compose version --short 2>/dev/null)"
fi

# ── 2. settings ────────────────────────────────────────────────────────────────
say "2/6 Settings"
if [ ! -f .env ]; then
  cp .env.example .env; chmod 600 .env
  if [ "$FRESH" = 1 ] || ! has_local_db; then
    for k in JWT_ACCESS_SECRET JWT_REFRESH_SECRET INTERNAL_API_SECRET NEXTAUTH_SECRET TOKEN_ENC_KEY LS_MASTER_KEY BS_MASTER_KEY LOYALTYSYNC_WEBHOOK_SECRET BENEFITSYNC_WEBHOOK_SECRET; do
      file_set .env "$k" "$(rand_hex 32)"
    done
    file_set .env LOYALTYSYNC_API_KEY "$(sync_key pwls)"
    file_set .env BENEFITSYNC_API_KEY "$(sync_key pwbs)"
    file_set .env LS_ADMIN_KEY "$(sync_key lsadm)"
    file_set .env BS_ADMIN_KEY "$(sync_key bsadm)"
    ok "Wrote .env with random secrets"
    if has_local_db; then warn "A local database already exists and was encrypted with the old secrets. If sign-in or connections fail: bash start.sh --reset"; fi
  else
    ok "Wrote .env with the development defaults (your local database already uses them; --fresh-secrets for random ones)"
  fi
else
  ok "Keeping your .env"
fi
[ -n "$(file_get .env TZ)" ] || file_set .env TZ America/New_York
# secrets the API, the web app and the Docker stack must agree on: taken from .env
shared() { file_get .env "$1"; }
if [ ! -f backend/.env ]; then
  cp backend/.env.example backend/.env; chmod 600 backend/.env
  for k in JWT_ACCESS_SECRET JWT_REFRESH_SECRET INTERNAL_API_SECRET TOKEN_ENC_KEY TZ; do
    v="$(shared "$k")"; [ -z "$v" ] || file_set backend/.env "$k" "$v"
  done
  pw="$(shared POSTGRES_PASSWORD)"; pw="${pw:-pointwise}"
  file_set backend/.env DATABASE_URL "postgresql://pointwise:$pw@localhost:5432/pointwise?schema=public"
  ok "Wrote backend/.env (secrets shared with .env)"
else
  ok "Keeping your backend/.env"
fi
if [ ! -f frontend/.env.local ]; then
  cp frontend/.env.example frontend/.env.local; chmod 600 frontend/.env.local
  for k in NEXTAUTH_SECRET INTERNAL_API_SECRET TZ; do
    v="$(shared "$k")"; [ -z "$v" ] || file_set frontend/.env.local "$k" "$v"
  done
  ok "Wrote frontend/.env.local (secrets shared with .env)"
else
  ok "Keeping your frontend/.env.local"
fi
if [ "$(file_get backend/.env INTERNAL_API_SECRET)" != "$(file_get frontend/.env.local INTERNAL_API_SECRET)" ]; then
  warn "INTERNAL_API_SECRET differs between backend/.env and frontend/.env.local: Google/Apple sign-in will fail. Make them the same."
fi

# ── 3. dependencies ────────────────────────────────────────────────────────────
say "3/6 Dependencies"
for p in $PACKAGES; do
  case "$(install_state "$p")" in
    yes) ok "$p: up to date" ;;
    unknown) mark_installed "$p"; ok "$p: up to date" ;;
    *)
      printf '    %s: npm ci ...\n' "$p"
      (cd "$p" && npm ci --no-audit --no-fund --loglevel=error) || die "npm ci failed in $p (output above). Try: cd $p && rm -rf node_modules && npm ci"
      mark_installed "$p"; ok "$p: installed" ;;
  esac
done
for p in backend loyaltysync benefitsync; do
  if wants "$p"; then (cd "$p" && npx prisma generate >/dev/null) || die "prisma generate failed in $p"; fi
done
if wants sync-platform; then (cd sync-platform && npm run -s prepare-dev >/dev/null) || die "prisma generate failed in sync-platform"; fi
ok "Prisma clients generated"

# ── 4. browsers ────────────────────────────────────────────────────────────────
say "4/6 Browser for PointWise Sync and the sync services' tests"
if [ "$BROWSERS" = 0 ]; then
  ok "Skipped (--skip-browsers)"
elif ! wants sync-runner; then
  ok "Skipped (sync-runner is not in --only)"
elif (cd sync-runner && node -e "require('fs').accessSync(require('playwright-core').chromium.executablePath())") 2>/dev/null; then
  ok "Playwright's Chromium is installed"
else
  # the same playwright-core version as the sync services, so one download serves all of them. No --with-deps: that needs
  # root on Linux; missing system libraries are reported instead of failing the setup
  # a time limit: a stalled download or unpack must not hold up the rest of the setup (PW_BROWSER_TIMEOUT seconds)
  rc=0; run_with_timeout "${PW_BROWSER_TIMEOUT:-600}" bash -c 'cd sync-runner && exec npx playwright-core install chromium' || rc=$?
  if [ "$rc" = 0 ]; then ok "Playwright's Chromium installed"
  else
    [ "$rc" = 124 ] && warn "The Chromium download did not finish within ${PW_BROWSER_TIMEOUT:-600}s and was stopped."
    warn "Chromium is not installed; the rest of the setup goes on. PointWise Sync uses Google Chrome when it is installed. Try again later with: cd sync-runner && npx playwright-core install chromium (with Node.js $PW_NODE_MAJOR: nvm use). Linux, missing libraries: sudo npx playwright-core install-deps chromium"
  fi
fi

# ── 5. Postgres, Redis, MailHog ────────────────────────────────────────────────
if [ "$DB" = 0 ]; then
  say "5/6 Docker services: skipped (--skip-db)"; say "6/6 Database: skipped (--skip-db)"
  echo; ok "Dependencies and settings are ready. Next: make help"; exit 0
fi
say "5/6 Starting Postgres, Redis and MailHog"
for port in 5432 6379 1025 8025; do
  if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    dc ps --format '{{.Ports}}' 2>/dev/null | grep -q ":$port->" || die "Port $port is taken by another program (lsof -nP -iTCP:$port -sTCP:LISTEN shows which). Stop it, or stop a local Postgres/Redis: brew services stop postgresql redis"
  fi
done
dc up -d postgres redis mailhog >/dev/null
wait_healthy postgres 120 || die "Postgres did not become healthy: docker compose logs postgres"
wait_healthy redis 60 || die "Redis did not become healthy: docker compose logs redis"
ok "postgres and redis are healthy, MailHog at http://localhost:8025"
if [ "$(psql_dev postgres "select count(*) from pg_database where datname = 'pointwise_test'")" = "0" ]; then
  dc exec -T postgres createdb -U pointwise -O pointwise pointwise_test
  ok "Created the pointwise_test database (integration tests)"
fi

# ── 6. the API's database ──────────────────────────────────────────────────────
say "6/6 Database"
if ! wants backend; then ok "Skipped (backend is not in --only)"; else
  (cd backend && npx prisma migrate deploy) | tail -n 2
  ok "Migrations applied"
  (cd backend && npm run -s build) || die "The API did not build (errors above)."
  ok "API built"
  members="$(psql_dev pointwise 'select count(*) from "User"' 2>/dev/null || echo 0)"
  if [ "$SEED" = 0 ]; then ok "Seed skipped (--skip-seed)"
  elif [ "${members:-0}" -gt 0 ] 2>/dev/null; then ok "The database already has $members member(s); not seeding again (cd backend && npm run seed to do it anyway)"
  else (cd backend && npm run -s seed) || die "Seeding failed (errors above)."; ok "Sample data added"; fi
fi

echo
ok "Ready. Start the API and the web app in two terminals:"
cat <<'EOF'
     make dev-api        API on http://localhost:4000 (Swagger at /api/docs), reloads on save
     make dev-web        web app on http://localhost:3000
   Sign in as demo@pointwise.local / Demo12345!   ·   check the setup any time: make doctor   ·   every command: make help
EOF
