# PointWise V2 — Chief of Staff Executive Priorities (Value Created Score)

> **Branch:** `pointwise-v2`  
> **Scoring Formula:**  
> $$\text{Value Created Score} = \frac{\text{User Impact (1–10)} \times \text{Usage Frequency (1–10)} \times \text{Savings Potential (1–10)} \times \text{Revenue Potential (1–10)}}{\text{Implementation Complexity (1–10)}}$$  
> **Updated:** 2026-12-08 (Post–Week 1 Foundation)

---

## 1. Completed in Week 1 Foundation (Removed from Open Backlog)

| Opportunity ID | Item | Outcome on `pointwise-v2` |
|---|---|---|
| `OPP-16` | Fix `database/schema.prisma` drift & add Makefile gate | Synced `LoyaltyAccount.emailUpdates` + `CredentialMode`; added `prisma-sync` & `prisma-check` to `make lint` |
| `OPP-09` | GitHub Actions CI/CD Pipeline | Added `.github/workflows/ci.yml` (`check`, `integration` w/ Postgres 16 + Redis 7, `audit`) |
| `OPP-37` | Verify Google/Apple `id_token` in Backend (`M-1`) | Implemented `OAuthVerifierService` (`node:crypto` JWKS RS256 verification) + `frontend/src/lib/auth.ts` `idToken` forwarding |
| `OPP-25` | Offload `OfferSyncService.processBatch()` to BullMQ | Dispatched `'offer-sync-batch'` onto `pointwise-jobs` queue consumed by `JobsProcessor` (`worker.ts`) |
| `W1-SYNC-1` | Isolate `LOCAL` runner jobs & persist Redis `lastStart` | Added `sync-local` BullMQ queue (`concurrency: 100`) and Redis `hset`/`hgetall` provider pacing persistence |
| `W1-SYNC-2` | Fix LoyaltySync & BenefitSync warehouse accuracy bugs | Fixed `StatusSnapshot` same-tier updates, `Certificate` updates, `BenefitReset`/`EXPIRED` rollover race, `TRACKER`+`CREDIT` double-count, and `optimize()` expired-offer filtering |
| `W1-SEC-1` | Expand AI PII/Secret Redaction & Refresh Reuse Alerts | Extended `redactForModel()` (SSN, phone, account ID, `pw_pat_`/`sk-`/JWT) + `AiService` persistence redaction + `RefreshToken` reuse owner alert |

---

## 2. Top Ranked Open Opportunities (Prioritized by Value Created Score)

| Rank | ID | Pillar | Opportunity | UI | UF | SP | RP | IC | Score |
|---:|---|---|---|---|---:|---:|---:|---:|---:|
| **1** | `OPP-04` | Product | **Amex Multi-Card Offer Sync, Card-Switcher & Pre-Enroll Terms Snapshot** (`AMEX.json` `cardKey: "primary"` fix + 100-offer cycling + `minSpendCents` capture) | 10 | 9 | 10 | 8 | 4 | **1,800.0** |
| **2** | `OPP-01` | Product | **Unified PointWise Companion Extension** (merge `extension/` + `extension-offers/` + live merchant checkout overlay) | 10 | 10 | 9 | 9 | 5 | **1,620.0** |
| **3** | `OPP-02` | Business | **Stripe / LemonSqueezy Pro Billing & Cloud Tier** (replace `BILLING_PROVIDER=mock` while keeping self-hosted free) | 7 | 7 | 6 | 10 | 2 | **1,470.0** |
| **4** | `OPP-06` | Product | **Chase Offers Assisted Multi-Card Capture & Cardlytics Frame Support** | 9 | 9 | 9 | 8 | 4 | **1,458.0** |
| **5** | `OPP-07` | Business | **Shopping Portal Affiliate Commission Sharing ("PointWise Boost")** | 8 | 9 | 8 | 10 | 4 | **1,440.0** |
| **6** | `OPP-13` | Product | **Card-Benefit Certificate Auto-Minting (`UserBenefit` -> `LoyaltyCertificate`)** | 9 | 7 | 9 | 7 | 3 | **1,323.0** |
| **7** | `OPP-12` | Product | **Live "Best Card Right Now" Mobile PWA Shortcut & Stacked Mobile Cards** | 9 | 10 | 8 | 7 | 4 | **1,260.0** |
| **8** | `OPP-14` | Product | **Live Welcome Bonus (SUB) Spend Pace Tracker & Deadline Alerts** | 9 | 8 | 10 | 7 | 4 | **1,260.0** |
| **9** | `OPP-10` | Product | **Zero-Config Day-1 Onboarding Wizard (`/wallet?welcome=1` 60-second flow)** | 9 | 6 | 7 | 9 | 3 | **1,134.0** |
| **10** | `OPP-15` | Product | **Annual Fee Renewal & Retention Decision Workbench (replace `/cards/annual-fees` stub)** | 9 | 6 | 10 | 8 | 4 | **1,080.0** |
| **11** | `OPP-03` | Business | **Card Affiliate & Referral Link Engine (`CreditCard.applyUrl`)** | 6 | 5 | 7 | 10 | 2 | **1,050.0** |
| **12** | `OPP-08` | Product | **Multi-Bank Offer Recipes Verified (Citi, BofA, Wells Fargo, CapOne, US Bank)** | 9 | 8 | 9 | 8 | 5 | **1,036.8** |
| **13** | `OPP-17` | Product | **AI Shopping Mode v3 (`purchase-plan/3` SKU/URL & N-merchant comparison)** | 9 | 8 | 9 | 8 | 5 | **1,036.8** |
| **14** | `OPP-11` | Product | **Unified Connections & Sync Hub (`/settings/connections`)** | 9 | 8 | 6 | 7 | 3 | **1,008.0** |
| **15** | `OPP-19` | Product | **Top 80 US Program Verified Expiration Policies Seeding** | 8 | 7 | 9 | 6 | 3 | **1,008.0** |
| **16** | `OPP-05` | Product | **Eliminate 13 Stub Tabs & Flatten Offers/Cards Navigation** | 9 | 9 | 4 | 6 | 2 | **972.0** |
| **17** | `OPP-20` | Product | **Paired Bank -> Partner Transfer + Auto Balance Watch Workflow** | 8 | 7 | 8 | 6 | 3 | **896.0** |
| **18** | `OPP-18` | Product | **Hybrid Universal Search (`tsvector` + `pgvector` + privacy-safe fallback)** | 9 | 9 | 7 | 7 | 5 | **793.8** |
| **19** | `OPP-21` | Product | **Live Spending Cap Progress Bars (`Reward.capCents`)** | 8 | 8 | 8 | 6 | 4 | **768.0** |
| **20** | `OPP-28` | Product | **Sub-Account Hiding, Card-Level Cashback & Partial-Use Voucher Ledger** | 7 | 7 | 7 | 6 | 3 | **686.0** |

*(Opportunities `OPP-22` through `OPP-50` remain tracked in `PRODUCT_ROADMAP.md` and `TECHNICAL_DEBT.md`.)*
