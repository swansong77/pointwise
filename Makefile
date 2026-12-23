# PointWise developer commands. `make help` lists them. Every target calls the same scripts and npm commands the guides
# describe (docs/guides/01-local-development.md), so either way works.
SHELL := /bin/bash
.DEFAULT_GOAL := help

# the packages with unit tests and a type check (sync-runner's tests drive a real Chrome: make test-runner)
UNIT_PACKAGES := backend frontend sync-platform loyaltysync benefitsync
TSC_PACKAGES  := backend frontend sync-platform loyaltysync benefitsync

.PHONY: help setup doctor up up-fast status down reset infra dev-api dev-web dev-worker dev-scheduler dev-notification \
        build companion-build test test-cov test-integration test-runner test-docker test-e2e test-cypress lint typecheck check \
        db-migrate db-seed db-reset db-studio prisma-sync prisma-check sync-copy sync-check send-test-alert logs \
        test-deploy server-prep promote

help: ## list the commands
	@awk 'BEGIN{FS=":.*## "} /^[a-z][a-z0-9-]*:.*## /{printf "  \033[36mmake %-18s\033[0m %s\n", $$1, $$2} /^## /{printf "\n\033[1m%s\033[0m\n", substr($$0,4)}' $(MAKEFILE_LIST)

## Setup
setup: ## one-command setup for running the apps on this computer (dependencies, settings, database, seed)
	bash scripts/setup.sh
doctor: ## check this machine: tools, settings, packages, Postgres, Redis, ports, browser, running apps
	bash scripts/doctor.sh

## The whole stack in Docker (Path A)
up: ## build and start everything, wait until healthy (bash start.sh)
	bash start.sh
up-fast: ## start everything with the images you have
	bash start.sh --no-build
status: ## what is running
	bash start.sh --status
down: ## stop everything; data is kept
	bash start.sh --stop
reset: ## stop and DELETE all local data (asks first)
	bash start.sh --reset
logs: ## follow the API and sync service logs
	docker compose logs -f --tail 100 backend loyaltysync benefitsync

## Apps on this computer (Path B; run make setup first)
infra: ## start only Postgres, Redis and MailHog
	docker compose up -d postgres redis mailhog
dev-api: ## API on :4000 with reload
	cd backend && npm run start:dev
dev-web: ## web app on :3000 with hot reload
	cd frontend && npm run dev
dev-worker: ## queued jobs (needs a build: make build)
	cd backend && npm run start:worker
dev-scheduler: ## the cron schedule (needs a build)
	cd backend && npm run start:scheduler
dev-notification: ## e-mail and push delivery (needs a build)
	cd backend && npm run start:notification

## Build and check
build: ## build the API, the web app, both sync services, PointWise Sync and PointWise Companion
	cd backend && npm run build
	cd frontend && npm run build
	cd loyaltysync && npm run build
	cd benefitsync && npm run build
	cd sync-runner && npm run build
	bash extension-companion/build.sh
companion-build: ## build the unified PointWise Companion browser extension (dist & dist-firefox)
	bash extension-companion/build.sh
typecheck: ## tsc --noEmit in every package (what each package's `npm run lint` does)
	@set -e; for p in $(TSC_PACKAGES); do echo "== $$p"; (cd $$p && npm run -s lint); done
	cd sync-runner && npx tsc -p tsconfig.json --noEmit
lint: typecheck sync-check prisma-check ## type check plus sync-platform and Prisma schema copy checks (there is no ESLint in this repository)
test: ## unit tests in every package (no database needed)
	@set -e; for p in $(UNIT_PACKAGES); do echo "== $$p"; (cd $$p && npm test --silent); done
test-cov: ## unit tests with coverage
	@set -e; for p in $(UNIT_PACKAGES); do echo "== $$p"; (cd $$p && npm run -s test:cov); done
test-integration: ## API, LoyaltySync and BenefitSync integration tests (Postgres and Redis up: make infra)
	cd backend && DATABASE_URL=postgresql://pointwise:pointwise@localhost:5432/pointwise_test?schema=public npm run test:integration
	cd loyaltysync && npm run test:integration
	cd benefitsync && npm run test:integration
test-runner: ## PointWise Sync's tests (drive a real Chrome)
	cd sync-runner && npm test
test-docker: ## the API's unit and integration tests inside Docker (no Node.js needed)
	docker compose --profile test run --rm backend-tests
test-e2e: ## Playwright end-to-end tests against the running Docker stack
	docker compose --profile e2e run --rm e2e
test-cypress: ## Cypress end-to-end tests against the running Docker stack
	docker compose --profile cypress run --rm cypress
test-deploy: ## the deploy scripts' tests (throwaway settings, fake Tailscale and SSH; needs Docker)
	@set -e; for t in deploy/tests/test-*.sh; do echo "== $$t"; bash $$t; done
check: lint test ## everything a pull request should pass without Docker: type check, copy check, unit tests

## Database (the API's; Path B)
db-migrate: ## apply the API's migrations
	cd backend && npx prisma migrate deploy && npx prisma generate
db-seed: ## add sample data (safe to repeat; SEED_CATALOG=demo|real|both)
	cd backend && npm run build && npm run seed
db-studio: ## browse the database in Prisma Studio
	cd backend && npx prisma studio
db-reset: ## DELETE the API's development database and recreate it with sample data (make db-reset YES=1)
	@[ "$(YES)" = "1" ] || { echo "This deletes the 'pointwise' development database. Run: make db-reset YES=1"; exit 1; }
	docker compose stop backend worker scheduler notification-service >/dev/null 2>&1 || true
	docker compose exec -T postgres dropdb -U pointwise --if-exists --force pointwise
	docker compose exec -T postgres createdb -U pointwise -O pointwise pointwise
	$(MAKE) db-migrate db-seed

## Sync services
prisma-sync: ## copy canonical backend/prisma/schema.prisma to database/schema.prisma
	cd backend && npm run -s prisma:sync
prisma-check: ## check database/schema.prisma matches backend/prisma/schema.prisma
	diff -u backend/prisma/schema.prisma database/schema.prisma
sync-copy: ## copy sync-platform into loyaltysync, benefitsync and sync-runner after editing it
	cd sync-platform && npm run sync:all
sync-check: ## check the copies are current
	cd sync-platform && npm run -s check:all
	@node loyaltysync/scripts/sync-core.js --check && echo 'parser copies are current'
send-test-alert: ## send a made-up card alert e-mail to the local API (docs/auto-capture.md)
	bash scripts/send-test-alert.sh

## Production server (docs/DEPLOYMENT_HYBRID.md)
server-prep: ## audit the server, then with ARGS=--apply back up + remove test leftovers and prepare it (make server-prep TO=you@192.168.1.20)
	@[ -n "$(TO)" ] || { echo "Say which server: make server-prep TO=you@192.168.1.20 [ARGS=--apply]"; exit 1; }
	bash scripts/server-clean-and-prep.sh --to $(TO) $(ARGS)
promote: ## ship merged code (origin/main) to the server: checks, backup, build, health checks, rollback (make promote TO=you@192.168.1.20)
	@[ -n "$(TO)" ] || { echo "Say which server: make promote TO=you@192.168.1.20 [ARGS=--yes]"; exit 1; }
	bash scripts/promote-to-prod.sh --to $(TO) $(ARGS)
deploy: ## deploy a branch on this host using deploy.sh (default main; override with BRANCH=pointwise-v2)
	bash deploy.sh $(BRANCH)
