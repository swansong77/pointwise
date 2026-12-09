# OPP-CITI-TYP-003: Citi ThankYou Point Detection Failure — Root Cause Analysis & Architecture

> **Branch:** `pointwise-v2`  
> **Scope:** PointWise Companion (`extension-companion/`), Legacy Capture (`extension/`), Shared DOM Extractor (`extension-common/`), Backend Capture & Diagnostics (`backend/src/domain/` & `backend/src/loyalty/`)

---

## 1. Root Cause Analysis

When visiting Citi account summary and rewards pages displaying:

- `Total ThankYou Points\nfor card ending in 8976\n\n1,947`
- `Total ThankYou Points\nfor card ending in 6607\n\n25,136`
- `Total Available Miles\nfor card ending in 7004\n\n123,575`

PointWise Companion returned `Nothing recognisable on this page. Open the page that shows your balance and status, then capture again.` due to **six compounding defects**:

1. **Detached DOM Clone `innerText` Span Concatenation (`extension-common/src/loyalty-dom.ts`):**
   - `pageRewardsExtractionScript()` called `const clone = document.body.cloneNode(true)` and then `clone.innerText || clone.textContent`.
   - In Chromium, `.innerText` on a detached DOM node (`isConnected === false`) falls back to layout-unaware `textContent`, concatenating adjacent spans/divs with **no spaces or newlines** (`Total ThankYou Pointsfor card ending in 89761,947`), fusing `8976` and `1,947` into `89761,947` and breaking word boundaries (`Pointsfor`), while simultaneously skipping open `ShadowRoot` trees in text extraction.
2. **Single-Frame Extraction Only (`extension-companion/src/actions.ts`, `extension/src/actions.ts`):**
   - Unlike `readBankPage` (`allFrames: true`), `readLoyaltyExtraction()` / `readPageExtraction()` ran only in the top frame (`allFrames` omitted) and dropped `switcherAccountIds` and `holderNames` when calling `parseRewardsExtraction()`.
   - No short hydration settle retry existed for delayed React/Angular SPA reward cards.
3. **Pattern Blindness for `"Total Available Miles"` & Non-Verbatim Card Headers (`loyalty-dom.ts`, `loyalty-email.ts`):**
   - `headerCardRe` hard-filtered headers to explicit brand strings (`thank you`, `aadvantage`, etc.), causing `"Total Available Miles\nfor card ending in 7004\n\n123,575"` to fail completely.
   - `headerCardRe` also capped the gap between `ending in XXXX` and the number at `[\s\n:–\-]{1,24}`, failing whenever icon tooltips, `"Points"` / `"Available"` labels, or card product titles separated the card ending and balance.
   - Inline regex #1 restricted matches to a single line (`[^\n$]`), missing multi-line tile layouts (`Citi Strata Premier\nending in 6607\nTotal ThankYou Points\n25,136`).
4. **False-Positive `PROMO_RE` / `PROMO_NEAR` Rejection Across Adjacent Lines:**
   - Looking back 24 characters across newlines rejected legitimate summary cards whenever neighboring dashboard chrome contained words like `"offers"`, `"welcome"`, `"get"`, or `"earned"`.
5. **Non-Global `SUMMARY_LABEL_RE` & Unmapped Miles Fallback:**
   - `SUMMARY_LABEL_RE.exec()` lacked `/g`, stopping after encountering the first card-scoped `"for card ending in ..."` match without inspecting subsequent aggregate lines.
   - `"Total Available Miles"` on Citi (`unit: 'miles'`) without an explicit `"AAdvantage"` keyword fell back to `fallbackProgramCode: CITI_TYP` (`unit: 'points'`) if the WalletCard wasn't mapped yet.
6. **Misleading Backend Rejection Message (`loyalty-automation.module.ts`):**
   - When rewards keywords *were* present on the page (`ThankYou`, `Available Miles`, `for card ending in`) but extraction yielded 0 rows, `/loyalty/ingest/snapshot` returned `'Nothing recognisable on this page...'` instead of reporting selector/extraction diagnostics.

---

## 2. Extension Audit

| Component | Prior Defect | Fix Implemented |
| :--- | :--- | :--- |
| `extension-common/src/loyalty-dom.ts` | Detached `clone.innerText`, no Shadow DOM text walker, narrow tile selectors, rigid `headerCardRe`, cross-line `PROMO_RE` | Live layout-aware `ShadowRoot` + closed accordion DOM walker; expanded selectors; 4-strategy semantic + multiline extractor; diagnostic analyzer |
| `extension-companion/src/actions.ts` | Top-frame only, dropped `switcherAccountIds`/`holderNames`, no hydration settle | `allFrames: true`, multi-frame merge, forwards all extraction fields, 350ms hydration settle retry on empty SPA renders |
| `extension/src/actions.ts` | Same as Companion above | Mirrored `allFrames: true` merge and 350ms SPA retry |
| `extension-companion/src/panel.ts` & `extension/src/panel.ts` | No pre-capture count or structured debug output | Live detection summary + collapsible `<details>` debug panel (`Cards discovered`, `Reward programs`, `Balances extracted`, `Balances stored`, `Validation results`) |

---

## 3. Citi DOM Mapping Report

Citi surfaces rewards across `/US/ag/dashboard`, `/US/ag/rewards`, and `thankyou.com` using three recurring DOM structures:

1. **Header-First Card Summary Blocks (Dashboard / Rewards Tiles):**
   ```text
   Total ThankYou® Points
   for card ending in 8976

   1,947
   ```
   ```text
   Total ThankYou® Points
   for card ending in 6607

   25,136
   ```
   ```text
   Total Available Miles
   for card ending in 7004

   123,575
   ```
2. **Product-First Multi-Line Card Tiles / Switchers:**
   ```text
   Citi Strata Premier Card ••6607
   25,136 ThankYou Points
   ```
3. **Ending-First Stacked Blocks:**
   ```text
   for card ending in 6607
   Total ThankYou Points
   25,136
   ```

Container attributes include `[data-testid*="thankyou" i]`, `[data-testid*="reward" i]`, `[data-testid*="balance" i]`, `[class*="thankyou" i]`, `[class*="rewards" i]`, `[class*="miles" i]`, `[class*="card" i]`, custom web component shadow roots, and iframe panels.

---

## 4. Selector Modernization Plan

- Replace `.cloneNode(true).innerText` with a live DOM walker traversing element `getComputedStyle().display` (`block`/`flex`/`grid`/`table` newline emissions, `inline-*` space padding), open `shadowRoot` children, `<slot>` assigned nodes, `<select>` options, and closed accordions (`aria-expanded="false"`, `<details>`), while skipping `<script>`, `<style>`, inputs, passwords, and hidden non-accordion nodes.
- Inject via `allFrames: true` in both extensions and merge non-empty frame outputs.
- Expand tile selectors without capturing transaction/activity tables (`isActivityContainer` exclusion remains enforced).

---

## 5. Multi-Card Capture Design

`parseRewardsExtraction()` scans **all** switcher options, **all** card/rewards tiles, and **all** merged body text blocks via `.exec()` loops until exhaustion (never breaking after card 1):

- **Strategy 1:** Inline `cardName + ending/last4 + unsigned number + unit/program`.
- **Strategy 2:** Multiline header-first `rewardHeader + for card/account ending in XXXX + unsigned number` (covering both `"Total ThankYou Points"` and `"Total Available Miles"`), recovering any valid product title immediately above the block when available or synthesizing `Card ••XXXX`.
- **Strategy 3:** Multiline ending-first `ending in XXXX + rewardHeader + unsigned number`.
- **Strategy 4:** Text fallback (`parseCardBalancesFromText`) executed server-side in `LoyaltyIngestController.snapshot()` and merged per `last4` with extension candidates so neither extractor can silently drop a card found by the other.

Works uniformly for 1, 2, or 10+ cards.

---

## 6. Reward Program Classification Design

Every extracted card preserves independent `rewardUnit` (`'points' | 'miles'`), `rewardProgramLabel`, and `inferredProgramCode`:

1. Explicit `AAdvantage` / `American Airlines` context $\rightarrow$ `AA_AADVANTAGE`.
2. Explicit `ThankYou` / `Citi` points context $\rightarrow$ `CITI_TYP`.
3. Matched `WalletCard.card.currency.code` (via `sourceRef` or `last4`) overrides unlabelled fallback.
4. Generic Unit Isolation Guard inside `resolveCardEcosystem()`: if `inferredProgramCode` and `walletCurrencyCode` are unset, a `'miles'` card ending balance captured on a `'points'` primary bank portal (`CITI_TYP`) routes to `'AA_AADVANTAGE'` instead of corrupting Citi ThankYou Points! (Meanwhile `C1_MILES` retains `miles` because its primary unit is `'miles'`.)

Result on Citi dashboard:
- `CITI_TYP` (`27,083`): `••6607` (`25,136`) + `••8976` (`1,947`)
- `AA_AADVANTAGE` (`123,575`): `••7004` (`123,575`)

---

## 7. Diagnostic Engine Design

- **Client-Side Pre-Capture Diagnostics (`analyzeRewardsExtraction`):**
  Computes `detectedRewardsPage`, `cardsDiscovered`, `programsDiscovered`, `programCounts`, `summaryText` (e.g. `"Detected: 2 ThankYou balances, 1 AAdvantage balance. Ready to capture."` or `"Detected rewards page. Balance extraction failed. Possible selector mismatch."`), and `debugLines`.
- **Server-Side Snapshot Diagnostics (`diagnostics` on `/loyalty/ingest/snapshot`):**
  Reports `stage` (`STORED`, `EXTRACTED`, `SELECTOR_MISMATCH`, `NOT_REWARDS_PAGE`, `PARTIAL`), `cardsDiscovered`, `programsDiscovered`, `balancesExtracted`, `balancesStored`, `validationResults`, and `summary`.
- **Extension Side Panel Debug Readout:**
  Collapsible `<details id="cap-debug">` inside the panel showing all five diagnostic dimensions for live troubleshooting.

---

## 8. Testing Plan

- Live DOM layout walker (connected `<span>` / `<div>` without detached text concatenation).
- Multi-card mixed Citi capture (`Total ThankYou Points` `8976` = `1,947`, `6607` = `25,136`, `Total Available Miles` `7004` = `123,575`) yielding `CITI_TYP = 27,083` (`MATCHED`) and `AA_AADVANTAGE = 123,575` (`MATCHED`) independently — with and without pre-existing `WalletCard` records.
- Promo/UI text adjacency (`Merchant Offers\nTotal ThankYou Points...`, `Welcome...\nTotal Available Miles...`).
- Unreadable/selector-mismatch rewards page returning `SELECTOR_MISMATCH` diagnostics rather than `"Nothing recognisable on this page"`.
- Scale test with 10+ cards on one page.
- Capital One (`C1_MILES`) non-regression check ensuring `"Total Available Miles"` on `C1_MILES` stays `C1_MILES`.

---

## 9. Implementation Plan

- **Phase 1 (Detection):** Live layout DOM walker + `allFrames: true` + React/SPA settle retry + Citi DOM selectors.
- **Phase 2 (Extraction & Classification):** `Total Available Miles` support in `headerCardRe`, ending-first multiline strategy, line-scoped promo check, unit-mismatch `AA_AADVANTAGE` isolation.
- **Phase 3 (Multi-Card Fusion & Scale):** Union `dto.cards` + backend `parseCardBalancesFromText`, enable single/multi-card fallback for all card sub-account programs.
- **Phase 4 (Diagnostics & UI):** Client & server diagnostic engines + collapsible Companion debug panel.
