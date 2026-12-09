#!/usr/bin/env bash
# Tests for OPP-DEPLOY-001 branch-aware deployment framework:
#   - branch priority order (CLI arg > DEPLOY_BRANCH > main)
#   - deterministic env / Compose project / isolated DB derivation (prod vs staging vs preview-*)
#   - env file auto-selection per environment (.env.<env> vs .env)
#   - dry-run verification against isolated git repo branches without mutating production files
#   - migration parity & destructive-DDL warnings (deploy/check-migrations.sh)
#   - non-prod secret/URL/DB collision rejection (deploy/check-env.sh)
#   - docker-compose.prod.yml rendering under different branch projects
#
#   bash deploy/tests/test-branch-deploy.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FAILS=0
pass() { printf ' \033[32mok\033[0m  %s\n' "$1"; }
fail() { printf ' \033[31mFAIL\033[0m %s\n' "$1"; FAILS=$((FAILS + 1)); }
check() { if eval "$2"; then pass "$1"; else fail "$1"; fi; }

echo "1. Branch resolution priority & environment naming"
check "defaults to main when no CLI or DEPLOY_BRANCH given" \
  '[ "$(bash -c "unset DEPLOY_BRANCH; . \"$ROOT/deploy/lib.sh\"; resolve_deploy_branch \"\"")" = "main" ]'
check "DEPLOY_BRANCH overrides default main" \
  '[ "$(DEPLOY_BRANCH=pointwise-v2 bash -c ". \"$ROOT/deploy/lib.sh\"; resolve_deploy_branch \"\"")" = "pointwise-v2" ]'
check "explicit CLI branch overrides DEPLOY_BRANCH" \
  '[ "$(DEPLOY_BRANCH=develop bash -c ". \"$ROOT/deploy/lib.sh\"; resolve_deploy_branch \"feature/chase-ur-enhancement\"")" = "feature/chase-ur-enhancement" ]'
check "maps branches deterministically to prod / staging / preview-*" \
  'eval "$(bash -c ". \"$ROOT/deploy/lib.sh\"; echo E1=\$(resolve_env_name main \"\"); echo E2=\$(resolve_env_name develop \"\"); echo E3=\$(resolve_env_name pointwise-v2 \"\"); echo E4=\$(resolve_env_name feature/chase-ur-enhancement \"\")")" && [ "$E1" = prod ] && [ "$E2" = staging ] && [ "$E3" = preview-pointwise-v2 ] && [ "$E4" = preview-chase-ur-enhancement ]'

echo "2. Environment, Compose project & isolated DB derivation"
eval "$(bash -c ". \"$ROOT/deploy/lib.sh\"; configure_env_isolation main \"\" 0; printf 'P_ENV=%s P_PROJ=%s P_DB=%s P_LS=%s P_BS=%s\n' \"\$PW_ENV_NAME\" \"\$COMPOSE_PROJECT_NAME\" \"\$PW_DB_NAME\" \"\$LS_DB_NAME\" \"\$BS_DB_NAME\"")"
check "prod preserves legacy default project and DB names" \
  '[ "$P_ENV" = prod ] && [ "$P_PROJ" = pointwise-prod ] && [ "$P_DB" = pointwise ] && [ "$P_LS" = loyaltysync ] && [ "$P_BS" = benefitsync ]'

eval "$(bash -c ". \"$ROOT/deploy/lib.sh\"; configure_env_isolation feature/chase-ur-enhancement \"\" 0; printf 'F_ENV=%s F_PROJ=%s F_DB=%s F_LS=%s F_BS=%s\n' \"\$PW_ENV_NAME\" \"\$COMPOSE_PROJECT_NAME\" \"\$PW_DB_NAME\" \"\$LS_DB_NAME\" \"\$BS_DB_NAME\"")"
check "feature branch gets isolated Compose project and databases" \
  '[ "$F_ENV" = preview-chase-ur-enhancement ] && [ "$F_PROJ" = pointwise-preview-chase-ur-enhancement ] && [ "$F_DB" != pointwise ] && [ "$F_LS" != loyaltysync ] && [ "$F_BS" != benefitsync ]'

echo "3. Non-production security & credential guards (deploy/check-env.sh)"
ENV_PREV="$TMP/.env.preview"
cp "$ROOT/deploy/production.env.example" "$ENV_PREV"
sed -i.bak \
  -e 's|^PW_PUBLIC_URL=.*|PW_PUBLIC_URL=https://preview.example.com|' \
  -e 's|^PW_SITE_ADDRESS=.*|PW_SITE_ADDRESS=preview.example.com|' \
  -e 's|CHANGE_ME_postgres_password|testpostgrespassword1234567890abcd|' \
  -e 's|CHANGE_ME_access_secret_at_least_32_characters|aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|' \
  -e 's|CHANGE_ME_refresh_secret_at_least_32_characters|bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|' \
  -e 's|CHANGE_ME_internal_secret_at_least_32_chars|cccccccccccccccccccccccccccccccccc|' \
  -e 's|CHANGE_ME_nextauth_secret_at_least_32_chars|dddddddddddddddddddddddddddddddddd|' \
  -e 's|CHANGE_ME_token_encryption_key_32_characters_or_more|eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|' \
  -e 's|CHANGE_ME_backup_passphrase|ffffffffffffffff|' \
  -e 's|^LS_MASTER_KEY=.*|LS_MASTER_KEY=1111111111111111111111111111111111|' \
  -e 's|^BS_MASTER_KEY=.*|BS_MASTER_KEY=2222222222222222222222222222222222|' \
  -e 's|^LS_ADMIN_KEY=.*|LS_ADMIN_KEY=lsk_adm_1111|' \
  -e 's|^BS_ADMIN_KEY=.*|BS_ADMIN_KEY=lsk_adm_2222|' \
  -e 's|^LOYALTYSYNC_API_KEY=.*|LOYALTYSYNC_API_KEY=lsk_ls_1111|' \
  -e 's|^LOYALTYSYNC_WEBHOOK_SECRET=.*|LOYALTYSYNC_WEBHOOK_SECRET=3333333333333333333333333333333333|' \
  -e 's|^BENEFITSYNC_API_KEY=.*|BENEFITSYNC_API_KEY=lsk_bs_1111|' \
  -e 's|^BENEFITSYNC_WEBHOOK_SECRET=.*|BENEFITSYNC_WEBHOOK_SECRET=4444444444444444444444444444444444|' \
  -e 's|^VAPID_PUBLIC_KEY=.*|VAPID_PUBLIC_KEY=test_vapid_pub|' \
  -e 's|^VAPID_PRIVATE_KEY=.*|VAPID_PRIVATE_KEY=test_vapid_priv|' \
  "$ENV_PREV"
rm -f "$ENV_PREV.bak"

check "clean preview env passes check-env.sh" \
  'PW_ENV_FILE="$ENV_PREV" PW_PROD_PUBLIC_URL="https://pointwise.example.org" bash "$ROOT/deploy/check-env.sh" --branch feature/chase-ur --env preview-chase-ur >/dev/null 2>&1'

cp "$ENV_PREV" "$TMP/.env.badstripe"
printf '\nBILLING_PROVIDER=stripe\nSTRIPE_SECRET_KEY=sk_live_forbidden\nSTRIPE_WEBHOOK_SECRET=whsec_x\nSTRIPE_PRICE_MONTH=price_1\n' >> "$TMP/.env.badstripe"
OUT_STRIPE="$(PW_ENV_FILE="$TMP/.env.badstripe" bash "$ROOT/deploy/check-env.sh" --branch pointwise-v2 --env preview-pointwise-v2 2>&1 || true)"
check "blocks live sk_live_ Stripe keys on preview branches" '[[ "$OUT_STRIPE" == *"cannot use live Stripe key"* ]]'

OUT_URL="$(PW_ENV_FILE="$ENV_PREV" PW_PROD_PUBLIC_URL="https://preview.example.com" bash "$ROOT/deploy/check-env.sh" --branch develop --env staging 2>&1 || true)"
check "blocks non-prod deploy reusing production PW_PUBLIC_URL" '[[ "$OUT_URL" == *"matches production URL"* ]]'

OUT_DB="$(PW_ENV_FILE="$ENV_PREV" PW_DB_NAME=pointwise bash "$ROOT/deploy/check-env.sh" --branch feature/x --env preview-x 2>&1 || true)"
check "blocks non-prod deploy targeting production DB name" '[[ "$OUT_DB" == *"cannot target production database"* ]]'

echo "4. Root wrapper dry-run & offline migration validation"
DRY_OUT="$(PW_ENV_FILE="$ENV_PREV" bash "$ROOT/deploy.sh" feature/chase-ur-enhancement --dry-run 2>&1)"
check "./deploy.sh <feature-branch> --dry-run prints isolated env & databases" \
  '[[ "$DRY_OUT" == *"Branch:           feature/chase-ur-enhancement"* ]] && [[ "$DRY_OUT" == *"Environment:      preview-chase-ur-enhancement"* ]] && [[ "$DRY_OUT" == *"Compose project:  pointwise-preview-chase-ur-enhancement"* ]]'

MIG_DIR="$TMP/migroot"; mkdir -p "$MIG_DIR/deploy" "$MIG_DIR/backend/prisma/migrations/20270101_drop" "$MIG_DIR/database"
cp "$ROOT/deploy/lib.sh" "$ROOT/deploy/check-migrations.sh" "$MIG_DIR/deploy/"
touch "$MIG_DIR/backend/prisma/schema.prisma" "$MIG_DIR/database/schema.prisma"
echo 'DROP TABLE "TempLegacy";' > "$MIG_DIR/backend/prisma/migrations/20270101_drop/migration.sql"
WARN_OUT="$(bash "$MIG_DIR/deploy/check-migrations.sh" --offline 2>&1)"
check "check-migrations.sh warns on destructive DROP TABLE DDL" '[[ "$WARN_OUT" == *"destructive SQL statements"* ]]'

echo "5. Compose config renders under prod and preview isolation"
check "docker-compose.prod.yml validates with preview project and DB vars" \
  'PW_ENV_FILE="$ENV_PREV" COMPOSE_PROJECT_NAME=pointwise-preview-test PW_DB_NAME=pointwise_preview_test LS_DB_NAME=loyaltysync_preview_test BS_DB_NAME=benefitsync_preview_test docker compose -f "$ROOT/docker-compose.prod.yml" --env-file "$ENV_PREV" config -q'

echo
if [ "$FAILS" -gt 0 ]; then
  echo "FAILED ($FAILS failure(s))"
  exit 1
fi
echo "ALL PASSED"
