# The sync engine, mapped onto an AwardWallet-style blueprint

PointWise keeps loyalty and card data current through two separate services, LoyaltySync and BenefitSync. Both are built on the shared `sync-platform`. This page maps the AwardWallet-style blueprint (`prompt/AwardWallet_Loyalty_Benefit_Sync_Engine promot.md`) onto that engine: what already matched, what was added in this round, and what was declined on purpose.

## Architecture and data flow

```
 PointWise (app + API)                       LoyaltySync / BenefitSync (each: own API, DB, worker)
 ─────────────────────                       ───────────────────────────────────────────────────────
 Settings → Integrations ── connect ───────► hosted consent page (credentials typed here, never in PointWise)
   "Sync now" ─────────── POST /v1/links/:id/sync ─► runOrQueue ─► BullMQ "sync" queue
   live code prompt ◄──── signed events ◄──┐      (MANUAL/RESUME 1 · HINT 5 · SCHEDULED 10; jitter, per-provider gap)
   (≤5 min, code passes through) ─────────┼──► POST /v1/approvals/:id/code ─┐            │
                                           │                                 │            ▼
                                           │                                 │   SyncGovernor (consent, provider on,
                                           │                                 │   caps, backoff, risk, min gap)
                                           │                                 │            │
                                           │                                 │   SecretVault (AES-256-GCM envelope,
                                           │                                 │   data key per tenant; HashiCorp optional)
                                           │                                 │            │
                                           │                   ┌─────────────┼────────────┼──────────────────────┐
                                           │                   ▼             ▼            ▼                      ▼
                                           │        A. SCRAPE: recipes    2FA state   B. OAUTH: API tier   C. EMAIL: Gmail/Outlook
                                           │        headless Chromium ◄──  machine    (PKCE, tokens in     read-only OAuth, plus
                                           │        or LOCAL runner        (below)    vault)               forwarded mail
                                           │        (your own browser)                                       │
                                           │                   └──────────────┬──────────────┬───────────────┘
                                           │                                  ▼
                                           │                 validate → normalize → warehouse (per service)
                                           │                                  │
                                           │                 SyncResult + rawSnapshotHash (changed? → event)
                                           │                                  │
                                           └──────── outbox: sync-platform/event@1, HMAC-signed, at least once
```

PointWise never signs in anywhere. It also has its own private forwarding address per user, `u-<token>@INBOUND_EMAIL_DOMAIN`, for card alerts and loyalty mail. That plays the role of the blueprint's `sync+<user_id>@…`, but the address can't be guessed.

## How the blueprint's names map

| Blueprint | Here |
|---|---|
| `Provider` | each service's catalog (`loyaltysync/src/core/providers.ts`, `benefitsync/src/core/catalog.ts`) plus `ProviderPolicy` (whether it's on, `engine`, caps, risk, `acceptedBy` and `acceptedAt`) |
| `ConnectedAccount` | `ProviderLink` (member, provider, tier, consent, permissions, status), plus `LoyaltySyncLink` / `BenefitSyncLink` in PointWise |
| `EncryptedCredential` | `VaultSecret` through `SecretVault`: envelope-encrypted, with only an opaque reference stored on the link (`vaultRefs`) |
| `SyncJob` | BullMQ jobs, `SyncRun` (each governed run), `RunnerJob` (runs handed to the local runner) |
| `LoyaltyBalance` | `LoyaltyAccount` plus `BalanceSnapshot` and `StatusSnapshot` |
| `AccountBenefit` | `Certificate` (LoyaltySync), `BenefitInstance` and `MerchantOffer` (BenefitSync) |
| `ILoyaltyProviderAdapter` | `IConnector` (`sync-platform/src/connectors/sdk/connector.ts`): `connect`, `authenticate(session → refresh → sign-in)`, `sync`, `validate`, `normalize`, `act` (approved actions only), `disconnect` |
| Scraper adapter | `RecipeConnector`: a recipe (JSON), run headless or in your own browser ([sync-recipes-and-runner.md](sync-recipes-and-runner.md)) |
| Email parser adapter | the mailbox connectors (`loyaltysync/src/connectors/email/email.connector.ts`) and `POST /v1/members/:id/email` for forwarded mail |
| `SyncResult` | `sync-platform/src/events/contract.ts`: `linkId`, `accountId`, `providerCode`, `syncMethod` (`SCRAPE`, `OAUTH` or `EMAIL`), `balances`, `eliteStatus`, `benefits`, `rawSnapshotHash` |
| Priority queue | `PRIORITY` in `sync/scheduler.service.ts` |
| Local-only mode | PointWise Sync (`sync-runner/`): you sign in in your own browser; a password is stored only if you allow saved sign-in (encrypted, released to your paired computer per run). Sites that refuse automated browsers (Amex) are read by the browser extension's Refresh instead |

## SyncResult and rawSnapshotHash

After every clean run, the service's `summarize` hook builds the link's summary **from the warehouse**, not just from the pages this run read. That way a targeted refresh doesn't look like a change.

- **LoyaltySync:** balance, pending points, elite tier and its progress, certificates. A cash-back portal gives a cash balance in cents.
- **BenefitSync:** no points balance. The benefits are the current statement-credit periods and the merchant offers.

`rawSnapshotHash` is the sha-256 of the summary in canonical form: keys are sorted, benefits are sorted, and the time is left out.

**When the hash changes:**

- a `SyncResult` event goes out;
- `LinkSyncState.lastResult` and `lastSnapshotHash` are updated;
- PointWise records when the link last changed.

**When it doesn't:** only `lastCheckedAt` moves. "Sync now" answers `changed: false`, and PointWise shows "Checked: nothing changed."

`GET /v1/links/:id/result` returns the latest result.

## The 2FA / challenge state machine (headless engine)

```
                 ┌───────────────────────── trigger SCHEDULED or HINT: no one is there ─────────────┐
                 │                                                                                   ▼
 RUNNING ──MFA page──► MFA_PROMPT ──trigger MANUAL or RESUME──► WAITING_CODE ───────────────► TIMEOUT
                                     (browser stays open;       (live approval, liveUntil = now + 5 min;  (LIVE_TIMEOUT audited)
                                      ApprovalRequested          PointWise shows the prompt; the code goes      │
                                      live:true is delivered     POST /v1/approvals/:id/code → vault, briefly)  ▼
                                      at once)                          │                              APPROVAL_OPEN
                                                                        ▼ code read and deleted         (MFA_REQUIRED: backoff;
                                                                 CODE_RECEIVED ── fill + submit ──►     resume later with a new
                                                                 (same session) ──► RUNNING ──► OK      sign-in, as before)
```

- **One code per wait.** A wrong code isn't retried in a loop. The run ends on MFA, and the approval stays open.
- **Where the code goes.** It's in the vault for a second or two and is deleted the moment the run reads it. It is never logged (the audit scrubber strips `code`), never stored by PointWise (`SyncPrompt` holds only the prompt), and never returned by any API.
- **Same-session continuation.** The browser and its cookies stay in memory in the worker that runs the job, and the run carries on there. Nothing is serialized and resumed elsewhere.
- **No CAPTCHA handling.** A CAPTCHA is never part of this wait: it stops the run and asks you, as before.
- **Local runner.** On the LOCAL engine there's nothing to relay. You type the code in the PointWise Sync window yourself.
- **Answers to the caller.** A run a person started is awaited for 15 seconds (`FOREGROUND_WAIT_MS`). After that the caller gets `QUEUED`, and the run carries on.
- **Settings:** `LIVE_MFA_SECONDS` (default 300), and `pollMs` on `SyncService`.

## Declined on purpose

- **Residential proxy rotation and user-agent or fingerprint management.** These exist to make automated traffic look like someone else and get past bot detection. The engine's rule is an honest browser: a normal user agent, with no stealth and no fingerprint tricks. Where a site blocks servers, the honest answer is already here: the **local runner** uses your own browser on your own connection.
- **Getting around bot walls or legal blocks.** Where a program's terms forbid automation (Chase, for example), it stays off unless you, the owner, turn it on after a stronger warning. The email pipeline is the alternative.
- **Paid services** (this project uses free options only). These are documented as possible future options, not built:
  - AWS or GCP KMS: use the local envelope vault, or HashiCorp Vault OSS;
  - Plaid and other aggregators;
  - SendGrid, Postmark and SES inbound mail: PointWise's own inbound address works with any free relay that can post a webhook.
- **Official partner APIs for Capital One or Chase.** Neither offers a public consumer API. The OAuth pipeline (API tier) is ready if one opens.
