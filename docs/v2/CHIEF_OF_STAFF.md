# PointWise V2 — Chief of Staff Executive Priorities (Value Created Score)

> **Branch:** `pointwise-v2`  
> **Scoring Formula:**  
> $$\text{Value Created Score} = \frac{\text{User Impact (1–10)} \times \text{Usage Frequency (1–10)} \times \text{Savings Potential (1–10)} \times \text{Revenue Potential (1–10)}}{\text{Implementation Complexity (1–10)}}$$  
> **Updated:** 2026-12-09 (Weeks 1–4 Delivered on `pointwise-v2`)

---

## 1. Completed in Weeks 1–4 (`pointwise-v2` — Removed from Open Backlog)

| Opportunity ID | Week | Outcome on `pointwise-v2` |
|---|---|---|
| `OPP-16`, `OPP-09`, `OPP-37`, `OPP-25`, `W1-SYNC-*` | Week 1 | Prisma schema sync + `make lint` gate, `.github/workflows/ci.yml`, OAuth `id_token` RS256 verification, `RefreshToken` reuse alerts, `redactForModel()`, `offer-sync-batch` BullMQ offload, `sync-local` isolation, warehouse fixes |
| `OPP-05`, `OPP-10`, `OPP-11`, `OPP-15` | Week 2 | Removed 13 nav stubs, live `/cards/annual-fees` workbench, 12 canonical redirects, flattened Offers nav, `/wallet?welcome=1` 60s wizard, `/settings/connections` Sync Hub |
| `OPP-04`, `OPP-06`, `OPP-08`, `OPP-13`, `OPP-31` | Week 3 | Multi-card `cardFor()` + `normalizeProductCode()`, `US_BANK.json` + 7-bank recipes, shadow-DOM card-scoped capture & `pageAddScript`, `PUT /v1/links/:id/credential` ADR-036 handoff, `CertificateMintService` |
| `OPP-01`, `OPP-02`, `OPP-03`, `OPP-07`, `OPP-17`, `OPP-18`, `OPP-34` | Week 4 | Stripe/LemonSqueezy billing (`/pricing`), `?ref=` referral rewards, `/go/*` HTTPS affiliates & Boost, unified `extension-companion/` (`dist` + `dist-firefox` + Checkout Advisor pill), `purchase-plan/3` URL/SKU/warranty/N-merchant compare, Hybrid `tsvector`+Redis search, centralized `ModelRouter.chat()` PII redaction |

---

## 2. Next Ranked Open Opportunities (Q2–Q4, Prioritized by Value Created Score)

| Rank | ID | Pillar | Opportunity | UI | UF | SP | RP | IC | Score |
|---:|---|---|---|---|---:|---:|---:|---:|---:|
| **1** | `OPP-12` | Product | **Live "Best Card Right Now" Mobile PWA Shortcut & Stacked Mobile Cards** | 9 | 10 | 8 | 7 | 4 | **1,260.0** |
| **2** | `OPP-14` | Product | **Live Welcome Bonus (SUB) Spend Pace Tracker & Deadline Alerts** | 9 | 8 | 10 | 7 | 4 | **1,260.0** |
| **3** | `OPP-19` | Product | **Top 80 US Program Verified Expiration Policies Seeding** | 8 | 7 | 9 | 6 | 3 | **1,008.0** |
| **4** | `OPP-20` | Product | **Paired Bank -> Partner Transfer + Auto Balance Watch Workflow** | 8 | 7 | 8 | 6 | 3 | **896.0** |
| **5** | `OPP-21` | Product | **Live Spending Cap Progress Bars (`Reward.capCents`)** | 8 | 8 | 8 | 6 | 4 | **768.0** |
| **6** | `OPP-28` | Product | **Sub-Account Hiding, Card-Level Cashback & Partial-Use Voucher Ledger** | 7 | 7 | 7 | 6 | 3 | **686.0** |
| **7** | `OPP-24` | Product | **Live Verification of Top 30 `LoyaltySync` & 7-Bank Recipes via `sync-runner`** | 8 | 8 | 8 | 5 | 5 | **512.0** |
| **8** | `OPP-23` | AI | **Closed-Loop `purchase-plan/3` Outcome Calibration (`actualCents`)** | 7 | 6 | 8 | 6 | 4 | **504.0** |
| **9** | `OPP-29` | UX/AI | **Workspace Context Bus (`⌘K` <-> `/offers/plan` <-> `/copilot`)** | 8 | 8 | 6 | 5 | 4 | **480.0** |
| **10** | `OPP-26` | Eng | **Move Remaining Process Maps (`SearchAskService`, `CircuitBreaker`) to Redis** | 6 | 6 | 4 | 4 | 3 | **192.0** |

*(Opportunities `OPP-22` through `OPP-50` remain tracked in `PRODUCT_ROADMAP.md` and `TECHNICAL_DEBT.md`.)*
