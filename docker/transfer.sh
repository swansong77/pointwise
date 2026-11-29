#!/usr/bin/env bash
# Copies this machine's PointWise data to another PointWise server (dev → prod) as an encrypted backup, over SSH.
#
#   PW_PASSPHRASE='a long passphrase' bash docker/transfer.sh            DRY RUN: back up, copy, and check the copy on the server
#   PW_PASSPHRASE='a long passphrase' bash docker/transfer.sh --apply    also restore it there (REPLACES ALL DATA on the server)
#   add --env to carry the sign-in/push secrets so members stay signed in
#
# Settings go in docker/transfer.env (not committed; copy docker/transfer.env.example):
#   PROD_HOST=user@192.168.1.97        PROD_DIR=/opt/pointwise        PROD_SSH_OPTS=""   (optional, e.g. "-i ~/.ssh/key -p 2222")
# Uses key-based SSH only (no password prompts). The passphrase is sent over the SSH connection's input, never on a command line.
# The server checks the file (passphrase, checksums, version) before anything changes, restores in one transaction, makes its own
# pre-restore backup first, and rolls back on any mismatch. Secrets are re-encrypted with the server's own TOKEN_ENC_KEY.
set -euo pipefail
cd "$(dirname "$0")/.."

APPLY=0; BACKUP_ARGS=()
for a in "$@"; do
  case "$a" in
    --apply) APPLY=1 ;;
    --env) BACKUP_ARGS+=(--env) ;;
    *) echo "Unknown option: $a (use --apply, --env)" >&2; exit 2 ;;
  esac
done
die() { echo "transfer: $*" >&2; exit 1; }

SETTINGS="${PW_TRANSFER_ENV:-docker/transfer.env}"
[ -f "$SETTINGS" ] || die "Missing $SETTINGS (copy docker/transfer.env.example and fill it in)."
# plain KEY=VALUE lines only (the file is read, never run as a script)
setting() { grep -E "^$1=" "$SETTINGS" | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' || true; }
PROD_HOST=$(setting PROD_HOST); PROD_DIR=$(setting PROD_DIR); PROD_SSH_OPTS=$(setting PROD_SSH_OPTS)
: "${PROD_HOST:?Set PROD_HOST in $SETTINGS}"
: "${PROD_DIR:?Set PROD_DIR in $SETTINGS}"
: "${PW_PASSPHRASE:?Set PW_PASSPHRASE (at least 12 characters) in the environment}"
case "$PROD_HOST$PROD_DIR" in *[\ \;\&\|\$\`\"\']*) die "PROD_HOST/PROD_DIR must not contain spaces or shell characters." ;; esac

# shellcheck disable=SC2206
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=10 ${PROD_SSH_OPTS:-})
# shellcheck disable=SC2206
SCP=(scp -q -o BatchMode=yes -o ConnectTimeout=10 ${PROD_SSH_OPTS:-})

echo "1/5 Checking SSH and the PointWise folder on $PROD_HOST …"
"${SSH[@]}" "$PROD_HOST" "test -f '$PROD_DIR/deploy/restore.sh' && test -d '$PROD_DIR/backups' || mkdir -p '$PROD_DIR/backups'; test -f '$PROD_DIR/deploy/restore.sh'" \
  || die "Cannot reach $PROD_HOST with a key, or $PROD_DIR/deploy/restore.sh is missing."

echo "2/5 Backing up this machine …"
before=$(ls -1t docker/backups/*.pwbackup 2>/dev/null | head -n 1 || true)
bash docker/backup.sh ${BACKUP_ARGS[@]+"${BACKUP_ARGS[@]}"} >/dev/null
FILE=$(ls -1t docker/backups/*.pwbackup | head -n 1)
[ -n "$FILE" ] && [ "$FILE" != "$before" ] || die "No new backup file was written."
NAME=$(basename "$FILE")

echo "3/5 Copying $NAME to the server …"
"${SCP[@]}" "$FILE" "$PROD_HOST:$PROD_DIR/backups/$NAME"
local_sum=$(shasum -a 256 "$FILE" | cut -d' ' -f1)
remote_sum=$("${SSH[@]}" "$PROD_HOST" "chmod 600 '$PROD_DIR/backups/$NAME' && (sha256sum '$PROD_DIR/backups/$NAME' 2>/dev/null || shasum -a 256 '$PROD_DIR/backups/$NAME') | cut -d' ' -f1")
[ "$local_sum" = "$remote_sum" ] || die "The copy on the server does not match (checksum). Nothing was restored."

# runs on the server: the passphrase arrives on stdin
remote() { printf '%s\n' "$PW_PASSPHRASE" | "${SSH[@]}" "$PROD_HOST" "IFS= read -r PW_PASSPHRASE; export PW_PASSPHRASE; cd '$PROD_DIR' && $1"; }

echo "4/5 Checking the file on the server (passphrase, checksums, version) …"
remote ". deploy/lib.sh; check_docker; pw_compose cp 'backups/$NAME' 'backend:/var/backups/pointwise/$NAME'; pw_compose exec -T -u root backend chown node:node '/var/backups/pointwise/$NAME'; pw_compose exec -T -e PW_PASSPHRASE backend node dist/cli/pointwise-admin.js verify '$NAME'" \
  || die "The server could not verify the file. Nothing was restored."

if [ "$APPLY" -ne 1 ]; then
  echo "5/5 Dry run finished: the file is on $PROD_HOST and verified. Nothing was changed there."
  echo "    To replace the server's data with this machine's, run the same command with --apply."
  exit 0
fi

if [ -t 0 ] && [ -z "${PW_YES:-}" ]; then
  read -r -p "This REPLACES ALL DATA on $PROD_HOST with this machine's. Type yes to continue: " reply
  [ "$reply" = "yes" ] || die "Cancelled. Nothing was changed."
elif [ -z "${PW_YES:-}" ]; then
  die "Not on a terminal: set PW_YES=1 to restore without asking."
fi
echo "5/5 Restoring on the server (it makes its own backup first) …"
remote "PW_YES=1 bash deploy/restore.sh 'backups/$NAME'" || die "The restore failed on the server; it rolls back on a mismatch. Check its output above."
echo "Done: $PROD_HOST now has this machine's data."
