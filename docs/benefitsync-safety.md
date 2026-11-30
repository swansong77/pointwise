# BenefitSync safety

_Date: 2026-11-30 · Shared rules: [loyaltysync-sync-safety.md](loyaltysync-sync-safety.md) (the same governor, from [sync-platform](sync-platform.md))_

BenefitSync follows every rule in the shared sync-safety framework:
- account safety comes before fresh data;
- frequency tiers and an activity score;
- backoff of 6 h, 24 h, then 72 h, after which automatic sync is turned off;
- session reuse before any sign-in;
- per-provider caps and spread-out scheduling;
- health, reliability and risk scores;
- it never solves a CAPTCHA or bypasses MFA; the run pauses and the member is asked.

This page covers what is specific to card issuers.

## Defaults for issuers

| | Setting |
|---|---|
| Frequency (agent tier) | MEDIUM: every 3–7 days. Activity shortens the interval near a period end when credit is left, or when an added offer is about to end. It never goes below the tier floor |
| Risk (agent tier) | At least MEDIUM, which lengthens intervals. A provider at HIGH risk syncs only when the member asks |
| Sign-ins | At most 1 per day per link, and only when no saved session works |
| Terms | Every real issuer is off until an operator records a terms review (`PUT /v1/admin/providers/:provider/AGENT`). Chase's terms explicitly forbid bots; see `ISSUER_SCRIPT_NOTES` |

## Adding offers (the only write action)

This is allowed only because the member chose it, and it is fenced on every side:

1. **Permission on the connect page.** Adding offers is a separate checkbox on BenefitSync's own consent page, off by default. Without it the connector's `ADD_OFFER` action refuses to run, and `POST /v1/offers/enroll` returns 400.
2. **One approval per offer.** A tenant passes the member's approval for specific offers, with who approved (an opaque id) and when.
   - An approval older than 72 h is never acted on.
   - Automatic modes never create approvals: PointWise only recommends.
3. **Inside a governed run, after a clean read.** Nothing is added at the moment of approval. The next run passes the governor (consent, terms, backoff, risk, caps), reads first, and only then adds.
4. **Caps** (`sync-platform/src/safety/actions.ts`):
   - at most 5 adds per run and 10 per day per link;
   - 20–60 s apart, with random jitter;
   - the most valuable offers first.
5. **Confirmation.** After each add, the offers page is read again. An add that doesn't show up is recorded as FAILED and is not retried in that run.
6. **Stops on any push-back.** A CAPTCHA, MFA prompt, throttling or denial stops the whole batch.
   - The remaining requests stay pending.
   - The run goes into the normal backoff or approval path.
   - The member is asked (`ApprovalRequested`).
7. **Audit.** Every add is audited (`ACTION` with CONFIRMED or NOT_CONFIRMED), and every result is an `OfferEnrollmentResult` event.
8. **Only the offer's own button.** An add submits only the form for that offer on a page the script reads. There are no other clicks, and nothing on any other host.

The integration test `benefitsync/test/integration/benefitsync.int-spec.ts` covers these cases:
- an add without the permission is refused;
- an old approval is refused;
- an approval for an offer that is already added is skipped;
- an approved add is confirmed;
- a CAPTCHA during an add stops the batch, leaves the rest pending and asks the member.

## Engines: your own browser or headless

Browser-agent recipes ([sync-recipes-and-runner.md](sync-recipes-and-runner.md)) run on one of two engines. Every rule above applies to both, because the governor decides before either one runs.

- **LOCAL (PointWise Sync on the member's own computer).**
  - The member signs in, answers MFA and completes any CAPTCHA themselves, in a visible Chrome window that comes forward and says what to do. No password is stored anywhere.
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
