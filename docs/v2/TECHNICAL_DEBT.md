# PointWise V2 — Technical Debt & Scalability Register

> **Branch:** `pointwise-v2`  
> **Updated:** 2026-12-08 (Post–Week 1 Foundation)

---

## 1. Resolved in Week 1
- **Database Schema Copy Drift (`OPP-16`):** Synced `database/schema.prisma` with `backend/prisma/schema.prisma` and added `make prisma-sync` / `make prisma-check` to `make lint`.
- **Missing CI/CD (`OPP-09`):** Added `.github/workflows/ci.yml` covering `make check`, `make build`, Postgres/Redis integration tests, and `npm audit`.
- **API-Process `OfferSyncService.processBatch()` (`OPP-25`):** Offloaded async offer batches onto BullMQ `pointwise-jobs` (`worker.ts`).
- **BullMQ Head-of-Line Blocking for `LOCAL` Runner Jobs:** Isolated `LOCAL` links onto dedicated `sync-local` queue (`concurrency: 100`) and persisted `SchedulerService.lastStart` in Redis.
- **Warehouse Logic Bugs:** Fixed `loyaltysync` same-tier `StatusSnapshot` skipping & `Certificate` insert-only skipping; fixed `benefitsync` rollover `BenefitReset` race, `TRACKER`+`CREDIT` double-counting, and `optimize()` expired-offer inclusion.

---

## 2. Active Technical Debt Register

### P0 — Critical Product & Automation Blockers
1. **Unverified Bank & Loyalty Recipes (`loyaltysync/recipes/*.json`, `benefitsync/recipes/*.json`):**
   - Starter recipes have `"verified": false`; `AMEX` (`method: "extension"`), `CHASE` (`prohibited: true`, `method: "manual"`), and `CAPITAL_ONE` (`method: "manual"`) are blocked from server/agent runs by `AdminController` and `governor.ts`.
   - `benefitsync/recipes/*.json` hardcodes `"cardKey": "primary"` and omits `TRACKER`, `CREDIT`, `ENROLLMENT`, and `US_BANK` `OFFER` pages; `BenefitWarehouse.ensureInstances()` expects catalog product codes rather than scraped display names.
2. **Incomplete `ADR-036` Credential Handoff:**
   - `LoyaltyCredentialsService` (`backend/src/loyalty/loyalty-credentials.service.ts`) encrypts `ProgramCredential` under `CREDENTIAL_ENC_KEY` for extension auto-login, while `use(..., 'pointwise-sync')` has no receiver provisioning `loyaltysync` links.
3. **Duplicated Extensions & Fragile Symlinks:**
   - `extension/` and `extension-offers/` maintain separate manifests, tokens, build scripts, DOM panel renderers (`panel.ts`: 535 and 980 lines), and symlinked `common -> ../../extension-common/src`.

### P1 — Maintainability, UX & Horizontal Scaling
4. **No ESLint Static Analysis:**
   - `Makefile` line 62 confirms `make lint` runs `tsc --noEmit`, `sync-check`, and `prisma-check` only — no ESLint rules check async floating promises, React hook deps, or unused code.
5. **In-Process Memory Caches Break Multi-Replica Scaling (`OPP-26`):**
   - `SearchService` (`Memo`), `SearchAskService` (`answers`), `ModelRouter` (`CircuitBreaker` map), and `BenefitClassifyService` (`Map`) store state in process memory rather than Redis.
6. **Monolithic BullMQ Cron Loops (`OPP-33`):**
   - `JobsService` loops sequentially over all users/mailboxes/connections inside single cron executions; needs dispatcher -> `Queue.addBulk` per-user fan-out.
7. **Source-Copy Coupling in `sync-platform` (`OPP-38`):**
   - `sync-platform/scripts/sync-into.js` copies TS/Prisma files into `loyaltysync`, `benefitsync`, and `sync-runner` instead of importing a workspace package.
8. **13 Navigation Stubs & Dual/Soft-Linked Models (`OPP-05`, `OPP-42`):**
   - `frontend/src/lib/stubs.ts` exposes 13 placeholder routes in primary nav.
   - `LoyaltyBalance` (legacy) coexists with `LoyaltyAccount`; `UserBenefit` (`CERTIFICATE`) is decoupled from `LoyaltyCertificate`; several models use raw string IDs instead of Prisma `@relation` FKs (`BenefitDetection.transactionId`, `Membership.linkedWalletCardId`, `OfferSnapshotItem.walletCardId`/`userOfferId`, `LoyaltySyncLink.loyaltyAccountId`, `BenefitSyncLink.offerAccountId`, `BenefitSyncCard.walletCardId`, `PlannedPurchase.chosenWalletCardId`).
9. **Monolithic Files (`OPP-39`):**
   - `spend.service.ts` (1,495 lines), `loyalty-import.ts` (1,104), `loyalty.service.ts` (1,075), `card-research.service.ts` (1,048), `seed.ts` (1,005), `extension-offers/src/panel.ts` (980), `admin/catalog/page.tsx` (951), `accounts-dashboard.tsx` (699).

### P2 — Cleanup & Operational Hygiene
10. **549 Unverified Program Expiry Policies (`OPP-19`):** AwardWallet catalog imports default to `policyType: 'UNKNOWN'`.
11. **Light-Mode Lock (`OPP-41`):** `frontend/src/components/accounts-dashboard.tsx` lacks `dark:` Tailwind classes.
12. **High-Growth Table Archival (`OPP-47`):** `LoyaltyObservation`, `OfferEvent`, `AuditLog`, `AnalyticsEvent`, and `SyncRun` lack retention pruning jobs.
13. **Playwright Memory Guardrails (`OPP-50`):** Headless Chromium contexts inside `loyaltysync`/`benefitsync` require bounded concurrency/memory tuning on 2–4 GB hosts.
