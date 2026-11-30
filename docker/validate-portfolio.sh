#!/usr/bin/env bash
# Full Docker validation for the portfolio revision. Logs go to docker/logs/.
set -u
cd "$(dirname "$0")/.."
export AUTH_RATE_LIMIT_PER_MIN=2000 RATE_LIMIT_PER_MIN=20000 AI_RATE_LIMIT_PER_MIN=500   # E2E only: all traffic comes from one IP
# E2E must use the deterministic offline model, never a paid provider
export ANTHROPIC_API_KEY= OPENAI_API_KEY= GEMINI_API_KEY= AI_ENABLE_MOCK=true
# E2E fixtures expect the fictional demo catalog
export SEED_CATALOG=demo SEED_RETIRE_DEMO=false POINTWISE_DB=pointwise_e2e   # E2E on its own database, never the app's
# alert-email inbox for E2E (synthetic alerts are posted to the inbound endpoint)
export INBOUND_EMAIL_DOMAIN=in.pointwise.test INBOUND_EMAIL_SECRET=e2e-inbound-secret-0123456789 INBOUND_AUTHSERV_ID=mx.pointwise.test
# LoyaltySync with the fictional mock provider; the e2e browser shares the frontend's network, so pages use service names
export LOYALTYSYNC_URL=http://loyaltysync:4100 LOYALTYSYNC_API_KEY=lsk_e2etenant01_0123456789abcdef0123456789 LOYALTYSYNC_WEBHOOK_SECRET=e2e-loyaltysync-webhook-secret-0123456789
export LS_PUBLIC_URL=http://loyaltysync:4100 LS_MOCK_PROVIDER_URL=http://loyaltysync-mock:4199 LS_TICK_MS=5000
export BENEFITSYNC_URL=http://benefitsync:4200 BENEFITSYNC_API_KEY=lsk_e2ebstenant1_0123456789abcdef0123456789 BENEFITSYNC_WEBHOOK_SECRET=e2e-benefitsync-webhook-secret-0123456789
export BS_PUBLIC_URL=http://benefitsync:4200 BS_MOCK_ISSUER_URL=http://benefitsync-mock:4299 BS_TICK_MS=5000
# the sync services and their mock providers are part of the default stack
LS=""
L=docker/logs
run() { local name=$1; shift; "$@" > "$L/$name.log" 2>&1; echo "$name exit=$?" | tee -a "$L/validate-summary.txt"; }
: > "$L/validate-summary.txt"

run build-final docker compose --profile test --profile e2e --profile cypress --profile loyaltysync-test --profile benefitsync-test $LS build
run up-final docker compose $LS up -d
for i in $(seq 1 60); do
  docker compose ps --format '{{.Service}} {{.Status}}' | grep -q 'frontend.*(healthy)' && break
  sleep 3
done
docker compose ps --format 'table {{.Service}}\t{{.Status}}' > "$L/ps-final.txt"
run backend-tests-final docker compose --profile test run --rm backend-tests
run platform-check sh -c 'cd sync-platform && node scripts/sync-into.js ../loyaltysync --check && node scripts/sync-into.js ../benefitsync --check && node scripts/sync-into.js ../sync-runner --check'
# the local runner (PointWise Sync) runs on this computer, in its real browser: teach mode, sign-in, the job loop, sync.sh
run sync-runner-tests sh -c 'cd sync-runner && npm ci --no-audit --no-fund --loglevel=error && npm test'
run loyaltysync-tests docker compose --profile loyaltysync-test run --rm loyaltysync-tests
run benefitsync-tests docker compose --profile benefitsync-test run --rm benefitsync-tests
run playwright-final-1 docker compose --profile e2e run --rm e2e
run playwright-final-2 docker compose --profile e2e run --rm e2e
run cypress-final-1 docker compose --profile cypress run --rm cypress
run cypress-final-2 docker compose --profile cypress run --rm cypress
# put the app stack back on its own database (real catalog) with normal settings (the sync services stay on, with their defaults)
env -u BENEFITSYNC_URL -u BENEFITSYNC_API_KEY -u BENEFITSYNC_WEBHOOK_SECRET -u BS_PUBLIC_URL -u BS_MOCK_ISSUER_URL -u BS_TICK_MS -u LOYALTYSYNC_URL -u LOYALTYSYNC_API_KEY -u LOYALTYSYNC_WEBHOOK_SECRET -u LS_PUBLIC_URL -u LS_MOCK_PROVIDER_URL -u LS_TICK_MS -u POINTWISE_DB -u SEED_CATALOG -u SEED_RETIRE_DEMO -u AUTH_RATE_LIMIT_PER_MIN -u RATE_LIMIT_PER_MIN -u AI_RATE_LIMIT_PER_MIN -u INBOUND_EMAIL_DOMAIN -u INBOUND_EMAIL_SECRET -u INBOUND_AUTHSERV_ID -u AI_ENABLE_MOCK -u ANTHROPIC_API_KEY -u OPENAI_API_KEY -u GEMINI_API_KEY docker compose up -d > "$L/restore-app.log" 2>&1
echo done >> "$L/validate-summary.txt"
