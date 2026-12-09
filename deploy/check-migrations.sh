#!/usr/bin/env bash
# Pre-deploy Prisma schema and migration safety check across backend, loyaltysync, and benefitsync.
#
#   bash deploy/check-migrations.sh [--branch NAME] [--env NAME] [--offline]
#
# Checks:
#   1. Schema parity: backend/prisma/schema.prisma == database/schema.prisma
#   2. Prisma validate across packages (when node_modules/prisma is installed locally)
#   3. Live migration status against target DB (when running/reachable and not --offline):
#      - Detects failed/incomplete migrations -> ABORT
#      - Detects applied migrations missing from checked-out branch (branch-switch drift) -> ABORT
#   4. Scans pending migrations for destructive DDL (DROP TABLE/COLUMN, TRUNCATE) -> WARNING
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

BRANCH="${PW_BRANCH:-main}" ENV_NAME="${PW_ENV_NAME:-prod}" OFFLINE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --branch) BRANCH="${2:?--branch needs a value}"; shift 2 ;;
    --env) ENV_NAME="${2:?--env needs a value}"; shift 2 ;;
    --offline) OFFLINE=1; shift ;;
    *) die "Unknown option: $1" ;;
  esac
done

PW_DB="${PW_DB_NAME:-pointwise}"
LS_DB="${LS_DB_NAME:-loyaltysync}"
BS_DB="${BS_DB_NAME:-benefitsync}"

# 1. Unified schema parity check
if [ -f "$PW_ROOT/backend/prisma/schema.prisma" ] && [ -f "$PW_ROOT/database/schema.prisma" ]; then
  diff -u "$PW_ROOT/backend/prisma/schema.prisma" "$PW_ROOT/database/schema.prisma" >/dev/null \
    || die "Schema drift: backend/prisma/schema.prisma differs from database/schema.prisma (run: make prisma-sync)"
  ok "Unified Prisma schema matches backend/prisma/schema.prisma"
fi

# 2. Local Prisma schema validation (when node_modules present; bare SSH deploy hosts build inside Docker)
check_prisma_pkg() {
  local dir=$1 schema=$2
  [ -f "$PW_ROOT/$dir/$schema" ] || return 0
  local bin="$PW_ROOT/$dir/node_modules/.bin/prisma"
  [ -x "$bin" ] || return 0
  (cd "$PW_ROOT/$dir" && \
    DATABASE_URL="postgresql://pointwise:pointwise@localhost:5432/pointwise?schema=public" \
    LS_DATABASE_URL="postgresql://pointwise:pointwise@localhost:5432/loyaltysync?schema=public" \
    BS_DATABASE_URL="postgresql://pointwise:pointwise@localhost:5432/benefitsync?schema=public" \
    "$bin" validate --schema="$schema" >/dev/null) \
    || die "$dir/$schema failed prisma validate"
  ok "$dir: prisma validate OK"
}

check_prisma_pkg backend prisma/schema.prisma
check_prisma_pkg loyaltysync prisma/schema.prisma
check_prisma_pkg benefitsync prisma/schema.prisma

# 3. Scan migration SQL files for destructive DDL warnings
scan_destructive_sql() {
  local dir=$1
  [ -d "$PW_ROOT/$dir/prisma/migrations" ] || return 0
  local hits
  hits="$(grep -rnEi '\b(DROP[[:space:]]+(TABLE|COLUMN)|TRUNCATE([[:space:]]+TABLE)?)\b' "$PW_ROOT/$dir/prisma/migrations" 2>/dev/null | head -n 5 || true)"
  if [ -n "$hits" ]; then
    warn "$dir migrations contain destructive SQL statements (ensure pre-deploy backup is verified):"
    printf '%s\n' "$hits" | sed 's/^/   /' >&2
  fi
}

scan_destructive_sql backend

# 4. Live DB migration status & drift check (skipped in --offline or when DB isn't booted yet)
if [ "$OFFLINE" = "0" ] && command -v docker >/dev/null 2>&1; then
  PG_ID="$(pw_compose ps -q --status running postgres 2>/dev/null | head -n 1 || true)"
  BE_ID="$(pw_compose ps -q --status running backend 2>/dev/null | head -n 1 || true)"
  if [ -n "$PG_ID" ] && [ -n "$BE_ID" ]; then
    PASS="$(env_get POSTGRES_PASSWORD)"
    PG_PASS="${PASS:-pointwise}"
    EXISTS="$(pw_compose exec -T postgres psql -U pointwise -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$PW_DB'" 2>/dev/null || true)"
    if [ "$EXISTS" = "1" ]; then
      URL="postgresql://pointwise:${PG_PASS}@postgres:5432/${PW_DB}?schema=public"
      set +e
      STATUS_OUT="$(pw_compose exec -T -e DATABASE_URL="$URL" backend npx prisma migrate status 2>&1)"
      STATUS_RC=$?
      set -e
      if printf '%s' "$STATUS_OUT" | grep -qiE 'failed migrations|Following migration have failed|not found in.*migrations directory|drift'; then
        printf '%s\n' "$STATUS_OUT" >&2
        die "Migration drift or failed migration detected in database '$PW_DB' against branch '$BRANCH' ($ENV_NAME). Resolve or use an isolated preview DB before deploying."
      fi
      if [ "$STATUS_RC" -eq 0 ]; then
        ok "Database '$PW_DB' migration history matches branch '$BRANCH'"
      else
        warn "Pending or uninitialized migrations detected on '$PW_DB' (prisma migrate status exit $STATUS_RC); container boot will apply pending migrations."
      fi
    else
      ok "Target isolated database '$PW_DB' will be created and migrated cleanly on boot"
    fi
  fi
fi
