# Shared helpers for scripts/*.sh (development tooling). Works with the bash that ships with macOS (3.2).
# shellcheck shell=bash

PW_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# the npm packages, in the order they build on each other
PW_PACKAGES="backend frontend sync-platform loyaltysync benefitsync sync-runner"
# the Node.js major version the Docker images use (.nvmrc)
PW_NODE_MAJOR="$(tr -dc '0-9' < "$PW_ROOT/.nvmrc" 2>/dev/null || true)"; PW_NODE_MAJOR="${PW_NODE_MAJOR:-22}"

if [ -t 1 ]; then C_B='\033[1;34m' C_G='\033[1;32m' C_Y='\033[1;33m' C_R='\033[1;31m' C_0='\033[0m'; else C_B='' C_G='' C_Y='' C_R='' C_0=''; fi
say()  { printf "${C_B}==>${C_0} %s\n" "$*"; }
ok()   { printf "${C_G} ok${C_0} %s\n" "$*"; }
warn() { printf "${C_Y}warn${C_0} %s\n" "$*" >&2; }
die()  { printf "${C_R}fail${C_0} %s\n" "$*" >&2; exit 1; }

# KEY=VALUE files (.env, backend/.env, frontend/.env.local): the last uncommented value, quotes removed
file_get() { [ -f "$1" ] || return 0; grep -E "^$2=" "$1" | tail -n 1 | cut -d= -f2- | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/" || true; }
# sets KEY=VALUE in place (adds it when missing); keeps the file's mode
file_set() {
  local tmp; tmp="$(mktemp)"
  KEY="$2" VAL="$3" awk 'BEGIN{k=ENVIRON["KEY"]; v=ENVIRON["VAL"]; d=0} $0 ~ "^" k "=" {print k "=" v; d=1; next} {print} END{if(!d) print k "=" v}' "$1" > "$tmp"
  cat "$tmp" > "$1"; rm -f "$tmp"
}
rand_hex() { openssl rand -hex "${1:-32}"; }
sync_key() { printf 'lsk_%s_%s' "$1$(openssl rand -hex 4)" "$(openssl rand -hex 24)"; }

# package installs: setup.sh records the checksum of package-lock.json it installed from in node_modules/.pw-lock.sha256
lock_sha() { (cd "$PW_ROOT/$1" && { shasum -a 256 package-lock.json 2>/dev/null || sha256sum package-lock.json; } | cut -d' ' -f1); }
# installed (from the current lockfile): yes, stale (installed from another lockfile), unknown (no record, but npm sees a
# complete install), no
install_state() {
  local p="$PW_ROOT/$1"
  [ -d "$p/node_modules" ] || { echo no; return; }
  if [ -f "$p/node_modules/.pw-lock.sha256" ]; then
    if [ "$(cat "$p/node_modules/.pw-lock.sha256")" = "$(lock_sha "$1")" ]; then echo yes; else echo stale; fi
  elif (cd "$p" && npm ls --depth=0 >/dev/null 2>&1); then echo unknown
  else echo stale; fi
}
mark_installed() { lock_sha "$1" > "$PW_ROOT/$1/node_modules/.pw-lock.sha256"; }

# runs a command, stopping it (and its children) after N seconds; returns 124 then. macOS has no timeout(1)
kill_tree() { local c; for c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$c"; done; kill "$1" 2>/dev/null || true; }
run_with_timeout() {
  local secs=$1 n=0 pid; shift
  "$@" & pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$n" -ge "$secs" ]; then kill_tree "$pid"; wait "$pid" 2>/dev/null || true; return 124; fi
    sleep 1; n=$((n + 1))
  done
  wait "$pid"
}

node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

dc() { (cd "$PW_ROOT" && docker compose "$@"); }
# health of a compose service: healthy, running, exited, missing, ...
svc_state() {
  local id; id="$(dc ps -q "$1" 2>/dev/null | head -n 1)"
  [ -n "$id" ] || { echo missing; return; }
  docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo missing
}
wait_healthy() {
  local svc=$1 limit=${2:-120} waited=0 s
  while [ "$waited" -lt "$limit" ]; do
    s="$(svc_state "$svc")"
    case "$s" in healthy) return 0 ;; exited|dead) return 1 ;; esac
    sleep 2; waited=$((waited + 2))
  done
  return 1
}
# true when the local development database already holds data (its Docker volume exists)
has_local_db() { docker volume ls -q 2>/dev/null | grep -qx 'pointwise_pgdata'; }
psql_dev() { dc exec -T postgres psql -v ON_ERROR_STOP=1 -U pointwise -d "$1" -Atc "$2"; }
