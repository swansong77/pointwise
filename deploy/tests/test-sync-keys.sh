#!/usr/bin/env bash
# Tests for the LoyaltySync / BenefitSync keys in the deploy scripts: a fresh install gets every key, an older install gets the
# missing ones on its next deploy, existing values (above all the master keys) are never changed, and the production compose
# file wires them to both sides. Uses throwaway settings files only; needs Docker (for `compose config`) and openssl.
#
#   bash deploy/tests/test-sync-keys.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FAILS=0
pass() { printf ' \033[32mok\033[0m  %s\n' "$1"; }
fail() { printf ' \033[31mFAIL\033[0m %s\n' "$1"; FAILS=$((FAILS + 1)); }
check() { if eval "$2"; then pass "$1"; else fail "$1"; fi; }
KEYS="LS_MASTER_KEY BS_MASTER_KEY LS_ADMIN_KEY BS_ADMIN_KEY LOYALTYSYNC_API_KEY LOYALTYSYNC_WEBHOOK_SECRET BENEFITSYNC_API_KEY BENEFITSYNC_WEBHOOK_SECRET"
val() { grep -E "^$2=" "$1" | tail -n 1 | cut -d= -f2-; }

# 1. a fresh install
F="$TMP/fresh.env"
PW_ENV_FILE="$F" COMPOSE_PROJECT_NAME=pwsynctest PW_PUBLIC_URL=http://192.168.1.20 bash "$ROOT/deploy/install.sh" --yes --no-start >"$TMP/install.log" 2>&1
check "install --no-start succeeds" '[ $? -eq 0 ] || grep -q "Not starting" "$TMP/install.log"'
for k in $KEYS; do check "fresh install sets $k" '[ -n "$(val "$F" "$k")" ]'; done
check "API keys have the lsk_<prefix>_<secret> form the services accept" '[[ "$(val "$F" LOYALTYSYNC_API_KEY)" =~ ^lsk_[A-Za-z0-9]{4,16}_[A-Za-z0-9]{16,}$ ]] && [[ "$(val "$F" BENEFITSYNC_API_KEY)" =~ ^lsk_[A-Za-z0-9]{4,16}_[A-Za-z0-9]{16,}$ ]]'
check "the two services get different keys" '[ "$(val "$F" LOYALTYSYNC_API_KEY)" != "$(val "$F" BENEFITSYNC_API_KEY)" ] && [ "$(val "$F" LS_MASTER_KEY)" != "$(val "$F" BS_MASTER_KEY)" ]'
check "the settings file is private" '[ "$(stat -f %Lp "$F" 2>/dev/null || stat -c %a "$F")" = "600" ]'

# 2. the compose file wires both sides
CFG="$(docker compose --project-directory "$ROOT" --env-file "$F" -f "$ROOT/docker-compose.prod.yml" config 2>/dev/null)"
check "backend reaches LoyaltySync and BenefitSync inside the network" 'grep -q "LOYALTYSYNC_URL: http://loyaltysync:4100" <<<"$CFG" && grep -q "BENEFITSYNC_URL: http://benefitsync:4200" <<<"$CFG"'
check "PointWise is each service's tenant with the same key" 'grep -q "LS_BOOTSTRAP_TENANT_KEY: $(val "$F" LOYALTYSYNC_API_KEY)" <<<"$CFG" && grep -q "BS_BOOTSTRAP_TENANT_KEY: $(val "$F" BENEFITSYNC_API_KEY)" <<<"$CFG"'
check "members open the services' pages under the public address" 'grep -q "LS_PUBLIC_URL: http://192.168.1.20/loyaltysync" <<<"$CFG" && grep -q "BS_PUBLIC_URL: http://192.168.1.20/benefitsync" <<<"$CFG"'
check "no mock providers in production" '! grep -q "MOCK_PROVIDER_URL\|MOCK_ISSUER_URL" <<<"$CFG"'

# 3. an install from before the sync services: deploy adds the keys, keeps everything else
O="$TMP/old.env"
grep -vE "^($(echo $KEYS | tr ' ' '|'))=" "$F" > "$O"
echo "LS_MASTER_KEY=keep-this-existing-master-key-0123456789abcdef" >> "$O"
PW_ENV_FILE="$O" bash -c ". '$ROOT/deploy/lib.sh'; ensure_sync_keys" >/dev/null 2>&1
check "an older install gets the missing keys" '[ -n "$(val "$O" BENEFITSYNC_API_KEY)" ] && [ -n "$(val "$O" LOYALTYSYNC_WEBHOOK_SECRET)" ]'
check "an existing master key is never replaced" '[ "$(val "$O" LS_MASTER_KEY)" = "keep-this-existing-master-key-0123456789abcdef" ]'
cp "$O" "$TMP/again.env"
PW_ENV_FILE="$O" bash -c ". '$ROOT/deploy/lib.sh'; ensure_sync_keys" >/dev/null 2>&1
check "running it again changes nothing" 'cmp -s "$O" "$TMP/again.env"'

# 4. a service can be turned off
printf 'LOYALTYSYNC_URL=\n' >> "$O"
CFG2="$(docker compose --project-directory "$ROOT" --env-file "$O" -f "$ROOT/docker-compose.prod.yml" config 2>/dev/null)"
check "LOYALTYSYNC_URL= turns LoyaltySync off for PointWise" 'grep -qE "LOYALTYSYNC_URL: \"?\"?$" <<<"$CFG2"'

echo
[ "$FAILS" = "0" ] && echo "All tests passed." || { echo "$FAILS test(s) failed."; exit 1; }
