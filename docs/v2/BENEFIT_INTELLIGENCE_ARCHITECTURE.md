# OPP-BENEFIT-DETAIL-001: Card Benefit Intelligence & Benefit Homepage Experience

> Status: Implemented (`pointwise-v2`)  
> Scope: `backend/`, `frontend/`, `seed/`  
> Last Verified: 2026-12-09

---

## 1. BenefitSync Architecture Review

### Existing Foundation
- **Persistence:** `Benefit` (card catalog template), `BenefitCategory`, `UserBenefit` (per `WalletCard`), `BenefitUsage` (period utilization + transaction/statement/BenefitSync provenance), `BenefitDetection` (automated detection), and `LoyaltyCertificate` (free-night / companion / upgrade certificates).
- **Period Math & Audit:** `backend/src/domain/benefits.ts` calculates calendar vs cardmember-year windows (`MONTHLY`, `QUARTERLY`, `SEMIANNUAL`, `ANNUAL`, `MULTI_YEAR`, `ONE_TIME`), utilization %, alert thresholds, and missed value; `backend/src/benefit-audit/benefit-audit.module.ts` provides account/product/holder/household rollups and reconciliation.
- **Sync:** `BenefitsSyncService` (`backend/src/benefitsync/benefitsync.service.ts`) ingests external BenefitSync events into `BenefitUsage`.

### Critical Gaps Identified
1. **Real Card Catalog Gap:** `seed/portfolio.ts` seeded `Benefit` templates only on fictional demo cards (`northwind-voyager-reserve`, `contoso-gold`, `contoso-skyhigh`), leaving real curated cards (`amex-platinum`, `amex-gold`, `amex-hilton-aspire`, `amex-marriott-bonvoy-brilliant`, `chase-sapphire-reserve`, `chase-sapphire-preferred`, `chase-ihg-one-rewards-premier`, `chase-united-*`, `citi-strata-premier`, `capital-one-venture-x`, etc.) with **0 seeded benefit templates**.
2. **No Benefit Opportunity Engine or 8-State Lifecycle:** UI exposed basic `UNUSED | PARTIAL | COMPLETED | EXPIRED | EXPIRING_SOON` buckets without modeling `Enrolled`, `Partially Used`, `Consumed`, `Renewing`, `Pending`, `Inactive`, enrollment requirements, expiration risk ranking, or Value Recovery Opportunities.
3. **No Card "Benefit Home Page":** Clicking a card (`/wallet/[id]`) defaulted to Offers/Overview with only a minimal flat list under `Benefits & credits`, omitting Annual Fee vs Value Realized vs Remaining Value, enrollment toggles, non-dollar perks (Lounges, Status, Insurance), detailed terms/eligibility drawers, and one-click template activation.

---

## 2. Universal Benefit Catalog Design (`REAL_BENEFIT_TEMPLATES`)

Created [real-benefits.data.ts](file:///Volumes/SamsungT7/Applications/cardpointers/project-analysis/backend/src/seed/real-benefits.data.ts) and wired idempotent `applyRealBenefits(prisma)` into `importRealCatalog` ([real-catalog.ts](file:///Volumes/SamsungT7/Applications/cardpointers/project-analysis/backend/src/seed/real-catalog.ts)), supporting expanded benefit categories:
- `airline`, `hotel`, `dining`, `rideshare`, `trusted-traveler`, `clear`, `lounge`, `free-night`, `entertainment`, `membership`, `shopping`, `wellness`, `insurance`, `status`, `travel`, `other`.

### Cross-Issuer Coverage Matrix
- **American Express:** `amex-platinum` ($200 Airline Fee, $200 FHR/THC Hotel, $240 Digital Entertainment, $155 Walmart+, $200 Uber Cash + Dec bonus, $100 Saks semi-annual, $199 CLEAR Plus, $300 Equinox, $120 Global Entry/TSA PreCheck, Centurion & Priority Pass Lounge Access), `amex-gold` ($120 Dining, $120 Uber Cash, $84 Dunkin', $100 Resy), `amex-hilton-aspire` ($400 Hilton Resort, $200 Flight Credit, $189 CLEAR Plus, Free Night Certificate, Hilton Diamond Status), `amex-marriott-bonvoy-brilliant` ($300 Dining Credit, 85k Free Night Award, Platinum Elite Status, Priority Pass Lounge Access, $120 Global Entry).
- **Chase:** `chase-sapphire-reserve` ($300 Travel Credit, DoorDash DashPass & credits, Lyft credits/multiplier, Chase Exclusive Tables dining, Priority Pass & Sapphire Lounge Access, Global Entry/TSA PreCheck, Primary Auto Rental & Trip Delay Insurance), `chase-sapphire-preferred` ($50 Chase Travel Hotel Credit, DoorDash DashPass, 10% Anniversary Points Boost, Primary Auto Rental & Trip Protections), `chase-ihg-one-rewards-premier` (Anniversary Free Night Certificate, 4th Reward Night Free, $100 Global Entry/TSA PreCheck, $50 United TravelBank Cash, IHG Platinum Elite Status), `chase-united-explorer`, `chase-united-quest`, `chase-united-club` (Free Checked Bag, Club Passes / Membership, Priority Boarding, United Travel Credits, Global Entry).
- **Citi:** `citi-strata-premier` ($100 Annual Hotel Benefit, World Elite Travel Protections), `citi-strata-elite`, `citi-double-cash`, `citi-custom-cash`, `citi-aadvantage-platinum-select` (First Checked Bag Free, Preferred Boarding, 25% In-Flight Discount, Travel Protections).
- **Capital One:** `capital-one-venture-x` & `capital-one-venture-x-business` ($300 Capital One Travel Credit, 10,000 Anniversary Miles Bonus, Capital One Lounge & Priority Pass Access, $120 Global Entry/TSA PreCheck, Hertz President's Circle Status, Primary Rental & Cell Phone Protection).
- **Wells Fargo, US Bank, PenFed:** `wells-fargo-autograph-journey` ($50 Airline Credit, Trip Cancellation & Cell Phone Protection), `us-bank-altitude-go` ($15 Streaming Credit), `penfed-pathfinder-rewards` ($100 Airline Fee Credit, Global Entry/TSA PreCheck).

---

## 3. Data Model & Lifecycle Separation

Reuses `Benefit`, `BenefitCategory`, `UserBenefit`, and `BenefitUsage` with structured `autoRules` metadata (`enrolled?: boolean`, `eligibilityRules?: string`, `termsSummary?: string`, `benefitGroup?: BenefitGroup`, `estimatedValueCents?: number`) and pure derivation in `backend/src/domain/benefit-intelligence.ts` covering all 8 lifecycle states:

```text
Available | Enrolled | Partially Used | Consumed | Expired | Renewing | Pending | Inactive
```

---

## 4. Benefit Opportunity Engine (`evaluateCardBenefits`)

Ranks actionable **Value Recovery Opportunities** cleanly for every card:
$$\text{Opportunity Score} = (\text{EffectiveRemainingValue} \times \text{UrgencyWeight}) + \text{ActionabilityBonus}$$

- Surfaces **Expiring Soon** credits first (monthly credits < 7d left, semi-annual/annual < 30d left).
- Highlights **Enrollment Required** actions (`Enroll in Amex Airline Fee Credit`, `Enroll in Saks Credit`) so credits aren't missed on spend.
- Calculates per-card **Annual Fee**, **Realized Value**, **Remaining Value**, **Missed Value**, **Utilization Rate (%)**, and **Net Card Value (`Realized - Fee`)**.

---

## 5. Card Benefit Home Page UX (`/wallet/[id]` & `/cards/[id]`)

- Opens every owned card into a comprehensive **Card Benefit Home Page** with:
  1. **Hero Value Summary:** Annual Fee vs Realized Value vs Remaining Value + Net Value + Utilization progress bar.
  2. **Value Recovery Opportunities Panel:** Ranked list of unused/expiring/enrollment-needed benefits with one-click **Log usage**, **Mark enrolled**, and expiration countdowns.
  3. **Grouped Benefit Sections:** Filterable tabs (`All`, `Credits`, `Certificates`, `Lounges & Status`, `Insurance & Perks`) + expandable **Terms, Eligibility, Reset Schedule & Usage History** per benefit.
  4. **One-Click Catalog Activation:** If a wallet card has unactivated catalog templates (`availableCatalogCount > 0`), one click activates all issuer benefits onto the card (`POST /benefits/apply-templates/:walletCardId`).
- Route `/cards/[id]` redirects/renders seamlessly to `/wallet/[id]` so both card entry points work uniformly.

---

## 6. Verification & Testing Plan
- Unit tests (`backend/test/unit/benefits/benefit-intelligence.spec.ts`) covering lifecycle classification, opportunity scoring/ranking, enrollment state updates, real catalog benefit template seeding coverage across Amex/Chase/Citi/Capital One/WF/US Bank/PenFed, and `cardDetail` totals.
- Full backend Jest suite, frontend Vitest suite, and TypeScript compilation (`tsc --noEmit`).
