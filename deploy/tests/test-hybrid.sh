#!/usr/bin/env bash
# Tests for hybrid access (one https name on the home network and through Tailscale): the settings install.sh --hybrid and
# deploy/hybrid.sh write, switching back with --off, deploy/check-env.sh, and the web server itself (Caddyfile.hybrid in a real
# Caddy container: the certificate, the https name and the redirect from plain http). Uses a fake `tailscale` whose `cert`
# makes a self-signed certificate, and throwaway settings files: it never touches a real .env, tailnet or running stack.
# Needs Docker and openssl.
#
#   bash deploy/tests/test-hybrid.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
TMP="$(mktemp -d)"
NET="pw-hybrid-test-$$" CT="pw-hybrid-caddy-$$"
cleanup() { docker rm -f "$CT" >/dev/null 2>&1; docker network rm "$NET" >/dev/null 2>&1; rm -rf "$TMP"; }
trap cleanup EXIT
FAILS=0
pass() { printf ' \033[32mok\033[0m  %s\n' "$1"; }
fail() { printf ' \033[31mFAIL\033[0m %s\n' "$1"; FAILS=$((FAILS + 1)); }
check() { if eval "$2"; then pass "$1"; else fail "$1"; fi; }
caddy_of() { printf "%s" "$1" | awk '/^  caddy:/{f=1;next} /^  [a-z][a-z0-9_-]*:$/{f=0} f'; }
val() { grep -E "^$1=" "$2" | tail -n 1 | cut -d= -f2-; }

NAME=home-server.tail1234.ts.net
mkdir -p "$TMP/bin"
cat > "$TMP/bin/tailscale" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  status) printf '%s' "${FAKE_TS_JSON:-}" ;;
  ip) echo 100.101.102.103 ;;
  serve) echo "$*" >> "$FAKE_TS_LOG" ;;
  cert)
    shift; c="" k="" n=""
    while [ $# -gt 0 ]; do case "$1" in --cert-file) c=$2; shift 2 ;; --key-file) k=$2; shift 2 ;; *) n=$1; shift ;; esac; done
    echo "cert $n" >> "$FAKE_TS_LOG"
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days "${FAKE_CERT_DAYS:-90}" -subj "/CN=$n" \
      -addext "subjectAltName=DNS:$n" -keyout "$k" -out "$c" >/dev/null 2>&1 ;;
esac
FAKE
chmod +x "$TMP/bin/tailscale"
REAL_DOCKER="$(command -v docker)"
cat > "$TMP/bin/docker" <<FAKE
#!/usr/bin/env bash
[ "\$1" = info ] && exit 0
exec "$REAL_DOCKER" "\$@"
FAKE
chmod +x "$TMP/bin/docker"
export PATH="$TMP/bin:$PATH" FAKE_TS_LOG="$TMP/ts.log" PW_LAN_IP=192.168.1.20 COMPOSE_PROJECT_NAME=pwhybridtest
export FAKE_TS_JSON='{"BackendState":"Running","Self":{"DNSName":"home-server.tail1234.ts.net."},"CertDomains":["home-server.tail1234.ts.net"]}'

echo "Installing with --hybrid (settings only, nothing started)"
D1="$TMP/srv1"; mkdir -p "$D1"
ENV1="$D1/.env"
OUT="$(PW_DEPLOY_DIR="$D1" PW_ENV_FILE="$ENV1" bash "$ROOT/deploy/install.sh" --hybrid --yes --no-start 2>&1)"
check "the installer finished" 'printf "%s" "$OUT" | grep -q "Not starting"'
check "the address is the one https name" '[ "$(val PW_PUBLIC_URL "$ENV1")" = "https://$NAME" ] && [ "$(val PW_ACCESS "$ENV1")" = hybrid ]'
check "Caddy serves that name with Caddyfile.hybrid" '[ "$(val PW_SITE_ADDRESS "$ENV1")" = "$NAME" ] && [ "$(val PW_TAILSCALE_HOST "$ENV1")" = "$NAME" ] && [ "$(val PW_CADDYFILE "$ENV1")" = Caddyfile.hybrid ]'
check "on every network, ports 80 and 443" '[ -z "$(val PW_BIND_PREFIX "$ENV1")" ] && [ "$(val PW_HTTP_PORT "$ENV1")" = 80 ] && [ "$(val PW_HTTPS_PORT "$ENV1")" = 443 ]'
check "the LAN address is recorded" '[ "$(val PW_LAN_ADDRESS "$ENV1")" = 192.168.1.20 ]'
check "the certificate was fetched into deploy/certs" '[ -s "$D1/deploy/certs/ts.crt" ] && [ -s "$D1/deploy/certs/ts.key" ] && grep -q "cert $NAME" "$FAKE_TS_LOG"'
check "the key is private" '[ "$(stat -f %Lp "$D1/deploy/certs/ts.key" 2>/dev/null || stat -c %a "$D1/deploy/certs/ts.key")" = 600 ]'
check "push gets an https subject" '[ "$(val VAPID_SUBJECT "$ENV1")" = "https://$NAME" ] && [ -n "$(val VAPID_PUBLIC_KEY "$ENV1")" ]'
check "no Tailscale serve (Caddy holds the certificate itself)" '! grep -q "^serve" "$FAKE_TS_LOG"'
CFG="$(docker compose --project-directory "$ROOT" --env-file "$ENV1" -f "$ROOT/docker-compose.prod.yml" config 2>/dev/null)"
check "compose accepts the settings" '[ -n "$CFG" ]'
check "Caddy is published on every network (no host_ip)" '[ -n "$(caddy_of "$CFG" | grep published)" ] && ! caddy_of "$CFG" | grep -q host_ip'
check "Caddy mounts Caddyfile.hybrid and the certificates read-only" 'caddy_of "$CFG" | grep -q "Caddyfile.hybrid" && caddy_of "$CFG" | grep -q "target: /certs"'
check "the API and sign-in follow the https name" 'printf "%s" "$CFG" | grep -q "NEXTAUTH_URL: https://$NAME" && printf "%s" "$CFG" | grep -q "CORS_ORIGINS: https://$NAME"'

echo "Checking the settings (deploy/check-env.sh)"
ce() { PW_DEPLOY_DIR="$D1" PW_ENV_FILE="$1" bash "$ROOT/deploy/check-env.sh" >/dev/null 2>&1; }
check "a complete hybrid install passes" 'ce "$ENV1"'
cp "$ENV1" "$TMP/missing.env"; sed -i.bak '/^NEXTAUTH_SECRET=/d' "$TMP/missing.env"
check "a missing secret fails" '! ce "$TMP/missing.env"'
cp "$ENV1" "$TMP/cm.env"; printf 'TOKEN_ENC_KEY=CHANGE_ME_token_encryption_key_32_characters_or_more\n' >> "$TMP/cm.env"
check "a CHANGE_ME value fails" '! ce "$TMP/cm.env"'
cp "$ENV1" "$TMP/mismatch.env"; printf 'PW_PUBLIC_URL=https://other.example.org\n' >> "$TMP/mismatch.env"
check "hybrid with an address that is not the name fails" '! ce "$TMP/mismatch.env"'
check "hybrid without a certificate fails" '! PW_DEPLOY_DIR="$TMP/nowhere" PW_ENV_FILE="$ENV1" bash "$ROOT/deploy/check-env.sh" >/dev/null 2>&1'
check "values are never printed" '! PW_DEPLOY_DIR="$D1" PW_ENV_FILE="$TMP/missing.env" bash "$ROOT/deploy/check-env.sh" 2>&1 | grep -q "$(val JWT_ACCESS_SECRET "$ENV1")"'

echo "Switching an installed server to hybrid access and back"
D2="$TMP/srv2"; mkdir -p "$D2"; ENV2="$D2/.env"
PW_DEPLOY_DIR="$D2" PW_ENV_FILE="$ENV2" bash "$ROOT/deploy/install.sh" --private-address http://192.168.1.20 --yes --no-start >/dev/null 2>&1
REFUSE="$(PW_DEPLOY_DIR="$D2" PW_ENV_FILE="$ENV2" bash "$ROOT/deploy/install.sh" --hybrid --yes --no-start 2>&1)"
check "install --hybrid refuses to silently change an existing install" '[[ "$REFUSE" == *"deploy/hybrid.sh"* ]] && [ "$(val PW_PUBLIC_URL "$ENV2")" = http://192.168.1.20 ]'
PW_DEPLOY_DIR="$D2" PW_ENV_FILE="$ENV2" bash "$ROOT/deploy/hybrid.sh" --no-start >/dev/null 2>&1
check "switched to the https name" '[ "$(val PW_PUBLIC_URL "$ENV2")" = "https://$NAME" ] && [ "$(val PW_ACCESS "$ENV2")" = hybrid ] && [ -s "$D2/deploy/certs/ts.crt" ]'
check "the previous address is remembered" '[ "$(val PW_PREVIOUS_PW_PUBLIC_URL "$ENV2")" = http://192.168.1.20 ]'
PW_DEPLOY_DIR="$D2" PW_ENV_FILE="$ENV2" bash "$ROOT/deploy/hybrid.sh" --no-start >/dev/null 2>&1
check "running it again keeps the original previous address" '[ "$(val PW_PREVIOUS_PW_PUBLIC_URL "$ENV2")" = http://192.168.1.20 ]'
OUTR="$(PW_DEPLOY_DIR="$D2" PW_ENV_FILE="$ENV2" bash "$ROOT/deploy/hybrid.sh" --refresh --no-start 2>&1)"
check "--refresh renews the certificate and keeps the address" '[[ "$OUTR" == *"valid until"* ]] && [ "$(val PW_PUBLIC_URL "$ENV2")" = "https://$NAME" ]'
NEWJSON='{"BackendState":"Running","Self":{"DNSName":"renamed.tail1234.ts.net."},"CertDomains":["renamed.tail1234.ts.net"]}'
FAKE_TS_JSON="$NEWJSON" PW_DEPLOY_DIR="$D2" PW_ENV_FILE="$ENV2" bash "$ROOT/deploy/hybrid.sh" --refresh --no-start >/dev/null 2>&1
check "--refresh follows a renamed machine" '[ "$(val PW_PUBLIC_URL "$ENV2")" = https://renamed.tail1234.ts.net ] && openssl x509 -noout -subject -in "$D2/deploy/certs/ts.crt" | grep -q renamed'
PW_DEPLOY_DIR="$D2" PW_ENV_FILE="$ENV2" bash "$ROOT/deploy/hybrid.sh" --off --no-start >/dev/null 2>&1
check "--off restores the old address" '[ "$(val PW_PUBLIC_URL "$ENV2")" = http://192.168.1.20 ] && [ -z "$(val PW_ACCESS "$ENV2")" ] && [ "$(val PW_CADDYFILE "$ENV2")" = "" ]'
check "--refresh refuses when hybrid access is off" '! PW_DEPLOY_DIR="$D2" PW_ENV_FILE="$ENV2" bash "$ROOT/deploy/hybrid.sh" --refresh --no-start >/dev/null 2>&1'

echo "The web server (Caddyfile.hybrid in Caddy)"
docker network create "$NET" >/dev/null
if docker run -d --name "$CT" --network "$NET" -p 127.0.0.1::80 -p 127.0.0.1::443 -e PW_TAILSCALE_HOST="$NAME" \
     -v "$ROOT/deploy/Caddyfile.hybrid:/etc/caddy/Caddyfile:ro" -v "$D1/deploy/certs:/certs:ro" caddy:2.8-alpine >/dev/null 2>&1; then
  HP="$(docker port "$CT" 80/tcp | head -n 1 | sed 's/.*://')" SP="$(docker port "$CT" 443/tcp | head -n 1 | sed 's/.*://')"
  for _ in 1 2 3 4 5 6 7 8 9 10; do curl -s -o /dev/null "http://127.0.0.1:$HP/" && break; sleep 1; done
  check "the configuration is valid" 'docker exec "$CT" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1'
  R="$(curl -s -o /dev/null -w "%{http_code} %{redirect_url}" -H "Host: 192.168.1.20" "http://127.0.0.1:$HP/login?x=1")"
  check "http://192.168.1.20 is redirected to the https name, keeping the path" '[ "$R" = "308 https://$NAME/login?x=1" ]'
  CERT="$(echo | openssl s_client -connect "127.0.0.1:$SP" -servername "$NAME" 2>/dev/null | openssl x509 -noout -subject 2>/dev/null)"
  check "https serves Tailscale's certificate for the name" '[[ "$CERT" == *"$NAME"* ]]'
  C="$(curl -sk -o /dev/null -w "%{http_code}" --resolve "$NAME:$SP:127.0.0.1" "https://$NAME:$SP/login")"
  check "https requests reach the proxy (502 here: no web app in this test)" '[ "$C" = 502 ]'
  D="$(curl -sk -o /dev/null -w "%{http_code}" --resolve "$NAME:$SP:127.0.0.1" "https://$NAME:$SP/api/docs")"
  check "the API reference stays hidden" '[ "$D" = 404 ]'
else
  fail "Caddy did not start (docker run caddy:2.8-alpine)"
fi

echo
if [ "$FAILS" -eq 0 ]; then echo "All tests passed."; else echo "$FAILS test(s) failed."; exit 1; fi
