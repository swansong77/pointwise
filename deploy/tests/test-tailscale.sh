#!/usr/bin/env bash
# Tests for push notification keys and Tailscale access in the deploy scripts. Uses a fake `tailscale` command and throwaway
# settings files: it never touches a real .env, a real tailnet or running containers. Needs Docker (for `compose config`),
# openssl and node.
#
#   bash deploy/tests/test-tailscale.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FAILS=0
pass() { printf ' \033[32mok\033[0m  %s\n' "$1"; }
fail() { printf ' \033[31mFAIL\033[0m %s\n' "$1"; FAILS=$((FAILS + 1)); }
check() { if eval "$2"; then pass "$1"; else fail "$1"; fi; }
caddy_of() { printf "%s" "$1" | awk '/^  caddy:/{f=1;next} /^  [a-z][a-z0-9_-]*:$/{f=0} f'; }
val() { grep -E "^$1=" "$2" | tail -n 1 | cut -d= -f2-; }

# ── a fake tailscale on PATH ────────────────────────────────────────────────────
mkdir -p "$TMP/bin"
cat > "$TMP/bin/tailscale" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  status) printf '%s' "${FAKE_TS_JSON:-}" ;;
  serve) echo "$*" >> "$FAKE_TS_LOG" ;;
esac
FAKE
chmod +x "$TMP/bin/tailscale"
# `docker info` only checks that Docker answers (and can hang on some Docker Desktop plugins); everything else is the real docker
REAL_DOCKER="$(command -v docker)"
cat > "$TMP/bin/docker" <<FAKE
#!/usr/bin/env bash
[ "\$1" = info ] && exit 0
exec "$REAL_DOCKER" "\$@"
FAKE
chmod +x "$TMP/bin/docker"
export PATH="$TMP/bin:$PATH" FAKE_TS_LOG="$TMP/serve.log"
RUNNING='{"Version":"1.80.0","BackendState":"Running","Self":{"ID":"n1","HostName":"home","DNSName":"home-server.tail1234.ts.net.","OS":"linux"},"CertDomains":["home-server.tail1234.ts.net"],"Peer":{"p":{"DNSName":"phone.tail1234.ts.net."}}}'
NOCERT='{"BackendState":"Running","Self":{"DNSName":"home-server.tail1234.ts.net."},"CertDomains":null}'
STOPPED='{"BackendState":"Stopped","Self":{"DNSName":""}}'

echo "Push notification keys"
(
  # shellcheck source=deploy/lib.sh
  . "$ROOT/deploy/lib.sh"
  gen_vapid
  printf '%s\n%s\n' "$VAPID_PUB" "$VAPID_PRIV" > "$TMP/vapid"
)
PUB="$(sed -n 1p "$TMP/vapid")" PRIV="$(sed -n 2p "$TMP/vapid")"
check "the public key is a 65-byte point (87 base64url characters)" '[ ${#PUB} -eq 87 ]'
check "the private key is 32 bytes (43 base64url characters)" '[ ${#PRIV} -eq 43 ]'
check "the public key is the one that belongs to the private key" \
  '[ "$(node -e "const c=require(\"crypto\").createECDH(\"prime256v1\");c.setPrivateKey(Buffer.from(process.argv[1],\"base64url\"));process.stdout.write(c.getPublicKey().toString(\"base64url\"))" "$PRIV")" = "$PUB" ]'

ENV1="$TMP/keep.env"
printf 'PW_PUBLIC_URL=https://pw.example.org\nVAPID_PUBLIC_KEY=existing-public\nVAPID_PRIVATE_KEY=existing-private\n' > "$ENV1"
( PW_ENV_FILE="$ENV1"; . "$ROOT/deploy/lib.sh"; ensure_vapid >/dev/null )
check "an existing key pair is never replaced" '[ "$(val VAPID_PUBLIC_KEY "$ENV1")" = existing-public ] && [ "$(val VAPID_PRIVATE_KEY "$ENV1")" = existing-private ]'
check "the subject becomes the https address" '[ "$(val VAPID_SUBJECT "$ENV1")" = https://pw.example.org ]'
ENV2="$TMP/http.env"
printf 'PW_PUBLIC_URL=http://192.168.1.20\n' > "$ENV2"
( PW_ENV_FILE="$ENV2"; . "$ROOT/deploy/lib.sh"; ensure_vapid >/dev/null )
K2="$(val VAPID_PUBLIC_KEY "$ENV2")"
check "a server without keys gets a pair" '[ ${#K2} -eq 87 ] && [ -n "$(val VAPID_PRIVATE_KEY "$ENV2")" ]'
check "an http address gets no https subject" '[ -z "$(val VAPID_SUBJECT "$ENV2")" ]'

echo "Reading this machine's Tailscale name"
name_of() { ( . "$ROOT/deploy/lib.sh"; FAKE_TS_JSON="$1" ts_name ) 2>&1; }
check "a running tailnet with HTTPS gives the ts.net name, without the final dot" '[ "$(name_of "$RUNNING")" = home-server.tail1234.ts.net ]'
check "HTTPS certificates off is explained" '[[ "$(name_of "$NOCERT")" == *"HTTPS certificates are off"* ]]'
check "a stopped Tailscale is explained" '[[ "$(name_of "$STOPPED")" == *"not connected"* ]]'
check "PW_TS_NAME overrides the lookup" '[ "$( (. "$ROOT/deploy/lib.sh"; PW_TS_NAME=box.tail9.ts.net. ts_name) )" = box.tail9.ts.net ]'

echo "Installing with --tailscale (settings only, nothing started)"
ENV3="$TMP/install.env"
OUT="$(FAKE_TS_JSON="$RUNNING" PW_ENV_FILE="$ENV3" COMPOSE_PROJECT_NAME=pwtest bash "$ROOT/deploy/install.sh" --tailscale --yes --no-start 2>&1)"
check "the installer finished" 'printf "%s" "$OUT" | grep -q "Not starting"'
check "the address is the ts.net https name" '[ "$(val PW_PUBLIC_URL "$ENV3")" = https://home-server.tail1234.ts.net ]'
check "the web server speaks plain HTTP behind Tailscale" '[ "$(val PW_SITE_ADDRESS "$ENV3")" = ":80" ]'
check "its ports stay on this machine" '[ "$(val PW_BIND_PREFIX "$ENV3")" = "127.0.0.1:" ]'
check "free local ports were chosen" '[ "$(val PW_HTTP_PORT "$ENV3")" -ge 8080 ] && [ "$(val PW_HTTPS_PORT "$ENV3")" -ge 8443 ]'
check "push keys and an https subject were created" '[ -n "$(val VAPID_PUBLIC_KEY "$ENV3")" ] && [ "$(val VAPID_SUBJECT "$ENV3")" = https://home-server.tail1234.ts.net ]'
CFG="$(docker compose --project-directory "$ROOT" --env-file "$ENV3" -f "$ROOT/docker-compose.prod.yml" config 2>/dev/null)"
check "Docker publishes the web server on 127.0.0.1 only" 'caddy_of "$CFG" | grep -q "host_ip: 127.0.0.1"'
check "the web server uses the Tailscale config, told the ts.net name" 'caddy_of "$CFG" | grep -q "Caddyfile.tailscale" && caddy_of "$CFG" | grep -q "PW_TAILSCALE_HOST: home-server.tail1234.ts.net"'
check "the sign-in address the web app uses is the https one" 'printf "%s" "$CFG" | grep -q "NEXTAUTH_URL: https://home-server.tail1234.ts.net"'

echo "The Tailscale web server config (needs the caddy image)"
if docker image inspect caddy:2.8-alpine >/dev/null 2>&1 || docker pull -q caddy:2.8-alpine >/dev/null 2>&1; then
  for f in Caddyfile Caddyfile.tailscale; do
    check "$f is a valid Caddy config" 'docker run --rm -e PW_SITE_ADDRESS=:80 -e PW_TAILSCALE_HOST=home-server.tail1234.ts.net -v "$ROOT/deploy:/d:ro" caddy:2.8-alpine caddy validate --adapter caddyfile --config /d/$f >/dev/null 2>&1'
  done
  # a stand-in web app that echoes what it is told, behind the real Caddy with the Tailscale config
  NET="pwts-$$"
  docker network create "$NET" >/dev/null
  docker run -d --rm --name "$NET-app" --network "$NET" --network-alias frontend caddy:2.8-alpine \
    caddy respond --listen :3000 --body '{http.request.host}|{http.request.header.X-Forwarded-Proto}|{http.request.header.X-Forwarded-Host}' >/dev/null
  docker run -d --rm --name "$NET-proxy" --network "$NET" -p 127.0.0.1:18089:80 -e PW_TAILSCALE_HOST=home-server.tail1234.ts.net \
    -v "$ROOT/deploy/Caddyfile.tailscale:/etc/caddy/Caddyfile:ro" caddy:2.8-alpine >/dev/null
  SEEN=""
  for _ in 1 2 3 4 5 6 7 8 9 10; do SEEN="$(curl -s -H "Host: 127.0.0.1:8080" -H "X-Forwarded-Proto: http" http://127.0.0.1:18089/ 2>/dev/null)"; [ -n "$SEEN" ] && break; sleep 1; done
  check "the web app is told the browser's https ts.net address, whatever Tailscale forwarded" '[ "$SEEN" = "home-server.tail1234.ts.net|https|home-server.tail1234.ts.net" ]'
  docker rm -f "$NET-app" "$NET-proxy" >/dev/null 2>&1; docker network rm "$NET" >/dev/null 2>&1
else
  fail "the caddy:2.8-alpine image is not available (Docker not answering?)"
fi

echo "A normal private-address install is unchanged"
ENV4="$TMP/private.env"
PW_ENV_FILE="$ENV4" COMPOSE_PROJECT_NAME=pwtest bash "$ROOT/deploy/install.sh" --private-address http://192.168.1.20 --yes --no-start >/dev/null 2>&1
CFG4="$(docker compose --project-directory "$ROOT" --env-file "$ENV4" -f "$ROOT/docker-compose.prod.yml" config 2>/dev/null)"
check "it is published on every network, as before" '[ -n "$(caddy_of "$CFG4" | grep published)" ] && ! caddy_of "$CFG4" | grep -q host_ip'
check "it still gets push keys (push itself needs https)" '[ -n "$(val VAPID_PUBLIC_KEY "$ENV4")" ]'
check "no Tailscale settings" '[ -z "$(val PW_ACCESS "$ENV4")" ] && [ -z "$(val PW_BIND_PREFIX "$ENV4")" ]'

echo "Switching an installed server to Tailscale and back"
cp "$ENV4" "$TMP/switch.env"
ENV5="$TMP/switch.env"
OUT5="$(FAKE_TS_JSON="$RUNNING" PW_ENV_FILE="$ENV5" COMPOSE_PROJECT_NAME=pwtest bash "$ROOT/deploy/tailscale.sh" --no-start 2>&1)"
check "switched to the ts.net address" '[ "$(val PW_PUBLIC_URL "$ENV5")" = https://home-server.tail1234.ts.net ] && [ "$(val PW_ACCESS "$ENV5")" = tailscale ]'
check "the previous address is remembered" '[ "$(val PW_PREVIOUS_PW_PUBLIC_URL "$ENV5")" = http://192.168.1.20 ]'
check "running it again keeps the original previous address" \
  'FAKE_TS_JSON="$RUNNING" PW_ENV_FILE="$ENV5" COMPOSE_PROJECT_NAME=pwtest bash "$ROOT/deploy/tailscale.sh" --no-start >/dev/null 2>&1; [ "$(val PW_PREVIOUS_PW_PUBLIC_URL "$ENV5")" = http://192.168.1.20 ]'
KEY_BEFORE="$(val VAPID_PUBLIC_KEY "$ENV5")"
FAKE_TS_JSON="$RUNNING" PW_ENV_FILE="$ENV5" COMPOSE_PROJECT_NAME=pwtest bash "$ROOT/deploy/tailscale.sh" --off --no-start >/dev/null 2>&1
check "--off restores the old address and network binding" '[ "$(val PW_PUBLIC_URL "$ENV5")" = http://192.168.1.20 ] && [ -z "$(val PW_BIND_PREFIX "$ENV5")" ] && [ -z "$(val PW_ACCESS "$ENV5")" ]'
check "--off asks Tailscale to stop serving" 'grep -q "serve --https=443 off" "$FAKE_TS_LOG"'
check "--off keeps the push keys (phones stay subscribed)" '[ "$(val VAPID_PUBLIC_KEY "$ENV5")" = "$KEY_BEFORE" ]'
REFUSE="$(FAKE_TS_JSON="$RUNNING" PW_ENV_FILE="$ENV4" COMPOSE_PROJECT_NAME=pwtest bash "$ROOT/deploy/install.sh" --tailscale --yes --no-start 2>&1)"
check "install --tailscale refuses to silently change an existing install" '[[ "$REFUSE" == *"deploy/tailscale.sh"* ]] && [ "$(val PW_PUBLIC_URL "$ENV4")" = http://192.168.1.20 ]'

echo
if [ "$FAILS" -eq 0 ]; then echo "All tests passed."; else echo "$FAILS test(s) failed."; exit 1; fi
