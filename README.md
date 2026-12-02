<p align="center"><img src="frontend/public/logo/pointwise-logo.svg" alt="PointWise" width="280" /></p>

# project-analysis — CardPointers analysis & PointWise web app

Start with **[final-report/final-report.md](final-report/final-report.md)**. Progress log: [docs/progress.md](docs/progress.md).

```
project-analysis/
├── docs/            Phase docs 1–25 (analysis, PRD, specs, reviews, validation)
├── diagrams/        30 Mermaid sources extracted from docs
├── api/             openapi.json (PointWise) · cardpointers-observed.openapi.json (reverse-engineered)
├── database/        schema.prisma (canonical)
├── backend/         NestJS API + worker (Prisma, BullMQ) — Dockerfile, tests
├── frontend/        Next.js 15 app (NextAuth, TanStack Query, Tailwind) — Dockerfile, tests
├── tests/           test-cases/ catalog (134 cases, CSV) + generator
├── playwright/      E2E suite (+ axe accessibility) — Dockerfile
├── cypress/         E2E suite — Dockerfile
├── loyaltysync/     LoyaltySync: separate loyalty sync service (on by default)
├── benefitsync/     BenefitSync: separate card benefit and offer sync service (on by default)
├── sync-platform/   shared code of the sync services (vault, safety rules, connectors, recipes, events, tenancy)
├── sync-runner/     PointWise Sync: runs recipes in your own browser on your Mac (bash sync.sh)
├── docker/          postgres init, pgAdmin servers
├── screenshots/     written by Playwright runs
├── raw/             reverse-engineering evidence (strings, symbols, models)
└── final-report/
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

## Local development (without Docker for the apps)

```bash
docker compose up -d postgres redis mailhog
cd backend && cp .env.example .env && npm ci && npx prisma migrate deploy && npm run build && npm run seed && npm run start:dev
cd frontend && cp .env.example .env.local && npm ci && npm run dev
```

Both `.env.example` files set `TZ=America/New_York`; change it to your own zone.

Tests: `backend: npm run test:cov` · `backend: DATABASE_URL=…/pointwise_test npm run test:integration` · `frontend: npm run test:cov`.

## Notes

- The demo catalog (issuers, cards, merchants) is **fictional**. No CardPointers data, assets, branding or APIs are used by the web app.
- **Time zone:** `TZ` (an IANA name, default `America/New_York`, which switches between EDT and EST by itself) sets the clocks of the app services: logs, the default hour for scheduled syncs, dates the server renders. The database always stores UTC, and the background job schedule is in UTC, so changing `TZ` later is safe. Local: `bash start.sh --timezone ZONE`. Server: `bash deploy/install.sh --timezone ZONE` (guide 2).
- Money is integer cents everywhere. Card numbers are never stored (last 4 digits only).
