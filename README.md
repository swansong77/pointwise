<p align="center"><img src="frontend/public/logo/pointwise-logo.svg" alt="PointWise" width="280" /></p>

# project-analysis — CardPointers analysis & PointWise web app

Start with **[docs/v2/SPRINT_STATUS.md](docs/v2/SPRINT_STATUS.md)** (PointWise V2 Weeks 1–4 summary) and **[final-report/final-report.md](final-report/final-report.md)**. Progress log: [docs/progress.md](docs/progress.md).

```
project-analysis/
├── start.sh         the whole development stack in Docker, in one command
├── sync.sh          PointWise Sync: real loyalty and card status updates through your own browser
├── Makefile         every developer command (make help)
├── scripts/         setup.sh (apps on your machine), doctor.sh (health check), send-test-alert.sh
├── backend/         NestJS API + worker, scheduler, notifications (Prisma, BullMQ); prisma/schema.prisma is the canonical schema
├── frontend/        Next.js 15 app (NextAuth, TanStack Query, Tailwind)
├── loyaltysync/     LoyaltySync: separate loyalty sync service (on by default)
├── benefitsync/     BenefitSync: separate card benefit and offer sync service (on by default)
├── sync-platform/   shared code of the sync services (vault, safety rules, connectors, recipes); copied into them by npm run sync:all
├── sync-runner/     PointWise Sync: runs recipes in your own browser on your Mac
├── extension-companion/ PointWise Companion unified browser extension (Chrome, Edge, Firefox, Safari)
├── extension/       legacy loyalty capture extension · extension-offers/: legacy cards & offers extension
├── deploy/          production: install, deploy, backup, restore, migrate to another server
├── docker/          postgres init, pgAdmin servers, validation and transfer helpers
├── playwright/      E2E suite (+ axe accessibility) · cypress/: E2E suite
├── database/        schema.prisma (a reference copy of backend/prisma/schema.prisma: npm run prisma:sync)
├── docs/            guides, specs, reviews · api/: OpenAPI · diagrams/: Mermaid sources
├── tests/           test-cases/ catalog (CSV) + generator
├── raw/, final-report/   reverse-engineering evidence and the analysis report
└── screenshots/     written by Playwright runs
```

## Step-by-step guides

| Guide | For |
|---|---|
| [1. Local development](docs/guides/01-local-development.md) | changing the code, running the tests |
| [2. Install on your own server](docs/guides/02-self-host-install.md) | a real install with HTTPS, your first administrator, and first-time setup for each member |
| [3. Automated deployment](docs/guides/03-automated-deployment.md) | updates, backups, rollback and recovery without doing it by hand |
| [4. On a Mac](docs/guides/04-mac.md) | develop on, or run PointWise on, a Mac |
| [5. On a Windows PC](docs/guides/05-windows.md) | develop on, or run PointWise on, a Windows PC (WSL 2 and Docker Desktop) |
| [6. Getting started (for your household)](docs/guides/06-getting-started.md) | for the people who use it: add cards, spending, transactions and loyalty data, and what can be automatic |
| [7. On your phone](docs/guides/07-phone-app.md) | PointWise as an app on iPhone and Android, with notifications, for free: private HTTPS through Tailscale |
| [8. Move to another server](docs/guides/08-server-migration.md) | one command moves a running PointWise (your Mac, or an old server) to a new server: code, settings and all data, checked, with automatic rollback |
| [Home server: LAN + Tailscale](docs/DEPLOYMENT_HYBRID.md) | a home server reached at one private `https://` name at home and through Tailscale: clean up old test installs, firewall, move your data, then promote updates with one command |

**Fastest install on a fresh Linux server:** `curl -fsSL <raw address of deploy/get.sh> | sudo bash -s -- --domain your.name --admin-email you@example.com` (details in guide 2).

**Already running PointWise and want it on a server?** `bash deploy/migrate.sh --to you@server --domain your.name` moves everything (details in guide 8).

The stock `docker-compose.yml` is for development only (sample accounts with public passwords, every port open). A real install uses `docker-compose.prod.yml` through `deploy/install.sh`.

## Quick start (Docker)

```bash
bash start.sh               # checks Docker, writes .env, builds, starts everything, waits until healthy, prints the addresses
# Web http://localhost:3000 · API docs http://localhost:4000/api/docs
# LoyaltySync http://localhost:4100 · BenefitSync http://localhost:4200 (on by default, with fictional demo providers)
# MailHog http://localhost:8025 · pgAdmin http://localhost:5050
# Demo user: demo@pointwise.local / Demo12345!  ·  Admin: admin@pointwise.local / Admin12345!
bash start.sh --status      # --stop · --reset · --no-build · --no-demo-providers · --fresh-secrets
bash start.sh --timezone America/Chicago   # time zone (TZ in .env); the default is America/New_York (EDT/EST)
bash sync.sh setup          # real status updates: pick your programs, turn each on, pair this Mac (docs/sync-recipes-and-runner.md)
docker compose --profile test run --rm backend-tests
docker compose --profile e2e run --rm e2e
docker compose --profile cypress run --rm cypress
```

Or with make: `make up` · `make status` · `make down` · `make test-docker` · `make test-e2e` (`make help` lists them all).

## Developer quickstart

**You need:** Docker Desktop (or Docker Engine) with Compose v2, Git, and for working on the code Node.js 22 (`.nvmrc`; `nvm use`). About 6 GB of disk.

```bash
git clone <repository address> pointwise && cd pointwise
```

| | Path A: everything in Docker | Path B: apps on your machine, with hot reload |
|---|---|---|
| Set up | `make up` (= `bash start.sh`) | `make setup` (= `bash scripts/setup.sh`) |
| Run | already running | `make dev-api` and `make dev-web`, in two terminals |
| Good for | trying it, end-to-end tests, the sync services | changing the API or the web app |

`make setup` checks your tools and writes `.env`, `backend/.env` and `frontend/.env.local` with matching secrets (it never overwrites them). It installs every package and Playwright's Chromium, and starts Postgres, Redis and MailHog. Then it migrates and seeds the database. It is safe to run again.

**Check it:** `make doctor` checks tools, settings, packages, the database, Redis, ports, the browser and the running apps. Then open http://localhost:3000 and sign in as `demo@pointwise.local` / `Demo12345!`.

| Everyday commands | |
|---|---|
| `make build` · `make companion-build` | build all services · build `extension-companion/dist` and `dist-firefox` |
| `make test` · `make test-integration` · `make test-e2e` | unit tests in every package · with Postgres · Playwright against the Docker stack |
| `make lint` (= `make typecheck` + `make sync-check`) | `tsc --noEmit` in every package, and the sync-platform copy check |
| `make check` | what a pull request should pass: lint and unit tests |
| `make db-migrate` · `make db-seed` · `make db-reset YES=1` | the API's database (Path B) |
| `make send-test-alert` | a made-up card alert e-mail to the local webhook (alert-email capture) |
| `make help` | everything else |

Settings: [docs/environment-variables.md](docs/environment-variables.md) lists every variable with its default and purpose. More in [Guide 1](docs/guides/01-local-development.md).

## Notes

- The demo catalog (issuers, cards, merchants) is **fictional**. No CardPointers data, assets, branding or APIs are used by the web app.
- **Time zone:** `TZ` (an IANA name, default `America/New_York`, which switches between EDT and EST by itself) sets the clocks of the app services: logs, the default hour for scheduled syncs, dates the server renders. The database always stores UTC, and the background job schedule is in UTC, so changing `TZ` later is safe. Local: `bash start.sh --timezone ZONE`. Server: `bash deploy/install.sh --timezone ZONE` (guide 2).
- Money is integer cents everywhere. Card numbers are never stored (last 4 digits only).
