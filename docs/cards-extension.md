# PointWise Cards browser extension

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
3. **Benefit credits.** **Read credits on this page** reads lines such as "$50 of $100 used", "$35 remaining" or "Uber Cash $15 available" and matches them to the card's benefits. Saving records only what PointWise does not have yet (source *Extension*, verified). It never lowers usage you entered or that a statement credit recorded.
4. **Offers.** Reading the offers page and **Enroll selected** work as before. The member and the bank now replace the account id you used to paste, and the member's own offer account for that bank is used, or created.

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

## Server side
All Cards endpoints need a bearer token with the `cards:ingest` scope; nothing else works on them. You create the token under Offers → Automation → Browser Extension. New tokens carry `offers:ingest` and `cards:ingest`; older tokens work for offers only.
- `GET /card-extension/context` returns the members and each open card: member, catalog issuer, last digits, latest statement, this period's credit progress and the offer account.
- `POST /card-extension/statements/preview` and `POST /card-extension/statements` take a multipart `file` plus `householdMemberId`, `issuerCode`, `walletCardId`, `confirmMember` and `force`.
  - They reuse the statement parsers: PDF, CSV, and now OFX/QFX (`domain/spend-ofx.ts`).
  - Duplicates are caught by file hash and by statement period.
  - Imports are recorded with channel `EXT`.
- `POST /card-extension/benefits/snapshot` reads the page with `domain/benefit-tracker.ts` and adds `BenefitUsage` rows with source `EXTENSION`.
- `POST /offer-automation/extension/snapshot` also accepts `householdMemberId` together with `issuer`.

## Security model
- **Clicks only:** it runs only when you click; it opens and reads nothing on a timer.
- **The download watch:** it lasts 3 minutes at most and catches one file. It never starts, changes or cancels a download.
- **What it reads:** only the visible text of the page, never form fields, passwords, cookies or storage. It never signs in, types, or clicks anything except the Add buttons of offers you approved.
- **Where it works:** only on the bank's own https sites, with site access asked per bank on your click.
- **What leaves the browser:** statement files and page text go only to your own PointWise server, which parses them and discards them. It keeps the file hash, the period and the parsed transactions.
- **Card numbers:** at most the last 4 digits (5 for Amex), in the panel and in the server's replies.
- **Plain http:** allowed only for home-network addresses, with a warning, because the token and statements then travel unencrypted on your network.
- **AI:** no AI provider sees any of this.

## Limits
- **Unverified heuristics:** statement links, credit lines and offer buttons are found by text. None has been checked against the real bank pages, and a page layout may be missed.
- **Files that can't be fetched again:** a statement built in the page (a `blob:` download), one that can be downloaded only once, or one served from another site cannot be fetched again from the tab. The panel then asks you to drop the downloaded file.
- **Bank terms:** your bank's terms may restrict automated tools. The panel shows each bank's note before first use.
