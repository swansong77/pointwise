#!/usr/bin/env bash
# Prepares a machine to become the PointWise production server: finds what earlier PointWise test installs left behind, backs
# it up and removes it, then checks Docker and Tailscale, gets the certificate for hybrid access and closes ports 80/443 to
# everything except the home network and the tailnet. macOS first (Docker Desktop, launchd, pf); Linux is supported for the
# audit and cleanup (systemd), and gets the firewall rules printed.
#
# Normally run from the development machine by scripts/server-clean-and-prep.sh, which copies it here and runs it over SSH.
#
#   bash deploy/server-prep.sh                     audit only: list what is here and what would happen; change nothing
#   bash deploy/server-prep.sh --apply             back up and remove the test leftovers (asks for each), then prepare
#   bash deploy/server-prep.sh --force             the same without asking (automation); "review" items are left alone
#
# Options
#   --dir DIR           where production PointWise lives (default /opt/pointwise; --prod-dir is the same). It is created with
#                       sudo and handed to you (chown -R). Once prepared it holds .pw-production, and from then on its Docker
#                       project, settings and jobs are protected: a later run never touches them
#   --lan-cidr CIDR     the home network allowed through the firewall (default: this machine's LAN address as a /24)
#   --backup-root DIR   where backups go; each run makes pointwise-<UTC time>/ there, mode 700, owned by you. Default: on
#                       macOS ~/.local/backups (no sudo; e.g. --backup-root /Volumes/<drive>/backups for an external drive),
#                       on Linux /var/backups (created with sudo, then handed to you)
#   --no-firewall       do not install the firewall rules
#   --firewall-off      remove the firewall rules this script installed, and stop
#   --skip-cleanup      only the preparation part
#
# What counts as a PointWise test leftover: Docker projects, containers and volumes named pointwise*, cardpointers*,
# loyaltysync*, benefitsync* or project-analysis*, or running pointwise/* images; launchd/systemd jobs labelled
# com.pointwise.* or pointing at such folders; pm2 apps of that name; reverse-proxy configs that mention PointWise.
# Never touched: Tailscale, Docker itself, production (above), and everything else ("other", only listed). Items marked
# "review" (a Caddy/nginx/Postgres/Redis service, or a proxy config that only uses PointWise's ports) are only acted on when
# you answer yes to each with --apply.
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# Docker Desktop and Homebrew live outside the PATH an SSH command gets on macOS
case ":$PATH:" in *:/usr/local/bin:*) ;; *) PATH="/usr/local/bin:$PATH" ;; esac
[ -d /opt/homebrew/bin ] && case ":$PATH:" in *:/opt/homebrew/bin:*) ;; *) PATH="/opt/homebrew/bin:$PATH" ;; esac
[ -d /Applications/Docker.app/Contents/Resources/bin ] && PATH="$PATH:/Applications/Docker.app/Contents/Resources/bin"
export PATH

PROD_DIR=/opt/pointwise APPLY=0 FORCE=0 LAN_CIDR="" BACKUP_ROOT="" FIREWALL=1 FIREWALL_OFF=0 CLEANUP=1
while [ $# -gt 0 ]; do
  case "$1" in
    --dir|--prod-dir) PROD_DIR="${2:?$1 needs a folder}"; shift 2 ;;
    --apply) APPLY=1; shift ;;
    --force) APPLY=1; FORCE=1; shift ;;
    --lan-cidr) LAN_CIDR="${2:?--lan-cidr needs a value like 192.168.1.0/24}"; shift 2 ;;
    --backup-root) BACKUP_ROOT="${2:?--backup-root needs a folder}"; shift 2 ;;
    --no-firewall) FIREWALL=0; shift ;;
    --firewall-off) FIREWALL_OFF=1; shift ;;
    --skip-cleanup) CLEANUP=0; shift ;;
    -h|--help) sed -n '2,30p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
done
PROD_DIR="${PROD_DIR%/}"
OS="$(uname -s)"
# macOS: a folder you own, so no sudo and no root-only parent folder (sudo mkdir -p /var/backups/x makes /var/backups
# root-only, mode 700, and the backup folder inside it then cannot be reached by you even when you own it)
if [ -z "$BACKUP_ROOT" ]; then
  if [ "$OS" = Darwin ]; then BACKUP_ROOT="$HOME/.local/backups"; else BACKUP_ROOT=/var/backups; fi
fi
BACKUP_ROOT="${BACKUP_ROOT%/}"
STAMP="$(date -u +%Y%m%d-%H%M%SZ)"
PF_ANCHOR_NAME="com.apple/250.PointWise"
PF_ANCHOR_FILE=/etc/pf.anchors/com.pointwise
PF_DAEMON=/Library/LaunchDaemons/com.pointwise.pf.plist
PF_LOADER=/etc/pf.anchors/com.pointwise.load.sh

# ── classification (pure functions; deploy/tests/test-server-prep.sh checks them) ──
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
# does the text name PointWise or one of its parts?
pw_named() { case "$(lower "$1")" in *pointwise*|*cardpointers*|*loyaltysync*|*benefitsync*|*project-analysis*) return 0 ;; esac; return 1; }
prod_marked() { [ -f "$PROD_DIR/.pw-production" ]; }
# a Docker Compose project: protected | test | other
classify_project() { # name working_dir images
  if prod_marked && [ "${2%/}" = "$PROD_DIR" ]; then echo protected; return; fi
  if pw_named "$1" || pw_named "$2"; then echo test; return; fi
  case " $3 " in *" pointwise/"*) echo test; return ;; esac
  echo other
}
# a container outside any Compose project
classify_container() { # name image
  case "$(lower "$2")" in *tailscale*|docker/*|moby/*) echo protected; return ;; esac
  if pw_named "$1" || pw_named "$2"; then echo test; return; fi
  echo other
}
# a launchd or systemd job: label/unit name and the text of its file
classify_job() { # label file_text
  # the system's own jobs, Docker's and Tailscale's are never listed or touched
  case "$(lower "$1")" in *tailscale*|com.docker.*|com.apple.*|*ipn*) echo other; return ;; esac
  if [ "$1" = "com.pointwise.pf" ] || [ "$1" = "pointwise-pf" ]; then echo protected; return; fi
  if pw_named "$1" || pw_named "$2"; then
    if prod_marked && case "$2" in *"$PROD_DIR/"*|*"$PROD_DIR<"*|*"$PROD_DIR "*) true ;; *) false ;; esac; then echo protected; else echo test; fi
    return
  fi
  echo other
}
# a reverse-proxy config file: test (mentions PointWise), review (uses PointWise's ports), other
classify_proxy_config() { # file_text
  if pw_named "$1"; then echo test; return; fi
  case "$1" in *:3000*|*:4000*|*:4100*|*:4200*) echo review; return ;; esac
  echo other
}
# a Homebrew/systemd service that a test setup may have used (never touched without a yes)
classify_service() { # name
  case "$(lower "$1")" in caddy|nginx|postgresql*|redis*|pm2*|mailhog) echo review ;; *) echo other ;; esac
}

# ── output ──────────────────────────────────────────────────────────────────────
ITEMS=""      # class|kind|id|description, one per line
add_item() { ITEMS="${ITEMS}$1|$2|$3|$4
"; }
section() { printf '\n\033[1m%s\033[0m\n' "$*"; }
row() { # class kind id description
  local c
  case "$1" in test) c='\033[1;33mtest     \033[0m' ;; review) c='\033[1;36mreview   \033[0m' ;; protected) c='\033[1;32mprotected\033[0m' ;; *) c='other    ' ;; esac
  printf "  $c %-10s %s\n" "$2" "$4"
}
can_sudo() { command -v sudo >/dev/null 2>&1 && { sudo -n true 2>/dev/null || [ -t 0 ]; }; }
asudo() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }

# ── backup and removal helpers ──────────────────────────────────────────────────
BK=""
backup_dir() {
  [ -z "$BK" ] || return 0
  BK="$BACKUP_ROOT/pointwise-$STAMP"
  if mkdir -p "$BK" 2>/dev/null; then :
  elif can_sudo; then
    # the root folder: created by sudo if needed, and kept reachable (755) so the folder below it can be yours
    [ -d "$BACKUP_ROOT" ] || asudo mkdir -p -m 755 "$BACKUP_ROOT"
    [ -x "$BACKUP_ROOT" ] || die "$BACKUP_ROOT is not reachable by $(id -un) (mode $(stat -f %Lp "$BACKUP_ROOT" 2>/dev/null || stat -c %a "$BACKUP_ROOT")); choose another place with --backup-root"
    asudo mkdir -p "$BK"
    asudo chown -R "$(id -un):$(id -gn)" "$BK"
  else
    BK="$HOME/.local/backups/pointwise-$STAMP"; mkdir -p "$BK"
    warn "Could not create a folder in $BACKUP_ROOT (no sudo); backups go to $BK"
  fi
  chmod 700 "$BK"
  [ -w "$BK" ] || die "The backup folder $BK is not writable by $(id -un); nothing was removed."
  say "Backups go to $BK"
}
confirm() { # question
  [ "$FORCE" = 1 ] && return 0
  [ -t 0 ] || die "Not on a terminal: use --force to act without asking."
  local r; read -r -p "  $1 [y/N] " r; case "$r" in y|Y|yes) return 0 ;; esac; return 1
}
confirm_review() {
  [ "$FORCE" = 1 ] && { echo "  skipped (review items are only acted on with a yes): $1"; return 1; }
  confirm "$1 (review: make sure nothing else uses it)"
}
volume_backup() { # volume  → BK/volume-<name>.tgz, verified
  local v=$1 img
  img="$(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -m1 -E '^(postgres|redis|alpine|busybox|caddy)' || echo alpine:3.20)"
  docker run --rm -v "$v:/v:ro" --entrypoint tar "$img" czf - -C /v . > "$BK/volume-$v.tgz" || return 1
  gzip -t "$BK/volume-$v.tgz"
}
env_backup() { # folder
  local d=$1 f
  [ -d "$d" ] || return 0
  for f in .env backend/.env frontend/.env.local; do
    [ -f "$d/$f" ] && { mkdir -p "$BK/settings$(dirname "$d/$f")"; cp -p "$d/$f" "$BK/settings$d/$f"; chmod 600 "$BK/settings$d/$f"; }
  done
  return 0
}
clean_project() { # name
  local p=$1 id user vols nets
  backup_dir
  env_backup "$(docker ps -a --filter "label=com.docker.compose.project=$p" --format '{{.Label "com.docker.compose.project.working_dir"}}' | head -n 1)"
  for id in $(docker ps -q --filter "label=com.docker.compose.project=$p"); do
    case "$(docker inspect --format '{{.Config.Image}}' "$id")" in
      postgres*|*/postgres*)
        user="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id" | sed -n 's/^POSTGRES_USER=//p' | head -n 1)"
        docker exec "$id" pg_dumpall -U "${user:-postgres}" | gzip > "$BK/postgres-$p.sql.gz" && gzip -t "$BK/postgres-$p.sql.gz" \
          || die "Could not dump the database of $p, so nothing of it was removed."
        ok "$p: database dumped ($(du -h "$BK/postgres-$p.sql.gz" | cut -f1))" ;;
    esac
  done
  docker ps -aq --filter "label=com.docker.compose.project=$p" | xargs docker rm -f >/dev/null 2>&1 || true
  ok "$p: containers removed"
  vols="$(docker volume ls -q --filter "label=com.docker.compose.project=$p")"
  for v in $vols; do
    volume_backup "$v" || die "Could not back up volume $v; it was kept."
    docker volume rm "$v" >/dev/null && ok "$p: volume $v saved and removed"
  done
  nets="$(docker network ls -q --filter "label=com.docker.compose.project=$p")"
  [ -z "$nets" ] || docker network rm $nets >/dev/null 2>&1 || true
}
clean_job() { # kind file
  local f=$1 label dom
  backup_dir
  mkdir -p "$BK/jobs"; cp -p "$f" "$BK/jobs/" 2>/dev/null || asudo cp "$f" "$BK/jobs/"
  if [ "$OS" = Darwin ]; then
    label="$(plutil -extract Label raw -o - "$f" 2>/dev/null || basename "$f" .plist)"
    case "$f" in "$HOME"/*) dom="gui/$(id -u)"; launchctl bootout "$dom/$label" >/dev/null 2>&1 || true; rm -f "$f" ;;
                 *) asudo launchctl bootout "system/$label" >/dev/null 2>&1 || true; asudo rm -f "$f" ;; esac
    ok "launchd job $label stopped and removed (copy in $BK/jobs)"
  else
    asudo systemctl disable --now "$(basename "$f")" >/dev/null 2>&1 || true
    asudo rm -f "$f"; asudo systemctl daemon-reload
    ok "systemd unit $(basename "$f") stopped and removed (copy in $BK/jobs)"
  fi
}

# ── the macOS firewall (pf) ─────────────────────────────────────────────────────
# The rules live in their own anchor, com.apple/250.PointWise: Apple's /etc/pf.conf evaluates every anchor under com.apple/
# (anchor "com.apple/*"), so /etc/pf.conf is never edited. They match only inbound TCP to ports 80 and 443; SSH (22), Docker
# Desktop's own traffic, Tailscale (UDP 41641, and everything inside the tunnel to other ports) and all outgoing traffic are
# not matched, so a remote session cannot be locked out by them.
pf_rules() { # lan_cidr
  cat <<RULES
# PointWise (deploy/server-prep.sh): the web ports (TCP 80, 443) only from this machine, the home network and the tailnet.
# Nothing else is matched: SSH (22), Tailscale itself, Docker's other ports and outgoing traffic are untouched.
table <pw_allowed> const { 127.0.0.0/8, ::1, $1, 100.64.0.0/10, fd7a:115c:a1e0::/48, fe80::/10 }
pass in quick proto tcp from <pw_allowed> to any port { 80, 443 }
block drop in quick proto tcp from any to any port { 80, 443 }
RULES
}
# the loader: run by this script (and waited for) and by the boot job. Safe to repeat.
pf_loader() {
  cat <<LOADER
#!/bin/sh
# PointWise (deploy/server-prep.sh): loads the web-port rules into pf. Run at boot by $PF_DAEMON. Safe to repeat.
PFCTL=/sbin/pfctl
# Apple's main ruleset evaluates every anchor under com.apple/. It is loaded only when it is not active: reloading the main
# ruleset can flush rules the system added at startup.
if ! \$PFCTL -sr 2>/dev/null | grep -q 'anchor "com.apple/\*"'; then \$PFCTL -f /etc/pf.conf || exit 1; fi
# pf itself: enabled (with a reference, so other users of pf do not turn it off under us)
if ! \$PFCTL -s info 2>/dev/null | grep -q 'Status: Enabled'; then \$PFCTL -E || exit 1; fi
\$PFCTL -a '$PF_ANCHOR_NAME' -f '$PF_ANCHOR_FILE'
LOADER
}
pf_daemon() {
  cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.pointwise.pf</string>
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>$PF_LOADER</string></array>
  <key>RunAtLoad</key><true/>
  <key>StandardErrorPath</key><string>/var/log/com.pointwise.pf.log</string>
</dict>
</plist>
PLIST
}
# pfctl's messages without its usual noise (ALTQ, the -f flush warning), on one line
pf_errors() { printf '%s\n' "$1" | grep -viE 'ALTQ|could result in flushing|present in the main ruleset|See /etc/pf.conf|^$|^Token|pf enabled|pf already enabled' | tr '\n' ' ' | sed 's/ *$//'; }
# what pf has loaded: enabled, the main ruleset evaluates com.apple/*, and the anchor holds both rules
pf_verify() {
  local rules info main
  info="$(asudo pfctl -s info 2>&1 || true)"
  main="$(asudo pfctl -sr 2>&1 || true)"
  rules="$(asudo pfctl -a "$PF_ANCHOR_NAME" -sr 2>&1 || true)"
  if ! printf '%s' "$info" | grep -q 'Status: Enabled'; then
    bad "pf is not enabled (sudo pfctl -s info: $(printf '%s' "$info" | grep -m1 Status || pf_errors "$info"))"; return
  fi
  if ! printf '%s' "$main" | grep -q 'anchor "com.apple/\*"'; then
    bad "pf's main ruleset does not evaluate the com.apple/* anchors, so the rules would be ignored (sudo pfctl -sr). Check /etc/pf.conf"; return
  fi
  if printf '%s' "$rules" | grep -q '^pass in quick' && printf '%s' "$rules" | grep -q '^block drop in quick'; then
    ok "Firewall: ports 80/443 only from $LAN_CIDR, the tailnet and this machine (pf anchor $PF_ANCHOR_NAME, $(printf '%s\n' "$rules" | grep -cE '^(pass|block)') rules, loaded at boot)"
    echo "  SSH (22), Tailscale and Docker's other ports are not affected. Rules: sudo pfctl -a '$PF_ANCHOR_NAME' -sr"
  else
    bad "The firewall rules are not in pf: sudo pfctl -a '$PF_ANCHOR_NAME' -sr shows: ${rules:-nothing}$( [ -s /var/log/com.pointwise.pf.log ] && printf ' (boot job log: /var/log/com.pointwise.pf.log)')"
  fi
}

[ "${PW_PREP_SOURCE_ONLY:-}" = "1" ] && return 0

# ── firewall removal (and stop) ─────────────────────────────────────────────────
if [ "$FIREWALL_OFF" = 1 ]; then
  [ "$OS" = Darwin ] || die "--firewall-off is for macOS; this script does not install rules on Linux."
  say "Removing PointWise's firewall rules"
  asudo pfctl -a "$PF_ANCHOR_NAME" -F all >/dev/null 2>&1 || true
  asudo launchctl bootout system/com.pointwise.pf >/dev/null 2>&1 || true
  asudo rm -f "$PF_DAEMON" "$PF_ANCHOR_FILE" "$PF_LOADER" /var/log/com.pointwise.pf.log
  ok "Removed. Ports 80 and 443 are open to every network this machine is on (as before)."
  exit 0
fi

echo "PointWise server preparation on $(hostname) ($OS), $(date -u '+%Y-%m-%d %H:%M UTC')"
echo "Production folder: $PROD_DIR ($(prod_marked && echo 'prepared earlier: protected' || echo 'not prepared yet'))"
[ "$APPLY" = 1 ] || echo "Mode: audit only. Nothing is changed. Run again with --apply to act on the items marked test."

# ── 1. audit ────────────────────────────────────────────────────────────────────
section "1. What is on this machine"
DOCKER=0
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then DOCKER=1; fi

if [ "$DOCKER" = 1 ]; then
  CT="$(docker ps -a --format '{{.Label "com.docker.compose.project"}}	{{.Label "com.docker.compose.project.working_dir"}}	{{.Image}}	{{.Names}}	{{.State}}' 2>/dev/null || true)"
  for p in $(printf '%s\n' "$CT" | awk -F'\t' '$1!=""{print $1}' | sort -u); do
    lines="$(printf '%s\n' "$CT" | awk -F'\t' -v p="$p" '$1==p')"
    wd="$(printf '%s\n' "$lines" | head -n 1 | cut -f2)"
    imgs="$(printf '%s\n' "$lines" | cut -f3 | sort -u | tr '\n' ' ')"
    n="$(printf '%s\n' "$lines" | grep -c . || true)"; up="$(printf '%s\n' "$lines" | awk -F'\t' '$5=="running"' | grep -c . || true)"
    add_item "$(classify_project "$p" "$wd" "$imgs")" project "$p" "Docker project $p: $n container(s), $up running, in ${wd:-?}"
  done
  printf '%s\n' "$CT" | awk -F'\t' '$1=="" && $4!=""{print $4"\t"$3"\t"$5}' | while IFS="$(printf '\t')" read -r name image state; do
    printf '%s|container|%s|container %s (%s, %s)\n' "$(classify_container "$name" "$image")" "$name" "$name" "$image" "$state"
  done > "${TMPDIR:-/tmp}/pw-prep-ct.$$"
  ITEMS="${ITEMS}$(cat "${TMPDIR:-/tmp}/pw-prep-ct.$$")
"; rm -f "${TMPDIR:-/tmp}/pw-prep-ct.$$"
  # volumes of projects that have no containers any more
  PROJECTS_WITH_CT=" $(printf '%s\n' "$CT" | awk -F'\t' '$1!=""{print $1}' | sort -u | tr '\n' ' ') "
  while IFS="$(printf '\t')" read -r vol proj; do
    [ -n "$vol" ] || continue
    case "$PROJECTS_WITH_CT" in *" $proj "*) continue ;; esac
    if [ -n "$proj" ]; then cls="$(classify_project "$proj" "" "")"; else cls="$(pw_named "$vol" && echo test || echo other)"; fi
    add_item "$cls" volume "$vol" "volume $vol (project ${proj:-none}, no containers)"
  done <<EOF
$(docker volume ls --format '{{.Name}}	{{.Label "com.docker.compose.project"}}' 2>/dev/null || true)
EOF
else
  warn "Docker is not running (or not installed), so containers and volumes were not listed."
fi

# launchd (macOS) or systemd (Linux) jobs
if [ "$OS" = Darwin ]; then
  for f in "$HOME"/Library/LaunchAgents/*.plist /Library/LaunchAgents/*.plist /Library/LaunchDaemons/*.plist; do
    [ -f "$f" ] || continue
    label="$(plutil -extract Label raw -o - "$f" 2>/dev/null || basename "$f" .plist)"
    text="$(plutil -convert xml1 -o - "$f" 2>/dev/null || cat "$f" 2>/dev/null || true)"
    cls="$(classify_job "$label" "$text")"
    [ "$cls" = other ] && continue
    add_item "$cls" launchd "$f" "launchd job $label ($f)"
  done
elif command -v systemctl >/dev/null 2>&1; then
  for f in /etc/systemd/system/*.service /etc/systemd/system/*.timer; do
    [ -f "$f" ] || continue
    unit="$(basename "$f")"
    cls="$(classify_job "${unit%.*}" "$(cat "$f" 2>/dev/null || true)")"
    [ "$cls" = other ] && continue
    add_item "$cls" systemd "$f" "systemd unit $unit"
  done
fi

# pm2 apps
if command -v pm2 >/dev/null 2>&1 && command -v node >/dev/null 2>&1; then
  pm2 jlist 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{for(const a of JSON.parse(s))console.log(a.name+"\t"+((a.pm2_env||{}).pm_cwd||""))}catch{}})' \
    | while IFS="$(printf '\t')" read -r name cwd; do
        if pw_named "$name" || pw_named "$cwd"; then echo "test|pm2|$name|pm2 app $name ($cwd)"; fi
      done > "${TMPDIR:-/tmp}/pw-prep-pm2.$$" || true
  ITEMS="${ITEMS}$(cat "${TMPDIR:-/tmp}/pw-prep-pm2.$$" 2>/dev/null)
"; rm -f "${TMPDIR:-/tmp}/pw-prep-pm2.$$"
fi

# Homebrew services (macOS) that a test setup may have used
if [ "$OS" = Darwin ] && command -v brew >/dev/null 2>&1; then
  while read -r name status _; do
    [ -n "$name" ] || continue
    case "$status" in started|scheduled) ;; *) continue ;; esac
    if [ "$(classify_service "$name")" = review ]; then add_item review brew "$name" "Homebrew service $name ($status)"; fi
  done <<EOF
$(brew services list 2>/dev/null | tail -n +2 || true)
EOF
fi

# reverse-proxy configs
for f in /opt/homebrew/etc/nginx/servers/* /usr/local/etc/nginx/servers/* /opt/homebrew/etc/nginx/nginx.conf /usr/local/etc/nginx/nginx.conf \
         /opt/homebrew/etc/Caddyfile /usr/local/etc/Caddyfile /etc/caddy/Caddyfile /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf; do
  [ -f "$f" ] || continue
  cls="$(classify_proxy_config "$(cat "$f" 2>/dev/null || true)")"
  [ "$cls" = other ] && continue
  add_item "$cls" proxy-config "$f" "reverse-proxy config $f"
done

# a settings file in the production folder before it was prepared (an earlier test install): moved into the backup, so the
# real install starts from fresh secrets
if ! prod_marked && [ -f "$PROD_DIR/.env" ]; then add_item test settings "$PROD_DIR/.env" "settings file $PROD_DIR/.env from an earlier install"; fi

# listeners on PointWise's ports (for information: who would block the install)
LISTEN=""
if command -v lsof >/dev/null 2>&1; then
  LISTEN="$(lsof +c 0 -nP -iTCP -sTCP:LISTEN 2>/dev/null | awk 'NR>1{n=split($(NF-1),a,":"); print a[n]"\t"$1}' | sort -n -u || true)"
fi

if [ -z "$(printf '%s' "$ITEMS" | tr -d '\n')" ]; then
  ok "No PointWise leftovers, nothing to review."
else
  printf '%s' "$ITEMS" | while IFS='|' read -r c k i d; do if [ -n "$c" ]; then row "$c" "$k" "$i" "$d"; fi; done
fi
echo "  Ports PointWise uses:"
any=0
for p in 80 443 3000 4000 4100 4200 5432 6379 1025 8025 5050; do
  who="$(printf '%s\n' "$LISTEN" | awk -F'\t' -v p="$p" '$1==p{print $2}' | sort -u | tr '\n' ' ')"
  [ -n "$who" ] || continue
  any=1; printf '    %-5s %s\n' "$p" "$who"
done
[ "$any" = 1 ] || echo "    none in use (as far as this user can see)"

# ── 2. back up and clean ────────────────────────────────────────────────────────
if [ "$CLEANUP" = 1 ] && [ "$APPLY" = 1 ]; then
  section "2. Backing up and removing the test leftovers"
  printf '%s' "$ITEMS" | grep -E '^(test|review)\|' > "${TMPDIR:-/tmp}/pw-prep-todo.$$" || true
  acted=0
  # the list is read on descriptor 3, so the questions read the terminal
  while IFS='|' read -r cls kind id desc <&3; do
    if [ "$cls" = review ]; then confirm_review "Remove $desc?" || continue
    else confirm "Back up and remove $desc?" || { echo "  kept: $desc"; continue; }; fi
    acted=$((acted + 1))
    case "$kind" in
      project) clean_project "$id" ;;
      container)
        backup_dir; docker inspect "$id" > "$BK/container-$id.json" 2>/dev/null || true
        docker rm -f "$id" >/dev/null && ok "container $id removed" ;;
      volume)
        backup_dir; volume_backup "$id" || die "Could not back up volume $id; it was kept."
        docker volume rm "$id" >/dev/null && ok "volume $id saved and removed" ;;
      launchd|systemd) clean_job "$id" ;;
      pm2) pm2 delete "$id" >/dev/null && pm2 save --force >/dev/null 2>&1; ok "pm2 app $id removed" ;;
      brew) brew services stop "$id" >/dev/null && ok "Homebrew service $id stopped (still installed: brew services start $id brings it back)" ;;
      proxy-config)
        backup_dir; mkdir -p "$BK/proxy"; cp -p "$id" "$BK/proxy/" 2>/dev/null || asudo cp "$id" "$BK/proxy/"
        { mv "$id" "$id.disabled-$STAMP" 2>/dev/null || asudo mv "$id" "$id.disabled-$STAMP"; } && ok "$id disabled (renamed; copy in $BK/proxy). Reload that web server." ;;
      settings)
        backup_dir; env_backup "$PROD_DIR"; rm -f "$id" && ok "$id moved into the backup (the install writes a fresh one)" ;;
    esac
  done 3< "${TMPDIR:-/tmp}/pw-prep-todo.$$"
  rm -f "${TMPDIR:-/tmp}/pw-prep-todo.$$"
  if [ -n "$BK" ]; then
    (cd "$BK" && find . -type f ! -name MANIFEST.txt -print0 | xargs -0 shasum -a 256 2>/dev/null || find . -type f ! -name MANIFEST.txt -print0 | xargs -0 sha256sum) > "$BK/MANIFEST.txt" || true
    chmod -R go-rwx "$BK"
    ok "Backup complete: $BK ($(du -sh "$BK" | cut -f1); MANIFEST.txt lists the checksums)"
  fi
  [ "$acted" -gt 0 ] || ok "Nothing was removed."
elif [ "$CLEANUP" = 1 ]; then
  n="$(printf '%s' "$ITEMS" | grep -c '^test|' || true)"
  echo; echo "  With --apply: $n item(s) marked test would be backed up to $BACKUP_ROOT/pointwise-<time>/ and removed; review items are asked about."
fi

# ── 3. prepare ──────────────────────────────────────────────────────────────────
section "3. Production readiness"
FAILS=0
bad() { printf '\033[1;31mfail\033[0m %s\n' "$*"; FAILS=$((FAILS + 1)); }

# Docker
if [ "$DOCKER" = 1 ] && docker compose version >/dev/null 2>&1; then
  ok "Docker $(docker --version | sed 's/Docker version //; s/,.*//'), Compose $(docker compose version --short)"
  if docker pull -q caddy:2.8-alpine >/dev/null 2>&1; then ok "Docker can download images in this session"
  else bad "Docker cannot download images here (over SSH on macOS this is usually the keychain: set \"credsStore\" to \"\" in ~/.docker/config.json, or sign in to the Mac once)"; fi
  if [ "$OS" = Darwin ]; then
    s="$(cat "$HOME/Library/Group Containers/group.com.docker/settings-store.json" "$HOME/Library/Group Containers/group.com.docker/settings.json" 2>/dev/null || true)"
    case "$s" in *'"AutoStart": true'*|*'"autoStart": true'*|*'"AutoStart":true'*|*'"autoStart":true'*) ok "Docker Desktop starts at login" ;;
      *) warn "Could not confirm that Docker Desktop starts at login. Check Docker Desktop → Settings → General → \"Start Docker Desktop when you sign in\"" ;; esac
  fi
else
  bad "Docker with Compose v2 is not usable (install Docker Desktop on macOS, or Docker Engine on Linux, and start it)"
fi

# (deploy/migrate.sh and scripts/promote-to-prod.sh add Docker Desktop's folder to the PATH of their SSH commands themselves)
if [ "$OS" = Darwin ]; then
  sleep_min="$(pmset -g 2>/dev/null | awk '$1=="sleep"{print $2; exit}')"
  if [ "${sleep_min:-1}" = 0 ]; then ok "The Mac never sleeps"
  else warn "The Mac sleeps after ${sleep_min:-?} minute(s), and PointWise stops with it: sudo pmset -a sleep 0 (and turn on \"Start up automatically after a power failure\")"; fi
fi

# Tailscale
TS_NAME="" LAN="$(lan_ip)" TSIP=""
if TS_NAME="$( (ts_name) 2>"${TMPDIR:-/tmp}/pw-prep-ts.$$")"; then
  TSIP="$(ts_ip)"
  ok "Tailscale: $TS_NAME ($TSIP), MagicDNS and HTTPS certificates on"
  cli="$(ts_cli)"
  if "$cli" serve status 2>/dev/null | grep -q ':443'; then warn "Tailscale serve uses port 443 here (an earlier deploy/tailscale.sh?). Hybrid access turns it off: $cli serve --https=443 off"; fi
else
  bad "Tailscale: $(sed -e $'s/\x1b\\[[0-9;]*m//g' -e 's/^fail //' "${TMPDIR:-/tmp}/pw-prep-ts.$$")"
fi
rm -f "${TMPDIR:-/tmp}/pw-prep-ts.$$"
if [ -n "$LAN" ]; then ok "LAN address: $LAN"; else bad "Could not tell this machine's LAN address"; fi
[ -n "$LAN_CIDR" ] || { [ -n "$LAN" ] && LAN_CIDR="$(printf '%s' "$LAN" | awk -F. '{print $1"."$2"."$3".0/24"}')"; }

# the production folder
if [ "$APPLY" = 1 ]; then
  if [ ! -d "$PROD_DIR" ]; then
    mkdir -p "$PROD_DIR" 2>/dev/null || { can_sudo && asudo mkdir -p "$PROD_DIR"; } || die "Could not create $PROD_DIR (run on a terminal, so sudo can ask for your password)"
  fi
  # everything in it belongs to you, so copying code, docker compose and the certificate need no sudo
  if [ ! -w "$PROD_DIR" ] || [ -n "$(find "$PROD_DIR" ! -user "$(id -un)" -print -quit 2>/dev/null)" ]; then
    { can_sudo && asudo chown -R "$(id -un):$(id -gn)" "$PROD_DIR"; } || die "$PROD_DIR is not yours and sudo is not available: sudo chown -R $(id -un):$(id -gn) $PROD_DIR"
  fi
  [ -w "$PROD_DIR" ] || die "$PROD_DIR is not writable by $(id -un)"
  if ! prod_marked; then
    printf 'PointWise production folder, prepared %s by deploy/server-prep.sh on %s\n' "$STAMP" "$(hostname)" > "$PROD_DIR/.pw-production"
    ok "$PROD_DIR is ready and marked as production (later runs protect it)"
  else ok "$PROD_DIR is the production folder"; fi
  if [ -n "$TS_NAME" ]; then
    if ts_cert "$TS_NAME" "$PROD_DIR/deploy/certs"; then ok "Certificate for $TS_NAME: valid until $(cert_expiry "$PROD_DIR/deploy/certs")"
    else bad "No certificate for $TS_NAME (above)"; fi
  fi
else
  echo "  --apply creates $PROD_DIR (owned by $(id -un)), marks it as production and gets the certificate for ${TS_NAME:-the Tailscale name}"
fi

# the firewall: ports 80 and 443 only from the home network, the tailnet and this machine
if [ "$FIREWALL" = 1 ]; then
  if [ -z "$LAN_CIDR" ]; then bad "No LAN range for the firewall (use --lan-cidr 192.168.1.0/24)"
  elif [ "$OS" = Darwin ]; then
    RULES="$(pf_rules "$LAN_CIDR")"
    if [ "$APPLY" = 1 ]; then
      can_sudo || die "Installing the firewall needs sudo. Run this on a terminal (scripts/server-clean-and-prep.sh does), or add --no-firewall."
      # 1. the rules, checked as an anchor (the context they load in) before anything is written
      tmpf="$(mktemp)"; printf '%s\n' "$RULES" > "$tmpf"
      if ! err="$(asudo pfctl -a "$PF_ANCHOR_NAME" -n -f "$tmpf" 2>&1)"; then
        rm -f "$tmpf"; die "pf rejected the rules (pfctl -a '$PF_ANCHOR_NAME' -n): $(pf_errors "$err")"
      fi
      asudo cmp -s "$tmpf" "$PF_ANCHOR_FILE" 2>/dev/null || asudo install -m 644 -o root -g wheel "$tmpf" "$PF_ANCHOR_FILE"
      rm -f "$tmpf"
      # 2. the loader (also what runs at boot), then load now and wait for it: the check below must not race a background job
      tmpl="$(mktemp)"; pf_loader > "$tmpl"
      asudo cmp -s "$tmpl" "$PF_LOADER" 2>/dev/null || asudo install -m 755 -o root -g wheel "$tmpl" "$PF_LOADER"
      rm -f "$tmpl"
      if ! err="$(asudo /bin/sh "$PF_LOADER" 2>&1)"; then
        bad "The firewall rules did not load: $(pf_errors "$err")"
      fi
      # 3. load it again at every boot
      tmpd="$(mktemp)"; pf_daemon > "$tmpd"
      if ! asudo cmp -s "$tmpd" "$PF_DAEMON" 2>/dev/null; then
        asudo install -m 644 -o root -g wheel "$tmpd" "$PF_DAEMON"
        asudo launchctl bootout system/com.pointwise.pf >/dev/null 2>&1 || true
        asudo launchctl bootstrap system "$PF_DAEMON" || bad "Could not register the boot job $PF_DAEMON (the rules are loaded now, but not after a restart)"
      fi
      rm -f "$tmpd"
      # 4. check what pf actually has
      pf_verify
    else
      echo "  --apply limits ports 80/443 to $LAN_CIDR, the tailnet (100.64.0.0/10) and this machine with pf (undo: --firewall-off)"
      echo "  SSH (22), Tailscale itself and Docker's other ports are not touched by these rules"
    fi
  else
    warn "On Linux the rules are not installed automatically (Docker's published ports bypass ufw). Apply them with:"
    echo "   sudo iptables -I DOCKER-USER -p tcp -m multiport --dports 80,443 -j DROP"
    echo "   sudo iptables -I DOCKER-USER -p tcp -m multiport --dports 80,443 -s 100.64.0.0/10 -j RETURN"
    echo "   sudo iptables -I DOCKER-USER -p tcp -m multiport --dports 80,443 -s $LAN_CIDR -j RETURN"
    echo "   (the last one inserted is checked first: home network, tailnet, then drop. Keep them across reboots with iptables-persistent.)"
  fi
fi

section "Summary"
echo "  LAN address:      ${LAN:-?}  (allowed: ${LAN_CIDR:-?})"
echo "  Tailscale:        ${TSIP:-?}  ${TS_NAME:+https://$TS_NAME}"
echo "  Production:       $PROD_DIR"
[ -z "$BK" ] || echo "  Backup:           $BK"
if [ "$FAILS" -gt 0 ]; then
  printf '\033[1;31m%s problem(s)\033[0m above must be fixed before moving PointWise here.\n' "$FAILS"; exit 1
fi
if [ "$APPLY" = 1 ]; then
  ok "Ready. Next, from the development machine: bash deploy/migrate.sh --to $(id -un)@${LAN:-this-server} --dir $PROD_DIR --hybrid --check"
else
  ok "Audit finished; nothing was changed."
fi
