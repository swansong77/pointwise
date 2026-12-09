# PointWise V2 — Weekly Sprint Status Tracker

> **Branch:** `pointwise-v2` (branched from `main` at `8461927`)  
> **Updated:** 2026-12-08

---

## Week 1 — Foundation, CI, Security & BullMQ (`COMPLETED — Ready for Verification Checkpoint`)

| Item | Status | Verification & Concrete Files |
|---|---|---|
| **Branch Initialization (`pointwise-v2`)** | Done | Branched cleanly from `main` (`8461927`) |
| **14 Living Deliverables (`docs/v2/`)** | Done | All 14 canonical docs written from verified source code |
| **Prisma Schema Drift (`OPP-16`)** | Done | Synced `database/schema.prisma` (`LoyaltyAccount.emailUpdates`, `CredentialMode`); added `prisma-sync` & `prisma-check` to `Makefile` `lint` |
| **GitHub Actions CI/CD (`OPP-09`)** | Done | Added `.github/workflows/ci.yml` (`check`, `integration` Postgres+Redis, `audit`) |
| **Google/Apple `id_token` Verification (`OPP-37` / `M-1`)** | Done | Added `backend/src/auth/oauth-verify.ts` (Node 22 `node:crypto` JWKS RS256), updated `auth.dto.ts`, `auth.service.ts`, `frontend/src/lib/auth.ts`, `oauth-verify.spec.ts`, `auth.service.spec.ts`, and integration helpers |
| **Refresh Reuse Alert & AI PII Redaction (`L-6`)** | Done | Added `RefreshToken` reuse owner alert + `AuditLog`; expanded `redactForModel()` (`backend/src/ai/privacy.ts`) + `AiService` persistence redaction + `privacy.spec.ts` |
| **BullMQ Offload (`OPP-25`)** | Done | Moved `OfferSyncService.processBatch()` onto `pointwise-jobs` queue (`offer-sync-batch` in `JobsProcessor`), verified by `offer-sync.service.spec.ts` |
| **Sync Platform Queue Isolation & Redis Pacing** | Done | Separated `sync-local` (`concurrency: 100`) from `sync` (`20`) and persisted `lastStart` in Redis (`sync-platform/src/sync/scheduler.service.ts` + `make sync-copy`) |
| **LoyaltySync & BenefitSync Warehouse Fixes** | Done | Fixed same-tier `StatusSnapshot` + `Certificate` updates (`loyaltysync/src/warehouse/warehouse.service.ts`), `BenefitReset` rollover race (`benefitsync/src/events/scan.service.ts`), `TRACKER`+`CREDIT` double-count (`benefit-warehouse.service.ts`), and `optimize()` expired-offer filtering (`optimize.ts`) |

---

## Week 2 — UX Cleanup (`COMPLETED on pointwise-v2`)

| Item | Status | Verification & Concrete Files |
|---|---|---|
| **Remove Stubs & Flatten Offers (`OPP-05`, `OPP-15`)** | Done | Removed all 13 `stub: true` items from `frontend/src/lib/nav.ts`, upgraded `/cards/annual-fees` to live `<ChiefFees />`, redirected 12 legacy stub routes to canonical pages, and flattened `Offers` 8-tab sub-nav to 4 clean tabs |
| **Day-1 60s Onboarding Wizard (`OPP-10`)** | Done | Added `frontend/src/components/onboarding-wizard.tsx` wired into `/wallet` (`?welcome=1` + `"Quick 60s setup"` trigger) + `frontend/test/onboarding-wizard.test.tsx` |
| **Unified Sync Hub (`OPP-11`)** | Done | Added `frontend/src/components/connections-hub.tsx` mounted at `/settings/connections` (with `/settings/integrations` alias & `live-prompts.tsx` check) + `frontend/test/connections-hub.test.tsx` |
| **Accounts Light-Theme Alignment (`OPP-41`)** | Verified N/A | Audited `tailwind.config.ts` & `globals.css`: app is globally `color-scheme: light` and `accounts-dashboard.tsx` already matches |

## Week 3 — Offer Execution (`QUEUED`)
- Amex & Chase multi-card offer automation + pre-enroll terms capture (`OPP-04`, `OPP-06`), `cardKey: "primary"` fix, catalog normalization, `US_BANK.json` offers (`OPP-08`).
- Complete `ADR-036` credential handoff (`OPP-31`) and `UserBenefit` -> `LoyaltyCertificate` auto-minting (`OPP-13`).

## Week 4 — Revenue Activation & Companion (`QUEUED`)
- Stripe/LemonSqueezy Pro billing (`OPP-02`), referral loop (`OPP-34`), and card/portal affiliates (`OPP-03`, `OPP-07`).
- Merge `extension/` + `extension-offers/` into `PointWise Companion` with live Checkout Advisor overlay (`OPP-01`).
- AI Shopping Mode `purchase-plan/3` (`OPP-17`) and Hybrid Universal Search (`OPP-18`).
