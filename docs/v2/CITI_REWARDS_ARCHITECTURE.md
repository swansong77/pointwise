# OPP-CITI-TYP-001: Citi ThankYou Point Capture, Multi-Program Routing & Extension API Remediation

> Status: Implemented (`pointwise-v2`)  
> Scope: `extension/`, `extension-companion/`, `extension-common/`, `backend/`, `frontend/`  
> Last Verified: 2026-12-09

---

## 1. Root Cause Analysis

### 1.1 API 404: `Cannot GET /api/v1/offer-automation/extension/approved?issuer=Citi`
- **`OfferExtensionController`** (`backend/src/offer-automation/offer-automation.module.ts`) originally exposed only:
  - `POST /api/v1/offer-automation/extension/snapshot`
  - `GET /api/v1/offer-automation/extension/queue?accountId=<uuid>`
  - `POST /api/v1/offer-automation/extension/enroll-results`
- **`extension-offers/`** called `/queue` and `/enroll-results`, whereas **`extension-companion/src/panel.ts`** (`runEnrollOffers`) called `GET /api/v1/offer-automation/extension/approved?issuer=${encodeURIComponent(issuer.name)}` and `POST /api/v1/offer-automation/extension/results`, AND discarded `res.body.accountId` from `snapshot`.
- Any issuer inside PointWise Companion (Citi, Chase, Capital One, etc.) hit HTTP 404 when clicking **Enroll Approved Offers**.

### 1.2 Mixed Rewards Ecosystem on Single Bank Portal (`Citi ThankYou Rewards` vs `AAdvantage Miles`)
- Citi's single authenticated cardholder dashboard (`online.citi.com`) frequently presents multiple unrelated rewards currencies side by side:
  - `Citi Strata Premier ••6607` -> `25,136 ThankYou Points` (`CITI_TYP`)
  - `Citi Diamond Preferred ••8976` -> `1,947 ThankYou Points` (`CITI_TYP`)
  - `Citi / AAdvantage Platinum Select ••7004` -> `123,575 AAdvantage Miles` (`AA_AADVANTAGE` / currency alias `AA_MILES`)
- **Three compound gaps caused cross-ecosystem mixing and invisible cards:**
  1. `extension-common/src/loyalty-dom.ts` (`parseRewardsExtraction`) extracted `{ cardName, last4, balance }` with no `rewardUnit`, `rewardProgramLabel`, or `inferredProgramCode`, and computed a blind page-level `reportedTotal`.
  2. `backend/src/loyalty/loyalty-ingest.service.ts` (`applySubAccounts`) wrote every card in `ctx.cards` under the single target account (`ctx.programCode`, e.g. `CITI_TYP`), polling/mixing AA miles under Citi ThankYou Rewards.
  3. `backend/src/loyalty/loyalty.service.ts` (`accountsDashboard`) matched `WalletCard`s via exact `a.programCode === w.card.currency?.code`, failing whenever a co-brand card used a currency alias (`AA_MILES` vs `AA_AADVANTAGE`, `DELTA_MILES` vs `DL_SKYMILES`, `UNITED_MILES` vs `UA_MILEAGEPLUS`), and `backend/src/seed/verified-listings.ts` omitted `currency: "AA_MILES"` on three Citi AAdvantage products.

### 1.3 Capture Approval Block: `"0 updated, 0 confirmed, 0 kept, 1 needs your decision in PointWise"`
- When an account held a prior higher- or near-reliability source (`EMAIL: 80` or `STATEMENT: 75`) and `EXTENSION (70)` captured a different parent reading (e.g., an isolated card balance or a cross-program number when sub-accounts were not partitioned), `LoyaltyProvenance` (`CONFLICT_BAND = 10` in `loyalty-provenance.ts`) or `implausibleDrop` (`sanity.ts`) returned outcome `'CONFLICT'`.
- `extension-companion` and `extension` formatted `conflicts` generically as `"1 needs your decision in PointWise"` without surfacing *what* differed (`from -> to`, reason) and without offering an interactive `"Apply Live Reading"` confirmation flow (`confirmOverride: true` -> `force: true` on user confirmation).

---

## 2. Generic Multi-Rewards Architecture

PointWise V2 replaces implicit `Issuer == 1 Program` assumptions with a generic 4-tier hierarchy across all issuers:

```text
Issuer (e.g. Citi, Chase, Amex, Capital One, Wells Fargo, Bank of America)
 └─ Reward Program (Canonical Program Code via ALIASES)
     ├─ Citi ThankYou Rewards (CITI_TYP)
     │   ├─ Citi Strata Premier ••6607         -> 25,136 pts
     │   └─ Citi Diamond Preferred ••8976      ->  1,947 pts   (Total = 27,083 pts)
     └─ American Airlines AAdvantage (AA_AADVANTAGE / alias AA_MILES)
         └─ Citi / AAdvantage Platinum Select ••7004 -> 123,575 mi (Total = 123,575 mi)
```

### Ecosystem Routing Precedence (`resolveCardEcosystem`)
For each captured `CardBalanceCandidate` (`extension-common/src/loyalty-dom.ts` & `backend/src/domain/balance-reconciliation.ts`):
1. **Explicit Program Label / Unit Cue (`inferredProgramCode`)**: Canonicalized via `ALIASES` (e.g., `"ThankYou Points"` -> `CITI_TYP`, `"AAdvantage Miles"` -> `AA_AADVANTAGE`, `"Ultimate Rewards"` -> `CHASE_UR`, `"Membership Rewards"` -> `AMEX_MR`, `"SkyMiles"` -> `DL_SKYMILES`, `"MileagePlus"` -> `UA_MILEAGEPLUS`, `"Marriott Bonvoy"` -> `MAR_BONVOY`, etc.). When explicit and canonicalized, it prevents an upgraded/variant card (such as Diamond Preferred holding ThankYou Points) from misrouting or getting dropped.
2. **Matched Wallet Card Currency (`WalletCard.card.currency.code`)**: Canonicalized via `ALIASES` (e.g. `AA_MILES` -> `AA_AADVANTAGE`). Used when the page displays only generic `"points"`/`"miles"` beside a card.
3. **Fallback Captured Program (`dto.program`)**: Used when neither card label nor wallet metadata specifies another program.

### Mixed-Page `reportedTotal` Guard
- `parseRewardsExtraction` inspects `inferredProgramCode` values across extracted card tiles.
- If a page contains cards spanning **multiple** ecosystems (e.g. `CITI_TYP` + `AA_AADVANTAGE`), an unlabelled generic total is suppressed so a co-brand airline balance never contaminates bank-point reconciliation. Explicit program-specific summary headers (e.g., `"Total available ThankYou points: 27,083"`) remain valid for their matching ecosystem.

---

## 3. Data & Catalog Fixes

- **`backend/src/seed/verified-listings.ts`**: Added `currency: "AA_MILES"` to `citi-aadvantage-platinum-select`, `citi-business-aadvantage-platinum-select`, and `citi-aadvantage-mileup`.
- **`backend/src/loyalty/loyalty.service.ts` (`accountsDashboard`)**: Normalized both `w.card.currency?.code` and `a.programCode` through `canonicalProgramCode` (`ALIASES[c] ?? c`), attaching all co-brand and bank cards cleanly to their respective loyalty programs.
- **No Prisma schema migration required**: The existing `SubAccountBalance` model (introduced in `20270123000000_sub_account_balances`) already supports `CARD` sub-accounts on any `LoyaltyAccount` regardless of issuer/program kind.

---

## 4. API & Extension Fixes

### 4.1 Offer Extension Controller Compatibility (`Issue 1`)
- **`OfferExtensionController`** (`backend/src/offer-automation/offer-automation.module.ts` & `offer-automation.service.ts`):
  - Upgraded `GET queue` to accept optional `accountId` OR `issuer` + `householdMemberId` via `approvedForExtension`.
  - Added compatibility endpoint `GET approved` returning `{ accountId, toAdd, requests }`.
  - Upgraded `POST enroll-results` and added compatibility endpoint `POST results` using `ExtensionEnrollResultsDto` (`{ accountId?, issuer?, householdMemberId?, results }`).
- **`extension-companion/src/panel.ts`**:
  - Caches `offerAccountFor[`${memberId}:${issuerCode}`]` from `offer-automation/extension/snapshot`.
  - Calls canonical `offer-automation/extension/queue` (sending `accountId` when cached, `issuer` + `householdMemberId` otherwise) and `offer-automation/extension/enroll-results`.

### 4.2 Identity & Noise Filtering (`Issue 5`)
- **`extension-common/src/loyalty-dom.ts`** (`parseRewardsExtraction`) & **`backend/src/domain/loyalty-email.ts`** (`parseCardBalancesFromText`):
  - Captures `{ rewardUnit, rewardProgramLabel, inferredProgramCode }` per card tile/option.
  - Rejects merchant names, navigation labels, greetings (`Hi, Sam`), summary totals (`Total ThankYou`, `All Points`), and promo strings from turning into phantom cards.
  - Strips trailing reward-program subtitles (`" - ThankYou Points"`) after classifying `inferredProgramCode` so `cardName` stores the clean card product title.

### 4.3 Multi-Ecosystem Snapshot Partitioning & Interactive Override (`Issues 2, 3, 7`)
- **`LoyaltyIngestController.snapshot()`** (`backend/src/loyalty/loyalty-automation.module.ts`):
  - Partitions extracted `cards[]` by resolved target ecosystem (`resolveCardEcosystem`).
  - Applies the primary ecosystem partition against the target/requested program account and independently applies each secondary ecosystem partition (e.g., `AA_AADVANTAGE`) to that member's matching loyalty account.
  - Supports `confirmOverride?: boolean` on `SnapshotDto` so interactive confirmation in either extension applies `force: true` cleanly with an auditable observation log.
  - Returns `ecosystemBreakdown` and `pendingConflicts` so extension banners surface exact reconciliation outcomes across all updated programs and allow one-click conflict confirmation when appropriate.

---

## 5. Accounts UI Changes (`Issue 4`)
- **`frontend/src/components/accounts-dashboard.tsx`**:
  - Renders `Contributors` (with contributor card count & aggregated value) cleanly under each program row (`Citi ThankYou Rewards` -> Strata Premier + Diamond Preferred; `American Airlines AAdvantage` -> Citi / AAdvantage Platinum Select), keeping personal, business, co-brand, and authorized user cards transparent and separated by reward program.

---

## 6. Testing Plan

| Area | Verification Case | Test File |
|---|---|---|
| Offer Extension API | `GET approved?issuer=Citi`, `POST results`, `GET queue?issuer=Citi` | `backend/test/unit/offer-automation/extension-approved.spec.ts` |
| Multi-Program Routing | Citi TYP (`25,136 + 1,947 = 27,083`) + AA Miles (`123,575`) split without contamination; alias currency matching (`AA_MILES` -> `AA_AADVANTAGE`) | `backend/test/unit/loyalty/citi-multi-ecosystem.spec.ts` |
| DOM Card Extraction | Rejects greetings/merchants/promos, extracts `inferredProgramCode`, suppresses cross-program `reportedTotal` | `backend/test/unit/extension/extension-multi-card.spec.ts` |
| Provenance & Override | Preserves `EMAIL`/`STATEMENT` vs `EXTENSION` `CONFLICT` invariant; verifies `confirmOverride` flow | `backend/test/unit/loyalty/loyalty-provenance.spec.ts` & `citi-multi-ecosystem.spec.ts` |
| Catalog Metadata | Brand naming & Citibank AAdvantage currencies valid | `backend/test/unit/catalog/brand-names.spec.ts` |
| Frontend & Builds | `AccountsDashboard` grouped hierarchy + `extension` & `extension-companion` TypeScript/bundle builds | `frontend/test/accounts-dashboard.test.tsx`, `extension/build.sh`, `extension-companion/build.sh` |
