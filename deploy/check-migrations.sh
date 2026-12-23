#!/usr/bin/env bash
# Pre-deploy Prisma schema and migration safety check across backend, loyaltysync, and benefitsync.
#
#   bash deploy/check-migrations.sh [--branch NAME] [--env NAME] [--offline]
#
# Checks:
#   1. Schema parity: backend/prisma/schema.prisma == database/schema.prisma
#   2. Prisma validate across packages (when node_modules/prisma is installed locally)
#   3. Each database's own record of migrations (when Postgres is running and not --offline):
#      - Detects failed/incomplete migrations -> ABORT
#      - Detects applied migrations missing from checked-out branch (branch-switch drift) -> ABORT
#   4. Scans pending migrations (all of them when offline) for destructive DDL (DROP TABLE/COLUMN, TRUNCATE) -> WARNING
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

# 3. The databases against this checkout's migrations. Asked of Postgres directly: the running containers only know the migrations
#    of the code they were built from, and `prisma migrate status` calls a database that is ahead "up to date".
PG_ID=""
if [ "$OFFLINE" = "0" ] && command -v docker >/dev/null 2>&1; then
  PG_ID="$(pw_compose ps -q --status running postgres 2>/dev/null | head -n 1 || true)"
  [ -n "$PG_ID" ] || warn "Postgres is not running for $ENV_NAME, so its migrations were not compared."
fi
sql() { pw_compose exec -T postgres psql -U pointwise -d "$1" -v ON_ERROR_STOP=1 -tAc "$2" </dev/null; }

warn_destructive() { # label file...
  local label=$1 hits; shift
  [ "$#" -gt 0 ] || return 0
  hits="$(grep -nEiH '\b(DROP[[:space:]]+(TABLE|COLUMN)|TRUNCATE([[:space:]]+TABLE)?)\b' "$@" 2>/dev/null | head -n 5 || true)"
  if [ -n "$hits" ]; then
    warn "$label migrations contain destructive SQL statements (ensure pre-deploy backup is verified):"
    printf '%s\n' "$hits" | sed 's/^/   /' >&2
  fi
}

check_database() { # folder database
  local dir=$1 db=$2 mig="$PW_ROOT/$1/prisma/migrations" here applied failed ahead pending name files=()
  [ -d "$mig" ] || return 0
  here="$(find "$mig" -mindepth 1 -maxdepth 1 -type d -exec basename {} \; | LC_ALL=C sort)"
  if [ -z "$PG_ID" ]; then
    for name in $here; do files+=("$mig/$name/migration.sql"); done
    warn_destructive "$dir" ${files[@]+"${files[@]}"}
    return 0
  fi
  [ "$(sql postgres "SELECT 1 FROM pg_database WHERE datname='$db'")" = "1" ] || { ok "Database '$db' will be created and migrated on boot"; return 0; }
  [ -n "$(sql "$db" "SELECT to_regclass('public._prisma_migrations')")" ] || { ok "Database '$db' is empty; it is migrated on boot"; return 0; }
  failed="$(sql "$db" "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL")" || die "Could not read the migrations of '$db'."
  [ -z "$failed" ] || die "Database '$db' has a migration that failed or never finished: $(printf '%s' "$failed" | tr '\n' ' '). Resolve it (npx prisma migrate resolve) before deploying."
  applied="$(sql "$db" "SELECT DISTINCT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL" | LC_ALL=C sort)" || die "Could not read the migrations of '$db'."
  ahead="$(LC_ALL=C comm -23 <(printf '%s\n' "$applied") <(printf '%s\n' "$here") | sed '/^$/d')"
  if [ -n "$ahead" ]; then
    printf '%s\n' "$ahead" | sed 's/^/   /' >&2
    die "Database '$db' already has the migration(s) above, which branch '$BRANCH' does not: this code is older than the data. Deploy a branch that has them, restore the backup made before them, or pass --skip-migrate-check if this older code is known to work with the newer database."
  fi
  pending="$(LC_ALL=C comm -13 <(printf '%s\n' "$applied") <(printf '%s\n' "$here") | sed '/^$/d')"
  for name in $pending; do files+=("$mig/$name/migration.sql"); done
  if [ -n "$pending" ]; then
    ok "Database '$db': $(printf '%s\n' "$pending" | wc -l | tr -d ' ') new migration(s) run on boot"
    warn_destructive "$dir" "${files[@]}"
  else ok "Database '$db' matches branch '$BRANCH'"; fi
}

check_database backend "$PW_DB"
check_database loyaltysync "$LS_DB"
check_database benefitsync "$BS_DB"
