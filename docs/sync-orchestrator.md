# Keeping everything current: the sync status and the orchestrator

This page covers how PointWise keeps balances, elite status, credits, offers and transactions current across its channels, and what you see when it can't. The design follows [ADR-034](architecture-decisions.md). The AwardWallet patterns it takes, and the ones it declines, are in [awardwallet-sync-rea.md](awardwallet-sync-rea.md).

PointWise never signs in anywhere. "Automatic" below means a channel you set up does the reading:
- a mailbox;
- a bank connection;
- PointWise Sync (LoyaltySync or BenefitSync);
- the browser extensions, in your own browser.

## What is tracked

There is one **sync target** (`SyncTarget`) per thing that can go stale:

| Kind | One per | Last current when | Due when |
|---|---|---|---|
| Points (`LOYALTY_ACCOUNT`) | loyalty account | the latest accepted reading (the loyalty refresh engine) | the engine's `nextRefreshAt`: sooner when points expire, status is at risk or a transfer bonus is open |
| Credits (`CARD_CREDITS`) | card with credits | the newest usage from the extension, PointWise Sync, a statement credit or you | 30 days without one |
| Offers (`CARD_OFFERS`) | offers account | its last sync | 14 days |
| Transactions (`CARD_STATEMENT`) | open card | the newest transaction or statement | the existing *Statement due* rule (no automatic feed and nothing in 35 days) |

Targets are **rebuilt from each channel's own records** every time you open the view and every time the job runs. That way no channel has to report in, and the status cannot drift from the data. A target stores no balances and no page text.

**The best channel for each target:**
- an active PointWise Sync link;
- else a mailbox, when the program's mail can update it;
- else a bank connection, for transactions;
- else a browser extension;
- else you, by hand.

**Statuses:**
- **Up to date.**
- **Due:** a connected channel will be nudged.
- **Waiting to retry** or **Refreshing.**
- **Needs you:** sign in, enter a code, open the page, or pick the member. The action and its link are shown.
- **Conflict:** sources disagree. Settle it under *Changes that need your decision*.
- **Failed.**

## The orchestrator (`sync-orchestrate`, every 15 minutes)

For each household:
1. **Rebuild the targets.**
2. **Dispatch every Due target** through its automatic channel:
   - **a mailbox sync,** once per pass however many targets it feeds;
   - **a PointWise Sync hint** (`POST /v1/sync/hint`). The service's own governor, minimum gap, caps and backoff still decide when it reads; nothing is forced;
   - **a bank sync.**
3. **Claim each row before dispatching it,** so two passes never dispatch the same target.

**When no new data arrives:**
- A dispatched target shows *Refreshing* for up to an hour.
- It is retried after 1 h, 4 h, 12 h and 24 h.
- After 5 attempts it is **Failed** until you press **Retry**.
- New data from any channel resets this.

**Limits:** `SYNC_ORCHESTRATOR_MAX_PER_RUN` caps the dispatches across all households (default 50). `SYNC_ORCHESTRATOR_ENABLED=false` turns the job off and leaves the view.

`refresh-loyalty` (hourly) still recomputes the loyalty schedules and sends the stale-data notices; its mailbox syncing moved here.

## One rule for every channel

**Loyalty values** go through `LoyaltyIngestService.apply`:
- an older reading never replaces a newer one;
- a more reliable source wins;
- close disagreements become conflicts.

**Also:**
- **Large unexplained drops.** A balance drop of more than half the balance and at least 5,000 points is **held as a conflict** when nothing explains it: no redemption, expiry or transfer in the reading or in the last 30 days, and the source is below an official API.
- **Agent reliability.** A PointWise Sync agent reading without its own reliability counts as the extension's 70, not an aggregator's 90.
- **BenefitSync credit usage tops up.** Its period total is compared with what any channel already recorded for that period, so one credit is never counted twice.
- **Elite status from the Cards extension** carries the extension's reliability.
- **Capture time.** The extensions' credits and offers keep the time the page was read, up to a day back.

## E-mail and household members

Mail at your household-wide forwarding address, or at a mailbox not assigned to one member, can belong to anyone in the household. For a program more than one member holds, PointWise decides whose it is from what the message shows, strongest first:
1. **the member number or card digits,** when they are exactly one member's;
2. **the original recipient** (To, Delivered-To, X-Original-To, or a forwarded block's "To:" line), when it is exactly one member's e-mail address or **other address**. Add these on the Household page. Gmail dots and `+tags` are ignored;
3. **the greeting** ("Dear Riley", "Hi Riley,"), when it is exactly one member's first name.

If none decides, the e-mail waits under **Whose e-mail?** in Automatic import. Only its parsed facts are kept, never the body. Choose the member and they are applied once.

Also:
- **A re-delivered message is recorded as a duplicate.**
- **A bank's card transaction alert** (Amex, Chase…) never changes a points balance.
- **Loyalty statements** read the member number (last 4 only). The e-mailed and uploaded copies of one file are the same evidence, so their lines are never logged twice.

## The browser extensions

**On a visit:**
- On a program's or bank's own site that you already gave the extension access to, the toolbar icon shows a dot, or **!** when PointWise says it is due for the member chosen in the extension.
- Only the address is used; no page is read for this.

**Read automatically when I visit** is off by default. Turn it on per program (loyalty extension) or per bank (Cards extension) in Settings. The page is then read once, without a click, only when every one of these holds:
- the site's terms allow it (never Chase or Capital One);
- the extension already has access to the site;
- it is the known account page (loyalty), or the credit tracker or offers page (Cards);
- a member is chosen;
- PointWise says it is due;
- it was not read automatically in the last 12 hours.

The server's member checks (member number, greeting, card digits) still apply, and a page that looks like another member's is not saved; the icon then shows **!** for a one-click capture.

**Refresh stale accounts** (Sync & Imports → Refresh health):
1. PointWise first dispatches what a connected channel can refresh.
2. It then hands the rest to the extensions, for each member, in your browser.
3. The **loyalty extension** runs its Refresh for those programs. Each program needs its terms note confirmed and site access allowed once, in the panel.
4. The **Cards extension** handles each item one at a time:
   - **Credit trackers (Amex) and offers pages:** it opens the page and reads it once you are signed in. If you are not, the tab comes forward and you sign in yourself.
   - **Statements, credit checklists and click-only banks:** it opens the page and leaves it for your click in the panel.
   - **A refused page** stops that item, and it is never retried.
5. Each step is reported back, and the view refreshes every 5 seconds while something runs.

**How the web app reaches the extensions.**
- Each extension registers a small relay on **your own PointWise addresses only**: the ones in its Settings, which you already gave it access to.
- The page posts a message to its own window, and the relay passes it on.
- The extension answers only your PointWise addresses (scheme, host and port), checks the member is in the household it loaded, and refreshes only what the server's own due list says.
- `externally_connectable` is not used, because a manifest cannot list a LAN address or a `*.ts.net` name.

## API

| Endpoint | Who | What |
|---|---|---|
| `GET /sync-status` | signed in (a member's own sign-in sees only their targets) | targets, summary, members |
| `POST /sync-status/:id/retry` | same | clears the backoff; dispatches now when a channel can, else returns the action |
| `POST /sync-status/refresh-stale` | same | dispatches every due automatic target (owner); returns what only the extensions can refresh |
| `GET /sync-status/extension` | an extension token | the targets of that extension's kinds (labels, codes, due), never balances |
| `POST /sync-status/extension/progress` | an extension token | one step of a guided refresh; refused for another member's target |
| `POST /capture/items/:id/member` | signed in | applies a *Whose e-mail?* item to a member, once |

## Trying it locally

1. Run `make up` (or `make infra` and `make db-migrate`).
2. Run the job once: `POST /api/v1/admin/jobs/sync-orchestrate/run` as an admin (or wait up to 15 minutes for the scheduler).
3. Open **Loyalty → Sync & Imports**.
4. Send an e-mail to a member's other address: post a `.eml` with `curl` to `/api/v1/inbound/email`, with `X-Inbound-Secret`. Use synthetic data only.
5. Rebuild both extensions (`bash extension/build.sh`, `bash extension-offers/build.sh`) and reload them. Add your PointWise address in each extension's Settings. Then open a supported site to see the badge, and press **Refresh stale accounts**.

**Before promoting to your server (for example 192.168.1.20):**
- run the migrations `20270114000000_sync_targets`, `20270115000000_mail_member` and `20270116000000_sync_target_code`;
- set the two new environment variables only if you want non-default values;
- reload both extensions.
