# BenefitSync architecture

_Date: 2026-11-30 · Code: [`benefitsync/`](../benefitsync) · On [sync-platform](sync-platform.md) · Related: [benefitsync-safety.md](benefitsync-safety.md), [benefitsync-connector-sdk.md](benefitsync-connector-sdk.md)_

BenefitSync is a separate service that tracks credit card benefits and merchant offers for households, from every issuer. It is not a module of LoyaltySync. The two have different providers, sync frequencies, risks and rules, and they share only the platform.

**PointWise does no automated access.** Issuer sign-ins, reading credit trackers and offer pages, and adding an offer the member approved all happen in BenefitSync, under the shared safety rules. PointWise's own server-side issuer sign-in code was removed in this change (see below).

## What it tracks

| Domain | Model | Notes |
|---|---|---|
| Benefits (catalog) | `BenefitDefinition` | By issuer and card product: value, schedule (monthly, quarterly, semiannual, annual, cardmember year, one time), values that differ in some periods (for example Uber Cash in December), whether enrollment is needed, terms and merchant words. Seeded from `src/core/catalog.ts`, all marked unverified |
| Cards | `CardAccount` | Pushed by the tenant (PointWise wallet cards) or read from the issuer. The anniversary drives cardmember-year periods |
| Benefit periods | `BenefitInstance` | One per card, benefit and period: value, used amount, status (available, partly used, used, expired) and enrollment state |
| Usage | `BenefitUsageEvent` | Append-only: the issuer's tracker, a statement credit, or the member's confirmation, deduplicated by evidence |
| Merchant offers | `MerchantOffer` | Amex Offers, Chase Offers, Citi Merchant Offers, BankAmeriDeals, Capital One Offers and Wells Fargo Deals: terms, end date, state (available, added, used, expired, removed). States only move forward |
| Enrollment requests | `OfferEnrollmentRequest` | One approval per offer (who approved and when), with status and result |

## How it reads

| Tier | Source | Status |
|---|---|---|
| 1. Issuer API | Generic OAuth with PKCE | No issuer offers a public consumer API, and aggregators are paid (described only). The fictional `MOCK_ISSUER_API` exercises the path |
| 2. Email | Issuer notices: a statement credit posted, an offer added or earned, an enrollment confirmed (`issuer-mail.ts`) | Works through the platform's read-only Gmail and Graph connectors and forwarded mail (`POST /v1/members/:id/email`). The rules are unverified |
| 3. Browser | Site scripts read benefits, credit trackers and offers, and may add an approved offer | Only the fictional `MOCK_ISSUER_WEB` is active. The real issuers are notes (`ISSUER_SCRIPT_NOTES`, taken from PointWise's former flows) waiting for a terms review |
| 4. Member confirmation | `POST /v1/benefits/:id/usage` | Reliability 60 |

## Engines (pure, unit-tested)

- `periods.ts`: period windows, including Feb 29 anniversaries and values that differ in December.
- `matching.ts`: maps a statement credit or tracker line to a benefit.
- `offers.ts`: an offer's value for a purchase, state changes, and which to add first.
- `optimize.ts`: the household's best card, benefit and offer for a merchant, purchase, subscription, trip or expense, with the reason written out. For example: "Use Sam's Amex Platinum ··1001: $15 Uber Cash left + $5 offer (add it first) + 1x points".
- `recommend.ts`: credits to use before they reset, enrollments still needed, added offers about to end, offers worth adding.

## Events

| Event | Meaning |
|---|---|
| `BenefitUsed` | A use was recorded |
| `BenefitReset` | A new period started; the event says how much of the last one went unused |
| `BenefitExpiring` | Sent 14, 7 and 1 day before a reset while credit is left |
| `BenefitEnrollmentChanged` | A benefit's enrollment state changed |
| `OfferAvailable`, `OfferAdded`, `OfferUsed`, `OfferExpiring` | Offer state changes (expiring: 7 and 1 day before) |
| `OfferEnrollmentResult` | The outcome of an approved add |
| `SyncDisabled`, `ApprovalRequested` | Shared platform events |

## API (v1, on top of the platform routes)

| Route | What it does |
|---|---|
| `POST /v1/members/:id/cards` | Adds a card the tenant knows about |
| `GET /v1/households/:id/benefits`, `/offers`, `/recommendations` | The household's benefits, offers and recommendations |
| `POST /v1/households/:id/optimize` | Best card, benefit and offer for a purchase |
| `POST /v1/offers/enroll` | The member's approval of specific offers. Needs the add permission on the link and an approval no older than 72 h |
| `POST /v1/benefits/:id/usage` | The member confirms they used a benefit |
| `POST /v1/members/:id/email` | Forwarded issuer mail |
| `GET /v1/catalog/benefits` | The benefit catalog |

## PointWise integration

PointWise's side is `backend/src/benefitsync/`: a client, a service and a signed webhook (`POST /api/v1/integrations/benefitsync/webhook`).

**Links:**
- `BenefitSyncLink` records which BenefitSync connection belongs to which offer account, along with its status and permissions.
- `BenefitSyncCard` maps BenefitSync cards to wallet cards. They are pushed with *Send my wallet cards*, or matched by last four digits.

**What each event does in PointWise:**

| Event | Result in PointWise |
|---|---|
| `BenefitUsed` | A `BenefitUsage` (source `BENEFITSYNC`) on the matching `UserBenefit` |
| Offer events | Go through the existing snapshot funnel into the offer inbox (source `BENEFITSYNC`) |
| `OfferEnrollmentResult` | Marks the item added |
| Notices | Update the link's status and notify the member |

**Approving an offer:**
- Approving an item on a BenefitSync account forwards it to BenefitSync with an opaque approver id and the time.
- Automatic mode never adds offers through BenefitSync. It only recommends.
- A "sync" of a BenefitSync account is a request to BenefitSync, which decides under its own governor whether it is safe to read.

**Removed from PointWise:**
- Code: the issuer sign-in flows, the credential store, the MFA endpoint and the `OFFER_CONNECTORS_ENABLED` switch.
- Database columns: `credentialEnc`, `credentialRef`, `sessionEnc`, `sessionExpiresAt` and `deviceTrustEnc`.
- The migration `20270104000000_benefitsync` turns old server-login accounts into manual ones. They keep their offers and history.
- What remains in PointWise: the mock demo issuer (read without any sign-in), the member's own browser extension, email and manual paste.

## Deployment

- **Compose profiles:** `benefitsync` (service on port 4200 and a worker, database `benefitsync`, Redis DB 3), `benefitsync-demo` (the mock issuer on 4299) and `benefitsync-test`.
- **PointWise as a tenant:** `BENEFITSYNC_URL`, `BENEFITSYNC_API_KEY` and `BENEFITSYNC_WEBHOOK_SECRET` set on both sides make PointWise the first tenant.
- **Scaling:** the same as LoyaltySync. The service is stateless, workers scale out, and the scheduler uses leases.
