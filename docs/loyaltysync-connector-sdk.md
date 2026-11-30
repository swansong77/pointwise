# LoyaltySync connector SDK

_Code: [`loyaltysync/src/connectors/sdk/`](../loyaltysync/src/connectors/sdk) · Contract tests: `loyaltysync/test/support/contract.ts`_

Every provider, in every tier, implements one interface. The SyncService drives it, and the governor decides whether it may run.

```ts
interface IConnector {
  meta: { provider; tier: 'API' | 'EMAIL' | 'AGENT'; kinds; reliability; allowedHosts; readOnly: true };
  connect(ctx, input)        // store the credential, grant or session; returns vault references
  authenticate(ctx, step)    // step = SESSION | REFRESH | LOGIN, chosen by the governor
  sync(ctx, since)           // read only; RawRecord[]
  validate(raw, now)         // reject nonsense (negative balances, impossible dates, future observations)
  normalize(raw, ctx)        // NormalizedObservation[] (same field names as PointWise's ingest)
  disconnect(ctx)            // revoke what can be revoked, delete every vault entry
  release?(ctx)              // free per-run resources (a browser)
}
```

## Rules every connector follows

1. **Read only.** `meta.readOnly` must be `true`, or the registry refuses the connector. Never submit a form except sign-in and an MFA code the member typed.
2. **Only allowed hosts.** Call `assertHost(url)` before every request (the base classes do it for you).
3. **Never fight push-back.** On a 429, a denial, a CAPTCHA, MFA or a restriction, throw `SyncSignalError(signal)` and stop. Do not wait and retry, solve, rotate or disguise.
4. **Never decide to retry.** The governor schedules everything.
5. **Count sign-ins.** Call `ctx.onLogin(ok)` after every real sign-in attempt.
6. **Keep secrets in the vault.** Use `ctx.vault` and `ctx.saveRef`. Never log a secret, put it in a record or return it.
7. **Support targeted refresh.** When `ctx.hintFields` is non-empty, read only those parts.

## Templates (`templates.ts`)

| Template | Kinds | Extra behavior |
|---|---|---|
| `AirlineConnector` | AIRLINE | — |
| `HotelConnector` | HOTEL | — |
| `FinancialRewardsConnector` | BANK | — |
| `MerchantConnector` | MERCHANT, DINING, GAS, ENTERTAINMENT | — |
| `CashbackConnector` | CASHBACK | Converts `balanceDollars` / `pendingDollars` / `lifetimeDollars` to cents before validation |

**Standard record kinds:** `BALANCE` `{ balance, pending?, lifetime?, expiresAt?, accountNumber? }`, `STATUS` `{ level, validThrough?, progress?, required? }`, `CERTIFICATE` `{ category, name, expiresAt?, quantity?, valueCents?, pointCap?, externalKey? }` and `CASHBACK` `{ balanceCents, pendingCents?, lifetimeCents?, expiresAt? }`. The email tier uses `EMAIL_TEXT`.

## Writing one

**API tier.** Subclass `OAuthApiConnector`, which handles PKCE, read-only scopes, session reuse and refresh rotation. Implement `sync` with `this.get(ctx, path)` and map the responses to standard records. See `MockProgramApiConnector`.

**Agent tier.** Write a `SiteScript` and register `new BrowserAgentConnector(script, driverFactory, kinds)`. The script provides:
- the hosts, the sign-in URL and form action, the field names, and an optional MFA form;
- `pages` by field (`balance`, `status`, `certificates`);
- `isLoginPage(page)` and `extract(field, page, observedAt)`.

The engine already supplies the push-back detectors and session handling. See `mock-site.script.ts`.

**Email tier.** Add sender domains and tiers to PointWise's `PROGRAM_RULES` (`backend/src/domain/loyalty-email.ts`), then run `npm run core:sync` in `loyaltysync/`. No new connector is needed.

## Before registering a real provider (terms-review checklist)

- [ ] The program's terms allow the member to authorize a third party to read their account (record where in `ProviderPolicy.termsNote`).
- [ ] There is no official API or member data export that would do instead. Prefer one: API first, then email, then agent.
- [ ] The script only reads balance, status and certificate pages.
- [ ] The frequency tier and caps fit the provider: start at LOW and raise only with health data.
- [ ] Detectors cover the provider's CAPTCHA, MFA, lock and throttle pages. A sample of each is saved as a synthetic test fixture with no real data.
- [ ] Contract suite passes; a failing-provider test (429, CAPTCHA, locked) passes.
- [ ] `PUT /v1/admin/providers/:provider/AGENT { termsReviewed: true, termsNote }` is done by the operator, not by code.

No real program's script ships in this repository.

## Testing

`checkContract(connector, sample)` checks:
- the read-only flag, the allowed hosts and the reliability range;
- that `validate` accounts for every record;
- that `normalize` output is well-formed.

The unit tests run the API and agent connectors against the in-process mock site (`test/support/mock-site.ts`). They cover session reuse, refresh rotation, and each push-back signal (throttled, denied, down, CAPTCHA, locked, wrong password, MFA with and without the code), each asserting that the connector stops instead of retrying.
