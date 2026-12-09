# PointWise V2 — BenefitSync & Merchant Offer Automation Spec

> **Branch:** `pointwise-v2`  
> **Code Scope:** `benefitsync/`, `backend/src/benefitsync/`, `backend/src/offer-automation/`, `backend/src/offers/`  
> **Updated:** 2026-12-08 (Post–Week 1 Fixes)

---

## 1. Current Implementation Audit

- **Service Boundary:** `benefitsync/` (`:4200`, `24` Prisma models on `BS_DATABASE_URL`, Redis via `BS_REDIS_URL`) tracks periodized card credits, enrollment state, merchant offers, and member-approved enrollment requests (`OfferEnrollmentRequest` with 72h TTL and `DEFAULT_ACTION_CAPS`: max 5/run, 10/day, 20–60s jitter).
- **Catalog & Engine (`benefitsync/src/core/catalog.ts`, `src/engine/`):** `39` real issuers + `2` mocks, `18` real `BenefitDefinition`s across 7 card products (`AMEX_PLATINUM`, `AMEX_GOLD`, `CHASE_SAPPHIRE_RESERVE`, `CITI_STRATA_ELITE`, `CAPITAL_ONE_VENTURE_X`, `HILTON_ASPIRE`, `MARRIOTT_BRILLIANT`).
- **Offer Intelligence (`backend/src/offers/`, `offer-automation/`):**
  - Supports `AMEX_OFFERS`, `CHASE_OFFERS`, `CITI_MERCHANT_OFFERS`, `CAPITAL_ONE_OFFERS`, `BANKAMERIDEALS`, `WELLS_FARGO_DEALS`, and U.S. Bank (`OTHER`).
  - `OfferSyncService` ingests snapshots from `BENEFITSYNC`, `EXTENSION`, `EMAIL`, and `USER_ENTERED`, diffs against prior snapshots, scores opportunities (9 factors), and applies `EnrollmentRule` (`ALWAYS`/`NEVER`) + `EnrollmentPolicy` (`RECOMMEND`/`BULK_APPROVAL`/`AUTO`).
- **Recommendation & Optimization (`benefitsync/src/engine/recommend.ts`, `optimize.ts`):** Computes `USE_BEFORE_RESET` (14d), `USE_ADDED_OFFER` (7d), `ENROLL`, and `ADD_OFFER`, plus `optimize()` scoring `remainingBenefitCents + offerValue + earnCents`.

---

## 2. Week 1 Fixes Landed on `pointwise-v2`
1. **BullMQ Offload (`backend/src/offer-automation/offer-sync.service.ts`):** `OfferSyncService.start()` now enqueues `'offer-sync-batch'` onto BullMQ `pointwise-jobs` (`worker.ts`) instead of firing untracked promises inside the HTTP API process (`OPP-25`).
2. **Period Rollover Race (`benefitsync/src/events/scan.service.ts`):** `ScanService.scan()` now marks all past-period `AVAILABLE`/`PARTIAL` `BenefitInstance`s as `EXPIRED` and emits `BenefitReset` even when `ensureInstances()` already created the new period row on an earlier GET/POST request.
3. **Tracker + Credit Double-Counting (`benefitsync/src/warehouse/benefit-warehouse.service.ts`):** `CREDIT` observations reconcile against cumulative `'issuer tracker'` `BenefitUsageEvent`s so delayed statement-credit emails do not double-count already-tracked usage.
4. **Expired Offer Exclusion (`benefitsync/src/engine/optimize.ts`):** `optimize()` now filters `(!o.expiresAt || o.expiresAt > now)` so expired offers are never recommended prior to the daily scan.

---

## 3. Open Gaps & Week 3 Automation Plan
1. **Multi-Card `cardKey: "primary"` Bug (`OPP-04`):** `AMEX.json`, `CHASE.json`, `CITI.json`, `CAPITAL_ONE.json`, `BOA.json`, and `WELLS_FARGO.json` hardcode `"cardKey": "primary"` on `OFFER` pages while `CARD` pages key by `last4`. Replace with dynamic card-context matching (`cardFor()`) and card-switcher cycling.
2. **Product Name Normalization:** Scraped `CARD.product` display strings (e.g., `"The Platinum Card"`) must map cleanly to catalog codes (`AMEX_PLATINUM`) before `ensureInstances()` runs.
3. **7-Bank Recipe Completeness (`OPP-06`, `OPP-08`):**
   - **Amex:** Card-switcher cycling + 100-offer pagination + pre-enroll `minSpendCents`/terms snapshot.
   - **Chase:** Extension-only ToS compliance + card-switcher guidance + allowlisted Cardlytics iframe capture.
   - **Citi / BofA / Wells Fargo / CapOne / US Bank:** Verify live selectors, add `US_BANK.json` offers page, and expand `BenefitDefinition` catalog beyond 7 cards.
