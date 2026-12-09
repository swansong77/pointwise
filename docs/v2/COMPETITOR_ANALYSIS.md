# PointWise V2 — Competitive Benchmark Analysis

> **Branch:** `pointwise-v2`  
> **Benchmarked Competitors:** CardPointers, AwardWallet, MaxRewards, Travel Freely, Kudos / Rakuten / PointsYeah / Roame  
> **Updated:** 2026-12-09 (Weeks 1–4 Complete on `pointwise-v2`)

---

## 1. Strategic Positioning Matrix

| Dimension | **PointWise V2** (`pointwise-v2`) | **AwardWallet** | **CardPointers** (v8.1.4) | **MaxRewards** | **Travel Freely** | **Kudos / Rakuten** |
|---|---|---|---|---|---|---|
| **Primary Wedge** | Full-stack household rewards OS + privacy-first AI Copilot | Loyalty balance & itinerary aggregator | Best card + Apple ecosystem + offer sync | Automated CLO activation & spend trackers | Simple free 5/24 + SUB + CardGenie | AI checkout extension + commission Boosts |
| **Deployment / Privacy** | Self-hosted Docker/PWA; `USER` tools isolated from cloud LLMs; AES-256-GCM; no PANs | Cloud SaaS; stores encrypted program passwords | Cloud + iCloud/Core Data | Cloud SaaS; stores bank creds | Cloud SaaS; zero bank logins | Cloud SaaS + browser extension |
| **Household Multi-Player** | **Leader:** Multi-member `Profile`s, `/my/*` member logins, `OWN`/`HOUSEHOLD` visibility, combined 5/24 & shopping plans | Family members + shared links | Household profile switcher | Single-user focus | Spouse/P2 manual | Single-user wallet |
| **Card & 5/24 Engine** | Deterministic 5/24 (AU, business rules, projections), product changes, retention logs | Basic card sub-accounts | Best card, 5/24, SUB & fee alerts | Card value vs fee, SUB & cap trackers | **Best-in-class simplicity:** Instant 5/24 + CardGenie | Card Match from linked spend |
| **Offer Automation** | 9-factor scoring, stacking (`buildStack()`), `BenefitSync` caps; starter bank recipes `verified: false` | None | On-device WKWebView + Safari extension | **Market leader:** Gold auto-activates Amex/Chase/Citi/BofA/WF + rotating | None | Auto-activates major banks + checkout autofill |
| **Loyalty & Certificates** | **592-program catalog** (`71` active sync providers), provenance confidence, `LoyaltyCertificate`, `EliteStatus`, `Itinerary` | **Leader (600+):** Unattended cloud refresh, email parsing, trips, docs | Basic points tracking | Basic balances | None | None |
| **Shopping / AI / Search** | `purchase-plan/3` (URL/SKU parsing, warranty protection, `bestLoyaltyProgram`, N-merchant compare), `PointWise Companion` Checkout Advisor pill, Hybrid `tsvector` + Redis search, `/mcp` | MCC merchant lookup | Safari extension + Siri | Best card by category/location | None | **Checkout leader:** Live merchant popup, autofill, Boost commissions |
| **Monetization** | `BILLING_PROVIDER=mock|stripe|lemonsqueezy` (hosted Checkout/Portal + webhooks), `?ref=` +30d referrals, card affiliates, Boost portal commissions | Free / Plus ($49.99/yr) / Business | Freemium / Pro | Bronze / Gold ($108+/yr) | Card affiliates | Merchant commissions + card affiliates |

---

## 2. Defensible Moat & Status Post–Week 4
1. **Unique Combined Moat:** Combines (1) true multi-member household optimization, (2) unified Card + Benefit + Offer + Loyalty + Certificate graph, (3) zero-trust/self-hostable AI privacy (`privacy.ts`), and (4) deterministic financial math grounding AI.
2. **Closed in Weeks 2–4:**
   - **Vs. Travel Freely:** 60-second Day-1 onboarding (`?welcome=1`) + zero stub routes (`OPP-10`, `OPP-05`).
   - **Vs. MaxRewards:** Multi-card offer sync (`cardFor()`), `US_BANK` offers + 7-bank recipes, and shadow-DOM `pageAddScript` (`OPP-04`, `OPP-06`, `OPP-08`).
   - **Vs. Kudos / Rakuten:** Unified `extension-companion/` with Checkout Advisor pill, portal Boosts, card affiliates, and Stripe/LemonSqueezy billing (`OPP-01`, `OPP-02`, `OPP-03`, `OPP-07`).
   - **Vs. AwardWallet:** `ADR-036` credential handoff (`PUT /v1/links/:id/credential`) + `CertificateMintService`; live recipe verification (`OPP-24`) & top-80 expiry policy seeding (`OPP-19`) remain Q2 priorities.
