#!/usr/bin/env bash
# Tests for the TZ setting: a fresh install defaults to America/New_York, --timezone and PW_TIMEZONE choose another zone,
# abbreviations such as EDT and unknown names are refused, an older install gets the default on its next deploy without an
# existing value being changed, and both compose files give TZ to the app services but not to the database.
# Uses throwaway settings files only; needs Docker (for `compose config`) and openssl.
#
#   bash deploy/tests/test-timezone.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FAILS=0
pass() { printf ' \033[32mok\033[0m  %s\n' "$1"; }
fail() { printf ' \033[31mFAIL\033[0m %s\n' "$1"; FAILS=$((FAILS + 1)); }
check() { if eval "$2"; then pass "$1"; else fail "$1"; fi; }
val() { grep -E "^$2=" "$1" | tail -n 1 | cut -d= -f2-; }
install() { PW_ENV_FILE="$1" COMPOSE_PROJECT_NAME=pwtztest PW_PUBLIC_URL=http://192.168.1.20 bash "$ROOT/deploy/install.sh" --yes --no-start "${@:2}" >"$1.log" 2>&1; }

# 1. names
lib() { PW_ENV_FILE="$TMP/none.env" bash -c ". '$ROOT/deploy/lib.sh'; $1"; }
for z in America/New_York America/Chicago America/Los_Angeles America/Indiana/Indianapolis Europe/London UTC; do
  check "$z is a time zone" 'lib "valid_tz $z"'
done
for z in EDT EST NewYork New_York America/Nowhere "America/New York" '../etc/passwd' ''; do
  check "'$z' is refused" '! lib "valid_tz \"$z\""'
done

# 2. a fresh install
F="$TMP/fresh.env"
install "$F"
check "install --no-start succeeds" 'grep -q "Not starting" "$F.log"'
check "the default is America/New_York" '[ "$(val "$F" TZ)" = "America/New_York" ]'
check "the installer says which time zone it set" 'grep -q "time zone America/New_York" "$F.log"'

C="$TMP/chicago.env"
install "$C" --timezone America/Chicago
check "--timezone chooses the zone" '[ "$(val "$C" TZ)" = "America/Chicago" ]'
P="$TMP/env-var.env"
PW_TIMEZONE=Europe/London install "$P"
check "PW_TIMEZONE chooses the zone" '[ "$(val "$P" TZ)" = "Europe/London" ]'
B="$TMP/bad.env"
install "$B" --timezone EDT
check "--timezone EDT is refused with a hint" '! grep -q "Not starting" "$B.log" && grep -q "Unknown time zone: EDT" "$B.log"'

# 3. the compose files
CFG="$(docker compose --project-directory "$ROOT" --env-file "$C" -f "$ROOT/docker-compose.prod.yml" config --format json 2>/dev/null)"
tz_of() { python3 -I -c 'import json,sys; print(json.load(sys.stdin)["services"][sys.argv[1]].get("environment",{}).get("TZ",""))' "$1" <<<"$CFG"; }
for s in backend worker scheduler notification-service frontend loyaltysync loyaltysync-worker benefitsync benefitsync-worker; do
  check "production $s runs on TZ" '[ "$(tz_of $s)" = "America/Chicago" ]'
done
check "production postgres stays on UTC (no TZ)" '[ -z "$(tz_of postgres)" ]'
DEV="$(cd "$ROOT" && env -u TZ docker compose -f docker-compose.yml --env-file /dev/null config --format json 2>/dev/null)"
check "the local stack defaults to America/New_York" 'python3 -I -c "import json,sys; e=json.load(sys.stdin)[\"services\"]; sys.exit(0 if all(e[s][\"environment\"][\"TZ\"]==\"America/New_York\" for s in (\"backend\",\"frontend\",\"loyaltysync\",\"benefitsync\")) and \"TZ\" not in (e[\"postgres\"].get(\"environment\") or {}) else 1)" <<<"$DEV"'

# 4. an install from before the setting: deploy adds the default; an existing value is kept, a broken one stops the deploy
O="$TMP/old.env"
grep -v '^TZ=' "$F" | grep -v '^# ── Time zone' > "$O"
PW_ENV_FILE="$O" bash -c ". '$ROOT/deploy/lib.sh'; ensure_timezone" >/dev/null 2>&1
check "an older install gets America/New_York" '[ "$(val "$O" TZ)" = "America/New_York" ]'
cp "$C" "$TMP/keep.env"
PW_ENV_FILE="$TMP/keep.env" bash -c ". '$ROOT/deploy/lib.sh'; ensure_timezone" >/dev/null 2>&1
check "an existing time zone is kept" '[ "$(val "$TMP/keep.env" TZ)" = "America/Chicago" ] && cmp -s "$C" "$TMP/keep.env"'
sed 's#^TZ=.*#TZ=EDT#' "$F" > "$TMP/broken.env"
check "a TZ that is not a zone name stops the deploy" '! PW_ENV_FILE="$TMP/broken.env" bash -c ". \"$ROOT/deploy/lib.sh\"; ensure_timezone" >/dev/null 2>&1'

echo
[ "$FAILS" = "0" ] && echo "All tests passed." || { echo "$FAILS test(s) failed."; exit 1; }
