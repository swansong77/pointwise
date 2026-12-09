# OPP-CHASE-UR-002: Chase Ultimate Rewards Card Name Resolution & Account Identity Mapping

> Status: Implemented (`pointwise-v2`)  
> Scope: `database/`, `extension-common/`, `extension/`, `extension-companion/`, `backend/`, `frontend/`  
> Last Verified: 2026-12-09

---

## 1. Root Cause Analysis

While `OPP-CHASE-UR-001` introduced card-level balance capture (`SubAccountBalance`), five defects across extension DOM capture and backend ingestion caused card identities to be overwritten with merchant names, transaction descriptions, or account holder names (`JANG ••1068`, `JANG ••2794`, `SAMS CLUB ••6314`, `WAL-MART ••5066`):

1. **Extension DOM Scraper Reading Transaction & Activity Rows** (`extension-common/src/loyalty-dom.ts`):
   - `pageRewardsExtractionScript()` queried `root.querySelectorAll('[role="listitem"], [data-testid*="card" i], [class*="card" i], li, tr')` indiscriminately across the whole DOM, including Chase recent activity / transaction tables (`<tr>`, `<li>`) containing rows such as `WAL-MART | ••5066 | +73 pts`, `SAMS CLUB | ••6314 | 37 pts`, or cardholder header fragments `JANG ••1068 | 658 pts`.
2. **Backend Overwriting Card Product Names Even When Matched to `WalletCard`** (`backend/src/loyalty/loyalty-ingest.service.ts`):
   - `applySubAccounts()` set `cardName: matchedCard?.nickname ?? c.cardName.slice(0, 120)`. Whenever `WalletCard.nickname` was `null`, `matchedCard.cardName` (`CreditCard.name`, e.g. `"Chase Freedom Unlimited"`) was ignored and raw scraped text (`"WAL-MART"`, `"JANG"`) overwrote `SubAccountBalance.cardName`.
3. **Lack of Separated Identity Columns** (`database/schema.prisma`, `backend/prisma/schema.prisma`):
   - `SubAccountBalance` overloaded a single `cardName` field instead of separating `providerAccountId`, `cardProductName`, `cardNickname`, and `accountHolderName`.
4. **Regex Deduplication by `(last4, cardName)` Instead of Trusted Card Product Precedence**:
   - `parseRewardsExtraction()` keyed by `${last4}:${cardName.toLowerCase()}`, allowing transaction rows sharing a `last4` with a real card to survive alongside or overwrite the real card in `applySubAccounts()` (`card:${last4}`).
5. **No Identity Validation Guard Against Merchants, Transactions, or Holder Names**:
   - Neither `loyalty-dom.ts`, `loyalty-email.ts` (`parseCardBalancesFromText`), nor `loyalty-ingest.service.ts` validated candidate card names against merchant patterns, transaction formatting (`$`, dates, `+N pts`), or household member / account holder names.

---

## 2. Data Model Review & Schema Separation

Extended `SubAccountBalance` (PointWise's persistent `RewardCardBalance` entity) in `backend/prisma/schema.prisma` & `database/schema.prisma` (migration `20270124000000_card_identity_fields`):

| Column | Purpose | Source of Truth |
|---|---|---|
| `loyaltyAccountId` | Parent reward program account (`CHASE_UR`, `CITI_TYP`, etc.) | Reward account |
| `walletCardId` | Foreign key to user's `WalletCard` | Priority-resolved match |
| `providerAccountId` | Priority-1 issuer / portal internal card identifier when exposed | Portal DOM / API |
| `cardProductName` | Authoritative credit card product (`"Chase Freedom Unlimited"`) | `CreditCard.name` (never merchants/holders) |
| `cardNickname` | Optional user nickname (`"Travel Card"`, `"Jieun Chase"`) | `WalletCard.nickname` |
| `accountHolderName` | Optional cardholder / household member label (`"Hyun Jang"`) | `Profile` / sanitized capture |
| `last4` | Normalized last 4/5 card digits (`"1369"`, `"5923"`, `"5066"`) | `WalletCard.lastFour` / masked card label |
| `cardName` | Display/compatibility title (`cardNickname ?? cardProductName`) | Derived cleanly |
| `balance`, `capturedAt`, `captureSource` | Card-level point balance & provenance | Capture pipeline |

Strict separation rule enforced across services:
- **Reward Programs** own balances (`LoyaltyAccount`, `SubAccountBalance.balance`).
- **Credit Cards** own card product identities (`CreditCard.name` -> `cardProductName`).
- **Wallet Cards** own nicknames & digits (`WalletCard.nickname`, `lastFour`).
- **Household Profiles / Cardholders** own holder names (`accountHolderName`).
- **Transactions** own merchant names (`WAL-MART`, `SAMS CLUB`, etc.) and never enter card identity tables.

---

## 3. Priority-Based Identity Resolution (`matchWalletCard`)

Updated `matchWalletCard` in `backend/src/domain/balance-reconciliation.ts`:

1. **Priority 1 — Account ID (`providerAccountId` / `WalletCard.sourceRef`)**: Exact match scoped to household user/member when internal issuer account ID is available.
2. **Priority 2 — Last Four Digits (`last4`)**: Exact normalized last 4/5 digits, disambiguated by member (`profileId`) and normalized product name if multiple cards share digits.
3. **Priority 3 — Canonical Card Product Name**: Token match against `CreditCard.name` / `WalletCard.nickname` **only** when candidate passes `validateCardIdentityCandidate` (never using merchant text or holder names).

### Authoritative Persistence Precedence (`applySubAccounts`)
- When `matchedCard` exists:
  - `cardProductName = matchedCard.cardName` (always preserves `CreditCard.name`)
  - `cardNickname = matchedCard.nickname ?? null`
  - `accountHolderName = matchedCard.holderName ?? sanitizedCandidateHolder ?? null`
  - `cardName = matchedCard.nickname ?? matchedCard.cardName`
- When `matchedCard` is `null` (card not yet in wallet):
  - Reject candidate cleanly if `validateCardIdentityCandidate` classifies `c.cardName` as a merchant, transaction description, or account holder name — **never** overwrite an existing verified `SubAccountBalance` row with suspect data; log a `REJECTED` observation (`SUSPECT_CARD_IDENTITY`) for review instead.

---

## 4. Extension Capture Fixes (`extension-common/src/loyalty-dom.ts`, `extension/`, `extension-companion/`)

- **Transaction/Activity Container Exclusion**: `pageRewardsExtractionScript()` skips elements inside `table`, `tbody`, `[role="table"]`, `[aria-label*="activity" i]`, `[aria-label*="transaction" i]`, `[aria-label*="history" i]`, `[class*="activity" i]`, `[class*="transaction" i]`, `[data-testid*="activity" i]`, `[data-testid*="transaction" i]`.
- **Card Switcher & Tile Priority**: Switcher `<select>` / `[role="listbox"]` options are parsed first with higher precedence than generic summary tiles; captures extract optional `providerAccountId` (`data-account-id` / `value`) and `accountHolderName` when explicitly separated (`"Hyun Jang | Chase Freedom Unlimited"`).
- **Merchant / Holder Filtering**: `isValidCardIdentityCandidate` drops `WAL-MART`, `SAMS CLUB`, `COSTCO`, `AMAZON`, `TARGET`, date-bearing rows, `+$` / `$amount` rows, `+pts` transaction lines, and bare surname / member-name tokens (`JANG`) in both DOM extraction and `parseCardBalancesFromText`.
- **Per-`last4` Deduplication**: Candidates sharing `last4` keep the strongest valid card-product match instead of letting transaction snippets coexist or overwrite switcher cards.

---

## 5. Historical Data Repair Plan

1. **Automatic Migration Backfill (`20270124000000_card_identity_fields/migration.sql`)**:
   - Populates `providerAccountId`, `cardProductName`, `cardNickname`, `accountHolderName` for all existing `SubAccountBalance` rows.
   - Matches unlinked rows by `last4` within the same `userId` to active `WalletCard`s and restores `CreditCard.name` (`Chase Freedom`, `Chase Freedom Unlimited`, etc.).
   - Marks unlinked rows whose `cardName` fails identity validation as `status = 'STALE'` / flagged for review or re-capture rather than presenting merchant names as verified products.
2. **Idempotent Runtime & Script Repair (`LoyaltyIngestService.repairSubAccountIdentities` + `backend/scripts/repair-card-identities.ts`)**:
   - Repair can be re-run per-user (`LoyaltyService.accountsDashboard`) or globally via script whenever historical rows or newly linked `WalletCard`s are added.

---

## 6. Cross-Program Assessment

All bank and co-brand card ecosystems share the unified validator, schema columns, and resolver:
- **Chase Ultimate Rewards (`CHASE_UR`)**: Fixes `JANG`, `SAMS CLUB`, `WAL-MART` transaction/holder leakage across personal & Ink Business cards.
- **Citi ThankYou / AAdvantage (`CITI_TYP` / `AA_AADVANTAGE`)**: Protects multi-ecosystem card identities (`Strata Premier`, `Diamond Preferred`, `AAdvantage Platinum Select`).
- **Amex Membership Rewards (`AMEX_MR`)**: Supports 5-digit last digits (`•••1004`), multiple AU cards (`accountHolderName` vs `cardProductName`), and business cards.
- **Capital One Miles (`C1_MILES`)**: Protects `Venture X`, `Venture`, `Spark Miles` from portal merchant/activity table pollution.
- **Wells Fargo Rewards (`WF_REWARDS`) & Bilt Rewards (`BILT_POINTS`)**: Rejects rent/utility/merchant activity rows from appearing as card contributors.

---

## 7. Testing Plan & Implementation Phases

- **Phase 1 (Parser & Extension Fix):** Transaction container exclusion, merchant/transaction/holder validators, per-`last4` precedence, `providerAccountId` extraction (`extension-multi-card.spec.ts`).
- **Phase 2 (Schema & Identity Separation):** `20270124000000_card_identity_fields` migration + Prisma sync + DTOs + `SubAccountBalance` fields.
- **Phase 3 (Backend Resolution & Historical Repair):** Priority 1/2/3 matching in `balance-reconciliation.ts`, strict `matchedCard.cardName` preservation + suspect rejection in `loyalty-ingest.service.ts`, automatic historical repair (`chase-identity-resolution.spec.ts`).
- **Phase 4 (UI & Full Verification):** Separate `cardProductName`, `cardNickname`, and `accountHolderName` badges cleanly in `accounts-dashboard.tsx`, verify multi-user, AU, business, duplicate products, and mixed last4 scenarios.
