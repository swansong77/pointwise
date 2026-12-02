#!/usr/bin/env bash
# Sends a made-up card alert e-mail to the local API's inbound webhook, the way an inbound mail provider would, so the
# alert-email feature (docs/auto-capture.md) can be tried without a mail server. Development only: the message is synthetic.
#
#   bash scripts/send-test-alert.sh                                   a $12.34 alert for the demo member, card ending 4321
#   bash scripts/send-test-alert.sh --amount 23.45 --merchant "UBER *TRIP" --last4 1234
#   bash scripts/send-test-alert.sh --file message.eml                post your own raw MIME file instead
#   bash scripts/send-test-alert.sh --to u-<token>@in.pointwise.local     a given address (default: the member's own)
#   --email / --password    the member to sign in as (default demo@pointwise.local / Demo12345!)
#   --api URL               default http://localhost:4000
#   --env FILE              where to read the INBOUND_* settings (default: .env when the Docker stack runs the API, else backend/.env)
#
# The API needs INBOUND_EMAIL_DOMAIN and INBOUND_EMAIL_SECRET (and, to mark the message verified, INBOUND_AUTHSERV_ID).
# They are read from .env when the Docker stack runs the API, else from backend/.env. Uncomment the examples there, then
# restart the API (bash start.sh --no-build, or make dev-api).
#
# The answer is printed: {"accepted":true,"kind":"ALERT","status":"PROCESSED"} means it became a transaction on the card
# with those last digits; NEEDS_CARD means no card matched (it waits under "Which card?" on the Import page).
set -euo pipefail
# shellcheck source=scripts/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
cd "$PW_ROOT"

ENVF='' API=http://localhost:4000 EMAIL=demo@pointwise.local PASSWORD='Demo12345!' TO="" FILE="" AMOUNT=12.34 MERCHANT="TEST COFFEE" LAST4=4321
while [ $# -gt 0 ]; do
  case "$1" in
    --api) API="${2:?}"; shift ;;
    --env) ENVF="${2:?}"; shift; [ -f "$ENVF" ] || die "No such file: $ENVF" ;;
    --email) EMAIL="${2:?}"; shift ;;
    --password) PASSWORD="${2:?}"; shift ;;
    --to) TO="${2:?}"; shift ;;
    --file) FILE="${2:?}"; shift; [ -f "$FILE" ] || die "No such file: $FILE" ;;
    --amount) AMOUNT="${2:?}"; shift ;;
    --merchant) MERCHANT="${2:?}"; shift ;;
    --last4) LAST4="${2:?}"; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
  shift
done
command -v curl >/dev/null 2>&1 || die "curl is needed."

# the settings of the API that is running
if [ -z "$ENVF" ]; then
  ENVF=backend/.env
  if command -v docker >/dev/null 2>&1 && [ -n "$(dc ps -q --status running backend 2>/dev/null || true)" ]; then ENVF=.env; fi
fi
SECRET="$(file_get "$ENVF" INBOUND_EMAIL_SECRET)" DOMAIN="$(file_get "$ENVF" INBOUND_EMAIL_DOMAIN)" AUTHSERV="$(file_get "$ENVF" INBOUND_AUTHSERV_ID)"
[ -n "$SECRET" ] && [ -n "$DOMAIN" ] || die "INBOUND_EMAIL_DOMAIN and INBOUND_EMAIL_SECRET are not set in $ENVF. Uncomment the examples there and restart the API."

if [ -z "$TO" ]; then
  login="$(printf '{"email":"%s","password":"%s"}' "$EMAIL" "$PASSWORD")"
  token="$(curl -fsS --max-time 15 -H 'Content-Type: application/json' -d "$login" "$API/api/v1/auth/login" | sed -n 's/.*"accessToken":"\([^"]*\)".*/\1/p')" \
    || die "Could not sign in as $EMAIL at $API (is the API running?)"
  [ -n "$token" ] || die "Signing in as $EMAIL returned no token (does the account use two-step sign-in? pass --to instead)."
  TO="$(curl -fsS --max-time 15 -H "Authorization: Bearer $token" "$API/api/v1/capture/status" | sed -n 's/.*"address":"\([^"]*\)".*/\1/p')"
  [ -n "$TO" ] || die "The API reports no forwarding address. Is INBOUND_EMAIL_DOMAIN set for the running API (restart it after changing it)?"
fi

MSG="$(mktemp)"; trap 'rm -f "$MSG"' EXIT
if [ -n "$FILE" ]; then cat "$FILE" > "$MSG"
else
  day="$(LC_ALL=C date -u '+%B %-d, %Y' 2>/dev/null || LC_ALL=C date -u '+%B %d, %Y')"
  {
    # the receiving server's own verdict, as a provider stamps it (trusted only when it names INBOUND_AUTHSERV_ID)
    [ -z "$AUTHSERV" ] || printf 'Authentication-Results: %s; dkim=pass header.d=chase.com; spf=pass\r\n' "$AUTHSERV"
    printf 'From: Chase <no.reply.alerts@chase.com>\r\nTo: %s\r\nSubject: Your $%s transaction with %s\r\n' "$EMAIL" "$AMOUNT" "$MERCHANT"
    printf 'Date: %s\r\nMessage-ID: <pw-test-%s-%s@pointwise.local>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n' \
      "$(LC_ALL=C date -u '+%a, %d %b %Y %H:%M:%S +0000')" "$(date +%s)" "$$"
    printf 'You made a $%s transaction with %s on %s at 8:14 PM ET. Account ending in (...%s)\r\n' "$AMOUNT" "$MERCHANT" "$day" "$LAST4"
  } > "$MSG"
fi

say "Posting to $API/api/v1/inbound/email for $TO"
curl -sS --max-time 30 -w '\nHTTP %{http_code}\n' -X POST -H "X-Inbound-Secret: $SECRET" -H "X-Envelope-To: $TO" \
  -H 'Content-Type: message/rfc822' --data-binary "@$MSG" "$API/api/v1/inbound/email"
