#!/usr/bin/env bash
# Tests for deploy/server-prep.sh: which leftovers it would remove (and, above all, which it must never touch), and that the
# default audit changes nothing. Runs on this machine without --apply: no container, job, file or firewall rule is changed.
#
#   bash deploy/tests/test-server-prep.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FAILS=0
pass() { printf ' \033[32mok\033[0m  %s\n' "$1"; }
fail() { printf ' \033[31mFAIL\033[0m %s\n' "$1"; FAILS=$((FAILS + 1)); }
is() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (got $2, expected $3)"; fi; }

# the classification functions alone
# shellcheck source=deploy/server-prep.sh
PW_PREP_SOURCE_ONLY=1 . "$ROOT/deploy/server-prep.sh"
set +e  # the script sets -e; a failing check here must not end the test run
PROD_DIR="$TMP/opt/pointwise"; mkdir -p "$PROD_DIR"

echo "Where backups go"
if [ "$(uname -s)" = Darwin ]; then
  is "on macOS, a folder you own (no sudo, no root-only /var/backups)" "$BACKUP_ROOT" "$HOME/.local/backups"
else
  is "on Linux, /var/backups" "$BACKUP_ROOT" /var/backups
fi
OUTB="$(PW_TS_NAME=x.ts.net PW_TS_IP=100.1.1.1 bash "$ROOT/deploy/server-prep.sh" --dir "$TMP/nowhere" --backup-root "$TMP/elsewhere/" 2>&1 || true)"
if printf '%s' "$OUTB" | grep -q "backed up to $TMP/elsewhere/pointwise-<time>/"; then pass "--backup-root is used as given"; else fail "--backup-root is used as given"; fi
OUTD="$(bash "$ROOT/deploy/server-prep.sh" --prod-dir "$TMP/pd" 2>&1 || true)"
if printf '%s' "$OUTD" | grep -q "Production folder: $TMP/pd"; then pass "--prod-dir is the same as --dir"; else fail "--prod-dir is the same as --dir"; fi
BK=""; BACKUP_ROOT="$TMP/bkroot"; STAMP=unit
( backup_dir >/dev/null 2>&1; [ "$(stat -f %Lp "$BK" 2>/dev/null || stat -c %a "$BK")" = 700 ] && [ -w "$BK" ] && [ "$(stat -f %Su "$BK" 2>/dev/null || stat -c %U "$BK")" = "$(id -un)" ] ) \
  && pass "the backup folder is yours, private and writable" || fail "the backup folder is yours, private and writable"
BK=""

echo "Docker projects, before the production folder is prepared"
is "the development stack is a test leftover" "$(classify_project pointwise /Users/me/cardpointers/project-analysis 'pointwise-backend')" test
is "a production stack in the folder, not yet prepared, is a test leftover" "$(classify_project pointwise-prod "$PROD_DIR" 'pointwise/backend:prod')" test
is "a project running pointwise/* images is a test leftover" "$(classify_project app /srv/app 'pointwise/frontend:prod caddy:2.8-alpine')" test
is "an unrelated project is left alone" "$(classify_project homeassistant /srv/ha 'ghcr.io/home-assistant/home-assistant')" other
touch "$PROD_DIR/.pw-production"
echo "After it is prepared"
is "production is protected" "$(classify_project pointwise-prod "$PROD_DIR" 'pointwise/backend:prod')" protected
is "production with a trailing slash is protected" "$(classify_project pointwise-prod "$PROD_DIR/" '')" protected
is "another PointWise stack is still a test leftover" "$(classify_project pointwise /Users/me/project-analysis '')" test

echo "Containers outside a project"
is "a Tailscale container is protected" "$(classify_container ts tailscale/tailscale:latest)" protected
is "a PointWise test container" "$(classify_container pointwise-old-api node:22)" test
is "anything else is left alone" "$(classify_container plex plexinc/pms-docker)" other

echo "launchd and systemd jobs"
is "Tailscale's job is never listed" "$(classify_job io.tailscale.ipn.macsys '<string>/Applications/Tailscale.app</string>')" other
is "Docker's job is never listed" "$(classify_job com.docker.vmnetd '')" other
is "Apple's jobs are never listed" "$(classify_job com.apple.something 'pointwise')" other
is "the PointWise firewall job is protected" "$(classify_job com.pointwise.pf '/sbin/pfctl')" protected
is "a test job (another folder) is a test leftover" "$(classify_job com.pointwise.deploy '<string>/Users/me/old-pointwise/deploy/deploy.sh</string>')" test
is "production's backup job is protected" "$(classify_job com.pointwise.backup "<string>$PROD_DIR/deploy/backup.sh</string>")" protected
is "a job pointing at a project-analysis folder is a test leftover" "$(classify_job local.dev.api 'cd /Users/me/project-analysis/backend && npm start')" test
is "an unrelated job is left alone" "$(classify_job homebrew.mxcl.postgresql@16 '/opt/homebrew/opt/postgresql@16/bin/postgres')" other

echo "Reverse-proxy configs and services"
is "a config that mentions PointWise is a test leftover" "$(classify_proxy_config 'server_name pointwise.local; proxy_pass http://127.0.0.1:3000;')" test
is "a config that only uses PointWise's ports is for review" "$(classify_proxy_config 'proxy_pass http://127.0.0.1:4000;')" review
is "an unrelated config is left alone" "$(classify_proxy_config 'proxy_pass http://127.0.0.1:8123;')" other
is "a Caddy service is for review" "$(classify_service caddy)" review
is "a Postgres service is for review" "$(classify_service postgresql@16)" review
is "an unrelated service is left alone" "$(classify_service syncthing)" other

echo "The macOS firewall (pf)"
R="$(pf_rules 192.168.1.0/24)"
if printf '%s' "$R" | grep -q '192.168.1.0/24' && printf '%s' "$R" | grep -q '100.64.0.0/10'; then pass "the home network and the tailnet are allowed"; else fail "the home network and the tailnet are allowed"; fi
if [ "$(printf '%s\n' "$R" | grep -E '^(pass|block)' | grep -vc 'port { 80, 443 }')" = 0 ]; then pass "every rule is limited to ports 80 and 443 (SSH and the rest untouched)"; else fail "every rule is limited to ports 80 and 443 (SSH and the rest untouched)"; fi
if printf '%s' "$R" | grep -q '^pass in quick' && [ "$(printf '%s\n' "$R" | grep -nE '^(pass|block)' | head -n 1 | cut -d: -f2 | cut -c1-4)" = pass ]; then pass "the allow rule comes before the block"; else fail "the allow rule comes before the block"; fi
if [ "$(uname -s)" = Darwin ]; then
  printf '%s\n' "$R" > "$TMP/pf.rules"
  if /sbin/pfctl -a 'com.apple/250.PointWise' -n -f "$TMP/pf.rules" >/dev/null 2>&1; then pass "pfctl accepts them as an anchor"; else fail "pfctl accepts them as an anchor"; fi
fi
L="$(pf_loader)"
if printf '%s' "$L" | sh -n 2>/dev/null; then pass "the loader is valid sh"; else fail "the loader is valid sh"; fi
if printf '%s' "$L" | grep -q 'grep -q .anchor "com.apple/' && printf '%s' "$L" | grep -q "Status: Enabled"; then pass "the loader only reloads pf.conf or enables pf when needed"; else fail "the loader only reloads pf.conf or enables pf when needed"; fi
if printf '%s' "$(pf_daemon)" | plutil -lint - >/dev/null 2>&1 || ! command -v plutil >/dev/null; then pass "the boot job is a valid plist that runs the loader"; else fail "the boot job is a valid plist that runs the loader"; fi
E="$(pf_errors "$(printf 'No ALTQ support in kernel\nALTQ related functions disabled\npfctl: Use of -f option, could result in flushing of rules\npresent in the main ruleset added by the system at startup.\nSee /etc/pf.conf for further details.\n/etc/pf.anchors/com.pointwise:3: syntax error')")"
is "pfctl errors are shown without its usual noise" "$E" "/etc/pf.anchors/com.pointwise:3: syntax error"

echo "The audit changes nothing"
AUD="$TMP/fresh/opt/pointwise"
OUT="$(PW_TS_NAME=home-server.tail1234.ts.net PW_TS_IP=100.101.102.103 bash "$ROOT/deploy/server-prep.sh" --dir "$AUD" --backup-root "$TMP/backups" 2>&1)"
if [ ! -e "$AUD" ]; then pass "the production folder was not created"; else fail "the production folder was not created"; fi
if [ ! -e "$TMP/backups" ]; then pass "no backup folder was made"; else fail "no backup folder was made"; fi
if printf '%s' "$OUT" | grep -q 'Audit finished; nothing was changed\|problem(s) above'; then pass "it reports an audit"; else fail "it reports an audit"; fi
if printf '%s' "$OUT" | grep -q 'Mode: audit only'; then pass "it says it is only an audit"; else fail "it says it is only an audit"; fi
if ! printf '%s' "$OUT" | grep -qE ' ok .*(removed|saved and)'; then pass "nothing was removed"; else fail "nothing was removed"; fi
if [ "$(uname -s)" = Darwin ]; then
  if [ ! -f /Library/LaunchDaemons/com.pointwise.pf.plist ] || grep -q pointwise /Library/LaunchDaemons/com.pointwise.pf.plist; then pass "no firewall change without --apply"; else fail "no firewall change without --apply"; fi
fi
OUTF="$(bash "$ROOT/deploy/server-prep.sh" --bogus 2>&1 || true)"
if printf '%s' "$OUTF" | grep -q 'Unknown option'; then pass "an unknown option stops it"; else fail "an unknown option stops it"; fi

echo "Backing up and removing a test project (a throwaway Docker project, pwpreptest)"
PT="$TMP/pwpreptest"; mkdir -p "$PT"
cat > "$PT/compose.yml" <<'YML'
name: pwpreptest
services:
  postgres:
    image: postgres:16.4-alpine
    environment: { POSTGRES_USER: pointwise, POSTGRES_PASSWORD: testonly, POSTGRES_DB: pointwise }
    volumes: [pgdata:/var/lib/postgresql/data]
    # over TCP: during its first start the image runs a setup server on the socket only
    healthcheck: { test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "pointwise"], interval: 1s, retries: 60 }
volumes:
  pgdata:
YML
printf 'POSTGRES_PASSWORD=testonly\n' > "$PT/.env"
if docker compose -f "$PT/compose.yml" up -d --wait >/dev/null 2>&1; then
  docker compose -f "$PT/compose.yml" exec -T postgres psql -U pointwise -d pointwise -c "create table marker(v text); insert into marker values ('kept-in-backup')" >/dev/null
  FORCE=1 BACKUP_ROOT="$TMP/bk" STAMP=test BK=""
  ( clean_project pwpreptest ) > "$TMP/clean.log" 2>&1; rc=$?
  B="$TMP/bk/pointwise-test"
  is "it finished" "$rc" 0
  if [ -z "$(docker ps -aq --filter label=com.docker.compose.project=pwpreptest)" ]; then pass "its containers are gone"; else fail "its containers are gone"; fi
  if [ -z "$(docker volume ls -q --filter label=com.docker.compose.project=pwpreptest)" ]; then pass "its volume is gone"; else fail "its volume is gone"; fi
  if gzip -dc "$B/postgres-pwpreptest.sql.gz" 2>/dev/null | grep -q kept-in-backup; then pass "the database dump holds the data"; else fail "the database dump holds the data"; fi
  if tar -tzf "$B/volume-pwpreptest_pgdata.tgz" 2>/dev/null | grep -q PG_VERSION; then pass "the volume archive holds the data folder"; else fail "the volume archive holds the data folder"; fi
  # (saved under the folder's real path, which Docker records: /private/var/... on macOS)
  if find "$B/settings" -path '*pwpreptest/.env' 2>/dev/null | grep -q .; then pass "its settings file was copied"; else fail "its settings file was copied"; fi
  is "the backup folder is private" "$(stat -f %Lp "$B" 2>/dev/null || stat -c %a "$B")" 700
  if [ -f "$PT/.env" ] && [ -f "$PT/compose.yml" ]; then pass "its folder itself is left as it was"; else fail "its folder itself is left as it was"; fi
  if [ -n "$(docker ps -q --filter label=com.docker.compose.project=pointwise 2>/dev/null)" ] || ! docker ps -aq --filter label=com.docker.compose.project=pointwise | grep -q .; then pass "other projects were not touched"; else fail "other projects were not touched"; fi
else
  fail "could not start the throwaway project (docker compose up)"
fi
docker compose -f "$PT/compose.yml" down -v >/dev/null 2>&1 || true

echo
if [ "$FAILS" -eq 0 ]; then echo "All tests passed."; else echo "$FAILS test(s) failed."; exit 1; fi
