# PointWise V2 — PointWise Companion Extension Spec

> **Branch:** `pointwise-v2`  
> **Code Scope:** `extension/`, `extension-offers/`, `extension-common/` -> unified `extension-companion/`  
> **Priority:** Rank #2 Overall (`OPP-01`, Value Created Score `1,620.0`)  
> **Updated:** 2026-12-08

---

## 1. Current State & Duplication Audit

Today PointWise ships **two separate Chrome-only MV3 extensions** (`minimum_chrome_version: "116"`):
1. **`extension/` (`PointWise loyalty capture`, v0.5.0):** Reads loyalty pages (`POST /api/v1/loyalty/ingest/snapshot`), runs guided multi-tab `Refresh stale accounts`, and optionally fills login forms (`loyalty:autologin`, never submits).
2. **`extension-offers/` (`PointWise Cards`, v0.3.0):** Watches bank statement downloads (`chrome.downloads`), extracts benefit trackers (`shadowRoot` + collapsed accordions), reads offers, and runs assisted `Add to Card` clicks (`pageAddScript`).

### Verified Friction & Technical Debt
- Users must install two extensions, generate two separate `pw_pat_*` tokens (`loyalty` vs `offers:ingest` + `cards:ingest`), and configure server/member settings twice.
- `extension-offers/build.sh` copies CSS/icons from `../extension/`; `actions.ts`, `capture.ts`, `household.ts`, and `background.ts` duplicate boilerplate; `extension-common/src` relies on filesystem symlinks (`common -> ../../extension-common/src`).
- **Critical Feature Gap:** Neither extension activates on merchant/checkout domains (`Merchant.hosts`) to recommend the best card, enrolled offer, and cashback portal at checkout.

---

## 2. Target Unified Architecture (`PointWise Companion`)

1. **Single Extension Package (`extension-companion/`):**
   - Consolidate `extension/`, `extension-offers/`, and `extension-common/` without symlinks via direct TypeScript workspace/build bundling.
   - Single `pw_pat_*` token carrying scoped permissions (`loyalty:ingest`, `offers:ingest`, `cards:ingest`, `companion:recommend`, plus opt-in `loyalty:autologin`).
   - Unified Side Panel (`535` + `980` line panels refactored into modular views): **This Site** (Checkout / Bank / Loyalty context-aware), **Cards & Offers**, **Loyalty**, **AI Advisor**, and **Settings**.
2. **Checkout Advisor Overlay (`Merchant.hosts`):**
   - On matching merchant domains, query PointWise recommendation endpoint (`Best Card` + `Active/Available Offers` + `Best Portal Rate` + `Expected Total Stack Value`), rendering a non-intrusive, CSP-safe shadow-DOM pill/drawer.
3. **Amex & Chase Offer Execution Upgrades (Week 3–4):**
   - Pre-enroll `minSpendCents`/terms snapshot before clicking `Add to Card`.
   - Multi-card switcher detection for Amex & Chase (fixing `cardKey: "primary"`).
   - Allowlisted Cardlytics offer iframe reader for Chase inside the user's active tab.
4. **Cross-Browser Matrix:**
   - **Chrome & Edge:** Shared Chromium MV3 (`sidePanel` + ESM service worker).
   - **Firefox:** MV3 manifest adapter with `browser_specific_settings.gecko` and `sidebar_action` fallback for `sidePanel`.
   - **Safari:** Xcode Web Extension wrapper (`xcrun safari-web-extension-converter`) with `sidebar` / popup fallback.
