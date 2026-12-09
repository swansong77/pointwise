# Browser extension (loyalty capture)

> **V2 Upgrade Note:** All capabilities below (plus Cards/Offers/Statements capture and real-time merchant Checkout Advisor) are now unified in **`extension-companion/`** ("PointWise Companion", `make companion-build` — see [docs/v2/POINTWISE_COMPANION.md](v2/POINTWISE_COMPANION.md)). `extension/` remains available for legacy single-extension setups.

Source: `extension/` (Manifest V3, plain TypeScript, no remote code, no bundler). Decision: ADR-019.

## What it does
On your click, reads the **visible text** of the loyalty page you are viewing and sends it to **your own PointWise server** with an extension token. The server parses it with the same rules as emails (source "Browser extension", reliability 70), keeps only a hash and the resulting observations, and discards the text. Because parsing is server-side, rules can be improved without republishing the extension.

## Where it lives: the side panel and the popup
- **Side panel** (the main view, stays open beside the page while you sign in). The header holds the household member and a connection dot. Four tabs:
  - **This page:** the program of the open tab, your account of it (…last 4, balance, when it was last read) and **Capture this page**. With several accounts of the program, you pick one. On a site PointWise does not know, **Link this site** ties it to one of your accounts (see below).
  - **Programs:** your accounts by category (**Airlines, Hotels, Bank rewards, Other**), with category chips, a search box (name, code, alias such as `FRONTIER_MILES`, site or last 4) and a status on each row: *On this tab*, *Synced 3 d ago*, *Read 45 d ago* (over 30 days), *Needs review* (readings wait for you in PointWise), *Not captured yet*. Whatever belongs to the open tab is shown first. The rest of the catalog is folded below. Tick programs and press **Refresh selected** (sticky at the bottom).
  - **Activity:** this member's Refresh results, newest first, and the last capture.
  - **Settings:** your PointWise addresses, the token, linked sites, and *Debug* (the fields the last capture read; never the page text).
- **Popup** (the toolbar icon): one card for the open tab with **Capture this page** when site access is already allowed, and **Open the PointWise panel**. Chrome closes a popup when it shows a permission prompt, so first-time captures happen in the panel.

## Programs: the whole catalog
The program list is generated from the backend's catalog (`backend/src/domain/program-catalog.ts`), so the extension and the server cannot drift. The catalog merges:
- the tuned parsing rules (`loyalty-email.ts`);
- the LoyaltySync recipes (sites, account page, terms: `loyaltysync/recipes/*.json`, copied into `program-sites.generated.ts` by `backend/scripts/gen-program-sites.ts`);
- the registry (programs and bank currencies);
- a few programs none of those list (Korean Air SKYPASS, Iberia Club, Navy Federal, Discover, Samsung Rewards).

About 76 programs in all. Each site belongs to one program only.

**One program, two codes.** An account linked to a co-brand currency is the same program as the airline or hotel: `FRONTIER_MILES` is Frontier (`F9_FRONTIER`) and `HILTON_POINTS` is Hilton Honors. The catalog's aliases tie them, for matching, captures and refresh.

**Custom programs.** A custom account (a program you typed in PointWise) is matched to a catalog program by its name when that is unambiguous: "Korean Air SKYPASS" is `KE_SKYPASS`. Otherwise, open its site and **Link this site** on This page. Links are kept in the extension, per member, by host only.

**The review step.** A program with tuned rules whose page shows a balance is saved straight away, as before. Otherwise nothing is saved yet, and the panel shows what was read in a short form. This covers:
- a program without tuned rules (read generically: a number next to "points" or "miles", and the program's tiers);
- a page that shows only some fields;
- a linked custom program.

The form has balance, status, status date, expiry and last 4. Values you confirm or type are saved as your own entry (source *Manual*); a later reading can still update them. The last 4 are kept only when the account has no number yet.

## Your PointWise addresses: Tailscale and home network
Add one or more addresses under Settings. They are tried in order, and the first that answers (`/api/v1/health`, 3 s each) is used. Put the https address first (a Tailscale MagicDNS name works anywhere), then the home-network address.

Plain **http** is accepted only for this computer and the home network: `localhost`, `10.x`, `172.16–31.x`, `192.168.x` and `*.local`. On those, Settings warns that the extension token travels unencrypted on your network.

## Household members

The same program can belong to more than one person in the household. For example, you and your spouse both have Membership Rewards, and Amex's page shows no member number. So the panel's header has a **Household member** picker, and every capture and refresh says whose page it is.

- **Load:** reads the household from your PointWise server (`GET /api/v1/loyalty/ingest/context`, with the extension token) each time the panel connects. It returns each member's name and role (Me, Spouse, Child…) and every active account: its catalog program (or none, for a custom one), name, category, unit, balance, when and how it was last read, and how many readings wait for review. Account numbers are cut to the last 4 characters. The list is kept in the extension until the next load.
- **The chosen member** goes with every capture and refresh (`householdMemberId`, plus `householdMemberRole`). The server updates that member's account of the program; when the member has two, the page's member number decides. Under the program, the popup says which account will be updated, or that the member has no account of it yet.
- **Checks against the page:**
  - **Member number:** if the page's member number is another member's account of that program, nothing is saved.
  - **Greeting:** if the page greets a first name ("Hi, Sam") that is exactly one other member's, nothing is saved.

  The popup then offers **Switch to Sam and save** or **Save to Alex anyway** (`confirmMember`). During a refresh, such a page is reported as *mismatch* and its tab stays open; open the popup on it and use Capture this page.
- **Separate results:** a refresh is for the member chosen when it starts; switching member in the popup afterwards does not change it. Results are kept per member, and the popup shows only the chosen member's.
- **No member chosen** (an older server, or the household not loaded): captures work as before. If two members hold the program and the page shows no member number, PointWise asks you to choose the member.

## Refresh balances (AwardWallet-style, in your own browser)
Under **Programs** in the panel, tick the programs to refresh, confirm the terms note, then click **Refresh selected**. For each program, one at a time:
1. Its account page opens in a tab.
2. **If you are signed in,** the balance is read (the same visible-text capture as above) and sent to your PointWise. Then the tab closes.
3. **If you are not signed in,** the tab comes forward, with a notification and a badge. Your browser's own password manager (Chrome, 1Password and the like) can fill in your saved sign-in. You finish any verification code or "are you human" check. Once the account page shows a balance, it is read. If you land on a dashboard, the extension goes back to the account page once.
4. **If the site refuses** (access denied, too many requests), that program stops, the tab stays open so you can see why, and nothing is retried. If you don't sign in within 10 minutes, the program is skipped.

If a program's site says the page does not exist, open your points page there yourself and click **Capture this page**: from then on Refresh opens that page (kept in the extension, without the part after `?`).

You can close the panel; the refresh carries on in the background, and **Activity** lists each program's result. The first time, Chrome asks permission for the chosen programs' own sites, plus your PointWise address.

Every catalog program with a known account page can be refreshed this way. For a tuned bank program, the settings come from `refresh` in `backend/src/domain/loyalty-email.ts`; for the others, they come from the program's recipe (its account page). A recipe whose terms forbid automated access (`prohibited`, or `method: "manual"`) is by hand only. A program refreshed without tuned rules goes through the review step like a capture. The bank programs, from [the research](balance-refresh-research.md):

| Program | Refresh |
|---|---|
| American Express Membership Rewards | automatic, on your click (Amex refuses PointWise Sync's automated browser) |
| Citi ThankYou | automatic, on your click |
| Chase Ultimate Rewards | by hand only: its terms forbid scripts. Open the page and use Capture this page |
| Capital One Miles | by hand only, until its terms are checked word for word |

## Badges, automatic reading and Refresh stale accounts
- **Badge:** on a program's own site that the extension already has access to, the toolbar icon shows a dot, or **!** when PointWise says that account is due for the chosen member. Only the address is used.
- **Read automatically when I visit** (Settings, off by default, per program): reads the account page once, without a click, when you are already signed in, the program's terms allow it, PointWise says it is due, and it was not read automatically in the last 12 hours. A page that looks like another member's is not saved.
- **Refresh stale accounts** in PointWise (Loyalty → Sync & Imports) starts Refresh here for the due programs of a member, through a relay on your own PointWise address. See [sync-orchestrator.md](sync-orchestrator.md).

## What it never does
Run on a timer or without your click (except reading a page you opened yourself, when you turned automatic reading on for that program); type, click or read anything on a sign-in page; store or read passwords, form fields, cookies or storage (inputs, textareas, selects, password fields, scripts and iframes are removed before reading); retry a page the site refused; send anything to a third party; act on pages outside the chosen program's own domains, or a site you linked (the program list is generated from the backend catalog, so it cannot drift).

## Install (local, unpacked)
1. `bash extension/build.sh` → `extension/dist`.
2. Chrome/Edge: `chrome://extensions` → Developer mode → **Load unpacked** → `extension/dist`.
3. In PointWise: Loyalty → Imports & conflicts → **Create extension token** (shown once; scope `loyalty:ingest`; expires in 90 days; at most 5 active; revocable).
4. For Refresh: rebuild (`bash extension/build.sh`) and click the reload arrow on the extension at `chrome://extensions` whenever it changes.
5. Open the panel (toolbar icon → **Open the PointWise panel**). Under Settings, add your PointWise address(es) and the token, then **Save and connect**; Chrome asks once for access to those addresses.
6. Open a program's account page. On **This page**, tick the terms note and **Capture this page**. Chrome asks once for access to that program's own sites.

## Security model
- **Token:** its scope `loyalty:ingest` allows posting snapshots, plus reading the household list for the panel: names, roles, and each member's loyalty accounts (program, balance, when last read, last 4 characters of a number at most). It reads nothing else: no transactions, cards or other data, and user endpoints answer 401. Tokens are stored hashed; revoke one at any time.
- **Endpoint:** `POST /loyalty/ingest/snapshot` is rate-limited by the global throttler, size-limited (30,000 characters) and validated. It is idempotent per page hash and household member, so the same page text for two members is two captures. It refuses a `householdMemberId` that is not in your household, and an `accountId` that is another household's or another member's. `preview: true` reads without saving; `fields` carries the values you confirmed in the review form.
- Page text is never stored (checked by an integration test).

## Risks you should know
- **Program terms.** Some programs' terms restrict "robots, spiders, scripts" (verified for Chase's site terms; unverified for most others). This extension runs only on your click, reads only the page in front of you and never signs in, but you should read your programs' terms; the panel asks you to confirm that before the first capture of each program.
- **Unverified parsing.** The reading rules are generic and untested against real pages (programs without tuned rules go through the review step); check the result in PointWise (the audit trail shows exactly what was read and what was done with it).
- Store distribution is not done; this is an unpacked developer build.
