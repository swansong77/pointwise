# PointWise V2 — Technical Debt & Scalability Register

> **Branch:** `pointwise-v2`  
> **Updated:** 2026-12-09 (Weeks 1–4 Resolved Items Recorded)

---

## 1. Resolved in Weeks 1–4
- **Database Schema Copy Drift (`OPP-16`):** Synced `database/schema.prisma` with `backend/prisma/schema.prisma` and added `make prisma-sync` / `make prisma-check` to `make lint`.
- **Missing CI/CD (`OPP-09`):** Added `.github/workflows/ci.yml` covering `make check`, `make build`, Postgres/Redis integration tests, and `npm audit`.
- **API-Process `OfferSyncService.processBatch()` (`OPP-25`):** Offloaded async offer batches onto BullMQ `pointwise-jobs` (`worker.ts`).
- **BullMQ Head-of-Line Blocking & Warehouse Bugs:** Isolated `LOCAL` links onto `sync-local`, persisted `SchedulerService.lastStart` in Redis, fixed `StatusSnapshot`/`Certificate`/`BenefitReset`/expired-offer bugs.
- **Navigation Stubs (`OPP-05`):** Removed all 13 `stub: true` items from `frontend/src/lib/nav.ts` & `stubs.ts`, upgraded `/cards/annual-fees`, and redirected 12 legacy routes.
- **Multi-Card `cardKey: "primary"` & `ADR-036` Handoff (`OPP-04`, `OPP-31`):** Added `BenefitWarehouse.cardFor()`, `normalizeProductCode()`, `US_BANK.json` offers, and `PUT /v1/links/:id/credential`.
- **Duplicated Extensions & Symlinks (`OPP-01`):** Created symlink-free `extension-companion/` unifying Loyalty + Cards + Checkout Advisor (`make companion-build`), while leaving legacy folders intact until deprecated.
- **`SearchService` Shared Catalog Cache (`OPP-18`):** Added optional Redis caching for `sharedDocs()` alongside `websearch_to_tsquery` PostgreSQL FTS.

---

## 2. Active Technical Debt Register

### P1 — Recipe Verification & Horizontal Scaling
1. **Unverified Starter Bank & Loyalty Recipes (`loyaltysync/recipes/*.json`, `benefitsync/recipes/*.json`):**
   - Starter recipes have `"verified": false` and need live credentialed validation in `sync-runner` (`LOCAL`) & extension sessions (`OPP-24`). Selectors, tiers and fallbacks were completed on 2026-12-23 (`docs/sync-provider-review.md`); only a member's own sign-in can verify them.
2. **No ESLint Static Analysis:**
   - `Makefile` `lint` runs `tsc --noEmit`, `sync-check`, and `prisma-check` only — add ESLint rules for floating promises & React hooks.
3. **Remaining Process-Local Maps (`OPP-26`):**
   - `SearchAskService` (`answers`), `ModelRouter` (`CircuitBreaker` map), and `BenefitClassifyService` (`Map`) should move to Redis before multi-replica API scaling.
4. **Monolithic BullMQ Cron Loops (`OPP-33`):**
   - `JobsService` loops sequentially over all users/mailboxes/connections inside single cron executions; fan out to per-user BullMQ child jobs (`Queue.addBulk`).
5. **Source-Copy Coupling in `sync-platform` (`OPP-38`):**
   - `sync-platform/scripts/sync-into.js` copies TS/Prisma files into `loyaltysync`, `benefitsync`, and `sync-runner` instead of importing a workspace package.
6. **Soft-Linked String IDs (`OPP-42`) & Monolithic Files (`OPP-39`):**
   - Several models still use unindexed string IDs rather than Prisma `@relation` FKs; large files (`spend.service.ts` 1,495 lines, `loyalty-import.ts` 1,104, `extension-offers/src/panel.ts` 980) remain candidates for modular splits.

### P2 — Cleanup & Operational Hygiene
7. **549 Unverified Program Expiry Policies (`OPP-19`):** AwardWallet catalog imports default to `policyType: 'UNKNOWN'`.
8. **High-Growth Table Archival (`OPP-47`):** `LoyaltyObservation`, `OfferEvent`, `AuditLog`, `AnalyticsEvent`, and `SyncRun` lack retention pruning jobs.
9. **Playwright Memory Guardrails (`OPP-50`):** Headless Chromium contexts inside `loyaltysync`/`benefitsync` require bounded concurrency/memory tuning on 2–4 GB hosts.
