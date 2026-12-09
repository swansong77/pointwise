# PointWise Cards browser extension

> **V2 Upgrade Note:** All capabilities below (plus Loyalty capture and real-time merchant Checkout Advisor) are now unified in **`extension-companion/`** ("PointWise Companion", `make companion-build` — see [docs/v2/POINTWISE_COMPANION.md](v2/POINTWISE_COMPANION.md)). `extension-offers/` remains available for legacy single-extension setups.

Folder `extension-offers/` (Manifest V3, "PointWise Cards", 0.2.0). It replaces the Offers extension and keeps what that extension did.

Build it with `bash extension-offers/build.sh`, then load `extension-offers/dist` as an unpacked extension at `chrome://extensions` with Developer mode on. The build copies the shared modules from `extension-common/` (addresses, token, site matching, household members) and generates the bank list from the backend's issuer catalog.

## What it does
Everything happens in the bank tab you signed in to yourself, and only when you click.

1. **Latest statement.** There are three ways to get a statement:
   - **Watch for my statement download.** For up to 3 minutes, a PDF, CSV, OFX or QFX file you download from that bank's own site is fetched again from your tab and sent for a preview.
   - **Import latest statement from this page.** The extension lists the statement links on the open page, newest first, and you choose one. This is off for banks whose terms forbid scripts (Chase) and for banks marked "manual" (Capital One).
   - **Drop a file** onto the panel. This works for any bank.
2. **Preview, then import.**
   - **What the preview shows:** the matched card (last 4 digits, or 5 for Amex), the statement period, the number of transactions (new and already in PointWise), statement credits, transactions that match card benefits, and the completeness check.
   - **What needs your decision:**
     - *Duplicate*: the same file, or a statement for the same dates, is already imported. Choose **Import anyway** for a re-downloaded copy; rows already imported are skipped either way.
     - *Needs card*: no card matched, or several did. You choose from the selected member's cards only.
     - *Another member?*: the statement shows another member's card digits, or only their name. You switch to that member, or confirm.
   - **Import automatically** (per bank, in Settings) skips the preview only when exactly one of the member's cards matches, nothing points to another member, and the statement is not a duplicate.
3. **Benefit credits.** **Read credits on this page** reads the bank's credit tracker and matches each credit to the card's benefits (see *How pages are read* below). The preview groups the items into *Credits*, *Completed*, and *Status, lounge visits and spend progress*. Each item has a badge for what Save will do:
   - **+$X**: usage to record for a credit PointWise has.
   - **Will be added**: a credit PointWise does not have yet. It becomes a new benefit on the card, using the amount and period the page shows.
   - **Will be saved**:
     - an elite status goes to *Loyalty · Status* for the member (a status PointWise already tracks for that program is never changed);
     - lounge visits go to a lounge membership linked to the card;
     - spend progress goes to an access benefit on the card, whose note holds the progress.
   - **Up to date**: nothing to save.
   - **Not saved**, with the reason: for example, the page counts quarters while PointWise tracks the credit monthly, or the page shows no amount.

   Each item that will be saved has a tick box; untick it to leave it out. Save writes everything in one transaction and reports each count, for example "Saved: 1 credit added, 3 credits updated, 1 status, 1 lounge membership, 1 spend tracker, 3 already up to date". Usage is recorded with source *Extension*, verified, and only ever topped up: it never lowers usage you entered or that a statement credit recorded.
4. **Offers.** **Read offers on this page** reads the offers, each marked as already on the card or available to add. The result line says how many of each, and how many of the bank's own product banners were skipped. **Enroll selected** works as before. The member and the bank replace the account id you used to paste; the member's own offer account for that bank is used, or created, and it covers cards the member added later.
5. **When nothing is found**, the panel says why instead of stopping:
   - the page looks like the other kind (offers instead of credits, or the reverse);
   - only a little text was on the page;
   - amounts were found but not understood (one masked example);
   - only product banners were found.

   It also names the bank's credits or offers page and the page the tab is on. **What was read** lists the section headings seen and how many frames, shadow roots and collapsed sections were read, never the page text.

## How pages are read
1. **In the tab.** The extension reads each frame of the tab that is on the bank's own sites, top frame first. Amounts and words laid out as separate boxes (`$0` `Earned` `Dec`) are read as separate words. The server also puts the spaces back in text that arrives glued (`$0EarnedDec`, `$25To Go`, `$3,150spent`), so a progress piece is never taken for a credit's name. It walks open shadow roots (web components) and the panels of collapsed accordions (a closed `<details>`, or a panel whose toggle says `aria-expanded="false"`), one element per line. Anything else that is hidden is skipped, and form fields and passwords are never read.
2. **Lines into blocks** (`backend/src/domain/page-blocks.ts`). Each line is a section header (`Credit Earned (6)`, `Added to Card (20)`, `Recommended Offers`), a button or badge (ignored), an amount line, a sentence, or a title. A credit or an offer is a title and the lines after it. Per-bank words (Amex, Chase, Capital One, Citi, Bank of America, Wells Fargo, U.S. Bank, Barclays, PenFed) live in `issuer-page-hints.ts`. Every other bank uses the generic words.
3. **Credits** (`benefit-tracker.ts`) understand:

   | On the page | Read as |
   | --- | --- |
   | `$50 of $100 used`, `$35 remaining`, `Uber Cash: $15 available` | used, total, left |
   | `Earned this Year: $250` | used this year |
   | `$0 Earned Dec`, `$0 Earned Oct - Dec`, `$300 Earned Jul - Dec` | used this month, quarter or half |
   | `$25 To Go` | left |
   | `Congratulations, you've received $200 of your … benefit this year` | completed |
   | `$300 Digital Entertainment Credit` (title), `up to $25 back each month` | yearly and monthly caps |
   | `$3,150 spent` + `$71,850 To Go`, `Spend $75,000 … by Dec 31, 2026` | spend threshold, saved as a note on an access benefit |
   | `10 of 10 Visits available through Jan 31, 2027` | lounge visits, saved as a lounge membership |
   | `Marriott Bonvoy® Gold Elite Status` | elite status (program and level), saved to Loyalty · Status |

   **Matching** (`benefit-match.ts`). A page credit is matched to a benefit on the card by name and by value:
   - **Names** are compared without filler words or parenthetical text. Synonyms apply, for example *Lodging* = *Hotel* (Fine Hotels + Resorts / Hotel Collection) and *Airline Fee* = *Airline incidental fee*. Every significant word of the shorter name must be in the longer one, so *Uber One* never matches *Uber Cash*.
   - **Values** are compared per year (monthly ×12, quarterly ×4, half-yearly ×2), within 35%.

   The amount saved is the one for the benefit's own period in PointWise:
   - a monthly credit takes this month's figure;
   - a yearly one takes the year's figure.

   When the page counts a different period than PointWise (for example quarters for a monthly credit), the credit is shown with a note and not saved.
4. **Offers** (`offer-page.ts`):
   - **What counts as an offer:**
     - a merchant, its terms and an expiry (`Expires 12/31/26`, `Exp. 1/20/27`, `4d left`);
     - **or** a merchant and its expiry alone, for items under *Added to Card* that show no terms;
     - **or** a merchant and its terms with no expiry. Here the terms may come before the merchant, or both may be on one line as "Merchant: terms".
   - **Terms read:**
     - spend $X, earn $Y;
     - up to N times (total of $T);
     - X% back, with or without "up to a total of $Y";
     - points.
   - **Already on the card or not:** decided by the section (*Added to Card*, *Enrolled*, *Activated*, *Selected*) or by an *Added* badge.
   - **Product banners are dropped:** banners for the bank's own products (new cards, an additional card member, checking, savings, loans, lines of credit, pre-approvals) are dropped and counted.
   - **The offer's key** is the merchant and the expiry, so an *Added to Card* offer seen first without terms stays the same offer when its terms show. Offers the extension captured before this change are replaced once.
5. **The card.** The card is read from the masked digits the page shows (`Platinum Card®••••31009`, `(...4321)`), compared on the last 4. Only the last 4 or 5 digits are kept.

**Checked against real pages:** only American Express (the Benefits tracker and the Amex Offers page, December 2026). The words for the other banks follow their public descriptions and are unverified until you capture them. The test fixtures are in `backend/test/unit/card-extension/fixtures/`.

## Household members
Every action names the member chosen in the panel's header.
- **Matching:** a statement or page is matched only to that member's cards. Cards with no member are the primary member's.
- **Refusals:** a card chosen for another member is refused. A statement or page that shows another member's card digits, or only their name, waits for you to switch member or confirm.
- **Isolation:** a preview, and the file behind it, stays in the panel's memory under that member and bank. It is never written to storage and never sent for another member.

## The panel
- **This bank:** the open tab's bank, the member's cards there, and the three sections above.
- **Cards:** every card of the member, grouped by bank, with chips by kind of bank (Banks / Credit unions / Card companies / Fintech) and a search over name, bank, alias, site and last digits. Each card has a badge:
  - *Detected*
  - *Needs review*
  - *Duplicate*
  - *Statement imported*
  - *Last statement …*
  - *Not imported yet*

  Banks where the member has no card are folded below.
- **Activity:** this member's statement imports, credit readings and offer runs.
- **Settings:**
  - addresses: your Tailscale https address first, then the home-network `http://192.168.…` address, tried in that order;
  - the token;
  - automatic import per bank;
  - a debug view that keeps counts only.

## Banks
The extension covers the 39 banks and card issuers in `backend/src/domain/issuer-catalog.ts`. That catalog merges the issuer registry with the BenefitSync recipes (`benefitsync/recipes/*.json`, copied into `issuer-sites.generated.ts` by `backend/scripts/gen-issuer-sites.ts`). Each bank has its own sites, its credits page and its offers page where there is one, a terms note, and whether statement links may be looked for. A bank outside the catalog still works by dropping its statement file.

### Credits, offers and statements, bank by bank
Only American Express has a page that tracks each credit's progress. For every other bank, the "credits page" in the catalog is just the account summary or dashboard. Credits show up there only as statement credits in the activity and pending lists, and on a few cards as a single line on the card's benefits page.

So for every bank except Amex, **Read credits on this page** answers with a **checklist**:
- the card's credits as PointWise knows them, each with an amount to fill in (used this period, in total);
- that amount filled in from the statement credits the page shows, matched by the same rules a statement import uses (for example, "DOORDASH DASHPASS CREDIT −$10.00" fills in the DashPass credit).

Saving adds only what PointWise has not recorded yet (source *Manual*; *verified* when you kept an amount filled in from the page). It never lowers anything. If the page does show credit progress lines ("$120 of $300 earned"), they are read as on Amex.

| Bank | Credit tracker page | Credits in the extension | Offers page | Statement links |
| --- | --- | --- | --- | --- |
| American Express | yes: `/card-benefits/view-all` (Track progress: Credit Earned, Completed Benefits, Spend Progress) | read from the tracker | Amex Offers | yes |
| Chase | no: the dashboard (`/web/auth/dashboard`) shows accounts, a Chase Offers carousel, Pending and Recent activity | checklist, filled in from the statement credits in activity | Chase Offers | no: the terms forbid scripts (watch the download or drop the file) |
| Capital One | no: the account summary | checklist | Capital One Offers | no: manual-only |
| Citi | no: the dashboard | checklist | Citi Merchant Offers | yes |
| Bank of America | no: the accounts overview | checklist | BankAmeriDeals | yes |
| Wells Fargo | no: the accounts page | checklist | My Wells Fargo Deals | yes |
| U.S. Bank, Barclays, Discover, Synchrony, PenFed and the other 29 banks and credit unions | no: the account summary | checklist | none in the catalog; Read offers still reads any offers list | yes |

How these pages are built:
- **Chase:** uses web components. A capture of its dashboard read 2 frames and 22 shadow roots, and the extension reads both.
- **Amex:** draws its amounts as separate boxes, which the extension reads as separate words.

Everything except the Amex row comes from the banks' public descriptions, not from captures.

### Which card a page is about
The extension collects every card number the page shows, masked to its last digits: "(...1234)", "…1234", "••••31009", "ending in 1234". It also reads the chosen option of an account picker, and only that option.
- **One of the member's cards at that bank matches:** that card is used.
- **Several match** (a dashboard listing every account): the card shown after the offers or benefits heading is used. If none is shown there, the panel asks.
- **Card for credits and offers:** this picker lets you choose the card yourself; it appears when the member has more than one card at the bank.
- **No card for offers:** the offers stay with the bank, and the result says so.

Only the chosen member's cards are ever candidates.

## Server side
All Cards endpoints need a bearer token with the `cards:ingest` scope; nothing else works on them. You create the token under Offers → Automation → Browser Extension. New tokens carry `offers:ingest` and `cards:ingest`; older tokens work for offers only.
- `GET /card-extension/context` returns the members and each open card: member, catalog issuer, last digits, latest statement, this period's credit progress and the offer account.
- `POST /card-extension/statements/preview` and `POST /card-extension/statements` take a multipart `file` plus `householdMemberId`, `issuerCode`, `walletCardId`, `confirmMember` and `force`.
  - They reuse the statement parsers: PDF, CSV, and now OFX/QFX (`domain/spend-ofx.ts`).
  - Duplicates are caught by file hash and by statement period.
  - Imports are recorded with channel `EXT`.
- `POST /card-extension/benefits/snapshot` reads the page with `domain/benefit-tracker.ts` and adds `BenefitUsage` rows with source `EXTENSION`. Each item has `kind`, `status`, the period figures and caps. The reply carries `diagnostics`: sections, blocks, masked unread lines, a `hint`, and the extension's counts. It accepts optional `pagePath` (path only) and `pageFacts` (counts only).
- `POST /card-extension/benefits/snapshot` answers `CHECKLIST` when the page shows no credit progress. The answer carries the card's credits (`checklist`: recorded this period, seen on the page, suggested) and the statement credits read from the page (`seen`, matched by `SpendService.creditMatches`).
- `POST /card-extension/benefits/manual` takes `{householdMemberId, walletCardId, entries:[{benefitId, usedCents, fromPage?}]}`. Each amount is used this period, in total, and only the difference is added, in one transaction. Another member's card, or a credit on another card, is refused.
- `POST /offer-automation/extension/snapshot` also accepts `householdMemberId` together with `issuer`, plus `pagePath` and `pageFacts`. It reads the page with `domain/offer-page.ts`; pasted and emailed offers keep the one-per-line parser. The reply adds `enrolled`, `crossSells`, `cardMatched` and `diagnostics`.

## Security model
- **Clicks only:** it runs only when you click; it opens and reads nothing on a timer. Two exceptions, both yours to start:
  - **Read automatically when I visit** (Settings, off by default, per bank): when you open a ticked bank's credit tracker or offers page yourself, signed in, and it is due, it is read once (at most every 12 hours). Never for banks whose terms allow reading only on your click.
  - **Refresh stale accounts** in PointWise opens each due card's page in turn. It reads credit trackers and offers pages once you are signed in, and leaves statements, credit checklists and click-only banks for your click ([sync-orchestrator.md](sync-orchestrator.md)).
- **Badge:** a dot on a bank's own site you gave it access to, or **!** when PointWise says that card is due. Only the address is used.
- **The download watch:** it lasts 3 minutes at most and catches one file. It never starts, changes or cancels a download.
- **What it reads:** only the visible text of the page, never form fields, passwords, cookies or storage. It never signs in, types, or clicks anything except the Add buttons of offers you approved.
- **Where it works:** only on the bank's own https sites, with site access asked per bank on your click.
- **What leaves the browser:** statement files and page text go only to your own PointWise server, which parses them and discards them. It keeps the file hash, the period and the parsed transactions.
- **Card numbers:** at most the last 4 digits (5 for Amex), in the panel and in the server's replies.
- **Plain http:** allowed only for home-network addresses, with a warning, because the token and statements then travel unencrypted on your network.
- **AI:** no AI provider sees any of this.

## Limits
- **Unverified heuristics:** statement links, credit lines and offer buttons are found by text. Only the American Express credits and offers pages have been checked against a real capture. The other banks may lay their pages out differently.
- **Checklist and statements:** a statement imported later limits a credit to what is left in its period, so a checklist amount and the same statement credit never add up past the credit's value. They can still add up twice below it. If you import a card's statements, let the statement record its credits.
- **Add buttons:** **Enroll selected** looks for Add buttons in the page's main document, not inside shadow roots or frames.
- **Files that can't be fetched again:** a statement built in the page (a `blob:` download), one that can be downloaded only once, or one served from another site cannot be fetched again from the tab. The panel then asks you to drop the downloaded file.
- **Bank terms:** your bank's terms may restrict automated tools. The panel shows each bank's note before first use.
