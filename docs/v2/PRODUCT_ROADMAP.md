# PointWise V2 — 12-Month Product & Engineering Roadmap

> **Branch:** `pointwise-v2`  
> **Updated:** 2026-12-08 (Week 1 Complete; Weeks 2–4 Queued)

---

## 1. Strategic Sequencing (70% Product/Revenue / 30% Foundation)

```mermaid
flowchart LR
  W1["Week 1 (DONE): Foundation, CI, Security & BullMQ\n(Prisma Sync, GitHub CI, OAuth id_token, Queue Isolation, Warehouse Fixes)"]
  W2["Week 2: UX Cleanup & Day-1 Onboarding\n(Remove 13 Stubs, Flatten Offers, /settings/connections Sync Hub, ?welcome=1)"]
  W3["Week 3: Multi-Card Offer Execution & ADR-036\n(Amex & Chase Multi-Card, 7-Bank Recipes, Credential Handoff, Auto-Certs)"]
  W4["Week 4: Revenue & PointWise Companion\n(Stripe/LemonSqueezy, Companion Extension + Checkout Overlay, AI Shopping v3)"]

  W1 --> W2 --> W3 --> W4
```

---

## 2. Immediate 4-Week Sprint Plan

### Week 1 — Foundation, CI, Security & Queue Reliability (`COMPLETED on pointwise-v2`)
- **Prisma Drift (`OPP-16`):** Synced `database/schema.prisma` to `backend/prisma/schema.prisma`; added `prisma-sync` and `prisma-check` to `Makefile` `lint`.
- **CI/CD (`OPP-09`):** Added `.github/workflows/ci.yml` (`check`, `integration` w/ Postgres 16 & Redis 7, `audit`).
- **OAuth & Security Hardening (`OPP-37` / `M-1`, `L-6`):** Added `OAuthVerifierService` (`node:crypto` JWKS RS256 verification for Google/Apple `id_token`s), forwarded `id_token` from `frontend/src/lib/auth.ts`, added `RefreshToken` reuse owner alerts & audit logging, and expanded `redactForModel()` (`backend/src/ai/privacy.ts`) + `AiService` input persistence redaction.
- **BullMQ & Sync Correctness (`OPP-25`):** Offloaded `OfferSyncService.processBatch()` to `pointwise-jobs`, isolated `LOCAL` runner jobs onto `sync-local` (`concurrency: 100`) with Redis `lastStart` persistence in `sync-platform`, and fixed `loyaltysync` (`StatusSnapshot` / `Certificate` updates) and `benefitsync` (`BenefitReset` rollover race, `TRACKER`+`CREDIT` double-counting, `optimize()` expired-offer filter).

### Week 2 — UX Cleanup, Day-1 Onboarding & Sync Hub (`NEXT`)
1. **Zero-Stub Navigation (`OPP-05`, `OPP-15`):** Remove 13 `stub: true` tabs from `frontend/src/lib/nav.ts` (keeping bookmark redirects and upgrading `/cards/annual-fees` when prioritized); flatten Offers' 8-tab 3rd-level nav into 4 clear views.
2. **60-Second Day-1 Onboarding (`OPP-10`):** Implement `/wallet?welcome=1` wizard (select cards -> add top loyalty programs + P2 -> optional sync/extension) delivering instant value within 60 seconds.
3. **Unified Sync Hub (`OPP-11`) & Dark Mode (`OPP-41`):** Consolidate `/settings/integrations`, `/loyalty?tab=sync`, `/offers/automation?tab=sync`, `/import`, and `/spending` mailbox panel into `/settings/connections`; add `dark:` styles to `accounts-dashboard.tsx`.

### Week 3 — Multi-Card Offer Execution & Loyalty/Benefit Closure
1. **Amex & Chase Offer Automation (`OPP-04`, `OPP-06`):** Eliminate `cardKey: "primary"` hardcoding in `benefitsync/recipes/*.json` and `BenefitWarehouse.cardFor()`, add card-switcher cycling, Amex 100-offer pagination, pre-enrollment `minSpendCents` snapshots, and Chase allowlisted offer-widget iframe support.
2. **7-Bank Recipe Verification (`OPP-08`):** Normalize `CARD.product` display strings to catalog keys, add `US_BANK.json` offers + `TRACKER` extraction, and verify live Citi/BofA/Wells Fargo/CapOne selectors.
3. **`ADR-036` Credential Handoff (`OPP-31`) & Auto-Minting Certificates (`OPP-13`):** Connect `LoyaltyCredentialsService` to `loyaltysync` and auto-mint `LoyaltyCertificate` rows when card-earned FNCs post.

### Week 4 — Revenue Activation, PointWise Companion & AI Shopping Mode
1. **Billing, Referrals & Affiliates (`OPP-02`, `OPP-03`, `OPP-34`, `OPP-07`):** Replace `BILLING_PROVIDER=mock`-only gating in `SubscriptionsService` with real payment provider checkout/webhooks/portal, P2/friend referral credits, and `CreditCard.applyUrl` / `PortalRate` affiliate links.
2. **PointWise Companion Extension (`OPP-01`):** Merge `extension/` and `extension-offers/` on shared `extension-common/` without symlinks, add live Checkout Advisor overlay on `Merchant.hosts`, and package for Chrome, Edge, Firefox, and Safari.
3. **AI Shopping Mode v3 & Hybrid Search (`OPP-17`, `OPP-18`, `OPP-29`):** Support SKU/URL multi-merchant comparison, warranty/protection scoring, Redis-backed hybrid `tsvector`/`pgvector` Universal Search, and Search <-> Planner <-> Copilot context bus.

---

## 3. Quarterly Horizon (Q2–Q4)
- **Q2:** Companion extension checkout overlay, PointWise Boost portal commissions, SUB spend-pace bars (`OPP-14`), spending cap progress bars (`OPP-21`), top 80 loyalty expiration policies (`OPP-19`), paired transfers (`OPP-20`), mobile PWA quick-card shortcut (`OPP-12`).
- **Q3:** `purchase-plan/3` closed-loop calibration (`OPP-23`), top 30 `LoyaltySync` recipes (`OPP-24`), Redis cache & BullMQ fan-out scaling (`OPP-26`, `OPP-33`), npm workspace refactor (`OPP-38`), monolithic service splits (`OPP-39`).
- **Q4:** Plaid production readiness (`OPP-30` / `L-7`), B2B Advisor/Concierge tier (`OPP-22`), Next.js BFF token proxy (`OPP-44` / `L-4`), EdDSA JWT rotation (`OPP-45` / `L-1`), audit table archival (`OPP-47`).
