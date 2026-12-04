# LoyaltySync sync safety

_Date: 2026-11-29 · Code: [`loyaltysync/src/safety/`](../loyaltysync/src/safety) · Tests: `loyaltysync/test/unit/safety.spec.ts` (95% line and 90% branch coverage gate)_

**Principle: protect the account first.** When fresh data and account safety conflict, safety wins. Every sync passes through one gate, `SyncGovernor` (`governor.ts`), so no connector can bypass these rules. The rules are pure functions with fixed inputs, so each one is tested on its own.

## What the governor checks, in order

1. **Link state.** A revoked or disabled link never runs. A paused link runs only when the member resumes it.
2. **Consent.** Without the member's recorded consent, nothing runs.
3. **Terms.** The API and agent tiers run only for providers whose terms the operator has reviewed (`ProviderPolicy.termsReviewed`). The email tier reads the member's own mailbox, so it needs only consent.
4. **Open approval.** While a CAPTCHA, MFA or reconnect request is open, nothing runs on its own.
5. **Backoff.** Inside a backoff window, nothing runs.
6. **Risk.** A HIGH-risk provider never syncs on a schedule or a hint; only the member can start a sync.
7. **Minimum gap.** A sync the member starts, or one triggered by an event, still waits at least 1 h (API and email tiers) or 12 h (agent tier) after the last one.
8. **Thresholds.** These can pause, skip or demote the link (see below).
9. **Authentication.** The governor picks the cheapest way to authenticate, or asks the member.

## Frequency tiers (`frequency.ts`)

| Tier | Default | Shortest (with high activity) | Programs |
|---|---|---|---|
| HIGH | daily | daily | Hilton, Marriott, Hyatt, IHG, American, Delta, United, Southwest, Chase UR, Amex MR |
| MEDIUM | 7 days | 3 days | Rakuten, TopCashback, RetailMeNot, Fuel Rewards, PayPal Rewards, Capital One Shopping and the smaller airline and bank programs |
| LOW | 30 days | 7 days | Small merchant, dining, car rental and inactive accounts |

- **Defaults:** per provider in `src/core/providers.ts`. The operator can override one with `PUT /v1/admin/providers/:provider/:tier`.
- **Risk:** MEDIUM risk multiplies the interval by 1.5. HIGH risk means manual sync only.
- **Inactive accounts:** an account with no balance change for a year, no member visit for 90 days and nothing coming up drops to the LOW tier.
- **Temporary demotion:** a demotion after a threshold breach lasts 7 days, and the slower tier always wins.

## Activity score (`activity.ts`)

The score runs from 0 to 100. It can only shorten an interval, and never below the tier's floor.

| Signal | Points |
|---|---|
| Balance changed in the last 7 days (or 30) | 25 (15) |
| Transactions in the last 30 days: 5 or more (1 or more) | 20 (15) |
| Upcoming travel within 14 days (or 60) | 30 (15) |
| Certificate expiring within 30, 60 or 90 days | 25, 15 or 10 |
| Status or points expiring within 30 days (or 90) | 20 (10) |
| Member active in the tenant's app in the last 7 days | 10 |

The tenant supplies upcoming travel and last activity through `PUT /v1/members/:id/activity`.

## Adaptive backoff (`backoff.ts`)

- **What counts as a failure:** HTTP 429, an access-denied page, a CAPTCHA, a temporary restriction, a failed sign-in, or the provider being unavailable.
- **The sequence:** **6 h → 24 h → 72 h**. On the fourth failure, automatic sync is turned off (status `DISABLED`). LoyaltySync then emits a `SyncDisabled` event and the member is notified.
- **Resetting:** a success resets the count.
- **Not failures:** an MFA prompt (it asks the member) and an expired session (the next authentication step is tried).
- **No other retries:** queue jobs run once (`attempts: 1`), and only the governor schedules the next run.

## Session reuse (`session.ts`)

The order is fixed: **existing session (cookies) → refresh token → a sign-in the member authorized**.

- **Expiring sessions:** a session that ends within 5 minutes is treated as expired, so a run does not fail half way.
- **When a step fails:** if a step is no longer accepted, the run steps down the ladder once, inside the same run.
- **When a sign-in happens:** only when nothing else works, and only if today's sign-in allowance is left.
- **After a sign-in:** the new cookies and tokens are sealed in the vault, and refresh tokens rotate.

## CAPTCHA and MFA

- **CAPTCHA.** LoyaltySync never tries to defeat one.
  1. It stops the run and opens a `HumanApproval` (kind CAPTCHA).
  2. It notifies the member (`ApprovalRequested`, with a link to LoyaltySync's approval page) and records the CAPTCHA in the audit log.
  3. The member signs in once in their own browser, which usually clears the check, then presses Resume.
- **MFA.** LoyaltySync never bypasses it.
  1. The program sends the member a code, and the member types it into LoyaltySync's approval page.
  2. LoyaltySync submits it once, in a run the member started, and seals the resulting session.
  3. A wrong code means the link keeps waiting; nothing is guessed.

## Safety thresholds (`thresholds.ts`)

| Per link | API | Email | Agent |
|---|---|---|---|
| Syncs per day / week | 6 / 30 | 4 / 20 | 2 / 8 |
| Sign-ins per day | 2 | 2 | 1 |
| Failed sign-ins per day | 2 | 2 | 2 |
| CAPTCHAs per week | 1 | 1 | 2 |
| MFA prompts per week | 3 | 3 | 3 |

- **Over the sync cap:** the link skips until the day or week rolls over.
- **Over the CAPTCHA or MFA cap:** the link drops one frequency tier for 7 days.
- **Over the failed-sign-in cap:** the link is paused until the member acts, so repeated attempts cannot lock the account.
- **HIGH risk:** every cap is halved, with a minimum of 1.
- **Operator overrides:** caps can be changed per provider (`ProviderPolicy.caps`).

## Distributed scheduling (`dispatch.ts`)

- **Random windows:** the next run falls somewhere inside `[interval, 1.25 × interval]`, which is never sooner than the interval.
- **Each batch:** due links are shuffled, then ordered by priority bands.
- **Concurrency caps:** 20 at a time overall, 2 per provider and 1 per member.
- **Spacing:** two starts against the same provider are at least 90 s apart, plus random jitter, and the spacing carries across scheduler ticks.
- **No surges:** large bursts are never sent, and 50 accounts never sign in at the same moment.

The purpose is to spread load on the provider, not to disguise automation. The agent uses an ordinary browser with an honest user agent.

## Health, reliability and risk (`health.ts`, `risk.ts`)

**Tracked daily per provider and tier:** syncs, successes, sign-ins, failed sign-ins, CAPTCHAs, MFA prompts, throttling and session expiries.

| Score | Meaning |
|---|---|
| Health | Successful syncs over the last 14 days, recent days weighted more (0.85 per day of age) |
| Reliability | 100 while the data is within one interval, falling to 0 at three intervals |
| Risk | The provider's class plus CAPTCHA, MFA, throttling and failed-sign-in rates |

**Risk classes:**

| Class | When |
|---|---|
| LOW | An official API, or the member's mailbox |
| MEDIUM | Browser automation with a stable sign-in, or an API that throttles |
| HIGH | CAPTCHAs in 10% of syncs, throttling in 20%, or MFA prompts in 30% (with at least 5 syncs of history) |

An operator override always wins. The scores are served at `GET /v1/admin/providers/health`, and as an operator page at `/v1/admin/providers/health.html`.

## Reliability cache and event-based refresh

- **Provider unavailable:** the API keeps serving the last known balance, status and certificates, with `dataAgeHours` and `stale: true`. It does not retry until the backoff allows.
- **Events before polling:** a forwarded email or a tenant hint (`POST /v1/sync/hint`) brings the next run forward for just the fields named (`balance`, `status`, `certificates`). It is never sooner than the tier's minimum gap, and the governor still decides.
- **Email first:** an email that already carries a balance needs no sign-in at all.

## Audit

The audit log records every sync attempt (including the governor's refusals and the reason for each), sign-in attempt, session reuse and refresh, CAPTCHA, MFA event, throttling, backoff, pause or disable, approval and secret write. Each entry has the provider, link, outcome and duration. Secret-looking keys are removed before writing (`scrub`), and the integration test checks the stored rows for the synthetic passwords and account numbers.

## Engines: your own browser or headless

Browser-agent recipes ([sync-recipes-and-runner.md](sync-recipes-and-runner.md)) run on one of two engines. Every rule above applies to both, because the governor decides before either one runs.

- **LOCAL (PointWise Sync on the member's own computer).**
  - The member signs in, answers MFA and completes any CAPTCHA themselves, in a visible Chrome window that comes forward and says what to do. No password is stored, unless you tick **Let PointWise Sync fill in my sign-in** on the Connect page: then the service keeps it encrypted (envelope encryption with the service's master key), releases it only to your paired computer for one run (audited), and deletes it when you untick the box.
  - The runner reports only plain record values or one signal, and the service refuses anything else.
  - If no runner has been seen for two minutes, the run fails fast and backs off.
  - A job the member did not finish in time (fifteen minutes by default) counts as a session expiry, so the member is asked again. It is never retried in a loop.
- **HEADLESS (Chromium in the service).**
  - Credentials and the saved session live in the vault.
  - MFA is accepted only with a code the member typed into an approval, and a CAPTCHA stops the run.
- **Both engines.** The browser is honest: a normal user agent, with no stealth or fingerprint tricks. It goes only to the recipe's hosts.

A provider is **off until the owner turns it on** with `bash sync.sh enable`, after reading its terms note and typing yes. The decision is recorded as `acceptedBy` and `acceptedAt` on the policy, together with a `POLICY` audit entry. Providers whose terms explicitly forbid automation (Chase) show a stronger warning.

## The live MFA wait (headless engine)

During a run you started ("Sync now" or resume), a verification-code step no longer has to end the run.

- **The browser waits.** It stays open for up to five minutes (`LIVE_MFA_SECONDS`) while PointWise asks you for the code.
- **One code.** It goes straight to the service, is held in the vault only until the run reads it, and is never logged or kept by PointWise.
- **A wrong code** is not retried.
- **No code in time:** the run stops on MFA, as before, and the approval stays open for later.
- **Scheduled and hinted runs never wait,** because nobody is there to type a code.
- **The prompt counts** as one MFA event for the caps and health scores, whether or not it is answered.

See [sync-engine-blueprint.md](sync-engine-blueprint.md).
