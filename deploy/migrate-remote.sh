#!/usr/bin/env bash
# The server half of deploy/migrate.sh. It runs on the NEW server, in the PointWise folder; deploy/migrate.sh calls it over SSH.
# Secrets always arrive on standard input as KEY=VALUE lines, never on a command line.
#
#   bash deploy/migrate-remote.sh state                         what is here: "empty", "installed" or "has-data" (+ the address)
#   bash deploy/migrate-remote.sh settings [install options]    stdin: settings to carry over. Writes .env (fresh secrets) via install.sh
#   bash deploy/migrate-remote.sh build                         builds (or pulls) the images; nothing is started
#   bash deploy/migrate-remote.sh import <folder> [--replace]   stdin: the transfer passphrase and the old service keys.
#                                                               Restores the three databases, moves the sync services to this
#                                                               server's keys, starts everything and checks it
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

CMD="${1:-}"; shift || true

# KEY=VALUE lines from stdin into the variables named in $@ (anything else is ignored)
read_stdin_vars() {
  local line k
  while IFS= read -r line || [ -n "$line" ]; do
    k="${line%%=*}"
    for want in "$@"; do if [ "$k" = "$want" ]; then export "$k=${line#*=}"; fi; done
  done
  return 0
}

pg() { pw_compose exec -T postgres sh -c "$1"; }
psql_q() { pg "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d '$1' -Atc \"$2\""; }


members_here() {
  # number of PointWise accounts in this server's database (0 when there is no database yet)
  local id
  id="$(pw_compose ps -q --status running postgres 2>/dev/null || true)"
  [ -n "$id" ] || { echo 0; return; }
  psql_q pointwise "select count(*) from \\\"User\\\"" 2>/dev/null || echo 0
}

case "$CMD" in
  state)
    if [ ! -f "$PW_ENV_FILE" ]; then echo "state=empty"; exit 0; fi
    n="$(members_here)"
    if [ "${n:-0}" -gt 0 ] 2>/dev/null; then echo "state=has-data members=$n"; else echo "state=installed"; fi
    echo "url=$(env_get PW_PUBLIC_URL)"
    ;;

  settings)
    check_docker
    need openssl "Install it with your package manager (apt install openssl)."
    CARRY_FILE="$(mktemp)"; chmod 600 "$CARRY_FILE"
    trap 'rm -f "$CARRY_FILE"' EXIT
    cat > "$CARRY_FILE"
    # the installer writes .env with fresh secrets (or keeps the one that is here), checks it, and starts nothing
    bash "$PW_ROOT/deploy/install.sh" --no-start --yes "$@" >/dev/null
    n=0
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in ''|\#*) continue ;; esac
      env_set "${line%%=*}" "${line#*=}"
      n=$((n + 1))
    done < "$CARRY_FILE"
    chmod 600 "$PW_ENV_FILE"
    pw_compose config -q || die "The settings are not valid (see the message above)."
    ok "Settings written: $n carried over, fresh secrets for this server, address $(env_get PW_PUBLIC_URL), time zone $(env_get TZ)"
    ;;

  build)
    check_docker
    if [ -n "$(env_get PW_BACKEND_IMAGE)" ]; then pw_compose pull; else pw_compose build; fi
    ok "Images are ready"
    ;;

  import)
    DIR="${1:?usage: import <folder> [--replace]}"; shift
    REPLACE=0; [ "${1:-}" = "--replace" ] && REPLACE=1
    check_docker
    read_stdin_vars TRANSFER_PASSPHRASE LS_OLD_MASTER_KEY LS_OLD_TENANT_KEY LS_OLD_ADMIN_KEY BS_OLD_MASTER_KEY BS_OLD_TENANT_KEY BS_OLD_ADMIN_KEY
    : "${TRANSFER_PASSPHRASE:?the transfer passphrase was not given on stdin}"
    for f in pointwise.pwbackup loyaltysync.dump.enc benefitsync.dump.enc counts.txt; do [ -f "$DIR/$f" ] || die "$DIR/$f is missing"; done
    cleanup() { rm -rf "$DIR"; }
    trap cleanup EXIT

    say "Starting the database"
    pw_compose up -d postgres redis >/dev/null 2>&1
    wait_healthy postgres 120 || die "The database did not become healthy. See: docker compose -f docker-compose.prod.yml logs postgres"
    n="$(members_here)"
    if [ "${n:-0}" -gt 0 ] 2>/dev/null && [ "$REPLACE" != "1" ]; then
      die "This server already has $n PointWise account(s). Nothing was changed. Use --replace to overwrite them."
    fi
    # nothing may write while the databases are replaced
    pw_compose stop backend worker scheduler notification-service loyaltysync loyaltysync-worker benefitsync benefitsync-worker frontend caddy >/dev/null 2>&1 || true

    for db in loyaltysync benefitsync; do
      say "Restoring $db"
      pg "dropdb -U \"\$POSTGRES_USER\" --if-exists --force $db && createdb -U \"\$POSTGRES_USER\" -O \"\$POSTGRES_USER\" $db"
      TRANSFER_PASSPHRASE="$TRANSFER_PASSPHRASE" openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:TRANSFER_PASSPHRASE -in "$DIR/$db.dump.enc" \
        | pw_compose exec -T postgres sh -c "pg_restore -U \"\$POSTGRES_USER\" -d $db --no-owner --no-acl --exit-on-error" \
        || die "$db could not be restored (see above). The server's other data was not changed."
      got="$(psql_q "$db" "$PW_COUNT_SQL")"
      want="$(sed -n "/^# $db\$/,/^# /p" "$DIR/counts.txt" | grep -v '^#')"
      [ "$got" = "$want" ] || { diff <(printf '%s\n' "$want") <(printf '%s\n' "$got") >&2 || true; die "$db: the row counts differ from the old machine's (above: < old, > here)."; }
      ok "$db: $(printf '%s\n' "$got" | wc -l | tr -d ' ') tables, every row count matches the old machine"
    done

    # the sync services: from the old machine's keys to this server's (members keep their connections)
    for svc in loyaltysync benefitsync; do
      if [ "$svc" = loyaltysync ]; then P=LS; else P=BS; fi
      eval "REKEY_OLD_MASTER_KEY=\${${P}_OLD_MASTER_KEY:-}; REKEY_OLD_TENANT_KEY=\${${P}_OLD_TENANT_KEY:-}; REKEY_OLD_ADMIN_KEY=\${${P}_OLD_ADMIN_KEY:-}"
      export REKEY_OLD_MASTER_KEY REKEY_OLD_TENANT_KEY REKEY_OLD_ADMIN_KEY
      [ -n "$REKEY_OLD_MASTER_KEY" ] || die "The old $P master key was not given; $svc's saved connections could not be opened here."
      out="$(pw_compose run --rm --no-deps -T -e REKEY_OLD_MASTER_KEY -e REKEY_OLD_TENANT_KEY -e REKEY_OLD_ADMIN_KEY "$svc" node dist/platform/cli/rekey.js "$P" 2>&1)" \
        || die "$svc: moving to this server's keys failed: $(printf '%s' "$out" | tail -n 3)"
      ok "$svc keys: $(printf '%s' "$out" | tail -n 1)"
    done
    unset REKEY_OLD_MASTER_KEY REKEY_OLD_TENANT_KEY REKEY_OLD_ADMIN_KEY

    say "Restoring PointWise (accounts, wallets, history, settings)"
    pw_compose up -d backend >/dev/null 2>&1
    wait_healthy backend 300 || die "The API did not become healthy. See: docker compose -f docker-compose.prod.yml logs backend"
    PW_PASSPHRASE="$TRANSFER_PASSPHRASE" PW_YES=1 bash "$PW_ROOT/deploy/restore.sh" "$DIR/pointwise.pwbackup" \
      || die "The PointWise restore failed; it rolls back on a mismatch. See its output above."
    pw_compose exec -T -u root backend rm -f /var/backups/pointwise/pointwise.pwbackup >/dev/null 2>&1 || true

    say "Starting everything"
    prepare_ports
    pw_compose up -d >/dev/null 2>&1
    wait_healthy backend 300 || die "The API did not become healthy. See: docker compose -f docker-compose.prod.yml logs backend"
    wait_healthy frontend 180 || die "The web app did not become healthy. See: docker compose -f docker-compose.prod.yml logs frontend"
    wait_healthy loyaltysync 180 || die "LoyaltySync did not become healthy. See: docker compose -f docker-compose.prod.yml logs loyaltysync"
    wait_healthy benefitsync 180 || die "BenefitSync did not become healthy. See: docker compose -f docker-compose.prod.yml logs benefitsync"
    wait_healthy caddy 60 || die "The web server did not start. See: docker compose -f docker-compose.prod.yml logs caddy"
    if [ "$(env_get PW_ACCESS)" = "tailscale" ]; then ts_serve "$(env_get PW_HTTP_PORT)"; fi

    say "Checking"
    # each sync service knows PointWise by its new key (a bad key answers 401)
    for svc in loyaltysync benefitsync; do
      if [ "$svc" = loyaltysync ]; then K=LOYALTYSYNC_API_KEY; PORT=4100; else K=BENEFITSYNC_API_KEY; PORT=4200; fi
      code="$(PW_KEY="$(env_get "$K")" pw_compose exec -T -e PW_KEY "$svc" node -e "fetch('http://127.0.0.1:$PORT/v1/providers',{headers:{authorization:'Bearer '+process.env.PW_KEY}}).then(r=>console.log(r.status)).catch(()=>console.log(0))" 2>/dev/null | tail -n 1)"
      [ "$code" = "200" ] || die "$svc does not accept PointWise's new key (HTTP $code)."
      ok "$svc accepts PointWise's key"
    done
    URL="$(env_get PW_PUBLIC_URL)"
    if command -v curl >/dev/null 2>&1; then
      if curl -fsSk --max-time 20 -o /dev/null "$URL/login"; then ok "$URL/login answers"; else warn "$URL/login did not answer from this server (DNS, firewall, or a certificate still being issued?). The containers are healthy."; fi
    fi
    echo "members=$(members_here)"
    echo "url=$URL"
    ;;

  *) sed -n '2,11p' "$0"; exit 2 ;;
esac
