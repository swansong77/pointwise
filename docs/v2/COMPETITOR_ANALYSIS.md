# PointWise V2 — Competitive Benchmark Analysis

> **Branch:** `pointwise-v2`  
> **Benchmarked Competitors:** CardPointers, AwardWallet, MaxRewards, Travel Freely, Kudos / Rakuten / PointsYeah / Roame  
> **Updated:** 2026-12-08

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
| **Shopping / AI / Search** | `purchase-plan/2` (2-card split, offers, portals, credits, certs), 30 AI agents, 38 tools, deterministic 15-intent `⌘K` search, `/mcp` | MCC merchant lookup | Safari extension + Siri | Best card by category/location | None | **Checkout leader:** Live merchant popup, autofill, Boost commissions |
| **Monetization** | `BILLING_PROVIDER=mock` (Stripe/LemonSqueezy queued Week 4) | Free / Plus ($49.99/yr) / Business | Freemium / Pro | Bronze / Gold ($108+/yr) | Card affiliates | Merchant commissions + card affiliates |

---

## 2. Defensible Moat & Priority Gaps to Close
1. **Unique Combined Moat:** No competitor combines (1) true multi-member household optimization, (2) unified Card + Benefit + Offer + Loyalty + Certificate graph, (3) zero-trust/self-hostable AI privacy (`privacy.ts`), and (4) deterministic financial math grounding AI.
2. **Top Competitive Gaps Targeted in Weeks 2–4:**
   - **Vs. Travel Freely:** Add 60-second Day-1 onboarding (`?welcome=1`) and remove 13 navigation stubs (`OPP-10`, `OPP-05`).
   - **Vs. MaxRewards:** Fix `cardKey: "primary"` multi-card offer sync, add Amex/Chase card-switcher & pre-enroll terms capture (`OPP-04`, `OPP-06`).
   - **Vs. Kudos / Rakuten:** Merge `extension/` + `extension-offers/` into `PointWise Companion` with live `Merchant.hosts` checkout overlay and portal commission Boosts (`OPP-01`, `OPP-07`).
   - **Vs. AwardWallet:** Complete `ADR-036` credential handoff, verify top 30 `LoyaltySync` recipes, and seed top 80 program expiration policies (`OPP-31`, `OPP-24`, `OPP-19`).
