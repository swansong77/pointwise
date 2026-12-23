#!/usr/bin/env bash
# Tests for scripts/promote-to-prod.sh without a second machine: a fake `ssh` runs the server's commands here in zsh (the
# login shell of a Mac server), the "server" is a folder, and the deploy step is replaced (PW_PROMOTE_DEPLOY_CMD) so no
# images are built. A small throwaway git repository holds two commits; the second removes a file.
# Checks what is shipped, what is kept, what is removed, and that a server with bad settings is left unchanged.
# Needs git, docker (compose config, and a Caddy container as the stand-in site) and openssl.
#
#   bash deploy/tests/test-promote.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
TMP="$(mktemp -d)"
WEB="pw-promote-web-$$"
HNET="pw-promote-net-$$" HCADDY="pw-promote-caddy-$$" HAPP="pw-promote-app-$$"
trap 'docker rm -f "$WEB" "$HCADDY" "$HAPP" >/dev/null 2>&1; docker network rm "$HNET" >/dev/null 2>&1; rm -rf "$TMP"' EXIT
FAILS=0
pass() { printf ' \033[32mok\033[0m  %s\n' "$1"; }
fail() { printf ' \033[31mFAIL\033[0m %s\n' "$1"; FAILS=$((FAILS + 1)); }
check() { if eval "$2"; then pass "$1"; else fail "$1"; fi; }

# ── fakes ───────────────────────────────────────────────────────────────────────
mkdir -p "$TMP/bin"
SH=/bin/zsh; [ -x "$SH" ] || SH=/bin/bash
cat > "$TMP/bin/ssh" <<FAKE
#!/usr/bin/env bash
# ssh [options] host command...  →  the command, here, in the login shell of a Mac
while [ \$# -gt 0 ]; do
  case "\$1" in -o|-i|-p|-l) shift 2 ;; -t|-T|-q|-N) shift ;; *) break ;; esac
done
shift   # the host
# the script puts the server's own folders first in PATH; the fakes stay ahead of them, or a Mac with the real Tailscale would use it
cmd="\$*"
exec $SH -c "\${cmd/export PATH=/export PATH=$TMP/bin:}"
FAKE
REAL_DOCKER="$(command -v docker)"
cat > "$TMP/bin/docker" <<FAKE
#!/usr/bin/env bash
[ "\$1" = info ] && exit 0
exec "$REAL_DOCKER" "\$@"
FAKE
# a fake tailscale (status, ip, cert) for the hybrid part
cat > "$TMP/bin/tailscale" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  status) printf '%s' '{"BackendState":"Running","Self":{"DNSName":"home-server.tail1234.ts.net."},"CertDomains":["home-server.tail1234.ts.net"]}' ;;
  ip) echo 100.101.102.103 ;;
  cert)
    shift; c="" k="" n=""
    while [ $# -gt 0 ]; do case "$1" in --cert-file) c=$2; shift 2 ;; --key-file) k=$2; shift 2 ;; *) n=$1; shift ;; esac; done
    [ -s "$c" ] && exit 0
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 90 -subj "/CN=$n" -addext "subjectAltName=DNS:$n" -keyout "$k" -out "$c" >/dev/null 2>&1 ;;
esac
FAKE
chmod +x "$TMP/bin/ssh" "$TMP/bin/docker" "$TMP/bin/tailscale"
export PATH="$TMP/bin:$PATH" COMPOSE_PROJECT_NAME=pwpromotetest

# a web server standing in for the deployed site (a Caddy container that answers 200 to everything)
docker run -d --name "$WEB" -p 127.0.0.1::80 caddy:2.8-alpine caddy respond --listen :80 ok >/dev/null
PORT="$(docker port "$WEB" 80/tcp | head -n 1 | sed 's/.*://')"
for _ in 1 2 3 4 5 6 7 8 9 10; do curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break; sleep 1; done

# ── a repository with two commits ───────────────────────────────────────────────
REPO="$TMP/repo"; mkdir -p "$REPO/scripts" "$REPO/deploy"
cp "$ROOT/scripts/promote-to-prod.sh" "$REPO/scripts/"
cp "$ROOT/deploy/lib.sh" "$ROOT/deploy/check-env.sh" "$ROOT/deploy/install.sh" "$ROOT/deploy/hybrid.sh" "$ROOT/deploy/Caddyfile.hybrid" "$ROOT/deploy/production.env.example" "$ROOT/deploy/make-admin.sh" "$ROOT/deploy/deploy.sh" "$REPO/deploy/"
cp "$ROOT/docker-compose.prod.yml" "$REPO/"
mkdir -p "$REPO/deploy/certs" && : > "$REPO/deploy/certs/.gitkeep"
echo "first" > "$REPO/old-file.txt"; echo v1 > "$REPO/version.txt"
git -C "$REPO" init -q -b main && git -C "$REPO" -c user.name=t -c user.email=t@t add -A && git -C "$REPO" -c user.name=t -c user.email=t@t commit -qm "first"
C1="$(git -C "$REPO" rev-parse HEAD)"
git -C "$REPO" rm -q old-file.txt; echo v2 > "$REPO/version.txt"
git -C "$REPO" -c user.name=t -c user.email=t@t commit -qam "second: remove old-file"
C2="$(git -C "$REPO" rev-parse HEAD)"

# ── a "server" at the first commit, installed, with files of its own ───────────
SRV="$TMP/server"; mkdir -p "$SRV"
git -C "$REPO" archive "$C1" | tar -xf - -C "$SRV"
PW_ENV_FILE="$SRV/.env" PW_DEPLOY_DIR="$SRV" bash "$SRV/deploy/install.sh" --private-address "http://127.0.0.1:$PORT" --yes --no-start >/dev/null 2>&1
printf '%s\n' "$C1" > "$SRV/.pointwise-commit"
echo "#!/bin/sh" > "$SRV/deploy/offsite.sh"; mkdir -p "$SRV/backups"; echo b > "$SRV/backups/keep.pwbackup"
ENV_BEFORE="$(shasum "$SRV/.env" | cut -d' ' -f1)"
P() { PW_PROMOTE_DEPLOY_CMD="echo DEPLOYED > .deployed" bash "$REPO/scripts/promote-to-prod.sh" --to tester@server --dir "$SRV" --ref "$1" --skip-checks --yes; }

echo "Refusals"
OUT="$(P "$C2" 2>&1)"
check "a folder that was not prepared is refused" '[[ "$OUT" == *"not a prepared production folder"* ]] && [ "$(cat "$SRV/version.txt")" = v1 ]'
touch "$SRV/.pw-production"
OUT="$(PW_PROMOTE_DEPLOY_CMD=true bash "$REPO/scripts/promote-to-prod.sh" --to tester@server --dir "$SRV" --ref "$C2" --yes 2>&1)"
check "with the checks on, a checkout at another commit is refused" '[[ "$OUT" == *"not at"* || "$OUT" == *"make check"* || "$OUT" == *"uncommitted"* ]] && [ "$(cat "$SRV/version.txt")" = v1 ]'

echo "Bad settings on the server stop it before anything changes"
cp "$SRV/.env" "$TMP/env.good"; sed -i.bak '/^NEXTAUTH_SECRET=/d' "$SRV/.env"
OUT="$(P "$C2" 2>&1)"
check "it stops with the settings problem" '[[ "$OUT" == *"NEXTAUTH_SECRET"* ]] && [[ "$OUT" == *"nothing was changed"* ]]'
check "the code there is untouched" '[ "$(cat "$SRV/version.txt")" = v1 ] && [ -f "$SRV/old-file.txt" ] && [ ! -f "$SRV/.deployed" ]'
check "the staging folder is cleaned up" '! ls -d "$SRV"/.release-* >/dev/null 2>&1'
cp "$TMP/env.good" "$SRV/.env"; rm -f "$SRV/.env.bak"

echo "A promotion"
OUT="$(P "$C2" 2>&1)"; RC=$?; [ -n "${DEBUG:-}" ] && printf "%s\n" "$OUT"
check "it succeeds" '[ "$RC" = 0 ] && [[ "$OUT" == *"is live at http://127.0.0.1:$PORT"* ]]'
check "the new code is there" '[ "$(cat "$SRV/version.txt")" = v2 ]'
check "a file removed from the repository is removed there" '[ ! -e "$SRV/old-file.txt" ]'
check "the deploy step ran in the folder" '[ "$(cat "$SRV/.deployed" 2>/dev/null)" = DEPLOYED ]'
check "the shipped commit is recorded" '[ "$(cat "$SRV/.pointwise-commit")" = "$C2" ]'
check "the settings file is untouched" '[ "$(shasum "$SRV/.env" | cut -d" " -f1)" = "$ENV_BEFORE" ]'
check "the server's own files are kept (offsite script, backups)" '[ -f "$SRV/deploy/offsite.sh" ] && [ -f "$SRV/backups/keep.pwbackup" ]'
check "no staging folder is left" '! ls -d "$SRV"/.release-* >/dev/null 2>&1'
check "the address was checked from here" '[[ "$OUT" == *"/login answers"* ]]'

echo "Again"
rm -f "$SRV/.deployed"
OUT="$(P "$C2" 2>&1)"
check "the same commit again does nothing" '[[ "$OUT" == *"already runs"* ]] && [ ! -f "$SRV/.deployed" ]'

echo "A failing deploy"
echo v3 > "$REPO/version.txt"; git -C "$REPO" -c user.name=t -c user.email=t@t commit -qam third; C3="$(git -C "$REPO" rev-parse HEAD)"
OUT="$(PW_PROMOTE_DEPLOY_CMD=false bash "$REPO/scripts/promote-to-prod.sh" --to tester@server --dir "$SRV" --ref "$C3" --skip-checks --yes 2>&1)"; RC=$?
check "it fails and says how to go back" '[ "$RC" != 0 ] && [[ "$OUT" == *"--ref $C2"* ]]'
check "the recorded commit stays the running one" '[ "$(cat "$SRV/.pointwise-commit")" = "$C2" ]'

echo "Hybrid access: the checks from here (Caddyfile.hybrid on ports 80/443 of this machine, a stub web app behind it)"
if lsof -nP -iTCP:80 -sTCP:LISTEN >/dev/null 2>&1 || lsof -nP -iTCP:443 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "  skipped: ports 80 or 443 are in use here"
else
  NAME=home-server.tail1234.ts.net
  SRV2="$TMP/server-hybrid"; mkdir -p "$SRV2"
  git -C "$REPO" archive "$C2" | tar -xf - -C "$SRV2"
  PW_LAN_IP=127.0.0.1 PW_ENV_FILE="$SRV2/.env" PW_DEPLOY_DIR="$SRV2" bash "$SRV2/deploy/install.sh" --hybrid --yes --no-start >/dev/null 2>&1
  printf '%s\n' "$C2" > "$SRV2/.pointwise-commit"; touch "$SRV2/.pw-production"
  # the stub web app: what NextAuth's csrf route sends (a __Host- cookie, Secure), 200 everywhere else
  printf ':3000 {\n\theader Set-Cookie "__Host-next-auth.csrf-token=x; Path=/; Secure; HttpOnly; SameSite=Lax"\n\trespond "ok" 200\n}\n' > "$TMP/app.Caddyfile"
  docker network create "$HNET" >/dev/null
  docker run -d --name "$HAPP" --network "$HNET" --network-alias frontend -v "$TMP/app.Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.8-alpine >/dev/null
  docker run -d --name "$HCADDY" --network "$HNET" -p 127.0.0.1:80:80 -p 127.0.0.1:443:443 -e PW_TAILSCALE_HOST="$NAME" \
    -v "$SRV2/deploy/Caddyfile.hybrid:/etc/caddy/Caddyfile:ro" -v "$SRV2/deploy/certs:/certs:ro" caddy:2.8-alpine >/dev/null
  for _ in 1 2 3 4 5 6 7 8 9 10; do curl -s -o /dev/null http://127.0.0.1/ && break; sleep 1; done
  echo v4 > "$REPO/version.txt"; git -C "$REPO" -c user.name=t -c user.email=t@t commit -qam fourth; C4="$(git -C "$REPO" rev-parse HEAD)"
  # curl verifies certificates as usual; it is told to trust this test certificate (the real one is from Let's Encrypt)
  OUT="$(CURL_CA_BUNDLE="$SRV2/deploy/certs/ts.crt" PW_LAN_IP=127.0.0.1 PW_PROMOTE_DEPLOY_CMD=true bash "$REPO/scripts/promote-to-prod.sh" --to tester@server --dir "$SRV2" --ref "$C4" --skip-checks --yes 2>&1)"; RC=$?
  [ -n "${DEBUG:-}" ] && printf '%s\n' "$OUT"
  check "it succeeds" '[ "$RC" = 0 ] && [[ "$OUT" == *"is live at https://$NAME"* ]]'
  check "the certificate is refreshed before the deploy" '[[ "$OUT" == *"valid until"* ]]'
  check "the home-network address answers on the https name" '[[ "$OUT" == *"Home network (127.0.0.1): https://$NAME/login answers"* ]]'
  check "plain http on the LAN address leads to the https name" '[[ "$OUT" == *"http://127.0.0.1 sends browsers to https://$NAME"* ]]'
  check "the sign-in cookie is checked (__Host-, Secure)" '[[ "$OUT" == *"Sign-in cookies are __Host- and Secure"* ]]'
  check "an unreachable tailnet address is a warning, not a failure" '[[ "$OUT" == *"Tailscale (100.101.102.103)"* ]]'
fi

echo
if [ "$FAILS" -eq 0 ]; then echo "All tests passed."; else echo "$FAILS test(s) failed."; exit 1; fi
