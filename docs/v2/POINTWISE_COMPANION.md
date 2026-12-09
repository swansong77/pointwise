# PointWise V2 — PointWise Companion Extension Spec

> **Branch:** `pointwise-v2`  
> **Code Scope:** `extension/`, `extension-offers/`, `extension-common/` -> unified `extension-companion/`  
> **Priority:** Rank #2 Overall (`OPP-01`, Value Created Score `1,620.0`)  
> **Updated:** 2026-12-09 (`extension-companion/` implemented on `pointwise-v2`)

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

## 2. Implemented Unified Architecture (`extension-companion/`)

1. **Single Extension Package (`extension-companion/`):**
   - Consolidates `extension/`, `extension-offers/`, and `extension-common/` without filesystem symlinks via `extension-companion/build.sh` (`tsc -p tsconfig.json` + codegen scripts `gen-programs.ts`, `gen-issuers.ts`, `gen-merchants.ts`). Legacy packages remain intact for backwards-compatible tests.
   - Single `pw_pat_*` Companion token via `/companion/tokens` (`loyalty:ingest`, `offers:ingest`, `cards:ingest`, `companion:recommend`, plus opt-in `loyalty:autologin`).
   - Unified 5-tab Side Panel (`panel.ts` / `panel.html`): **This Site** (Checkout Advisor / Bank / Loyalty context-aware), **Cards**, **Loyalty**, **Activity**, and **Settings**.
2. **Checkout Advisor Overlay (`merchants.generated.ts` + `/companion/recommend`):**
   - Local-first `findMerchantForHost()` check ensures non-merchant browsing never sends URLs to the backend.
   - On matching merchant domains, `GET /api/v1/companion/recommend?host=...` returns **Best Card**, **Active Offers**, **Best Cashback Portal** (with Boost link), and **Expected Total Stack Value**, rendered in a CSP-safe closed Shadow DOM pill (`checkout-advisor.ts` using `textContent` only).
3. **Cross-Browser Matrix:**
   - **Chrome & Edge (`dist/`):** MV3 `manifest.json` (`sidePanel`, ESM service worker, `optional_host_permissions`).
   - **Firefox (`dist-firefox/`):** `manifest.firefox.json` with `browser_specific_settings.gecko` and `sidebar_action`.
   - **Safari:** Guarded `chrome.notifications?.`, `chrome.downloads?.`, and `openCompanionPanel()` tab fallback in `actions.ts` / `background.ts`.
