#!/usr/bin/env bash
# Update or deploy any PointWise branch (default: main). Safe to run by hand, from cron, or from CI over SSH.
#
#   ./deploy.sh                                        deploy default branch (main -> prod)
#   ./deploy.sh pointwise-v2                           deploy pointwise-v2 (-> preview-pointwise-v2), in a folder of its own
#   DEPLOY_BRANCH=develop ./deploy.sh                  deploy via DEPLOY_BRANCH env var (-> staging)
#   bash deploy/deploy.sh --registry                   pull prebuilt images instead of building here
#
# Options
#   [BRANCH]             git branch to deploy (priority: CLI arg > DEPLOY_BRANCH > PW_DEPLOY_BRANCH in the settings > main)
#   --branch NAME        explicit branch override
#   --env NAME           explicit environment name (prod, staging, preview-<slug>)
#   --allow-unmerged     let production run a branch that is not merged into main
#   --no-pull            do not fetch/checkout/pull git code (deploy checked-out code, which must be the branch named)
#   --registry           pull images from a registry instead of building on this server
#   --skip-backup        do not take a backup first (not recommended)
#   --skip-migrate-check skip pre-deploy Prisma migration & drift validation
#   --if-changed         do nothing unless the target branch has new commits
#   --dry-run            print resolved branch/env/DB/ports and run preflight checks without mutating
#
# What it does, in order
#   1. resolves branch -> environment -> Compose project & isolated database names; takes lock
#   2. validates secrets/environment guardrails (deploy/check-env.sh) & Prisma migrations (deploy/check-migrations.sh)
#   3. makes an encrypted backup (when BACKUP_PASSPHRASE is set) and copies it to ./backups
#   4. remembers currently running images across backend, frontend, loyaltysync, benefitsync for rollback
#   5. checks out & fast-forwards the target branch (unless --no-pull), builds or pulls images
#   6. restarts stack & runs pre/post healthchecks including worker processes and web URL
#   7. if anything fails, restores previous images/commit info and points to the pre-deploy backup
#
# One folder is one environment. A folder is production unless its settings file says PW_ENVIRONMENT=<name>; a preview or
# staging deploy is refused in a production folder. To make an existing server follow another branch, put
# PW_DEPLOY_BRANCH=<branch> in its .env.
set -euo pipefail
PW_ENV_FILE_SET=0
[ -n "${PW_ENV_FILE:-}" ] && PW_ENV_FILE_SET=1
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

CLI_BRANCH="" EXPLICIT_ENV="" PULL=1 REGISTRY=0 BACKUP=1 IF_CHANGED=0 SKIP_MIGRATE_CHECK=0 DRY_RUN=0 ALLOW_UNMERGED=0
while [ $# -gt 0 ]; do
  case "$1" in
    --branch) CLI_BRANCH="${2:?--branch needs a branch name}"; shift 2 ;;
    --env) EXPLICIT_ENV="${2:?--env needs an environment name}"; shift 2 ;;
    --allow-unmerged) ALLOW_UNMERGED=1; shift ;;
    --no-pull) PULL=0; shift ;;
    --registry) REGISTRY=1; PULL=0; shift ;;
    --skip-backup) BACKUP=0; shift ;;
    --skip-migrate-check) SKIP_MIGRATE_CHECK=1; shift ;;
    --if-changed) IF_CHANGED=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) sed -n '2,34p' "$0"; exit 0 ;;
    -*) die "Unknown option: $1 (try --help)" ;;
    *)
      [ -z "$CLI_BRANCH" ] || die "Unexpected argument: $1 (branch already set to $CLI_BRANCH)"
      CLI_BRANCH="$1"; shift ;;
  esac
done

FOLLOWS="$(env_get PW_DEPLOY_BRANCH)"
HEAD_BRANCH=""
[ ! -e "$PW_ROOT/.git" ] || HEAD_BRANCH="$(git -C "$PW_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
GUESSED=0
if [ -n "$CLI_BRANCH" ] || [ -n "${DEPLOY_BRANCH:-}" ]; then BRANCH="$(resolve_deploy_branch "$CLI_BRANCH")"
elif [ -n "$FOLLOWS" ]; then BRANCH="$FOLLOWS"
else BRANCH=main; GUESSED=1; fi
BRANCH="${BRANCH#origin/}"
valid_branch_name "$BRANCH" || die "Not a branch name this script accepts (letters, digits, . _ / -): $BRANCH"
FOLDER_ENV="$(folder_env)"
# the branch this server is set to follow updates this server, whatever the branch is called
if [ -z "$EXPLICIT_ENV" ] && [ "$BRANCH" = "$FOLLOWS" ]; then EXPLICIT_ENV="${FOLDER_ENV:-}"; fi
PW_ENV_FILE_HERE="$PW_ENV_FILE"
configure_env_isolation "$BRANCH" "$EXPLICIT_ENV" "$PW_ENV_FILE_SET"

# is this commit in main? (0 yes, 1 no or unknown)
in_main() { git -C "$PW_ROOT" merge-base --is-ancestor "$1" refs/remotes/origin/main 2>/dev/null; }

# the right branch, in the right folder, for the right environment; stops before anything is touched
check_target() {
  if [ -n "$FOLDER_ENV" ] && [ "$FOLDER_ENV" != "$PW_ENV_NAME" ]; then
    die "This folder ($PW_ROOT) is '$FOLDER_ENV', and $PW_BRANCH would be '$PW_ENV_NAME'. Nothing was changed.
     A second PointWise needs a folder of its own:  git clone <repository> <folder>, then there
       PW_ENVIRONMENT=$PW_ENV_NAME PW_DEPLOY_BRANCH=$PW_BRANCH bash deploy/install.sh --private-address http://<address>:<port>
     To make THIS server follow $PW_BRANCH instead: put PW_DEPLOY_BRANCH=$PW_BRANCH in $PW_ENV_FILE_HERE"
  fi
  if [ "$GUESSED" = "1" ] && [ -n "$HEAD_BRANCH" ] && [ "$HEAD_BRANCH" != HEAD ] && [ "$HEAD_BRANCH" != main ]; then
    die "This folder is on '$HEAD_BRANCH', and no branch was named. Say which: bash deploy.sh main, or put PW_DEPLOY_BRANCH=$HEAD_BRANCH in the settings file to keep following it."
  fi
  if [ "$PULL" = "0" ] && [ -n "$HEAD_BRANCH" ] && [ "$HEAD_BRANCH" != "$PW_BRANCH" ]; then
    # a detached checkout is fine when its commit is on the branch (going back to an earlier one)
    [ "$HEAD_BRANCH" = HEAD ] && { git -C "$PW_ROOT" merge-base --is-ancestor HEAD "refs/remotes/origin/$PW_BRANCH" 2>/dev/null || git -C "$PW_ROOT" merge-base --is-ancestor HEAD "refs/heads/$PW_BRANCH" 2>/dev/null; } \
      || die "--no-pull deploys what is checked out, and that is '$HEAD_BRANCH', not '$PW_BRANCH'. Check out $PW_BRANCH, or name the branch that is."
  fi
  if [ "$PW_ENV_NAME" = prod ] && [ "$PW_BRANCH" != main ] && [ "$PW_BRANCH" != "$FOLLOWS" ] && [ "$ALLOW_UNMERGED" != "1" ]; then
    { [ -n "$HEAD_BRANCH" ] && in_main "refs/remotes/origin/$PW_BRANCH"; } \
      || die "$PW_BRANCH is not merged into main, and this is production. Merge it first, or add --allow-unmerged."
  fi
}

if [ "$DRY_RUN" = "1" ]; then
  say "Dry-run configuration (no changes made)"
  echo "  Branch:           $PW_BRANCH"
  echo "  Environment:      $PW_ENV_NAME"
  echo "  Env file:         $PW_ENV_FILE"
  echo "  Compose project:  $COMPOSE_PROJECT_NAME"
  echo "  Databases:        $PW_DB_NAME / $LS_DB_NAME / $BS_DB_NAME"
  check_target
  [ -f "$PW_ENV_FILE" ] || die "No settings file at $PW_ENV_FILE for '$PW_ENV_NAME'."
  bash "$PW_ROOT/deploy/check-env.sh" --branch "$PW_BRANCH" --env "$PW_ENV_NAME"
  if [ "$SKIP_MIGRATE_CHECK" != "1" ] && [ -x "$PW_ROOT/deploy/check-migrations.sh" ]; then
    bash "$PW_ROOT/deploy/check-migrations.sh" --branch "$PW_BRANCH" --env "$PW_ENV_NAME" --offline || true
  fi
  exit 0
fi

exec > >(tee -a "$PW_ROOT/deploy.log") 2>&1
echo "──── deploy branch=$PW_BRANCH env=$PW_ENV_NAME $(date -u '+%Y-%m-%d %H:%M:%S UTC') ────"

check_target
check_docker
[ -f "$PW_ENV_FILE" ] || die "No settings file at $PW_ENV_FILE. Create or install settings for env '$PW_ENV_NAME' first."
ensure_sync_keys
ensure_timezone
bash "$PW_ROOT/deploy/check-env.sh" --branch "$PW_BRANCH" --env "$PW_ENV_NAME"
pw_compose config -q || die "The settings are not valid."

# another PointWise (or anything else in Docker) on the ports this one wants?
for spec in PW_HTTP_PORT:80 PW_HTTPS_PORT:443 PW_LS_HOST_PORT:4100 PW_BS_HOST_PORT:4200; do
  port="$(env_get "${spec%%:*}")"; port="${port:-${spec##*:}}"
  taken="$(docker ps --format '{{.Label "com.docker.compose.project"}}|{{.Ports}}' 2>/dev/null | grep -E ":$port->" | cut -d'|' -f1 | grep -vxF "$COMPOSE_PROJECT_NAME" | head -n 1 || true)"
  [ -z "$taken" ] || die "Port $port is used by the Docker project '$taken'. Set ${spec%%:*} in $PW_ENV_FILE to a free port. Nothing was changed."
done

LOCK="$PW_ROOT/.deploy.lock"
mkdir "$LOCK" 2>/dev/null || die "Another deploy is running in this folder (or remove $LOCK if stale)."
trap 'rmdir "$LOCK" 2>/dev/null || true' EXIT

if [ "$IF_CHANGED" = "1" ]; then
  [ -e "$PW_ROOT/.git" ] || die "--if-changed needs a git checkout."
  git -C "$PW_ROOT" fetch --quiet origin || die "git fetch failed (network, or no access to origin)."
  if git -C "$PW_ROOT" show-ref --verify --quiet "refs/remotes/origin/$PW_BRANCH"; then
    TARGET_SHA="$(git -C "$PW_ROOT" rev-parse "refs/remotes/origin/$PW_BRANCH")"
  elif git -C "$PW_ROOT" show-ref --verify --quiet "refs/heads/$PW_BRANCH"; then
    TARGET_SHA="$(git -C "$PW_ROOT" rev-parse "refs/heads/$PW_BRANCH")"
  else
    die "Branch '$PW_BRANCH' not found locally or on origin."
  fi
  # what is deployed counts, not what is checked out: the record of the last successful deploy, or (servers from before the
  # record) the checkout while the app is running
  DEPLOYED="$(cat "$PW_ROOT/.pointwise-commit" 2>/dev/null || true)"
  if [ -z "$DEPLOYED" ] && [ -n "$(pw_compose ps -q backend 2>/dev/null || true)" ]; then DEPLOYED="$(git -C "$PW_ROOT" rev-parse HEAD)"; fi
  if [ "$(cat "$PW_ROOT/.pw-failed-commit" 2>/dev/null || true)" = "$TARGET_SHA" ]; then
    warn "$PW_BRANCH is at ${TARGET_SHA:0:9}, which did not come up healthy last time. Waiting for a newer commit (or run deploy.sh by hand)."
    exit 0
  fi
  if [ "$DEPLOYED" = "$TARGET_SHA" ]; then
    echo "Branch $PW_BRANCH is already at ${TARGET_SHA:0:9}; nothing to deploy."
    exit 0
  fi
  say "New commits found on $PW_BRANCH"
fi

# ── 2. backup ───────────────────────────────────────────────────────────────────
BACKUP_FILE=""
PASS="$(env_get BACKUP_PASSPHRASE)"
if [ "$BACKUP" = "1" ] && [ -n "$PASS" ] && [ -n "$(pw_compose ps -q backend 2>/dev/null || true)" ]; then
  say "Backing up before updating $PW_ENV_NAME ($PW_BRANCH)"
  if OUT="$(PW_PASSPHRASE="$PASS" pw_compose exec -T -e PW_PASSPHRASE backend node dist/cli/pointwise-admin.js backup 2>&1)"; then
    FILE="$(printf '%s' "$OUT" | sed -n 's/.*"file": "\(.*\)".*/\1/p')"
    if [ -n "$FILE" ]; then
      mkdir -p "$PW_ROOT/backups"
      pw_compose cp "backend:$FILE" "$PW_ROOT/backups/$(basename "$FILE")" && chmod 600 "$PW_ROOT/backups/$(basename "$FILE")"
      BACKUP_FILE="$PW_ROOT/backups/$(basename "$FILE")"
      ok "Backup saved: $BACKUP_FILE"
    fi
  else
    die "The backup failed, so nothing was changed: $OUT"
  fi
elif [ "$BACKUP" = "1" ]; then
  warn "No backup taken (no BACKUP_PASSPHRASE, or nothing is running yet)."
fi

# ── 3. remember what is running ─────────────────────────────────────────────────
ROLLBACK=0
for svc in backend frontend loyaltysync benefitsync; do
  id="$(pw_compose ps -q "$svc" 2>/dev/null | head -n 1 || true)"
  if [ -n "$id" ]; then
    img="$(docker inspect --format '{{.Image}}' "$id" 2>/dev/null || true)"
    if [ -n "$img" ]; then
      docker tag "$img" "pointwise/$svc:rollback-${PW_ENV_NAME}" && ROLLBACK=1
    fi
  fi
done

PREV_COMMIT=""
PREV_BRANCH=""
if [ -e "$PW_ROOT/.git" ]; then
  PREV_COMMIT="$(git -C "$PW_ROOT" rev-parse HEAD 2>/dev/null || true)"
  PREV_BRANCH="$(git -C "$PW_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
  [ -n "$PREV_COMMIT" ] && printf '%s\n' "$PREV_COMMIT" > "$PW_ROOT/.pw-previous-commit.${PW_ENV_NAME}"
  [ -n "$PREV_BRANCH" ] && printf '%s\n' "$PREV_BRANCH" > "$PW_ROOT/.pw-previous-branch.${PW_ENV_NAME}"
fi

# ── 4. new code & pre-deploy migration validation ───────────────────────────────
if [ "$PULL" = "1" ] && [ -e "$PW_ROOT/.git" ]; then
  say "Selecting and updating branch $PW_BRANCH"
  [ -z "$(git -C "$PW_ROOT" status --porcelain --untracked-files=no)" ] || die "Working tree has uncommitted changes. Commit, stash, or use --no-pull."
  git -C "$PW_ROOT" fetch --quiet origin || die "git fetch origin failed."
  if git -C "$PW_ROOT" show-ref --verify --quiet "refs/heads/$PW_BRANCH"; then
    git -C "$PW_ROOT" checkout --quiet "$PW_BRANCH"
    if git -C "$PW_ROOT" show-ref --verify --quiet "refs/remotes/origin/$PW_BRANCH"; then
      git -C "$PW_ROOT" merge --ff-only "origin/$PW_BRANCH" || die "Cannot fast-forward $PW_BRANCH to origin/$PW_BRANCH."
    fi
  elif git -C "$PW_ROOT" show-ref --verify --quiet "refs/remotes/origin/$PW_BRANCH"; then
    git -C "$PW_ROOT" checkout --quiet -b "$PW_BRANCH" "origin/$PW_BRANCH"
  else
    die "Branch '$PW_BRANCH' does not exist locally or on origin."
  fi
  ok "Checked out $PW_BRANCH ($(git -C "$PW_ROOT" rev-parse --short HEAD))"
fi

# the branch may have moved on since the first look
if [ "$PULL" = "1" ] && [ "$PW_ENV_NAME" = prod ] && [ "$PW_BRANCH" != main ] && [ "$PW_BRANCH" != "$FOLLOWS" ] && [ "$ALLOW_UNMERGED" != "1" ]; then
  in_main HEAD || die "$PW_BRANCH has commits that are not in main, and this is production. Nothing was restarted."
fi

if [ "$SKIP_MIGRATE_CHECK" != "1" ] && [ -f "$PW_ROOT/deploy/check-migrations.sh" ]; then
  say "Validating schemas and migration state before deploy"
  bash "$PW_ROOT/deploy/check-migrations.sh" --branch "$PW_BRANCH" --env "$PW_ENV_NAME" || die "Pre-deploy migration safety check failed. Nothing was restarted."
fi

# The images built here have one name per environment, and a build moves it. When the build or the start fails the name goes back
# to what is running, or the next restart for any other reason would start the failed code.
restore_image_names() {
  local svc var
  [ "$REGISTRY" = "0" ] || return 0
  for svc in backend frontend loyaltysync benefitsync; do
    var="$(image_var "$svc")"
    docker tag "pointwise/$svc:rollback-${PW_ENV_NAME}" "${!var}" 2>/dev/null || true
  done
}
# so the timer (--if-changed) does not try the same commit every few minutes
note_failure() { [ -z "$HEAD_BRANCH" ] || git -C "$PW_ROOT" rev-parse HEAD > "$PW_ROOT/.pw-failed-commit" 2>/dev/null || true; }

if [ "$REGISTRY" = "1" ]; then
  case "$PW_BACKEND_IMAGE" in pointwise/backend:*) false ;; esac || die "--registry needs PW_BACKEND_IMAGE and PW_FRONTEND_IMAGE."
  say "Pulling images"
  pw_compose pull
else
  say "Building images for $PW_BRANCH ($PW_ENV_NAME)"
  pw_compose build || { [ "$ROLLBACK" = "0" ] || restore_image_names; note_failure; die "The build failed. What was running still runs."; }
fi

rollback() {
  warn "The update did not come up healthy."
  note_failure
  if [ "$ROLLBACK" = "1" ]; then
    warn "Rolling back all application containers for $PW_ENV_NAME."
    PW_BACKEND_IMAGE="pointwise/backend:rollback-${PW_ENV_NAME}" \
    PW_FRONTEND_IMAGE="pointwise/frontend:rollback-${PW_ENV_NAME}" \
    PW_LOYALTYSYNC_IMAGE="pointwise/loyaltysync:rollback-${PW_ENV_NAME}" \
    PW_BENEFITSYNC_IMAGE="pointwise/benefitsync:rollback-${PW_ENV_NAME}" \
    pw_compose up -d --remove-orphans || true
    restore_image_names
    wait_healthy backend 180 && wait_healthy frontend 120 && ok "Previous containers are running again." || warn "Previous containers did not come back cleanly. Inspect logs."
  fi
  [ -n "$BACKUP_FILE" ] && warn "If schema migrations already ran, restore it into $PW_ENV_NAME: cd $PW_ROOT && bash deploy/restore.sh --target $PW_ENV_NAME $BACKUP_FILE"
  exit 1
}

# ── 5/6. restart, database ensure, and validation ───────────────────────────────
ensure_vapid
say "Starting $PW_ENV_NAME stack ($COMPOSE_PROJECT_NAME)"
pw_compose up -d postgres redis || rollback
wait_healthy postgres 120 || rollback
wait_healthy redis 120 || rollback

# Ensure isolated logical databases exist on postgres before backend/sync services boot
if [ -n "$(pw_compose ps -q postgres 2>/dev/null || true)" ]; then
  for db in "$PW_DB_NAME" "$LS_DB_NAME" "$BS_DB_NAME"; do
    pw_compose exec -T postgres sh -c "psql -U pointwise -d postgres -tAc \"SELECT 1 FROM pg_database WHERE datname='$db'\" | grep -q 1 || psql -U pointwise -d postgres -c 'CREATE DATABASE \"$db\" OWNER pointwise'" >/dev/null 2>&1 || true
  done
fi

pw_compose up -d --remove-orphans || rollback
wait_healthy backend 300 || rollback
wait_healthy frontend 180 || rollback
wait_healthy caddy 60 || rollback
wait_healthy loyaltysync 180 || warn "LoyaltySync is not healthy. See: docker compose -p $COMPOSE_PROJECT_NAME logs loyaltysync"
wait_healthy benefitsync 180 || warn "BenefitSync is not healthy. See: docker compose -p $COMPOSE_PROJECT_NAME logs benefitsync"

# Verify worker daemons are up
for wsvc in worker scheduler notification-service loyaltysync-worker benefitsync-worker; do
  wid="$(pw_compose ps -q "$wsvc" 2>/dev/null | head -n 1 || true)"
  if [ -n "$wid" ]; then
    wstate="$(docker inspect --format '{{.State.Status}}' "$wid" 2>/dev/null || echo missing)"
    [ "$wstate" = "running" ] || warn "Worker $wsvc state is '$wstate'"
  fi
done

URL="$(env_get PW_PUBLIC_URL)"
if command -v curl >/dev/null 2>&1 && [ -n "$URL" ]; then
  if curl -fsSk --max-time 20 -o /dev/null "$URL/login"; then ok "$URL/login answers"; else warn "$URL/login did not answer from here. Containers are healthy."; fi
fi

if [ -e "$PW_ROOT/.git" ]; then
  printf '%s\n' "$(git -C "$PW_ROOT" rev-parse HEAD 2>/dev/null || true)" > "$PW_ROOT/.pointwise-commit"
fi
rm -f "$PW_ROOT/.pw-failed-commit"
docker image prune -f >/dev/null 2>&1 || true
ok "Deployed branch=$PW_BRANCH env=$PW_ENV_NAME project=$COMPOSE_PROJECT_NAME. $(pw_compose ps --format '{{.Service}} {{.Status}}' | tr '\n' ';')"
