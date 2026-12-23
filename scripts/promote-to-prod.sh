#!/usr/bin/env bash
# Promotes merged code from this development machine to the production server in one command: checks here, ships the commit
# over SSH, checks the server's settings against it, then runs the server's own deploy/deploy.sh (backup, build before the
# restart, database migrations as the API starts, health checks, automatic rollback) and checks the address from here, on the
# home network and through Tailscale. Only code moves; the server's data and settings stay where they are.
# docs/DEPLOYMENT_HYBRID.md, "Promoting an update".
#
#   bash scripts/promote-to-prod.sh --to you@192.168.1.20
#   bash scripts/promote-to-prod.sh --to you@192.168.1.20 --ref origin/main --yes
#
# Options
#   --to USER@HOST     the server (key-based SSH)
#   --dir DIR          PointWise's folder there (default /opt/pointwise)
#   --ref REF          what to ship (default origin/main: pushed and merged code only). This checkout must be at that
#                      commit, so the checks below test exactly what is shipped
#   --allow-unmerged   ship a commit that is not in origin/main (this always goes to production)
#   --skip-migrate-check   ship code older than the server's database (it must be known to work with it)
#   --ssh-opts "..."   extra ssh options
#   --skip-checks      do not run make check and make build here (the server still builds and health-checks)
#   --skip-build       run make check but not make build
#   --yes              do not ask before shipping
#
# A failed deploy leaves the previous containers running (deploy.sh rolls back). The files on the server are then the new
# code; ship the previous commit again to match: --ref <the commit this prints as "now on the server">.
#
# For tests: PW_PROMOTE_DEPLOY_CMD replaces "bash deploy/deploy.sh --no-pull" on the server (deploy/tests/test-promote.sh).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m ok\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mwarn\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mfail\033[0m %s\n' "$*" >&2; exit 1; }

HOST="" DIR=/opt/pointwise REF=origin/main UNMERGED=0 SKIP_MIGRATE=0 SSH_OPTS="" CHECKS=1 BUILD=1 YES=0
while [ $# -gt 0 ]; do
  case "$1" in
    --to) HOST="${2:?--to needs USER@HOST}"; shift 2 ;;
    --dir) DIR="${2:?--dir needs a folder}"; shift 2 ;;
    --ref) REF="${2:?--ref needs a git ref}"; shift 2 ;;
    --allow-unmerged) UNMERGED=1; shift ;;
    --skip-migrate-check) SKIP_MIGRATE=1; shift ;;
    --branch|--env) die "$1 is gone: this script only ships to production. Choose the commit with --ref; other environments have their own folder and run deploy.sh there." ;;
    --ssh-opts) SSH_OPTS="${2:-}"; shift 2 ;;
    --skip-checks) CHECKS=0; shift ;;
    --skip-build) BUILD=0; shift ;;
    --yes|-y) YES=1; shift ;;
    -h|--help) sed -n '2,28p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
done
[ -n "$HOST" ] || die "Say which server: --to user@192.168.1.20 (try --help)"
case "$HOST$DIR" in *[\ \;\&\|\$\`\"\'\\]*) die "--to and --dir must not contain spaces or shell characters." ;; esac

# shellcheck disable=SC2206
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 ${SSH_OPTS})
# a command in the PointWise folder on the server, with Docker Desktop's and Homebrew's tools on the PATH (macOS)
rrun() { "${SSH[@]}" "$HOST" "export PATH=/usr/local/bin:/opt/homebrew/bin:\$PATH; cd '$DIR' && $1"; }
# a function of the server's deploy/lib.sh (in bash: the login shell there may be zsh)
rlib() { rrun "bash -c '. deploy/lib.sh; $1'"; }

# ── 1. this machine ─────────────────────────────────────────────────────────────
say "1/6 Checking the code here"
git rev-parse --git-dir >/dev/null 2>&1 || die "$ROOT is not a git checkout."
if git remote get-url origin >/dev/null 2>&1; then git fetch --quiet origin || die "git fetch failed."; fi
COMMIT="$(git rev-parse --verify "$REF^{commit}" 2>/dev/null)" || die "Unknown ref: $REF"
SHORT="$(git rev-parse --short "$COMMIT")"
# main's code goes to production; anything else only when that is said out loud
BRANCH=main
if git rev-parse --verify --quiet refs/remotes/origin/main >/dev/null; then
  if ! git merge-base --is-ancestor "$COMMIT" refs/remotes/origin/main; then
    [ "$UNMERGED" = 1 ] || die "$REF ($SHORT) is not merged into origin/main, and this ships to production. Merge it first, or add --allow-unmerged. Nothing was shipped."
    warn "$REF ($SHORT) is not merged into origin/main (--allow-unmerged)."
    BRANCH="${REF#origin/}"
    printf '%s' "$BRANCH" | LC_ALL=C grep -Eq '^[A-Za-z0-9][A-Za-z0-9._/-]*$' || BRANCH=unmerged
  fi
else
  warn "This checkout has no origin/main, so whether $SHORT is merged is unknown."
fi
# options the deploy script in that commit knows (an older one refuses new options)
DEPLOY_OPTS=""
knows() { git show "$COMMIT:deploy/deploy.sh" 2>/dev/null | grep -c -- "^ *$1)" >/dev/null; }
if knows --branch; then DEPLOY_OPTS=" --branch '$BRANCH' --env prod"; fi
if [ "$BRANCH" != main ] && knows --allow-unmerged; then DEPLOY_OPTS="$DEPLOY_OPTS --allow-unmerged"; fi
if [ "$SKIP_MIGRATE" = 1 ] && knows --skip-migrate-check; then DEPLOY_OPTS="$DEPLOY_OPTS --skip-migrate-check"; fi
SUBJECT="$(git log -1 --format=%s "$COMMIT" | cut -c1-70)"
if [ "$CHECKS" = 1 ]; then
  [ "$(git rev-parse HEAD)" = "$COMMIT" ] || die "This checkout is at $(git rev-parse --short HEAD), not $REF ($SHORT). The checks must test what is shipped: git checkout main && git pull --ff-only (or --skip-checks)."
  [ -z "$(git status --porcelain --untracked-files=no)" ] || die "There are uncommitted changes here; the checks would not test what is shipped. Commit or stash them first."
  make check || die "make check failed; nothing was shipped."
  ok "Type check, sync copies and unit tests pass"
  if [ "$BUILD" = 1 ]; then make build >/dev/null || die "make build failed; nothing was shipped."; ok "Everything builds"; fi
else
  warn "Checks skipped (--skip-checks): the server still builds and health-checks before switching."
fi

# ── 2. the server ───────────────────────────────────────────────────────────────
say "2/6 Checking the server ($HOST:$DIR)"
"${SSH[@]}" "$HOST" true 2>/dev/null || die "Cannot reach $HOST with an SSH key (ssh-copy-id $HOST; on a Mac, Remote Login must be on)."
rrun "test -f .pw-production" 2>/dev/null || die "$DIR on $HOST is not a prepared production folder (bash scripts/server-clean-and-prep.sh --to $HOST --apply)."
rrun "test -f .env && test -f deploy/deploy.sh" 2>/dev/null || die "PointWise is not installed in $DIR yet. Move it there first: bash deploy/migrate.sh --to $HOST --dir $DIR --hybrid"
rrun "docker info >/dev/null 2>&1" || die "Docker is not running on the server (start Docker Desktop there)."
OLD="$(rrun "cat .pointwise-commit 2>/dev/null" || true)"
if [ -n "$OLD" ] && git cat-file -e "$OLD^{commit}" 2>/dev/null; then
  OLD="$(git rev-parse "$OLD")"
  [ "$OLD" != "$COMMIT" ] || { ok "The server already runs $SHORT ($SUBJECT). Nothing to do."; exit 0; }
  git merge-base --is-ancestor "$OLD" "$COMMIT" || warn "$SHORT does not include the server's $(git rev-parse --short "$OLD"): this goes back or sideways."
  echo "   Now on the server: $(git rev-parse --short "$OLD")   Shipping: $SHORT ($SUBJECT)"
  git log --oneline --no-decorate "$OLD..$COMMIT" | head -n 20 | sed 's/^/     /'
else
  OLD=""
  warn "The server's current commit is unknown here; files removed from the repository since then are left in place."
  echo "   Shipping: $SHORT ($SUBJECT)"
fi
if [ "$YES" != 1 ]; then
  [ -t 0 ] || die "Not on a terminal: add --yes to go ahead without asking."
  read -r -p "Promote $SHORT to $HOST? Type yes to continue: " reply
  [ "$reply" = yes ] || die "Cancelled. Nothing was changed."
fi

# ── 3. ship to a staging folder and check the settings against the new code ────
say "3/6 Copying $SHORT to the server"
STAGE=".release-$SHORT"
git archive --format=tar "$COMMIT" | rrun "rm -rf '$STAGE' && mkdir -p '$STAGE' && tar -xf - -C '$STAGE'" || die "Copying the code failed; nothing was changed."
rrun "PW_ENV_FILE='$DIR/.env' PW_DEPLOY_DIR='$DIR' bash '$STAGE/deploy/check-env.sh' $(knows --branch && printf %s "--branch '$BRANCH' --env prod")" \
  || { rrun "rm -rf '$STAGE'" || true; die "The server's settings are not ready for $SHORT (above); nothing was changed."; }

# ── 4. switch the files ─────────────────────────────────────────────────────────
say "4/6 Updating the files"
DELETED=""
[ -z "$OLD" ] || DELETED="$(git diff --name-only --diff-filter=D "$OLD" "$COMMIT" | grep -vE '(^|/)\.\.(/|$)|^/' || true)"
rrun "tar -cf - -C '$STAGE' . | tar -xf - && rm -rf '$STAGE'" || die "Updating the files failed. Run again, or see $DIR/$STAGE on the server."
if [ -n "$DELETED" ]; then
  printf '%s\n' "$DELETED" | rrun "while IFS= read -r f; do rm -f -- \"\$f\"; done" && ok "$(printf '%s\n' "$DELETED" | wc -l | tr -d ' ') file(s) removed from the repository were removed there too"
fi
ACCESS="$(rlib "env_get PW_ACCESS")"
if [ "$ACCESS" = hybrid ]; then rrun "bash deploy/hybrid.sh --refresh --no-start" | sed 's/^/   /'; fi

# ── 5. deploy ───────────────────────────────────────────────────────────────────
say "5/6 Deploying on the server (backup, build, restart, health checks; rolls back by itself on failure)"
if ! rrun "${PW_PROMOTE_DEPLOY_CMD:-bash deploy/deploy.sh --no-pull$DEPLOY_OPTS}"; then
  die "The deploy did not come up healthy and went back to the previous containers (above). The files are $SHORT; to match the running version: bash scripts/promote-to-prod.sh --to $HOST --dir $DIR --ref ${OLD:-<previous commit>} --skip-checks (add --skip-migrate-check if the new database migrations already ran and the old code works with them)"
fi
rrun "printf '%s\n' '$COMMIT' > .pointwise-commit"

# ── 6. check from here ──────────────────────────────────────────────────────────
say "6/6 Checking the address from this machine"
URL="$(rlib "env_get PW_PUBLIC_URL")"
FAILS=0
check_url() { # label url [curl options...]
  local label=$1 url=$2 code; shift 2
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$@" "$url" 2>/dev/null || true)"
  if [ "$code" = 200 ]; then ok "$label: $url answers"; else warn "$label: $url answered ${code:-nothing}"; FAILS=$((FAILS + 1)); fi
}
if [ "$ACCESS" = hybrid ]; then
  NAME="$(rlib "env_get PW_TAILSCALE_HOST")"
  LAN="$(rlib "lan_ip")"
  TSIP="$(rlib "ts_ip")"
  [ -z "$LAN" ] || check_url "Home network ($LAN)" "https://$NAME/login" --resolve "$NAME:443:$LAN"
  if [ -n "$TSIP" ]; then
    if curl -s -o /dev/null --max-time 8 --resolve "$NAME:443:$TSIP" "https://$NAME/login"; then
      check_url "Tailscale ($TSIP)" "https://$NAME/login" --resolve "$NAME:443:$TSIP"
    else warn "Tailscale ($TSIP): not reachable from this machine (is Tailscale on here?). Check from a phone on the tailnet."; fi
  fi
  if [ -n "$LAN" ]; then
    loc="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 10 "http://$LAN/" 2>/dev/null || true)"
    case "$loc" in 30[178]\ https://"$NAME"/*) ok "http://$LAN sends browsers to https://$NAME" ;; *) warn "http://$LAN answered: ${loc:-nothing} (expected a redirect to https://$NAME)"; FAILS=$((FAILS + 1)) ;; esac
    cookie="$(curl -sS -D - -o /dev/null --max-time 15 --resolve "$NAME:443:$LAN" "https://$NAME/api/auth/csrf" 2>/dev/null | grep -i '^set-cookie: __Host-next-auth.csrf-token' || true)"
    if printf '%s' "$cookie" | grep -qi 'secure'; then ok "Sign-in cookies are __Host- and Secure"; else warn "The sign-in cookie is not __Host-/Secure: $cookie"; FAILS=$((FAILS + 1)); fi
  fi
else
  check_url "Address" "$URL/login"
fi

echo
if [ "$FAILS" -gt 0 ]; then
  warn "$SHORT is deployed and healthy on the server, but $FAILS check(s) from here failed (above). docs/DEPLOYMENT_HYBRID.md, Troubleshooting."
  exit 1
fi
ok "$SHORT ($SUBJECT) is live at $URL"
