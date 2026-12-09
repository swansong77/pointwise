# PointWise V2 — Weekly Sprint Status Tracker

> **Branch:** `pointwise-v2` (branched from `main` at `8461927`)  
> **Updated:** 2026-12-09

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

## Week 3 — Offer Execution, Handoff & Certificates (`COMPLETED on pointwise-v2`)

| Item | Status | Verification & Concrete Files |
|---|---|---|
| **BenefitSync Multi-Card `cardKey` & Product Codes (`OPP-04`, `OPP-08`)** | Done | Updated `benefitsync/src/core/catalog.ts` (`US_BANK`, `normalizeProductCode`), `benefit-warehouse.service.ts` (`cardKey: "primary"` fallback + `normalizeProductCode`), `benefit.controller.ts`, `US_BANK.json` (`offers` + `ADD_OFFER`), `AMEX.json` (`\d{4,5}`), optional `percentBp`/`capCents` in all 7 bank offer recipes, `benefitsync/test/unit/warehouse-scan.spec.ts` & `recipes.spec.ts` |
| **Prisma Migration (`20270121000000_week3_offers_certs`)** | Done | Added `OfferSnapshotItem.terms` (`VarChar(600)`) and `LoyaltyCertificate.userBenefitId`, `periodKey`, `walletCardId` (`@@unique([userBenefitId, periodKey])`); synced `database/schema.prisma` (`make prisma-sync`, `make prisma-check`) and deployed locally |
| **Backend Multi-Card Offer Sync & Enrollment (`OPP-04`, `OPP-06`)** | Done | Added `cardScope` filtering + unassigned `cardKey: ''` reconciliation in `offer-snapshot-diff.ts` & `offer-sync.service.ts`, 4–5 digit matching + `terms` capture in `offer-page.ts` & `offer-automation.service.ts`, card-scoped `queueFor`, truthful `enrollResults`/`markEnrolled` recording, updated `benefitsync.service.ts` `productOf()`, regenerated `issuer-sites.generated.ts` & `issuer-catalog.spec.ts` |
| **Extension Multi-Card, Chase Cardlytics & Terms (`OPP-04`, `OPP-06`, `OPP-08`)** | Done | Updated `extension-offers/src/capture.ts` (`pageAddScript` active-card check, multi-issuer button matching, open `shadowRoot` traversal), `actions.ts` (`allFrames: true` + `getJson`), `panel.ts` (persistent `cardFor`, `refreshQueue`, terms preview), rebuilt `extension-offers/dist` via `build.sh` |
| **ADR-036 Credential Handoff (`OPP-31`)** | Done | Added `PUT /v1/links/:id/credential` in `sync-platform/src/gateway/tenant.controller.ts` & pre-seeded `vaultRefs.credential` consent UX in `connect.controller.ts` (`make sync-copy`, `make sync-check`); wired `LoyaltyCredentialsService.use(..., 'pointwise-sync')` into `LoyaltySyncService.connect()` + `loyaltysync-handoff.spec.ts` |
| **Certificate Auto-Minting & `SyncResult` Certificates (`OPP-13`)** | Done | Created `backend/src/loyalty/certificate-mint.service.ts` (`CertificateMintService`), wired into `BenefitsService` (`benefits.ts`), `LoyaltyCoreModule`, and `JobsService`; extended `syncResultObservations()` (`loyaltysync-events.ts`) for `detail.benefits` certificates + `certificate-mint.spec.ts` & `loyaltysync-events.spec.ts` |

## Week 4 — Revenue Activation, Companion & AI Shopping/Search (`COMPLETED on pointwise-v2`)

| Item | Status | Verification & Concrete Files |
|---|---|---|
| **Week 4 Prisma Migration (`20270122000000_week4_revenue_companion`)** | Done | Added `CreditCard.affiliateUrl`, `CashbackSite.{affiliateUrlTemplate, boostShareBps}`, `BillingWebhookEvent`, `ReferralCode`, `Referral`, `AffiliateClick`, `BoostEarning`; synced `database/schema.prisma`, registered in `DATA_RULES` (`data-registry.spec.ts`) |
| **Stripe & LemonSqueezy Billing (`OPP-02`)** | Done | Added `billing-providers.ts`, updated `subscriptions.service.ts` (`checkout`, `portal`, remote `cancel`/`resume`, signed webhooks with `BillingWebhookEvent` idempotency, preserving `BILLING_PROVIDER=mock`), raw webhook body parsing in `bootstrap.ts`, `/pricing` + `/settings` UI + `billing-providers.spec.ts` |
| **Referrals, Card Affiliates & Boost (`OPP-34`, `OPP-03`, `OPP-07`)** | Done | Created `ReferralsModule` (`GET /referrals`, `?ref=` signup/OAuth attribution & +30-day PRO reward) and `AffiliatesModule` (`GET /go/card/:slug`, `GET /go/portal/:siteCode/:merchantSlug`, HTTPS allowlisted `assertSafeHttpsUrl`, `POST /admin/affiliates/boost`), FTC disclosures & CTAs in `/next-card`, `CashbackCard`, `/settings` + `referrals-affiliates.spec.ts` |
| **Unified PointWise Companion (`OPP-01`)** | Done | Created `CompanionModule` (`GET/POST/DELETE /companion/tokens`, `GET /companion/recommend`), symlink-free `extension-companion/` package merging Loyalty + Cards + local-first `merchants.generated.ts` Checkout Advisor (CSP-safe Shadow DOM pill), Chrome/Edge/Safari MV3 + Firefox (`manifest.firefox.json`, `sidebar_action`), `<CompanionExtensionSetup />` + `companion.spec.ts` |
| **AI Shopping Mode v3 (`purchase-plan/3`, `OPP-17`)** | Done | Bumped `PLAN_VERSION = 'purchase-plan/3'`; added URL/SKU parsing (`parseShoppingInput`), merchant/network exclusions (`merchantExclusionFor`), `bestLoyaltyProgram`, Extended Warranty/Purchase Protection value (`protectionCents`), N-merchant `compareMerchants` matrix, updated `/offers/plan` UI + `plan-insights.spec.ts` |
| **Hybrid Universal Search & Centralized AI PII Redaction (`OPP-18`)** | Done | Added `BANK`, `AIRLINE`, `HOTEL` `DocType`s (`search-index.ts`), optional Redis cache + PostgreSQL `websearch_to_tsquery` `fullTextSearch()` (`search.service.ts`), hybrid `UNKNOWN` fallback (`search-ask.service.ts`), centralized `redactForModel()` enforcement in `ModelRouter.chat()` (`router.ts`), `OrchestratorService.narrate()`, `BenefitClassifyService.classify()`, `privacy.spec.ts` & `search-engine.spec.ts` |
