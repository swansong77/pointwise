# AwardWallet sync, extension and email: REA findings and what PointWise takes

Date: 2026-12-06. Method: Reverse Engineer Anything (REA). Only patterns are recorded here, no AwardWallet code. Nothing from the signed-in session is stored: balances, names, account numbers, e-mail addresses and session keys were left out. Related: [awardwallet-comparison.md](awardwallet-comparison.md), [balance-refresh-research.md](balance-refresh-research.md), [sync-engine-blueprint.md](sync-engine-blueprint.md).

## What was analysed

| Target | How | Coverage |
|---|---|---|
| AwardWallet v3 extension 3.8.21, the public Firefox build | Downloaded from addons.mozilla.org into its own scratch folder; static analysis (`analyze_javascript_application` plus a string survey). The code was never run. | `background.js`, `bridge.js` and `content_script.js` were parsed. The semantic graph is partial: the bundle is minified. |
| AwardWallet v3 extension 3.8.27, the Chrome build | Installed by the web app during the signed-in session, in a throwaway profile; manifest and `background.js` read statically | Manifest; external-messaging entry point |
| awardwallet.com, public pages and the signed-in account list | Local Chrome with CDP on 127.0.0.1 and a fresh profile; passive `inspect_web_page` with JSON body **shapes** only (no values), plus `analyze_web_bundle` | One 110-second window while the member started an update. Page scripts from other origins and the extension's own traffic fall outside the page's origin and were not captured. |
| Public documentation | AwardWallet's mailbox and API pages | Mailbox and forwarding behaviour |

**Not established:**
- how AwardWallet's servers schedule unattended updates (that happens on its servers);
- the exact retry and backoff timings;
- the message protocol between their server and the extension, beyond the command names.

## Findings

### 1. Sync orchestration and states
- **The update runs as a session, not as a page refresh.** Clicking **Update** starts an asynchronous update session. The page then polls `POST /account/async-update/progress/<session key>`:
  - It sends `{messages:[{id, action, data}]}`, which acknowledges the events it has handled, by id.
  - It receives an array of new events.
  
  This is an ordered event log per session, read with **ack-based long-polling**. Missing a poll loses nothing.
- **The extension is required.** Without the extension, Update sent the member to the Chrome Web Store to install it, so browser-side updates depend on it.
- **Disabled after failures.** From the FAQ (balance-refresh-research): after repeated failures, an account is marked "disabled".
- **Not observed:**
  - the server-side queue and its priorities;
  - stale-first ordering;
  - rate limits. AwardWallet publishes "2 updates per account per 24 h" for free accounts.

### 2. Extension-assisted refresh
- **Link to the web app.**
  - Chrome build: `externally_connectable` is limited to `awardwallet.com` and `*.awardwallet.com`. `runtime.onConnectExternal` first checks the sender (`checkSender`), then routes every message to a command dispatcher.
  - Firefox build: the same thing through a content script on awardwallet.com that relays `CustomEvent`s (`aw_page_to_bg`, `aw_content_to_page`) to a runtime port.
  - The page learns the extension's **capabilities** (for example `runInSingleTab`) before choosing a flow.
- **Who drives the update.**
  - AwardWallet's server drives it through a **Centrifugo** pub/sub connection (connect, subscribe, refresh token).
  - The extension carries out commands: `newTab`, `gotoUrl`, `back`, `getUrl`, `getHtml`, `querySelector`, `element`, `screenshot`, `showMessage`/`hideMessage`, `switchToTab`, `focusOwnTab`, `closeTab`, `fetch`, `getTabs`.
  - It also has: `getCookies`/`setCookie`/`getBrowserCookies`/`setBrowserCookies`, local and session storage reads and writes, `start`/`stop`/`getRecordedRequests` (recording the site's network traffic), and `setRecaptchaAnswer`/`getRecaptchaCallbacks`.
  - Typing and clicking go through CDP `Input.dispatch*` events, from `chrome.debugger` or a relay on `ws://localhost:23584`.
- **Sessions survive restarts.** The MV3 service worker calls `restoreSessions()` on start, so a session continues after the worker restarts.
- **Prompts to the member.** `showMessage` draws an overlay in the bank's tab, for example to tell the member to finish a step. `focusOwnTab` brings that tab forward.
- **Always on.** The extension runs on every site: `<all_urls>` content scripts, a payment detector in every frame, `declarativeNetRequest` redirect rules (apparently affiliate links), and a 5-minute statistics alarm.

### 3. Email
- Mailboxes connect by OAuth (Google, Microsoft, Yahoo, AOL) or IMAP, or the member forwards to a personal AwardWallet address. Emails are kept no longer than two weeks.
- The public pages describe imports of travel e-mail (itineraries, changes). Balances come from the web-parsing service, not from mail. No balance-from-email rule was found.

### 4. Change detection and roll-ups
- Not visible from the client beyond the per-session event list. The account list shows each account's last update and any error.

## Applicability matrix

| AwardWallet pattern | PointWise verdict | Where |
|---|---|---|
| Update as a server-side session with an ordered event list, ack-based polling | **Automate now.** `SyncTarget` states (QUEUED, RUNNING, NEEDS_USER, OK, FAILED) and `POST /sync-status/extension-progress` with ids; the view polls and acknowledges | Stage 1, Stage 4 |
| Disable after repeated failures | **Automate now.** Backoff of 1 h / 4 h / 12 h / 24 h, then FAILED after 5 attempts; the sync services already disable on the 4th failure | Stage 1 |
| Web app ↔ extension through `externally_connectable` plus a sender check | **Extension-assisted.** The same mechanism, limited to the member's own PointWise addresses; it checks the sender's origin and that the member belongs to the household | Stage 4 |
| Capabilities handshake | **Adopt.** The extension reports its version and what it can refresh, so Sync & Imports offers only what works and otherwise shows install steps | Stage 4 |
| Offer to install the extension when it is missing | **Adopt** (a link to the setup page, not the store) | Stage 5 |
| One dedicated tab per update, focused when the member must act; a message overlay | **Extension-assisted.** The loyalty Refresh already does the tab, badge and notification; the Cards extension gets the same | Stage 4 |
| Sessions restored after the worker restarts | **Adopt.** The refresh queue is kept in `chrome.storage` and resumed | Stage 4 |
| Server-driven remote control (navigate, type, click through CDP) | **Declined.** PointWise never signs in; the extension never types or clicks on a bank site except approved offer Add buttons (ADR-031/033) | — |
| Reading and setting cookies, storage; recording network traffic | **Declined.** The extension reads visible text only | — |
| CAPTCHA answers (`setRecaptchaAnswer`) | **Declined** (ADR-031) | — |
| Content scripts on every site; payment detector; redirect rules | **Declined.** Only the URL is checked on visit (badge), on sites already granted; no script runs unless the member opted in for that site | Stage 4 |
| Mailbox OAuth/IMAP plus a forwarding address | **Already built** (`docs/auto-capture.md` §3, §9) | — |
| Mail → the right person in a household | **Automate now.** AwardWallet's behaviour was not observed; PointWise adds recipient and alias matching, member digits and the greeting, plus a NEEDS_MEMBER queue | Stage 3 |
| 2 updates per account per day (free) | **Automate now as a rule.** Auto-capture at most once per target per 12 h; sync-service caps unchanged | Stage 4 |

## The PointWise architecture that follows

```
channels                        one write path                         one status
────────                        ──────────────                         ──────────
LoyaltySync / BenefitSync ─┐
mailboxes, forwarding ─────┤   LoyaltyIngestService.apply (loyalty)    SyncTarget per account / card part
extensions (click, opt-in ─┼─► reconcile + sanity (cards, offers) ──►  (last synced, source, next, status,
  auto-capture, refresh)   │   → observations, conflicts               action) → Sync & Imports
Plaid ─────────────────────┘                                            ▲
                                  sync-orchestrate (every 15 min): due → mailbox sync, sync-service hint,
                                  Plaid; otherwise NEEDS_USER → badge in the extension, "Refresh stale accounts"
```

The stages, tests and files are in the implementation plan. These are unchanged:
- PointWise never signs in.
- Chase and Capital One stay by hand.
- Free only.
- Nothing reaches an AI provider.
