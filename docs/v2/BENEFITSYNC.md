# PointWise V2 — BenefitSync & Merchant Offer Automation Spec

> **Branch:** `pointwise-v2`  
> **Code Scope:** `benefitsync/`, `backend/src/benefitsync/`, `backend/src/offer-automation/`, `backend/src/offers/`  
> **Updated:** 2026-12-09 (Weeks 1–4 Fixes & Multi-Card Offer Execution Landed)

---

## 1. Current Implementation Audit

- **Service Boundary:** `benefitsync/` (`:4200`, `24` Prisma models on `BS_DATABASE_URL`, Redis via `BS_REDIS_URL`) tracks periodized card credits, enrollment state, merchant offers, and member-approved enrollment requests (`OfferEnrollmentRequest` with 72h TTL and `DEFAULT_ACTION_CAPS`: max 5/run, 10/day, 20–60s jitter).
- **Catalog & Engine (`benefitsync/src/core/catalog.ts`, `src/engine/`):** `39` real issuers + `2` mocks, `18` real `BenefitDefinition`s across 7 card products (`AMEX_PLATINUM`, `AMEX_GOLD`, `CHASE_SAPPHIRE_RESERVE`, `CITI_STRATA_ELITE`, `CAPITAL_ONE_VENTURE_X`, `HILTON_ASPIRE`, `MARRIOTT_BRILLIANT`).
- **Offer Intelligence (`backend/src/offers/`, `offer-automation/`):**
  - Supports `AMEX_OFFERS`, `CHASE_OFFERS`, `CITI_MERCHANT_OFFERS`, `CAPITAL_ONE_OFFERS`, `BANKAMERIDEALS`, `WELLS_FARGO_DEALS`, and U.S. Bank (`OTHER`).
  - `OfferSyncService` ingests snapshots from `BENEFITSYNC`, `EXTENSION`, `EMAIL`, and `USER_ENTERED`, diffs against prior snapshots, scores opportunities (9 factors), and applies `EnrollmentRule` (`ALWAYS`/`NEVER`) + `EnrollmentPolicy` (`RECOMMEND`/`BULK_APPROVAL`/`AUTO`).
- **Recommendation & Optimization (`benefitsync/src/engine/recommend.ts`, `optimize.ts`):** Computes `USE_BEFORE_RESET` (14d), `USE_ADDED_OFFER` (7d), `ENROLL`, and `ADD_OFFER`, plus `optimize()` scoring `remainingBenefitCents + offerValue + earnCents`.

---

## 2. Weeks 1–4 Improvements Landed on `pointwise-v2`
1. **BullMQ Offload (`backend/src/offer-automation/offer-sync.service.ts`):** `OfferSyncService.start()` enqueues `'offer-sync-batch'` onto BullMQ `pointwise-jobs` (`worker.ts`, Week 1).
2. **Period Rollover Race (`benefitsync/src/events/scan.service.ts`):** Marks all past-period `AVAILABLE`/`PARTIAL` `BenefitInstance`s as `EXPIRED` and emits `BenefitReset` reliably (Week 1).
3. **Tracker + Credit Double-Counting & Expired Offer Filter (`benefit-warehouse.service.ts`, `optimize.ts`):** Reconciles cumulative `'issuer tracker'` usage events and excludes expired offers before daily scans (Week 1).
4. **Multi-Card `cardFor()` & `US_BANK` Offer Coverage (`OPP-04`, `OPP-06`, `OPP-08` — Week 3):** Replaced `cardKey: "primary"` single-card assumptions with `BenefitWarehouse.cardFor()` + `normalizeProductCode()`, added `US_BANK.json` offers/`ADD_OFFER`, updated `AMEX.json` 4–5 digit matching + `percentBp`/`capCents` across all 7 bank offer recipes, added `OfferSnapshotItem.terms`, card-scoped `OfferSyncService` diffing, shadow-DOM `pageAddScript` + active-card verification (`extension-offers/` & `extension-companion/`), and `CertificateMintService` auto-minting (`OPP-13`).

---

## 3. Open Q2–Q3 Verification & Expansion Plan
1. Live selector verification against authenticated bank portals beyond starter recipes (`verified: true` promotion).
2. Expand `BenefitDefinition` catalog coverage beyond the initial 7 flagship card products.
