#!/usr/bin/env bash
# What the deploy scripts really do with a branch, end to end in throwaway folders: a fake docker records every call, a fake ssh
# runs "remote" commands here. Nothing real is built, started or restored.
#
#   bash deploy/tests/test-branch-safety.sh          (DEBUG=1 prints a failing step's output)
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"; TMP="$(cd "$TMP" && pwd -P)"
trap 'rm -rf "$TMP"' EXIT
FAILS=0 OUT="" RC=0
pass() { printf ' \033[32mok\033[0m  %s\n' "$1"; }
fail() { printf ' \033[31mFAIL\033[0m %s\n' "$1"; FAILS=$((FAILS + 1)); }
check() { if eval "$2"; then pass "$1"; else fail "$1"; [ -z "${DEBUG:-}" ] || printf '%s\n' "$OUT"; fi; }
unset DEPLOY_BRANCH PW_ENV_FILE COMPOSE_PROJECT_NAME PW_DB_NAME LS_DB_NAME BS_DB_NAME PW_BACKEND_IMAGE PW_FRONTEND_IMAGE PW_LOYALTYSYNC_IMAGE PW_BENEFITSYNC_IMAGE PW_ENVIRONMENT PW_DEPLOY_BRANCH PW_DEPLOY_DIR
G=(git -c user.name=t -c user.email=t@example.test -c advice.detachedHead=false)

# ── fakes ───────────────────────────────────────────────────────────────────────
mkdir -p "$TMP/bin"
cat > "$TMP/bin/docker" <<FAKE
#!/usr/bin/env bash
# state in \$S: build ("fail"), health, ports, sql.<db> (its applied migrations), failed.<db>
S="$TMP/state"; mkdir -p "\$S"
echo "\$* {backend=\${PW_BACKEND_IMAGE:-} db=\${PW_DB_NAME:-}}" >> "\$S/log"
case " \$* " in
  *" ps --format "*Label*) cat "\$S/ports" 2>/dev/null; exit 0 ;;
  *" ps -q"*) echo "c-\${!#}"; exit 0 ;;
  *" inspect --format {{.Image}} "*) echo sha256:old; exit 0 ;;
  *" inspect "*) cat "\$S/health" 2>/dev/null || echo healthy; exit 0 ;;
  *" build "*) git -C "\$PW_T" rev-parse HEAD > "\$S/built" 2>/dev/null; [ "\$(cat "\$S/build" 2>/dev/null)" != fail ]; exit ;;
  *" psql "*)
    db=""; prev=""; for a in "\$@"; do [ "\$prev" = -d ] && db="\$a"; prev="\$a"; done; q="\${!#}"
    case "\$q" in
      *pg_database*) echo 1 ;;
      *to_regclass*) [ -f "\$S/sql.\$db" ] && echo _prisma_migrations ;;
      *"finished_at IS NULL"*) cat "\$S/failed.\$db" 2>/dev/null ;;
      *DISTINCT*) cat "\$S/sql.\$db" ;;
    esac; exit 0 ;;
esac
exit 0
FAKE
cat > "$TMP/bin/ssh" <<'FAKE'
#!/usr/bin/env bash
while [ $# -gt 0 ]; do case "$1" in -o|-i|-p|-l) shift 2 ;; -*) shift ;; *) break ;; esac; done
shift
cmd="$*"
exec bash -c "${cmd/export PATH=/export PATH=$FAKES:}"
FAKE
printf '#!/bin/sh\nexit 0\n' > "$TMP/bin/curl"
chmod +x "$TMP/bin/"*
export FAKES="$TMP/bin" PATH="$TMP/bin:$PATH"
S="$TMP/state"

# ── a repository: main, a merged branch, an unmerged one with a migration of its own ──
O="$TMP/origin"; mkdir -p "$O/deploy" "$O/scripts"
cp "$ROOT"/deploy/*.sh "$ROOT/deploy/production.env.example" "$O/deploy/"
cp "$ROOT/deploy.sh" "$ROOT/docker-compose.prod.yml" "$ROOT/.gitignore" "$O/"
cp "$ROOT/scripts/promote-to-prod.sh" "$O/scripts/"
for d in backend loyaltysync benefitsync; do mkdir -p "$O/$d/prisma/migrations/1_first"; echo 'SELECT 1;' > "$O/$d/prisma/migrations/1_first/migration.sql"; done
O_() { "${G[@]}" -C "$O" "$@"; }
O_ init -q; O_ symbolic-ref HEAD refs/heads/main; O_ add -A; O_ commit -qm first
O_ branch fix/merged; O_ branch develop
echo 2 > "$O/two"; O_ add -A; O_ commit -qm second
O_ checkout -q -b feature/x; mkdir -p "$O/backend/prisma/migrations/2_x"; echo 'ALTER TABLE "T" DROP COLUMN "c";' > "$O/backend/prisma/migrations/2_x/migration.sql"
O_ add -A; O_ commit -qm x; O_ checkout -q main
rev() { git -C "$O" rev-parse "$1"; }

settings() { # file url
  local k; sed -e "s|^PW_PUBLIC_URL=.*|PW_PUBLIC_URL=$2|" -e "s|^PW_SITE_ADDRESS=.*|PW_SITE_ADDRESS=${2#*://}|" -e '/CHANGE_ME/d' "$ROOT/deploy/production.env.example" > "$1"
  for k in POSTGRES_PASSWORD JWT_ACCESS_SECRET JWT_REFRESH_SECRET INTERNAL_API_SECRET NEXTAUTH_SECRET TOKEN_ENC_KEY BACKUP_PASSPHRASE LS_MASTER_KEY BS_MASTER_KEY LS_ADMIN_KEY BS_ADMIN_KEY LOYALTYSYNC_API_KEY LOYALTYSYNC_WEBHOOK_SECRET BENEFITSYNC_API_KEY BENEFITSYNC_WEBHOOK_SECRET VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY; do
    grep -v "^$k=" "$1" > "$1.t"; mv "$1.t" "$1"; echo "$k=$(openssl rand -hex 20)" >> "$1"
  done
  grep -q '^TZ=' "$1" || echo TZ=UTC >> "$1"
}
server() { # a fresh production folder
  local d; rm -rf "$TMP/srv" "$S"; mkdir -p "$S"; git clone -q "$O" "$TMP/srv" 2>/dev/null; settings "$TMP/srv/.env" https://prod.example.test
  for d in pointwise loyaltysync benefitsync; do echo 1_first > "$S/sql.$d"; done
  export PW_T="$TMP/srv"
}
D() { OUT="$(cd "$TMP/srv" && bash deploy.sh "$@" 2>&1 </dev/null)"; RC=$?; }
head_of() { git -C "$TMP/srv" rev-parse --abbrev-ref HEAD; }
untouched() { [ ! -f "$S/built" ] && ! grep -q " up -d" "$S/log" 2>/dev/null; }

echo "Production from main"
server; D
check "the default deploys main to production" '[ "$RC" = 0 ] && [[ "$OUT" == *"branch=main env=prod project=pointwise-prod"* ]] && [ "$(cat "$S/built")" = "$(rev main)" ]'
check "with the image and database names existing servers have" 'grep " build " "$S/log" | grep -q "{backend=pointwise/backend:prod db=pointwise}"'
check "the deployed commit is recorded" '[ "$(cat "$TMP/srv/.pointwise-commit")" = "$(rev main)" ]'
rm -f "$S/built"; D --if-changed
check "--if-changed then has nothing to do" '[ "$RC" = 0 ] && [[ "$OUT" == *"nothing to deploy"* ]] && [ ! -f "$S/built" ]'
echo deadbeef > "$TMP/srv/.pointwise-commit"; D --if-changed
check "--if-changed goes by what was deployed, not by what is checked out" '[ -f "$S/built" ]'

echo "Another branch in the production folder"
for b in feature/x develop; do
  server; D "$b"
  check "$b is refused, before anything changes" '[ "$RC" != 0 ] && [[ "$OUT" == *"folder of its own"* ]] && untouched && [ "$(head_of)" = main ]'
done
server; D feature/x --env prod
check "an unmerged branch is not deployed to production" '[ "$RC" != 0 ] && [[ "$OUT" == *"not merged into main"* ]] && untouched && [ "$(head_of)" = main ]'
server; D feature/x --env production --allow-unmerged
check "--allow-unmerged does, and 'production' means prod" '[ "$RC" = 0 ] && [[ "$OUT" == *"env=prod project=pointwise-prod"* ]] && [ "$(cat "$S/built")" = "$(rev feature/x)" ]'
server; D fix/merged --env prod
check "a merged branch needs no extra word" '[ "$RC" = 0 ]'
server; D "x'; touch $TMP/pwned; '"
check "a name with shell characters is refused" '[ "$RC" != 0 ] && [[ "$OUT" == *"Not a branch name"* ]] && [ ! -e "$TMP/pwned" ]'

echo "What is checked out"
server; git -C "$TMP/srv" checkout -q feature/x; D --no-pull
check "--no-pull on another branch is refused" '[ "$RC" != 0 ] && untouched'
D --no-pull --branch main
check "...also when main is named" '[ "$RC" != 0 ] && [[ "$OUT" == *"--no-pull deploys what is checked out"* ]] && untouched'
D
check "without a branch, a folder on another branch is not switched to main" '[ "$RC" != 0 ] && [[ "$OUT" == *"no branch was named"* ]] && [ "$(head_of)" = feature/x ]'
server; git -C "$TMP/srv" checkout -q "$(rev main~1)"; D --no-pull
check "--no-pull with an earlier commit of main (going back) works" '[ "$RC" = 0 ] && [ "$(cat "$S/built")" = "$(rev main~1)" ]'

echo "A server that follows another branch"
server; echo PW_DEPLOY_BRANCH=feature/x >> "$TMP/srv/.env"; D
check "PW_DEPLOY_BRANCH updates this same server from that branch" '[ "$RC" = 0 ] && [[ "$OUT" == *"branch=feature/x env=prod project=pointwise-prod"* ]] && [ "$(cat "$S/built")" = "$(rev feature/x)" ]'
server; echo PW_DB_NAME=my_db >> "$TMP/srv/.env"; D --dry-run
check "a database name in the settings file is used" '[[ "$OUT" == *"my_db / loyaltysync"* ]]'

echo "Migrations"
server; printf '1_first\n2_x\n' > "$S/sql.pointwise"; D
check "code older than the database is refused" '[ "$RC" != 0 ] && [[ "$OUT" == *"2_x"* ]] && [[ "$OUT" == *"older than the data"* ]] && untouched'
D --skip-migrate-check
check "...unless that is asked for" '[ "$RC" = 0 ]'
server; printf '1_first\n9_ls\n' > "$S/sql.loyaltysync"; D
check "the sync services' databases are checked too" '[ "$RC" != 0 ] && [[ "$OUT" == *"9_ls"* ]]'
server; echo 1_first > "$S/failed.pointwise"; D
check "a failed migration stops the deploy" '[ "$RC" != 0 ] && [[ "$OUT" == *"failed or never finished"* ]] && untouched'
server; D feature/x --env prod --allow-unmerged
check "a new migration that drops data is warned about" '[[ "$OUT" == *"destructive"* ]]'
server; printf '1_first\n2_x\n' > "$S/sql.pointwise"; D feature/x --env prod --allow-unmerged
check "one that already ran is not" '[ "$RC" = 0 ] && [[ "$OUT" != *"destructive"* ]]'

echo "Failures"
server; echo fail > "$S/build"; D
check "after a failed build the image name goes back to what is running" '[ "$RC" != 0 ] && grep -q "^tag pointwise/backend:rollback-prod pointwise/backend:prod" "$S/log"'
rm -f "$S/build" "$S/built"; D --if-changed
check "the timer does not try the same commit again" '[ "$RC" = 0 ] && [[ "$OUT" == *"did not come up healthy last time"* ]] && [ ! -f "$S/built" ]'
D
check "by hand it does, and success clears it" '[ "$RC" = 0 ] && [ ! -f "$TMP/srv/.pw-failed-commit" ]'
server; mkdir "$TMP/srv/.deploy.lock"; D
check "one deploy at a time in a folder" '[ "$RC" != 0 ] && [[ "$OUT" == *"Another deploy is running"* ]]'

echo "A preview in a folder of its own"
server; settings "$TMP/srv/.env" http://127.0.0.1:8081; D feature/x
check "without PW_ENVIRONMENT a .env counts as production's" '[ "$RC" != 0 ] && untouched'
printf 'PW_ENVIRONMENT=preview-x\nPW_DEPLOY_BRANCH=feature/x\n' >> "$TMP/srv/.env"; D
check "it deploys its branch with its own project, database and image names" '[ "$RC" = 0 ] && [[ "$OUT" == *"env=preview-x project=pointwise-preview-x"* ]] && grep " build " "$S/log" | grep -q "{backend=pointwise/backend:preview-x db=pointwise_preview_x}"'
D main
check "production is refused there" '[ "$RC" != 0 ] && [[ "$OUT" == *"folder of its own"* ]]'
echo 'pointwise-prod|0.0.0.0:80->80/tcp' > "$S/ports"; D
check "a port production uses is reported before anything changes" '[ "$RC" != 0 ] && [[ "$OUT" == *"Port 80 is used by the Docker project"* ]]'
: > "$S/log"; touch "$TMP/b.pwbackup"; OUT="$(cd "$TMP/srv" && bash deploy/restore.sh "$TMP/b.pwbackup" --yes </dev/null 2>&1)"
check "restore there goes to the preview, and says so" 'grep -q -- "-p pointwise-preview-x .*restore b.pwbackup" "$S/log" && ! grep -q -- "-p pointwise-prod" "$S/log" && [[ "$OUT" == *"Restoring into preview-x"* ]]'
: > "$S/log"; OUT="$(cd "$TMP/srv" && bash deploy/restore.sh --target prod "$TMP/b.pwbackup" --yes </dev/null 2>&1)"
check "--target stops a restore in the wrong folder" '[[ "$OUT" == *"preview-x"*"not"*"prod"* ]] && ! grep -q "restore b.pwbackup" "$S/log"'
: > "$S/log"; OUT="$(cd "$TMP/srv" && bash deploy/backup.sh 2>&1 </dev/null)"
check "backup there reads the preview" 'grep -q -- "-p pointwise-preview-x .*backup" "$S/log" && ! grep -q -- "-p pointwise-prod" "$S/log"'
settings "$TMP/srv/.env" https://prod.example.test; settings "$TMP/srv/p.t" http://127.0.0.1:8081
{ grep -v '^TOKEN_ENC_KEY=' "$TMP/srv/p.t"; grep '^TOKEN_ENC_KEY=' "$TMP/srv/.env"; } > "$TMP/srv/.env.preview-x"
OUT="$(cd "$TMP/srv" && PW_ENV_FILE="$TMP/srv/.env.preview-x" bash deploy/check-env.sh --branch feature/x --env preview-x 2>&1)"
check "a preview may not share production's secrets" '[[ "$OUT" == *"TOKEN_ENC_KEY is the same as in"* ]]'

echo "Names"
E() { bash -c '. "$1/deploy/lib.sh"; resolve_env_name "$2" "${3:-}"' _ "$ROOT" "$@"; }
check "foo and feature/foo are different environments" '[ "$(E foo)" != "$(E feature/foo)" ] && [ "$(E feature/foo)" = preview-foo ]'
L=feature/a-very-long-branch-name-that-goes-on-and-on-part
check "long names that start alike are different, and fit a database name" '[ "$(E ${L}-1)" != "$(E ${L}-2)" ] && [ "$(printf "benefitsync_%s" "$(E ${L}-1)" | wc -c)" -le 63 ]'

echo "Promoting from a development machine"
server; touch "$TMP/srv/.pw-production"; rm -rf "$TMP/srv/.git"; rm "$TMP/srv/two"
git clone -q "$O" "$TMP/dev" 2>/dev/null; git -C "$TMP/dev" branch -q local-work origin/feature/x
rev main~1 > "$TMP/srv/.pointwise-commit"
P() { OUT="$(cd "$TMP/dev" && bash scripts/promote-to-prod.sh --to t@server --dir "$TMP/srv" --skip-checks --yes "$@" 2>&1 </dev/null)"; RC=$?; }
for r in local-work origin/feature/x "$(rev feature/x)"; do
  P --ref "$r"; check "unmerged --ref ${r:0:16} is refused" '[ "$RC" != 0 ] && [[ "$OUT" == *"not merged into origin/main"* ]] && [ ! -e "$TMP/srv/two" ]'
done
P --ref origin/feature/x --env preview-x
check "--env is refused: this only ships to production" '[ "$RC" != 0 ] && [[ "$OUT" == *"only ships to production"* ]]'
P
check "main is shipped to production" '[[ "$OUT" == *"branch=main env=prod project=pointwise-prod"* ]] && [ -e "$TMP/srv/two" ] && [ "$(cat "$TMP/srv/.pointwise-commit")" = "$(rev main)" ]'
P --ref origin/feature/x --allow-unmerged
check "--allow-unmerged ships it to production under its own name" '[[ "$OUT" == *"branch=feature/x env=prod project=pointwise-prod"* ]] && [ "$(cat "$TMP/srv/.pointwise-commit")" = "$(rev feature/x)" ]'

echo
if [ "$FAILS" -gt 0 ]; then echo "$FAILS test(s) failed."; exit 1; fi
echo "All tests passed."
