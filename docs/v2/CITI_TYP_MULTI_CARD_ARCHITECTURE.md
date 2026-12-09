# OPP-CITI-TYP-002: Multi-Card Citi ThankYou Point Capture, Aggregation & Data Integrity

> Status: Implemented (`pointwise-v2`)  
> Scope: `extension-common/`, `extension/`, `extension-companion/`, `backend/`, `loyaltysync/`, `frontend/`  
> Last Verified: 2026-12-09

---

## 1. Root Cause Analysis

When Citi displays separate card blocks on `thankyou.com` / `online.citi.com`:

```text
Total ThankYou® Points
for card ending in 8976

1,947
```

and:

```text
Total ThankYou® Points
for card ending in 6607

25,136
```

five interacting failures prevented multi-card capture and caused `"The balance would fall from 27,083 to 10"` warnings:

1. **Multiline Card-Ending-In Format Ignored (`extension-common/src/loyalty-dom.ts`, `backend/src/domain/loyalty-email.ts`):**
   - Previous extractors required `cardName ... ending in XXXX` and `balance pts` to sit on **one line** (`[^\$\n]`) with an explicit trailing unit (`pts`/`points`/`miles`). Because Citi places `ThankYou® Points` *before* `for card ending in 8976` and renders `1,947` on a new line with no trailing `pts`, **0 cards** were extracted.
2. **Card-Scoped `"Total ThankYou® Points for card ending in XXXX"` Treated as Program Total or Rejected as `"Total"`:**
   - The phrase `"Total ThankYou® Points"` lacked a product title (`Citi Diamond Preferred`) and began with `"Total"`, failing `NOISE_CARD_NAME_RE`, while `programLabelBalance` / `SUMMARY_LABEL_RE` risked confusing a single card's `1,947` with the multi-card aggregate `reportedTotal`.
3. **Promo / Rate Small-Number Fallback (`27,083 -> 10`):**
   - With `cards[] = []`, `parseLoyaltyText` fell back to `programLabelBalance`, matching small adjacent numbers (e.g. `10X` / `10` promo/rate fragments) and emitting `balance = 10`, triggering `implausibleDrop(27,083 -> 10)`.
4. **Partial Switcher Capture Lowering Aggregate Total (`backend/src/domain/balance-reconciliation.ts`):**
   - Capturing one card at a time (`1,947` on `••8976`) while `reportedBalance` was absent or card-scoped allowed `PARTIAL` reconciliation to drop `effectiveBalance` from `27,083` to `1,947`.
5. **No Individual-Card Implausible Drop Safeguard (`backend/src/loyalty/loyalty-ingest.service.ts`):**
   - Individual `SubAccountBalance` upserts overwrote existing card balances unconditionally without checking `implausibleDrop` against sudden unexplained drops (`>= 50%` & `>= 5,000 pts`).

---

## 2. Extension Capture Audit & Fixes

- Upgraded `pageRewardsExtractionScript()` in [loyalty-dom.ts](file:///Volumes/SamsungT7/Applications/cardpointers/project-analysis/extension-common/src/loyalty-dom.ts) (mirrored to `extension/` and `extension-companion/`):
  - Collects Citi/bank card-summary tiles (`[data-testid*="thankyou" i]`, `[class*="thankyou" i]`, `[class*="rewards-summary" i]`, `[class*="card-balance" i]`) outside activity/transaction tables.
- Upgraded `parseRewardsExtraction()`:
  - Parses both inline (`Citi Strata Premier ••6607 25,136 ThankYou Points`) and multiline header-first blocks (`Total ThankYou® Points\nfor card ending in 8976\n1,947`).
  - Synthesizes clean `"Card ••8976"` placeholders (with `inferredProgramCode: 'CITI_TYP'`) whenever the DOM header omits the product name, letting the backend resolve `last4` via `WalletCard`.
  - Excludes card-scoped `"Total ... for card ending in XXXX"` headlines from `reportedTotal`.

---

## 3. Citi ThankYou Architecture & Data Model Review

PointWise preserves clean 4-level separation (no schema migration required):
- **`LoyaltyAccount` (`CITI_TYP`)** owns the household member's aggregated ThankYou balance (`27,083`), verification state, and change log.
- **`SubAccountBalance` (`CARD`)** stores each contributing card (`card:6607` -> `Citi Strata Premier`, `25,136`; `card:8976` -> `Citi Diamond Preferred`, `1,947`) with `walletCardId`, `cardProductName`, `cardNickname`, `accountHolderName`, `captureSource`, `capturedAt`, and `verificationStatus`.
- **`CreditCard` & `WalletCard`** remain the authoritative product and ownership catalog (resolving `"Card ••8976"` to `Citi Diamond Preferred Card`).
- Co-brand **`AAdvantage Platinum Select ••7004`** routes to `AA_AADVANTAGE` (`123,575 miles`), never merging into `CITI_TYP`.

---

## 4. Aggregation & Reconciliation Safeguards

1. **Aggregate Formula:** For `ADDITIVE_CARDS` (`CHASE_UR`, `CITI_TYP`, `C1_MILES`, `WF_REWARDS`), `calculatedBalance = SUM(active CARD subAccountBalances)`.
2. **Partial Capture Preservation (`PARTIAL`):** When `capturedCardCount < expectedCardCount` or cards are stale, `effectiveBalance = Math.max(reported ?? 0, calculatedBalance, safeCurrent)`, preserving known aggregate `27,083` until all cards confirm a change.
3. **Fallback Noise Elimination (`loyalty-email.ts`):** `programLabelBalance` skips card-scoped `"for card ending in XXXX"` fragments and rejects small `< 100` multiplier/rate/promo numbers (`10X`, `10%`, `$10`) unless explicitly phrased as an account balance (`points balance: 10`).
4. **Per-Card Bad Capture Safeguard (`loyalty-ingest.service.ts`):** When updating an existing `SubAccountBalance` without `confirmOverride`, `implausibleDrop({ before, after, reliability, explainedPoints })` holds suspicious drops (`>= 50%` & `>= 5,000 pts`) as a `CONFLICT` observation (`"Possible bad capture on card ••XXXX"`) and preserves the prior balance.

---

## 5. LoyaltySync Enhancements

- Updated [CITI_TYP.json](file:///Volumes/SamsungT7/Applications/cardpointers/project-analysis/loyaltysync/recipes/CITI_TYP.json) with card-switcher / card-summary selector metadata compatible with `SubAccountSnapshot` ingestion (`loyaltysync`).

---

## 6. Accounts Page Visibility

- Parent `Citi ThankYou Rewards` row displays aggregate `27,083`, `Last Updated`, `Source`, `Sync Status`, `Verification Status` (`✅ Matched` / `⚠ Partial coverage`), and expandable contributor rows (`Citi Strata Premier ••6607 = 25,136`, `Citi Diamond Preferred ••8976 = 1,947`).

---

## 7. Cross-Program Audit & Household Isolation

| Program | Strategy | Card Contribution Model | Bad-Drop & Identity Guard |
|---|---|---|---|
| `CHASE_UR` | `ADDITIVE_CARDS` | Sum across Sapphire/Freedom/Ink cards | Merchant/holder blocked + card `implausibleDrop` |
| `CITI_TYP` | `ADDITIVE_CARDS` | Sum across Strata/Custom/Double/Rewards+/Diamond | Multiline `"ending in XXXX"` + partial preservation |
| `C1_MILES` | `ADDITIVE_CARDS` | Sum across Venture/Spark cards | Shared validator & `implausibleDrop` |
| `WF_REWARDS` | `ADDITIVE_CARDS` | Sum across Autograph/Active Cash cards | Shared validator & `implausibleDrop` |
| `AMEX_MR` | `SHARED_POOL_ASSOCIATED` | Parent pool + card associations | Shared validator & `implausibleDrop` |
| `BILT_POINTS` | `SHARED_POOL_ASSOCIATED` | Parent pool + card associations | Shared validator & `implausibleDrop` |

Strict household isolation scopes `accountFor` and `matchWalletCard` by `profileId` (`Hyun Jang`, `Jieun Park`, `Samuel`, `Jaden`, `Daniel`), ensuring balances never cross members or programs.

---

## 8. Historical Data Repair & Testing Plan

- Enhanced `repairSubAccountIdentities(userId)` (`backend/src/loyalty/loyalty-ingest.service.ts`) to re-link unlinked Citi `SubAccountBalance` rows via `last4` and recompute parent `calculatedBalance` / `balance` when sub-accounts exist.
- Validated by [citi-multi-card-capture.spec.ts](file:///Volumes/SamsungT7/Applications/cardpointers/project-analysis/backend/test/unit/loyalty/citi-multi-card-capture.spec.ts) across single-page dual-tile captures, sequential switcher captures (`8976` -> `6607`), `27,083 -> 10` safeguard, mixed `CITI_TYP` + `AA_AADVANTAGE`, and 5-member household isolation (`Hyun Jang`, `Jieun Park`, `Samuel`, `Jaden`, `Daniel`).
