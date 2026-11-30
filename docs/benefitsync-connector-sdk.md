# BenefitSync connectors

_The general connector contract is in [loyaltysync-connector-sdk.md](loyaltysync-connector-sdk.md); it comes from [sync-platform](sync-platform.md). This page covers what is specific to BenefitSync._

## Record kinds (`src/connectors/records.ts`)

| Kind | Data | Becomes |
|---|---|---|
| `CARD` | `{ key, product, last4?, anniversary? }` | A `CardAccount`, with periods for every benefit of that product |
| `TRACKER` | `{ cardKey, name, usedCents, totalCents? }` | The issuer's own "used $X of $Y" for this period (an absolute value) |
| `CREDIT` | `{ cardKey or last4, merchant, amountCents, postedAt }` | One statement credit, added to the matching benefit for that period |
| `ENROLLMENT` | `{ cardKey, name, enrolled }` | Enrollment state for a benefit that needs it |
| `OFFER` | `{ cardKey, externalKey, merchant, title, spendCents?, rewardCents?, percentBp?, capCents?, expiresAt?, state }` | A `MerchantOffer`, whose states only move forward |

Connectors extend `BenefitConnector`, or use the platform's `BrowserAgentConnector` with `BENEFIT_RECORDS`.

## Writing an issuer script

Copy `mockIssuerScript` in `src/connectors/agent/issuer-scripts.ts`:
- `pages` for `credits` and `offers`;
- `extract` for each page;
- `isLoginPage`;
- the optional `actions.ADD_OFFER`, with `permission: 'ADD_OFFERS'`, the offer's own `formAction` and `fields`, and a `confirmPage` with `confirmed(page, key)`.

The platform engine supplies sign-in, session reuse, push-back detection and the host allow-list.

## Terms review: required before a real issuer script is written or registered

- [ ] The issuer's terms allow a member to authorize a third party to read their account, and, if adding is wanted, to add offers. Record where in `ProviderPolicy.termsNote`. Today Chase's terms explicitly forbid it, and the other issuers' terms have not been checked (`ISSUER_SCRIPT_NOTES`).
- [ ] No official API or export would do instead.
- [ ] Reading uses only benefits and offers pages; adding uses only each offer's own add form.
- [ ] Detectors cover the issuer's CAPTCHA, MFA, lock and throttle pages, with synthetic test fixtures.
- [ ] The operator, not code, sets `termsReviewed: true`.

## Email rules

`ISSUER_MAIL` holds sender domains per issuer. Generic patterns recognise:
- a statement credit applied;
- an offer added;
- an offer's reward earned;
- an enrollment confirmed.

All rules are `verified: false` until checked against real (redacted) samples. A rule that doesn't match produces nothing.
