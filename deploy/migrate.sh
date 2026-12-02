#!/usr/bin/env bash
# Moves PointWise from this machine to another server, completely and unattended: code, settings, every database (PointWise,
# LoyaltySync, BenefitSync), then checks and switches over. Run it on the machine PointWise runs on now (development or
# production stack); the new server needs Linux or macOS with Docker, and key-based SSH from here.
#
#   bash deploy/migrate.sh --to user@server --domain pointwise.example.com            check, then ask before changing anything
#   bash deploy/migrate.sh --to user@server --private-address http://192.168.1.20 --yes
#   bash deploy/migrate.sh --to user@server --tailscale --check                       only check both machines; change nothing
#
# Options
#   --to USER@HOST          the new server (key-based SSH; nothing asks for a password)
#   --dir DIR               where PointWise goes there (default /opt/pointwise)
#   --ssh-opts "..."        extra ssh/scp options, e.g. "-i ~/.ssh/id_ed25519 -p 2222"
#   --domain HOST | --private-address URL | --tailscale | --hybrid     how the new server is reached (as for deploy/install.sh;
#                           --hybrid: one https name on its home network and through Tailscale, docs/DEPLOYMENT_HYBRID.md)
#   --timezone ZONE         the new server's time zone (default: this machine's PointWise setting)
#   --keep-secrets          reuse this machine's sign-in and service keys, so members stay signed in. Refused when they are
#                           development defaults; by default the new server gets fresh ones and everyone signs in again once
#   --keep-local-running    start PointWise here again afterwards (default: leave it stopped, so two copies never both run
#                           scheduled syncs and send notifications; its data is kept: `docker compose up -d` brings it back)
#   --replace               the new server already has PointWise accounts: replace them (they are lost there)
#   --worktree              ship the files as they are in this folder, including uncommitted changes (default: the commit HEAD)
#   --check                 check both machines and show what would happen; change nothing
#   --yes                   do not ask
#
# What happens, in order (PointWise keeps running here until step 5)
#   1. checks this machine and the server        5. pauses PointWise here and exports the three databases, encrypted
#   2. copies the code (git archive)             6. copies them over SSH and compares checksums
#   3. writes the server's settings              7. restores them there, moves the sync services to the server's keys, starts
#      (fresh secrets + carried-over settings)      everything and checks row counts, keys and the web address
#   4. builds the images there                   8. stops PointWise here (or starts it again with --keep-local-running)
# A failure before step 7 finishes starts PointWise here again; nothing here is ever deleted or changed.
#
# For tests: PW_MIGRATE_LOCAL_DIR=<folder> makes the "server" a folder on this machine (no SSH), with the Docker project
# PW_MIGRATE_PROJECT (default pointwise-migtest).
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

HOST="" DIR=/opt/pointwise SSH_OPTS="" TZ_OPT="" KEEP_SECRETS=0 KEEP_LOCAL=0 REPLACE=0 WORKTREE=0 CHECK=0 YES=0
ACCESS="" ACCESS_DESC=""
while [ $# -gt 0 ]; do
  case "$1" in
    --to) HOST="${2:?--to needs USER@HOST}"; shift 2 ;;
    --dir) DIR="${2:?--dir needs a folder}"; shift 2 ;;
    --ssh-opts) SSH_OPTS="${2:-}"; shift 2 ;;
    --domain|--private-address)
      v="${2:?$1 needs a value}"
      case "$v" in *[\ \'\"\;\&\|\$\`\\]*) die "$1 must not contain spaces, quotes or shell characters." ;; esac
      ACCESS="$1 '$v'"; ACCESS_DESC="${1#--} $v"; shift 2 ;;
    --tailscale) ACCESS="--tailscale"; ACCESS_DESC="Tailscale"; shift ;;
    --hybrid) ACCESS="--hybrid"; ACCESS_DESC="hybrid: home network + Tailscale"; shift ;;
    --timezone) TZ_OPT="${2:?--timezone needs a value}"; shift 2 ;;
    --keep-secrets) KEEP_SECRETS=1; shift ;;
    --keep-local-running) KEEP_LOCAL=1; shift ;;
    --replace) REPLACE=1; shift ;;
    --worktree) WORKTREE=1; shift ;;
    --check|--dry-run) CHECK=1; shift ;;
    --yes|-y) YES=1; shift ;;
    -h|--help) sed -n '2,35p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
done

LOCAL_DIR="${PW_MIGRATE_LOCAL_DIR:-}"
if [ -n "$LOCAL_DIR" ]; then
  mkdir -p "$LOCAL_DIR"; LOCAL_DIR="$(cd "$LOCAL_DIR" && pwd)"
  TARGET_PROJECT="${PW_MIGRATE_PROJECT:-pointwise-migtest}"
  WHERE="the folder $LOCAL_DIR (Docker project $TARGET_PROJECT)"
else
  [ -n "$HOST" ] || die "Say where to move PointWise: --to user@server (try --help)"
  case "$HOST$DIR" in *[\ \;\&\|\$\`\"\'\\]*) die "--to and --dir must not contain spaces or shell characters." ;; esac
  WHERE="$HOST:$DIR"
fi

# ── the two machines ────────────────────────────────────────────────────────────
# shellcheck disable=SC2206
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 ${SSH_OPTS})
# shellcheck disable=SC2206
SCP=(scp -q -o BatchMode=yes -o ConnectTimeout=15 ${SSH_OPTS})

# what every command on the server starts with: Docker Desktop's and Homebrew's tools, which an SSH command on macOS does not
# have on its PATH
RPATH='export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH";'
# runs a command in the PointWise folder on the server; stdin is passed through
rrun() {
  if [ -n "$LOCAL_DIR" ]; then (cd "$LOCAL_DIR" && COMPOSE_PROJECT_NAME="$TARGET_PROJECT" bash -c "$1")
  else "${SSH[@]}" "$HOST" "$RPATH cd '$DIR' && $1"; fi
}
# copies a local file to a path in the server's PointWise folder
rput() {
  if [ -n "$LOCAL_DIR" ]; then cp "$1" "$LOCAL_DIR/$2"; else "${SCP[@]}" "$1" "$HOST:$DIR/$2"; fi
}

# The running stack here: production (docker-compose.prod.yml) or development (docker-compose.yml)
SRC_KIND=""
dev_compose() { docker compose --project-directory "$PW_ROOT" -f "$PW_ROOT/docker-compose.yml" "$@"; }
src() { if [ "$SRC_KIND" = prod ]; then pw_compose "$@"; else dev_compose "$@"; fi; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/pw-migrate.XXXXXX")"; chmod 700 "$WORK"
STOPPED=""      # services paused here, started again when the move does not finish
DONE=0
finish() {
  local rc=$?
  if [ "$DONE" != 1 ] && [ -n "$STOPPED" ]; then
    warn "The move did not finish. Starting PointWise here again (nothing here was changed)."
    # shellcheck disable=SC2086
    src start $STOPPED >/dev/null 2>&1 || warn "Could not start it again; run: docker compose up -d"
  fi
  rm -rf "$WORK"
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT TERM

# ── 1. checks ───────────────────────────────────────────────────────────────────
say "1/8 Checking this machine and $WHERE"
check_docker
need git "It comes with Xcode's command line tools or your package manager."
need openssl "Install it with your package manager."
git -C "$PW_ROOT" rev-parse --git-dir >/dev/null 2>&1 || die "$PW_ROOT is not a git checkout; the code is copied from git."
if [ -n "$(pw_compose ps -q --status running backend 2>/dev/null || true)" ]; then SRC_KIND=prod
elif [ -n "$(dev_compose ps -q --status running backend 2>/dev/null || true)" ]; then SRC_KIND=dev
else die "PointWise is not running on this machine (start it first: bash start.sh, or bash deploy/deploy.sh)."; fi
for s in postgres loyaltysync benefitsync; do
  [ -n "$(src ps -q --status running "$s" 2>/dev/null || true)" ] || die "$s is not running here; start PointWise fully first."
done
src exec -T backend printenv > "$WORK/env.backend"
src exec -T loyaltysync printenv > "$WORK/env.loyaltysync"
src exec -T benefitsync printenv > "$WORK/env.benefitsync"
chmod 600 "$WORK"/env.*
ok "This machine: the $SRC_KIND stack is running"

# a value of this machine's running services (the first service that has it)
src_val() {
  local f
  for f in "$WORK/env.backend" "$WORK/env.loyaltysync" "$WORK/env.benefitsync"; do
    if grep -q "^$1=" "$f"; then grep "^$1=" "$f" | head -n 1 | cut -d= -f2-; return 0; fi
  done
}
weak() { printf '%s' "$1" | grep -Eqi '(change-?me|^dev-|lsk_dev|0123456789abcdef|not-a-secret)'; }
devonly() { printf '%s' "$1" | grep -Eqi '(localhost|127\.0\.0\.1|host\.docker\.internal|mailhog|change-?me|^dev-)'; }

if [ -n "$LOCAL_DIR" ]; then
  REMOTE_DOCKER="$(docker compose version --short 2>/dev/null || true)"
else
  "${SSH[@]}" "$HOST" true 2>/dev/null || die "Cannot reach $HOST with an SSH key. Check: ssh $SSH_OPTS $HOST  (password sign-in is not used)."
  REMOTE_DOCKER="$("${SSH[@]}" "$HOST" "$RPATH docker info >/dev/null 2>&1 && docker compose version --short 2>/dev/null" || true)"
fi
[ -n "$REMOTE_DOCKER" ] || die "Docker with Compose v2 is not usable by this user on the server. Install it (curl -fsSL https://get.docker.com | sudo sh), then: sudo usermod -aG docker \$USER, and sign in again."
if [ -z "$LOCAL_DIR" ]; then
  "${SSH[@]}" "$HOST" "command -v openssl >/dev/null && command -v tar >/dev/null" || die "The server needs openssl and tar (apt install openssl tar)."
  "${SSH[@]}" "$HOST" "mkdir -p '$DIR' 2>/dev/null || { sudo -n mkdir -p '$DIR' && sudo -n chown \"\$(id -u):\$(id -g)\" '$DIR'; }; test -w '$DIR'" 2>/dev/null \
    || die "Cannot create $DIR on the server. Run there once: sudo mkdir -p $DIR && sudo chown \$USER $DIR"
fi
STATE="state=empty"
if rrun "test -f .env" 2>/dev/null; then
  if rrun "test -f deploy/migrate-remote.sh" 2>/dev/null; then STATE="$(rrun "bash deploy/migrate-remote.sh state" 2>/dev/null | head -n 1 || echo state=installed)"
  else STATE="state=installed"; fi
fi
case "$STATE" in
  state=has-data*) [ "$REPLACE" = 1 ] || die "The server already runs PointWise with ${STATE#*members=} account(s). Nothing was changed. Add --replace to overwrite them." ;;
esac
ok "Server: Docker Compose $REMOTE_DOCKER, ${STATE#state=}"

# the code: the commit HEAD, or this folder as it is (--worktree)
REV="$(git -C "$PW_ROOT" rev-parse --short HEAD)"
DIRTY="$(git -C "$PW_ROOT" status --porcelain --untracked-files=no | wc -l | tr -d ' ')"
if [ "$WORKTREE" = 1 ]; then CODE="this folder as it is (commit $REV + $DIRTY changed file(s))"
else
  CODE="commit $REV ($(git -C "$PW_ROOT" log -1 --format=%s | cut -c1-60))"
  [ "$DIRTY" = 0 ] || warn "$DIRTY changed file(s) here are not committed and are not copied (use --worktree to copy them)."
fi

# the address the server will have
[ -n "$ACCESS" ] || [ "$STATE" != "state=empty" ] || die "Say how the server is reached: --domain pointwise.example.com, --private-address http://192.168.1.20, --tailscale or --hybrid"
TZ_NEW="${TZ_OPT:-$(src_val TZ)}"; TZ_NEW="${TZ_NEW:-$PW_DEFAULT_TZ}"

# settings carried over: what the production stack reads and this machine's .env sets, less what belongs to the new server or
# is generated there fresh
FRESH="POSTGRES_PASSWORD JWT_ACCESS_SECRET JWT_REFRESH_SECRET INTERNAL_API_SECRET NEXTAUTH_SECRET TOKEN_ENC_KEY BACKUP_PASSPHRASE LS_MASTER_KEY BS_MASTER_KEY LS_ADMIN_KEY BS_ADMIN_KEY LOYALTYSYNC_API_KEY LOYALTYSYNC_WEBHOOK_SECRET BENEFITSYNC_API_KEY BENEFITSYNC_WEBHOOK_SECRET"
SERVER_ONLY="PW_CERT_DIR PW_PUBLIC_URL PW_SITE_ADDRESS PW_HTTP_PORT PW_HTTPS_PORT PW_BIND_PREFIX PW_CADDYFILE PW_TAILSCALE_HOST PW_BACKEND_IMAGE PW_FRONTEND_IMAGE PW_LOYALTYSYNC_IMAGE PW_BENEFITSYNC_IMAGE VAPID_SUBJECT WEBAUTHN_ORIGINS WEBAUTHN_RP_ID LOYALTYSYNC_URL BENEFITSYNC_URL TZ AI_ENABLE_MOCK"
in_list() { case " $2 " in *" $1 "*) return 0 ;; esac; return 1; }
CARRY="$WORK/carry.env"; : > "$CARRY"; chmod 600 "$CARRY"
CARRIED="" SKIPPED=""
for k in $(grep -oE '\$\{[A-Z_][A-Z0-9_]*' "$PW_ROOT/docker-compose.prod.yml" | cut -c3- | sort -u); do
  in_list "$k" "$SERVER_ONLY" && continue
  in_list "$k" "$FRESH" && continue
  # only what was set on purpose in this machine's .env: the development stack's own defaults (relaxed rate limits, mock
  # billing, open sign-up) must not reach a server, which has production defaults of its own
  v="$(env_get "$k" || true)"
  [ -n "$v" ] || continue
  if devonly "$v"; then SKIPPED="$SKIPPED $k"; continue; fi
  printf '%s=%s\n' "$k" "$v" >> "$CARRY"; CARRIED="$CARRIED $k"
done
# e-mail settings only travel together with a real mail server
if ! grep -q '^SMTP_HOST=' "$CARRY"; then
  grep -vE '^(SMTP_[A-Z]+|MAIL_FROM|MAIL_DISABLED)=' "$CARRY" > "$CARRY.t" || true; mv "$CARRY.t" "$CARRY"
  CARRIED="$(for k in $CARRIED; do case "$k" in SMTP_*|MAIL_FROM|MAIL_DISABLED) ;; *) printf ' %s' "$k" ;; esac; done)"
fi
# --keep-secrets: this machine's keys (the names on the left are the settings, the right where the running service has them)
if [ "$KEEP_SECRETS" = 1 ]; then
  BAD=""
  for pair in JWT_ACCESS_SECRET JWT_REFRESH_SECRET INTERNAL_API_SECRET NEXTAUTH_SECRET TOKEN_ENC_KEY \
              LS_MASTER_KEY LS_ADMIN_KEY BS_MASTER_KEY BS_ADMIN_KEY LOYALTYSYNC_API_KEY=LS_BOOTSTRAP_TENANT_KEY \
              LOYALTYSYNC_WEBHOOK_SECRET=LS_BOOTSTRAP_WEBHOOK_SECRET BENEFITSYNC_API_KEY=BS_BOOTSTRAP_TENANT_KEY BENEFITSYNC_WEBHOOK_SECRET=BS_BOOTSTRAP_WEBHOOK_SECRET; do
    k="${pair%%=*}"; from="${pair#*=}"
    v="$(src_val "$from")"
    [ -n "$v" ] || continue
    if weak "$v"; then BAD="$BAD $k"; continue; fi
    printf '%s=%s\n' "$k" "$v" >> "$CARRY"; CARRIED="$CARRIED $k"
  done
  [ -z "$BAD" ] || die "--keep-secrets: these are development defaults and must not be used on a server:$BAD. Leave out --keep-secrets (members sign in again once)."
fi
if grep -q "$(printf '\r')" "$CARRY" 2>/dev/null; then die "A setting holds a carriage return; fix it in .env first."; fi

# the old keys of the sync services, for moving their data to the server's keys
OLD_KEYS="$WORK/old.keys"
{
  printf 'LS_OLD_MASTER_KEY=%s\nLS_OLD_TENANT_KEY=%s\nLS_OLD_ADMIN_KEY=%s\n' "$(src_val LS_MASTER_KEY)" "$(src_val LS_BOOTSTRAP_TENANT_KEY)" "$(src_val LS_ADMIN_KEY)"
  printf 'BS_OLD_MASTER_KEY=%s\nBS_OLD_TENANT_KEY=%s\nBS_OLD_ADMIN_KEY=%s\n' "$(src_val BS_MASTER_KEY)" "$(src_val BS_BOOTSTRAP_TENANT_KEY)" "$(src_val BS_ADMIN_KEY)"
} > "$OLD_KEYS"; chmod 600 "$OLD_KEYS"
[ -n "$(src_val LS_MASTER_KEY)" ] && [ -n "$(src_val BS_MASTER_KEY)" ] || die "Could not read the sync services' master keys here."

MEMBERS="$(src exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d pointwise -Atc "select count(*) from \"User\""' 2>/dev/null || echo '?')"

echo
echo "   From:      this machine ($SRC_KIND stack, $MEMBERS account(s))"
echo "   To:        $WHERE  (${ACCESS_DESC:-keeps its address}, time zone $TZ_NEW)"
echo "   Code:      $CODE"
echo "   Data:      PointWise, LoyaltySync and BenefitSync databases (everything; sessions and queued jobs start fresh)"
echo "   Secrets:   $([ "$KEEP_SECRETS" = 1 ] && echo "this machine's (members stay signed in)" || echo "fresh ones for the server (members sign in again once; saved connections keep working)")"
echo "   Settings:  $(echo "$CARRIED" | wc -w | tr -d ' ') carried over:${CARRIED:- none}"
[ -z "$SKIPPED" ] || echo "   Left out:  ${SKIPPED# } (they point at this machine or are development values; set them on the server if needed)"
echo "   Afterwards PointWise here is $([ "$KEEP_LOCAL" = 1 ] && echo "started again" || echo "left stopped (its data is kept)")."
echo
if [ "$CHECK" = 1 ]; then ok "Check finished. Nothing was changed on either machine."; DONE=1; exit 0; fi
if [ "$YES" != 1 ]; then
  [ -t 0 ] || die "Not on a terminal: add --yes to go ahead without asking."
  read -r -p "Move PointWise to $WHERE now? Type yes to continue: " reply
  [ "$reply" = "yes" ] || die "Cancelled. Nothing was changed."
fi

# ── 2. code ─────────────────────────────────────────────────────────────────────
say "2/8 Copying the code ($CODE)"
if [ "$WORKTREE" = 1 ]; then
  (cd "$PW_ROOT" && git ls-files -z --cached --others --exclude-standard | while IFS= read -r -d '' f; do [ -e "$f" ] && printf '%s\0' "$f"; done \
    | tar --null -T - -cf "$WORK/code.tar")
else
  git -C "$PW_ROOT" archive --format=tar -o "$WORK/code.tar" HEAD
fi
rput "$WORK/code.tar" .pw-code.tar
rrun "tar -xf .pw-code.tar && rm -f .pw-code.tar && printf '%s\n' '$REV' > .pointwise-commit"
ok "Code copied"

# ── 3. settings ─────────────────────────────────────────────────────────────────
say "3/8 Writing the server's settings"
rrun "bash deploy/migrate-remote.sh settings $ACCESS --timezone '$TZ_NEW'" < "$CARRY"

# ── 4. images ───────────────────────────────────────────────────────────────────
say "4/8 Building the images on the server (PointWise keeps running here; the first build takes several minutes)"
rrun "bash deploy/migrate-remote.sh build" > "$WORK/build.log" 2>&1 || { tail -n 30 "$WORK/build.log" >&2; die "The build failed on the server (above). Nothing here was changed."; }
ok "Images built"

# ── 5. export ───────────────────────────────────────────────────────────────────
say "5/8 Pausing PointWise here and exporting the data (the downtime starts now)"
PASS="$(rand_hex 32)"
BUNDLE="$WORK/bundle"; mkdir -m 700 "$BUNDLE"
# everything that writes, except the API (it makes the PointWise backup) and the database
for s in caddy frontend worker scheduler notification-service loyaltysync-worker benefitsync-worker loyaltysync benefitsync; do
  if [ -n "$(src ps -q --status running "$s" 2>/dev/null || true)" ]; then STOPPED="$STOPPED $s"; fi
done
# shellcheck disable=SC2086
[ -z "$STOPPED" ] || src stop $STOPPED >/dev/null 2>&1
STOPPED="$STOPPED backend"
EPH=""; [ "$KEEP_SECRETS" = 1 ] && EPH="--ephemeral"
OUT="$(PW_PASSPHRASE="$PASS" src exec -T -e PW_PASSPHRASE backend node dist/cli/pointwise-admin.js backup $EPH 2>&1)" || die "The PointWise backup failed: $OUT"
FILE="$(printf '%s' "$OUT" | sed -n 's/.*"file": "\(.*\)".*/\1/p')"
[ -n "$FILE" ] || die "The backup ran but its file name was not reported: $OUT"
src cp "backend:$FILE" "$BUNDLE/pointwise.pwbackup" >/dev/null
src exec -T -u root backend rm -f "$FILE" >/dev/null 2>&1 || true
src stop backend >/dev/null 2>&1
ok "PointWise: $(printf '%s' "$OUT" | sed -n 's/.*"rows": \([0-9]*\).*/\1/p' | head -n 1) rows"
: > "$BUNDLE/counts.txt"
for db in loyaltysync benefitsync; do
  src exec -T postgres sh -c "pg_dump -U \"\$POSTGRES_USER\" -Fc -d $db" \
    | TRANSFER_PASSPHRASE="$PASS" openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:TRANSFER_PASSPHRASE -out "$BUNDLE/$db.dump.enc" \
    || die "Could not export $db."
  { echo "# $db"; src exec -T postgres sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d $db -Atc \"$PW_COUNT_SQL\""; } >> "$BUNDLE/counts.txt" || die "Could not count $db's rows."
  ok "$db: $(sed -n "/^# $db\$/,/^# /p" "$BUNDLE/counts.txt" | grep -vc '^#') tables exported"
done
echo "# end" >> "$BUNDLE/counts.txt"
chmod 600 "$BUNDLE"/*

# ── 6. copy ─────────────────────────────────────────────────────────────────────
say "6/8 Copying the data to the server"
STAMP="$(date +%Y%m%d-%H%M%S)"
RDIR="backups/migration-$STAMP"
rrun "mkdir -p backups && mkdir -m 700 '$RDIR'"
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
for f in pointwise.pwbackup loyaltysync.dump.enc benefitsync.dump.enc counts.txt; do
  rput "$BUNDLE/$f" "$RDIR/$f"
  want="$(sha "$BUNDLE/$f" | cut -d' ' -f1)"
  got="$(rrun "chmod 600 '$RDIR/$f' && { sha256sum '$RDIR/$f' 2>/dev/null || shasum -a 256 '$RDIR/$f'; } | cut -d' ' -f1")"
  [ "$want" = "$got" ] || die "$f arrived damaged (checksum). Nothing was changed on the server."
done
ok "Copied; checksums match"

# ── 7. import ───────────────────────────────────────────────────────────────────
say "7/8 Restoring on the server and starting it"
R=""; [ "$REPLACE" = 1 ] && R="--replace"
{ printf 'TRANSFER_PASSPHRASE=%s\n' "$PASS"; cat "$OLD_KEYS"; } | rrun "bash deploy/migrate-remote.sh import '$RDIR' $R" | tee "$WORK/import.log"
RESULT_URL="$(sed -n 's/^url=//p' "$WORK/import.log" | tail -n 1)"
RESULT_MEMBERS="$(sed -n 's/^members=//p' "$WORK/import.log" | tail -n 1)"
[ -n "$RESULT_URL" ] || die "The server did not report success."
[ "$MEMBERS" = "?" ] || [ "$RESULT_MEMBERS" = "$MEMBERS" ] || die "The server has $RESULT_MEMBERS account(s), this machine $MEMBERS."
DONE=1

# ── 8. switch over ──────────────────────────────────────────────────────────────
say "8/8 Switching over"
if [ "$KEEP_LOCAL" = 1 ]; then
  # shellcheck disable=SC2086
  src start $STOPPED >/dev/null 2>&1 && ok "PointWise here is running again (two copies now run: turn one off before syncs or reminders double)"
else
  src stop >/dev/null 2>&1 || true
  if [ "$SRC_KIND" = prod ]; then BACK="docker compose -f docker-compose.prod.yml up -d"; else BACK="docker compose up -d"; fi
  ok "PointWise here is stopped; its data is untouched ($BACK in $PW_ROOT brings it back)"
fi

echo
ok "PointWise now runs at $RESULT_URL with $RESULT_MEMBERS account(s)"
if [ "$KEEP_SECRETS" = 1 ]; then echo "   Members stay signed in."; else echo "   Everyone signs in again once (the server has its own secrets). Saved program and card connections keep working."; fi
echo "   Not carried over: passkeys (they belong to the old address: add them again in Settings), phone push (turn it on again"
echo "   on each phone), and jobs that were queued here (the scheduler makes new ones)."
echo
echo "   PointWise Sync on this computer is still paired: reach the server's sync services through SSH, then run it as before:"
echo "     ssh -N -L 4100:127.0.0.1:4100 -L 4200:127.0.0.1:4200 ${HOST:-user@server} &    then: bash sync.sh start"
echo "   Browser extensions and the phone app: change the address to $RESULT_URL."
echo "   Later updates: the server's folder is a copy, not a git checkout. Ship newer code (and only code) with"
echo "     bash scripts/promote-to-prod.sh --to ${HOST:-user@server} --dir $DIR   (checks, backup, build, health checks, rollback)"
echo
warn "Save the server's settings file now (it holds every secret, including the backup passphrase):"
echo "   ${HOST:+ssh $HOST }cat ${LOCAL_DIR:-$DIR}/.env    → a password manager or an encrypted drive"
