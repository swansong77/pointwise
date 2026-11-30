# Loyalty automation architecture

_Date: 2026-11-29 · Updated with [LoyaltySync](loyaltysync-architecture.md) · Related: [loyalty-tracker-spreadsheet.md](loyalty-tracker-spreadsheet.md), [card-refresh-engine.md](card-refresh-engine.md)_

These are the ten roadmap items for automating loyalty data, with what exists today and how each one extends it. All of them are designed to plug into the current schema without redesigning it.

**Constraints that apply to everything here**
- **Free only.** Paid aggregators and APIs are described as options and are not built.
- **PointWise itself does no sign-ins, scraping or bots on issuer, airline, hotel or portal sites.** It reads what the member sends it (emails, statements, their own browser), what a program publishes for that purpose, and events from the separate LoyaltySync service, which does any automated reading under its own [safety rules](loyaltysync-sync-safety.md).
- **Raw account data never goes to an AI provider.** Only the opt-in pseudonymized RedactedView may reach an allow-listed cloud model.

## The one contract every source uses

```
source ──► ParsedObservation[] ──► LoyaltyIngestService.apply(ctx) ──► LoyaltyAccount / Certificate / EliteStatus / Membership
                                         │
                                         ├─ LoyaltyObservation  (audit trail, dedupe key, ACCEPTED / CONFIRMED / KEPT / CONFLICT / PENDING)
                                         └─ LoyaltySyncRun      (per run: method, trigger, status, counts)
```

- `ParsedObservation` holds `{ entity, field, value, rule, ruleConfidence, observedAt }`.
- `ctx` carries `sourceType` (`LoyaltyDataSource`: OFFICIAL_API, AGGREGATOR, EMAIL, STATEMENT, EXTENSION, AI_DETECTED, MANUAL), `method`, `evidenceHash`, `memberDigits` and `profileId`.
- Each source has a **reliability** (API 100, aggregator 90, email 80, statement 75, extension 70, AI 50, manual 25) and a **staleness** window per field. `decideUpdate` uses both:
  - A fresher or more reliable value wins.
  - An equal one confirms the stored value.
  - A weaker one is kept as evidence.
  - A disagreement within 10 points of reliability becomes a conflict for the member to settle.
- Idempotency comes from the evidence hash plus a dedupe key, so the same email or statement applied twice changes nothing.

**A new source needs:** a parser that produces `ParsedObservation[]`, a `LoyaltyDataSource` value (the enum already has `OFFICIAL_API` and `AGGREGATOR`), and a reliability. It needs **no schema change**. Cash back follows the same pattern through `UserCashbackAccount.balanceSource`.

## The ten items

| # | Item | Today | Design |
|---|---|---|---|
| 1 | Automated balance synchronization | `refresh-loyalty` job (hourly) plans refreshes by priority and freshness and asks the member for a source. **Now also LoyaltySync:** a separate service whose scheduler syncs connected accounts under the [sync-safety rules](loyaltysync-sync-safety.md) and sends signed events to PointWise. | Done through LoyaltySync. PointWise never signs in; LoyaltySync does, with frequency tiers, activity scoring, adaptive backoff, session reuse and per-provider caps. |
| 2 | Reading balances from supported providers | **LoyaltySync connector SDK** ([connector-sdk](loyaltysync-connector-sdk.md)): an API tier (OAuth + PKCE), an email tier (Gmail and Outlook read-only, plus forwarded mail) and an agent tier (a browser engine reading the member's own pages). Only the fictional mock provider and mailboxes are registered; real program connectors wait for a terms review. | Add a connector per provider after its terms are reviewed. Events land in `LoyaltyIngestService.apply` with `OFFICIAL_API` (API), `EMAIL` or `AGGREGATOR` (agent) provenance. |
| 3 | Parsing email statements and loyalty updates | Done for every registry program: `domain/loyalty-email.ts` (`PROGRAM_RULES`, sender domains, tier lists), the live inbound address in `capture/capture.service.ts`, PDF statements in `domain/loyalty-statement.ts`, and a preview tester at `POST /loyalty/import/email-sample`. | Add rules for the new merchant, gas and entertainment programs as members forward samples. Rules stay data (sender domains plus patterns) with a `verified` flag, so adding one is a code-free change. |
| 4 | Tracking certificate issuance automatically | Email rules recognise free-night, companion and upgrade notices (`CERT_RES`) and create certificates through `apply` (entity CERTIFICATE, `externalKey` for dedupe). | Extend `CERT_RES` to travel credits (TravelBank, vouchers) now that `TRAVEL_CREDIT` exists. Anniversary certificates can be *expected* from the card's renewal date (a card benefit), shown as "expected" until the email confirms them. |
| 5 | Elite status qualification progress | `EliteStatus` keeps one row per qualification period (`progress`, `required`, `metric`, `maintained`). `eliteView` gives risk, pace and actions, and the email rules read tier and qualifying-night updates. | Store each progress observation as an `ADJUST`-style event on the status, so pace is computed from history instead of one number. A `STATUS_REQUAL` Chief of Staff item already exists. |
| 6 | Automated expiration alerts | **Done.** The `scan-loyalty-expirations` job runs daily. It covers points, certificates (including reserved ones and travel credits), memberships, status and cash back, at 365/180/120/90/60/30/14/7/1 days. Each alert states the value at stake and a priority (`expiryPriority`), is deduplicated per item and threshold, and reaches the owning member's own sign-in. | Add quiet hours and a digest; both exist for other alerts in the Chief of Staff and can be reused. |
| 7 | AI redemption and transfer recommendations | **Done, deterministic first.** `domain/redemption-plan.ts` orders certificates, hotel points, airline miles or a bank transfer (with any bonus), travel credits and cash back, expiring assets first. It is reached by `POST /loyalty/redemption-plan`, the AI tool `plan_redemption`, search ("family trip to Hawaii") and the Chief of Staff (`TRANSFER_RECOMMENDED` for saved trips). | A model may *reword* the plan only from a RedactedView. Award prices stay estimates until a free award-availability source exists; the place for it is the `pointsNeeded` input that `plan_award_trip` already takes. |
| 8 | Household-wide points valuation | `valueAssets` (current, potential, at risk, expired, recovered, by member), per-account valuation overrides (`customCentsPerPoint`, now also set from the tracker's CPP column), the household summary (`domain/loyalty-summary.ts`) and Value Created (`domain/value-created.ts`). | Use `UserValuation` (per-user, per-currency cents per point, already used by the wallet) in the loyalty valuation too, so one setting applies everywhere. Precedence: account override → user valuation → program. |
| 9 | Travel planning with points, cash, credits and certificates | `plan_award_trip` (program ranking with transfers and bonuses), `matchCertificates`, `checkFreeNight`, the redemption planner and life events with trip estimates. | One "trip" object (the existing `AwardTrip` plus life events) as the anchor: the planner runs against it whenever balances change, and the Chief of Staff shows the delta ("you can now cover the flights"). |
| 10 | Unified rewards wallet across cards, programs, merchants and cash back | The parts exist separately: wallet cards and benefits, `LoyaltyAccount` (now including merchant, gas and entertainment kinds), certificates and travel credits, cash-back balances, and the household summary that joins them. | A read model, `RewardsWalletView`, assembled from these tables (no new storage): one list of "things of value", each with owner, value, expiry and the action to use it. The expiration dashboard and summary already compute most of it; the wallet page is a presentation of the same data. |

## Why there is no redesign

- **New sources** are adapters onto `apply`, with an existing enum value.
- **New program kinds** are enum values in the registry, which is data. This change added GAS, ENTERTAINMENT and MERCHANT without touching any table's shape.
- **New asset kinds** (travel credits, club awards) are certificate categories with an optional cash value (`valueCents`). Every view (valuation, forecast, expiration dashboard, Chief of Staff, export) already handles certificates.
- **History** lives in events (`LoyaltyEvent`, `LoyaltyObservation`, `LoyaltySyncRun`), so new analytics are computed, not stored. Value Created is an example.
