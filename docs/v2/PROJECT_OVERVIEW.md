# PointWise V2 — Project Overview & System Inventory

> **Branch:** `pointwise-v2` (branched from `main` at `8461927`)  
> **Repository:** `/Volumes/SamsungT7/Applications/cardpointers/project-analysis`  
> **Updated:** 2026-12-09 (Weeks 1–4 Complete on `pointwise-v2`)

---

## 1. Mission & Product Scope

**PointWise** is an AI-powered, privacy-first, household-centric rewards, benefits, loyalty, shopping, and travel optimization operating system. It unifies capabilities spanning CardPointers, AwardWallet, MaxRewards, Travel Freely, Rakuten/Kudos, and award-travel planners into a single self-hostable and cloud-ready platform.

### Core Capabilities Implemented on `pointwise-v2`
- **Credit Card & 5/24 Intelligence (`backend/src/catalog/`, `wallet/`, `recommendations/`, `strategy/`):** Curated card catalog (`SEED_CATALOG=demo|real|both`), SCD-Type-2 welcome-offer history (`CardOffer`), Chase 5/24 calculator (authorized users, business-card reporting rules, projections), product changes (`ProductChange`), retention reports (`RetentionOfferReport`), and automated catalog refresh/research.
- **Household Portfolio & Delegated Access (`portfolio/households.ts`, `member/`):** Multi-member households (`SELF`, `SPOUSE`, `PARTNER`, `CHILD`, `PARENT`, `OTHER`, `BUSINESS_PARTNER`), optional independent member logins (`/my/*`, `OWN`/`HOUSEHOLD` visibility, `canEdit` permissions), and combined optimization.
- **BenefitSync & Statement Credits (`portfolio/benefits.ts`, `benefit-audit/`, `benefitsync/`):** Period-aware tracking (`MONTHLY`–`MULTI_YEAR` / `ONE_TIME`, calendar or cardmember year), statement PDF auto-detection (`pdfjs-dist`), utilization reconciliation, multi-card `cardFor()` matching + `normalizeProductCode()`, certificate auto-minting (`CertificateMintService`), and expiration risk monitoring.
- **LoyaltySync & Asset Intelligence (`loyalty/`, `trips/`, `loyaltysync/`):** 592-program catalog (`71` active sync catalog providers in `loyaltysync`), ADR-036 credential handoff (`PUT /v1/links/:id/credential`), points/miles balances, provenance confidence scoring (`OFFICIAL_API` 100 down to `MANUAL` 25), `LoyaltyCertificate` (free nights, companions, upgrades, travel credits), `EliteStatus`, `Membership` tracking, `Itinerary` segments, transfer partners/bonuses, and expiration policy prediction.
- **Merchant Offer Platform, Shopping Planner & Monetization (`offers/`, `offer-automation/`, `cashback/`, `subscriptions/`, `referrals/`, `affiliates/`):** Offer inventory & 9-factor opportunity scoring, `EnrollmentRule` (`ALWAYS`/`NEVER`) + `EnrollmentPolicy` (`RECOMMEND`/`BULK_APPROVAL`/`AUTO`), AI Shopping Mode v3 (`purchase-plan/3` URL/SKU parsing, merchant exclusions, warranty/protection scoring, N-merchant comparisons), `CashbackSite`/`PortalRate` + Boost commission reconciliation, Stripe/LemonSqueezy hosted billing (`/pricing`, raw-body webhooks), `?ref=` referral rewards, and `/go/*` HTTPS-validated affiliate redirects.
- **Privacy-First AI Platform, Copilot & Hybrid Search (`ai/`, `copilot/`, `search/`):** 30 agent profiles, 38 tools (`PUBLIC` vs `USER` boundary), centralized `redactForModel()` enforcement inside `ModelRouter.chat()`, `AiPendingAction` confirmation gates, `AiDisclosure` audit logging, `CopilotService` / `ChiefService` board reports, `/mcp` Streamable HTTP server (`PUBLIC` tools only), and Hybrid `⌘K` Universal Search (`BANK`/`AIRLINE`/`HOTEL` entity docs + Redis cache + PostgreSQL `websearch_to_tsquery` FTS + `UNKNOWN` redacted fallback).
- **Decoupled Sync & Companion Ecosystem:** `LoyaltySync` (`:4100`), `BenefitSync` (`:4200`), `sync-runner/` local Chrome CLI (`bash sync.sh`), unified **PointWise Companion** (`extension-companion/` for Chrome/Edge/Firefox/Safari with Checkout Advisor pill + cards + loyalty) alongside legacy `extension/` & `extension-offers/`, unified Day-1 onboarding (`?welcome=1`) and Sync Hub (`/settings/connections`), read-only OAuth/IMAP mailboxes (`mailbox/`), inbound email forwarding (`capture/`), Plaid (`connections.ts`), and Excel/CSV workbook pipelines.

---

## 2. Repository & Package Inventory

| Directory / File | Role & Contents | Key Entrypoints / Config |
|---|---|---|
| `backend/` | NestJS 11 REST API, BullMQ worker, cron scheduler, notification delivery worker, Prisma ORM (`123` models) | `src/main.ts`, `src/worker.ts`, `src/scheduler.ts`, `src/notification.ts`, `prisma/schema.prisma` |
| `frontend/` | Next.js 15 (React 19, App Router) web app + PWA, NextAuth v4, TanStack Query v5, Tailwind CSS | `next.config.mjs`, `src/middleware.ts`, `src/lib/auth.ts`, `src/app/(app)/*` |
| `loyaltysync/` | Multi-tenant NestJS microservice for loyalty sync (`23` Prisma models, BullMQ, Playwright, `71` providers + `2` mocks) | `src/main.ts`, `src/app.module.ts`, `prisma/schema.prisma`, `recipes/*.json` |
| `benefitsync/` | Multi-tenant NestJS microservice for benefit & offer sync (`24` Prisma models, BullMQ, Playwright, `39` issuers + `2` mocks) | `src/main.ts`, `src/app.module.ts`, `prisma/schema.prisma`, `recipes/*.json` |
| `sync-platform/` | Shared platform core (vault, governor, connector SDK, BullMQ scheduler, runner bridge, outbox) synced via `scripts/sync-into.js` | `package.json`, `src/platform.module.ts`, `prisma/platform.prisma` |
| `sync-runner/` | Local desktop CLI (`bash sync.sh`) executing recipes in user's Chrome + interactive selector recorder (`teach.ts`) | `src/cli.ts`, `src/runner.ts`, `src/teach.ts`, `platform-files.json` |
| `extension-companion/` | Unified symlink-free extension (`PointWise Companion` v2.0.0: Checkout Advisor, Cards/Offers/Statements, Loyalty Sync) built to `dist/` (Chrome/Edge/Safari) & `dist-firefox/` (Firefox) | `manifest.json`, `manifest.firefox.json`, `build.sh`, `src/background.ts`, `src/checkout-advisor.ts`, `src/panel.ts` |
| `extension/` | Legacy Chrome MV3 extension (`PointWise loyalty capture` v0.5.0) | `manifest.json`, `build.sh`, `src/background.ts`, `src/panel.ts` |
| `extension-offers/` | Legacy Chrome MV3 extension (`PointWise Cards` v0.3.0: statements, benefit trackers, offer capture/enroll) | `manifest.json`, `build.sh`, `src/background.ts`, `src/panel.ts` |
| `extension-common/` | Legacy shared helpers symlinked into `extension/src/common` and `extension-offers/src/common` | `src/bridge.ts`, `src/bridge-protocol.ts`, `src/net.ts`, `src/servers.ts` |
| `database/` | Reference Prisma schema copy enforced via `make prisma-check` | `schema.prisma` |
| `api/` | Exported OpenAPI specs (`openapi.json`: 280 paths, 341 operations) | `openapi.json`, `cardpointers-observed.openapi.json` |
| `.github/workflows/` | GitHub Actions CI pipeline (`check`, `integration`, `audit`) added on `pointwise-v2` | `ci.yml` |
| `deploy/`, `docker/`, `scripts/` | Caddy production reverse proxies, systemd/launchd automation, encrypted backup/restore, `setup.sh`, `doctor.sh` | `docker-compose.yml`, `docker-compose.prod.yml`, `Makefile` |
| `playwright/`, `cypress/`, `tests/` | E2E suites + test case catalog/generator | `playwright.config.ts`, `cypress.config.ts`, `test-cases/` |

---

## 3. Technology Stack Summary

- **Runtime:** Node.js `22` (`.nvmrc`), TypeScript `~5.7.3`.
- **Backend / Sync:** NestJS `^11.0.0`, PostgreSQL `16.4-alpine`, Prisma `6.12.0`, Redis `7.4-alpine`, BullMQ `^5.40.0`, `argon2`, `@simplewebauthn/server` `13.3.3`, `helmet`, `zod` `4.6.7`.
- **AI / Parsing:** `@anthropic-ai/sdk`, `openai`, `@google/genai`, `@modelcontextprotocol/sdk`, `pdfjs-dist`, `exceljs`, `imapflow`, `mailparser`, `nodemailer`, `web-push`.
- **Frontend:** Next.js `^15.1.0`, React `^19.0.0`, `next-auth` `^4.24.11`, `@tanstack/react-query` `^5.62.0`, Tailwind CSS `^3.4.17`.
- **Verification:** Jest (`backend`, `sync-platform`, `loyaltysync`, `benefitsync`), Vitest (`frontend`), Playwright & Cypress (`e2e`), `make check` (`typecheck`, `sync-check`, `prisma-check`, `test`).
