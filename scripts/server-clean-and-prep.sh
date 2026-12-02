#!/usr/bin/env bash
# Run from the development machine: audits the future production server, backs up and removes what earlier PointWise test
# installs left there, and prepares it for hybrid access (one https name on the home network and through Tailscale).
# The work happens in deploy/server-prep.sh, which this copies to the server (~/.pointwise-prep) and runs over SSH with a
# terminal, so sudo and the questions work. docs/DEPLOYMENT_HYBRID.md.
#
#   bash scripts/server-clean-and-prep.sh --to you@192.168.1.20                 audit only: list, change nothing
#   bash scripts/server-clean-and-prep.sh --to you@192.168.1.20 --apply         back up + remove leftovers (asks), then prepare
#   bash scripts/server-clean-and-prep.sh --to you@192.168.1.20 --force         the same without asking
#
# Options (the rest are passed to deploy/server-prep.sh: --lan-cidr, --backup-root, --no-firewall, --firewall-off,
# --skip-cleanup; see bash deploy/server-prep.sh --help)
#   --to USER@HOST     the server (key-based SSH: ssh-copy-id USER@HOST once)
#   --dir DIR          where production PointWise goes there (default /opt/pointwise; --prod-dir is the same)
#   --ssh-opts "..."   extra ssh/scp options, e.g. "-i ~/.ssh/id_ed25519 -p 2222"
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m ok\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31mfail\033[0m %s\n' "$*" >&2; exit 1; }

HOST="" DIR=/opt/pointwise SSH_OPTS="" PASS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --to) HOST="${2:?--to needs USER@HOST}"; shift 2 ;;
    --dir|--prod-dir) DIR="${2:?$1 needs a folder}"; shift 2 ;;
    --ssh-opts) SSH_OPTS="${2:-}"; shift 2 ;;
    --lan-cidr|--backup-root) PASS+=("$1" "${2:?$1 needs a value}"); shift 2 ;;
    --apply|--force|--no-firewall|--firewall-off|--skip-cleanup) PASS+=("$1"); shift ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
done
[ -n "$HOST" ] || die "Say which server: --to user@192.168.1.20 (try --help)"
for v in "$HOST" "$DIR" ${PASS[@]+"${PASS[@]}"}; do
  case "$v" in *[\ \;\&\|\$\`\"\'\\]*) die "Options must not contain spaces, quotes or shell characters: $v" ;; esac
done

# shellcheck disable=SC2206
SSH=(ssh -o ConnectTimeout=15 -o ServerAliveInterval=30 ${SSH_OPTS})
# shellcheck disable=SC2206
SCP=(scp -q -o BatchMode=yes -o ConnectTimeout=15 ${SSH_OPTS})

say "Connecting to $HOST"
if ! out="$("${SSH[@]}" -o BatchMode=yes "$HOST" 'uname -s' 2>&1)"; then
  case "$out" in
    *"Connection refused"*) die "SSH is off on ${HOST#*@}. On that Mac: System Settings → General → Sharing → Remote Login on (Linux: sudo apt install openssh-server). Then: ssh-copy-id $HOST" ;;
    *"Permission denied"*) die "The server does not accept this machine's SSH key yet. Run once: ssh-copy-id $HOST" ;;
    *) die "Cannot reach $HOST: $out" ;;
  esac
fi
ok "Reached $HOST ($out)"

say "Copying the preparation script"
"${SSH[@]}" -o BatchMode=yes "$HOST" 'mkdir -p ~/.pointwise-prep/deploy && chmod 700 ~/.pointwise-prep'
"${SCP[@]}" "$ROOT/deploy/server-prep.sh" "$ROOT/deploy/lib.sh" "$HOST:.pointwise-prep/deploy/"

# --apply/--force need sudo there (the production folder, the firewall), and sudo asks for the password on a terminal
case " ${PASS[*]+${PASS[*]}} " in
  *" --apply "*|*" --force "*) [ -t 0 ] && [ -t 1 ] || die "Run this from a terminal: on the server, sudo asks for your password (ssh -t passes the terminal through)." ;;
esac

say "Running it on $HOST"
# -t: a terminal, for sudo's password and the questions
"${SSH[@]}" -t "$HOST" "bash ~/.pointwise-prep/deploy/server-prep.sh --dir '$DIR' ${PASS[*]+${PASS[*]}}"
