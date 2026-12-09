# PointWise V2 — 12-Month Product & Engineering Roadmap

> **Branch:** `pointwise-v2`  
> **Updated:** 2026-12-09 (Weeks 1–4 Complete; Q2–Q4 Horizon Active)

---

## 1. Strategic Sequencing (70% Product/Revenue / 30% Foundation)

```mermaid
flowchart LR
  W1["Week 1 (DONE): Foundation, CI, Security & BullMQ"]
  W2["Week 2 (DONE): UX Cleanup & Day-1 Onboarding"]
  W3["Week 3 (DONE): Multi-Card Offers & ADR-036"]
  W4["Week 4 (DONE): Billing, Affiliates, Companion & AI v3"]

  W1 --> W2 --> W3 --> W4
```

---

## 2. Immediate 4-Week Sprint Plan

### Week 1 — Foundation, CI, Security & Queue Reliability (`COMPLETED on pointwise-v2`)
- **Prisma Drift (`OPP-16`):** Synced `database/schema.prisma` to `backend/prisma/schema.prisma`; added `prisma-sync` and `prisma-check` to `Makefile` `lint`.
- **CI/CD (`OPP-09`):** Added `.github/workflows/ci.yml` (`check`, `integration` w/ Postgres 16 & Redis 7, `audit`).
- **OAuth & Security Hardening (`OPP-37` / `M-1`, `L-6`):** Added `OAuthVerifierService` (`node:crypto` JWKS RS256 verification for Google/Apple `id_token`s), forwarded `id_token` from `frontend/src/lib/auth.ts`, added `RefreshToken` reuse owner alerts & audit logging, and expanded `redactForModel()` (`backend/src/ai/privacy.ts`) + `AiService` input persistence redaction.
- **BullMQ & Sync Correctness (`OPP-25`):** Offloaded `OfferSyncService.processBatch()` to `pointwise-jobs`, isolated `LOCAL` runner jobs onto `sync-local` (`concurrency: 100`) with Redis `lastStart` persistence in `sync-platform`, and fixed `loyaltysync` (`StatusSnapshot` / `Certificate` updates) and `benefitsync` (`BenefitReset` rollover race, `TRACKER`+`CREDIT` double-counting, `optimize()` expired-offer filter).

### Week 2 — UX Cleanup, Day-1 Onboarding & Sync Hub (`COMPLETED on pointwise-v2`)
1. **Zero-Stub Navigation (`OPP-05`, `OPP-15`):** Removed 13 `stub: true` tabs from `frontend/src/lib/nav.ts`, added 12 canonical redirects, upgraded `/cards/annual-fees` to `<ChiefFees />`, and flattened Offers' 8-tab sub-nav into 4 views.
2. **60-Second Day-1 Onboarding (`OPP-10`):** Shipped `/wallet?welcome=1` (`onboarding-wizard.tsx`).
3. **Unified Sync Hub (`OPP-11`):** Shipped `/settings/connections` (`connections-hub.tsx`).

### Week 3 — Multi-Card Offer Execution & Loyalty/Benefit Closure (`COMPLETED on pointwise-v2`)
1. **Amex & Chase Offer Automation (`OPP-04`, `OPP-06`):** Added multi-card `cardFor()` matching & card-scope diffing, `US_BANK.json` offers/ADD_OFFER, 7-bank `percentBp`/`capCents`, shadow-DOM `pageAddScript` + active-card guard, and pre-enroll `terms` snapshots.
2. **`ADR-036` Credential Handoff (`OPP-31`) & Auto-Minting Certificates (`OPP-13`):** Added `PUT /v1/links/:id/credential` in `sync-platform`, wired `LoyaltyCredentialsService.use(..., 'pointwise-sync')`, and shipped `CertificateMintService` + `syncResultObservations()`.

### Week 4 — Revenue Activation, PointWise Companion & AI Shopping Mode (`COMPLETED on pointwise-v2`)
1. **Billing, Referrals & Affiliates (`OPP-02`, `OPP-03`, `OPP-34`, `OPP-07`):** Added Stripe & LemonSqueezy checkout/portal/raw-body webhooks, `?ref=` referral loop, `/go/*` HTTPS-validated affiliate links, and `BoostEarning` reconciliation.
2. **PointWise Companion Extension (`OPP-01`):** Shipped symlink-free `extension-companion/` (`dist/` + `dist-firefox/`) with Checkout Advisor pill & `<CompanionExtensionSetup />`.
3. **AI Shopping Mode v3 & Hybrid Search (`OPP-17`, `OPP-18`):** Shipped `purchase-plan/3` (URL/SKU parsing, exclusions, warranty protection, `bestLoyaltyProgram`, N-merchant compare), `BANK`/`AIRLINE`/`HOTEL` search entities, Redis + PostgreSQL FTS, and centralized `ModelRouter.chat()` redaction.

---

## 3. Quarterly Horizon (`NEXT` — Q2–Q4)
- **Q2:** Live selector verification across all 7 banks & 30 `LoyaltySync` recipes (`OPP-24`), SUB spend-pace bars (`OPP-14`), spending cap progress bars (`OPP-21`), top 80 loyalty expiration policies (`OPP-19`), paired transfers (`OPP-20`), mobile PWA quick-card shortcut (`OPP-12`).
- **Q3:** `purchase-plan/3` closed-loop calibration (`OPP-23`), Redis cache & BullMQ fan-out scaling (`OPP-26`, `OPP-33`), Workspace Context Bus (`OPP-29`), npm workspace refactor (`OPP-38`), monolithic service splits (`OPP-39`).
- **Q4:** Plaid production readiness (`OPP-30` / `L-7`), B2B Advisor/Concierge tier (`OPP-22`), Next.js BFF token proxy (`OPP-44` / `L-4`), EdDSA JWT rotation (`OPP-45` / `L-1`), audit table archival (`OPP-47`).
