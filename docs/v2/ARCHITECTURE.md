# PointWise V2 — System Architecture

> **Branch:** `pointwise-v2`  
> **Updated:** 2026-12-09 (Weeks 1–4 Complete on `pointwise-v2`)

---

## 1. High-Level System Architecture

PointWise uses a **multi-process, service-isolated architecture** separating the user-facing web platform (`frontend` + `backend`) from external credentialed sync automation (`loyaltysync`, `benefitsync`, `sync-runner`).

```mermaid
flowchart TB
  Browser["User Browser & Mobile PWA"]
  ExtComp["PointWise Companion (extension-companion/)\nChrome, Edge, Firefox & Safari"]
  ExtL["Legacy Chrome Ext (extension/ & extension-offers/)"]
  Runner["Local Chrome Runner (sync-runner/)"]

  subgraph Edge["Edge / Reverse Proxy"]
    Caddy["Caddy 2.8 (TLS / Tailscale / Hybrid)"]
  end

  subgraph Core["Core PointWise Stack"]
    Next["Next.js 15 + NextAuth (:3000)"]
    API["NestJS API (:4000 /api/v1, /mcp)"]
    Worker["NestJS BullMQ Worker (pointwise-jobs)"]
    Sched["NestJS Cron Scheduler (41 UTC jobs)"]
    Notif["NestJS Delivery Worker (pointwise-notifications)"]
  end

  subgraph Sync["Decoupled Sync Microservices"]
    LS["LoyaltySync API + Worker (:4100)\nQueues: sync (20) + sync-local (100)"]
    BS["BenefitSync API + Worker (:4200)\nQueues: sync (20) + sync-local (100)"]
  end

  subgraph Data["Stateful Infrastructure"]
    PG[("PostgreSQL 16.4\n(pointwise: 123, loyaltysync: 23, benefitsync: 24)")]
    Redis[("Redis 7.4\n(Queues, Throttle, Pacing, Search Cache)")]
  end

  Browser -->|HTTPS| Caddy
  Caddy -->|/loyaltysync/*| LS
  Caddy -->|/benefitsync/*| BS
  Caddy -->|/*| Next
  ExtComp -->|pw_pat_* + /companion/recommend| Next
  ExtL -->|pw_pat_* + Bridge| Next
  Runner -->|runner key| Caddy

  Next -->|/api/v1 proxy + OAuth id_token| API
  API --> PG
  API --> Redis
  Worker --> PG
  Worker --> Redis
  Sched --> Redis
  Notif --> PG
  Notif --> Redis

  API <-->|API Key + HMAC Webhooks| LS
  API <-->|API Key + HMAC Webhooks| BS
  LS --> PG
  LS --> Redis
  BS --> PG
  BS --> Redis
```

---

## 2. Service Boundaries & Process Topology

### Core Backend (`backend/Dockerfile` -> 4 Processes)
1. **`main.ts` (`backend`):** HTTP REST API (`/api/v1/*`), Streamable HTTP MCP (`/mcp`), Swagger (`/api/docs`). Applies `ClientIpThrottlerGuard`, `JwtAuthGuard`, and `MaintenanceGuard` globally (`backend/src/app.module.ts`).
2. **`worker.ts` (`worker`):** `JobsProcessor` consuming BullMQ `pointwise-jobs`, handling all 41 scheduled jobs plus async `offer-sync-batch` execution (moved off the HTTP API process in Week 1).
3. **`scheduler.ts` (`scheduler`):** `JobsScheduler` registering 41 UTC repeatable schedules via `upsertJobScheduler()` and re-asserting hourly.
4. **`notification.ts` (`notification-service`):** `DeliveryProcessor` consuming `pointwise-notifications` for SMTP email and SSRF-allowlisted Web Push delivery.

### Decoupled Sync Services (`loyaltysync/`, `benefitsync/`, `sync-platform/`)
- **Strict Sync Isolation:** `backend/` never logs into external banks or airlines. `LoyaltySync` and `BenefitSync` operate with separate databases (`LS_DATABASE_URL`, `BS_DATABASE_URL`), separate tenant-wrapped envelope vaults (`LocalEnvelopeVault` / optional `HashiCorpVault`), opaque HMAC-derived member/card IDs (`LoyaltySyncClient.ref()`, `BenefitSyncClient.ref()`), and signed outbox webhooks (`SyncReceipt` idempotency).
- **BullMQ Queue Split (Added Week 1):** `SchedulerService` (`sync-platform/src/sync/scheduler.service.ts`) separates `sync` (API/headless, concurrency `20`) from `sync-local` (`LOCAL` runner jobs, concurrency `100`) so 15-minute `RunnerService.run()` polls never block API/headless runs. Provider pacing `lastStart` timestamps persist in Redis hashes (`${service}:lastStart`).

### Frontend & Browser Proxy (`frontend/`)
- `frontend/next.config.mjs` rewrites `/api/v1/:path((?!auth/oauth).*)` to `API_INTERNAL_URL`, preventing direct browser access to `/api/v1/auth/oauth`.
- `frontend/src/middleware.ts` injects per-request CSP nonces (`pageCsp`), enforces delegated member confinement to `/my/*`, and guards `/admin/*`.

---

## 3. Data Topology (`prisma/schema.prisma`)

- **Core `pointwise` (`backend/prisma/schema.prisma` & `database/schema.prisma`):** `123` models verified 1:1 against `DATA_RULES` (`backend/src/domain/data-registry.ts`) and synchronized via `make prisma-sync` / `make prisma-check`.
- **`loyaltysync` (`loyaltysync/prisma/schema.prisma`):** `23` models (`18` shared `sync-platform` models + `LoyaltyAccount`, `BalanceSnapshot`, `StatusSnapshot`, `Certificate`, `CashbackAccount`).
- **`benefitsync` (`benefitsync/prisma/schema.prisma`):** `24` models (`18` shared `sync-platform` models + `BenefitDefinition`, `CardAccount`, `BenefitInstance`, `BenefitUsageEvent`, `MerchantOffer`, `OfferEnrollmentRequest`).

---

## 4. Known Remaining Architectural Weaknesses (Post–Week 4)
1. **Remaining Process-Local Caches (`backend/`):** `SearchService` now caches catalog docs in Redis when `REDIS_URL` is configured (falling back to `Memo`), while `SearchAskService` (`answers`), `ModelRouter` (`CircuitBreaker` map), and `BenefitClassifyService` (`Map`) remain process-local and must migrate to Redis before horizontal API scaling.
2. **Monolithic Cron Loops (`JobsService`):** Sequential per-user loops in `sync-mailboxes`, `sync-bank-connections`, `copilot-daily`, and `email-digest` should fan out to per-user BullMQ child jobs (`Queue.addBulk`).
3. **Source-Copy Coupling (`sync-platform`):** While `extension-companion/` eliminated symlinks cleanly, `sync-platform/scripts/sync-into.js` still copies files into sync consumers; migrating to npm workspaces is planned for Q3.
4. **Browser Client JWT Exposure (`L-4`):** NextAuth copies `accessToken` into `session.accessToken` for browser `/api/v1/*` requests; migrating to a Next.js BFF proxy route eliminates client-side bearer token visibility.
