# Browser extension (loyalty capture)

Source: `extension/` (Manifest V3, plain TypeScript, no remote code, no bundler). Decision: ADR-019.

## What it does
On your click, reads the **visible text** of the loyalty page you are viewing and sends it to **your own PointWise server** with an extension token. The server parses it with the same rules as emails (source "Browser extension", reliability 70), keeps only a hash and the resulting observations, and discards the text. Because parsing is server-side, rules can be improved without republishing the extension.

## Household members

The same program can belong to more than one person in the household. For example, you and your spouse both have Membership Rewards, and Amex's page shows no member number. So the popup has a **Household member** picker, and every capture and refresh says whose page it is.

- **Load:** reads the household from your PointWise server (`GET /api/v1/loyalty/ingest/context`, with the extension token). It returns each member's name and role (Me, Spouse, Child…) and which programs each member holds, with the last 4 characters of an account number at most. The list is kept in the extension until you load it again.
- **The chosen member** goes with every capture and refresh (`householdMemberId`, plus `householdMemberRole`). The server updates that member's account of the program; when the member has two, the page's member number decides. Under the program, the popup says which account will be updated, or that the member has no account of it yet.
- **Checks against the page:**
  - **Member number:** if the page's member number is another member's account of that program, nothing is saved.
  - **Greeting:** if the page greets a first name ("Hi, Sam") that is exactly one other member's, nothing is saved.

  The popup then offers **Switch to Sam and save** or **Save to Alex anyway** (`confirmMember`). During a refresh, such a page is reported as *mismatch* and its tab stays open; open the popup on it and use Capture this page.
- **Separate results:** a refresh is for the member chosen when it starts; switching member in the popup afterwards does not change it. Results are kept per member, and the popup shows only the chosen member's.
- **No member chosen** (an older server, or the household not loaded): captures work as before. If two members hold the program and the page shows no member number, PointWise asks you to choose the member.

## Refresh balances (AwardWallet-style, in your own browser)
Under **Refresh balances** in the popup, tick the programs to refresh, confirm the terms note, then click **Refresh selected**. For each program, one at a time:
1. Its account page opens in a tab.
2. **If you are signed in,** the balance is read (the same visible-text capture as above) and sent to your PointWise. Then the tab closes.
3. **If you are not signed in,** the tab comes forward, with a notification and a badge. Your browser's own password manager (Chrome, 1Password and the like) can fill in your saved sign-in. You finish any verification code or "are you human" check. Once the account page shows a balance, it is read. If you land on a dashboard, the extension goes back to the account page once.
4. **If the site refuses** (access denied, too many requests), that program stops, the tab stays open so you can see why, and nothing is retried. If you don't sign in within 10 minutes, the program is skipped.

If a program's site says the page does not exist, open your points page there yourself and click **Capture this page**: from then on Refresh opens that page (kept in the extension, without the part after `?`).

You can close the popup; the refresh carries on in the background, and the popup lists each program's result. The first time, Chrome asks permission for the chosen programs' own sites, plus your PointWise address.

Which programs refresh automatically is set per program (`refresh.auto` in `backend/src/domain/loyalty-email.ts`), from [the research](balance-refresh-research.md):

| Program | Refresh |
|---|---|
| American Express Membership Rewards | automatic, on your click (Amex refuses PointWise Sync's automated browser) |
| Citi ThankYou | automatic, on your click |
| Chase Ultimate Rewards | by hand only: its terms forbid scripts. Open the page and use Capture this page |
| Capital One Miles | by hand only, until its terms are checked word for word |

## What it never does
Run on a timer or without your click; type, click or read anything on a sign-in page; store or read passwords, form fields, cookies or storage (inputs, textareas, selects, password fields, scripts and iframes are removed before reading); retry a page the site refused; send anything to a third party; act on pages outside the chosen program's own domains (the program list is generated from the backend table, so it cannot drift).

## Install (local, unpacked)
1. `bash extension/build.sh` → `extension/dist`.
2. Chrome/Edge: `chrome://extensions` → Developer mode → **Load unpacked** → `extension/dist`.
3. In PointWise: Loyalty → Imports & conflicts → **Create extension token** (shown once; scope `loyalty:ingest`; expires in 90 days; at most 5 active; revocable).
4. For Refresh: rebuild (`bash extension/build.sh`) and click the reload arrow on the extension at `chrome://extensions` whenever it changes.
5. In the extension popup enter your PointWise address (https, or http for localhost) and the token, open your program's account page, choose the program, tick the terms note, **Capture this page**. The browser asks once for permission to contact your server only.

## Security model
- **Token:** its scope `loyalty:ingest` allows posting snapshots, plus reading the household list for the member picker: names, roles, and which programs each member holds, with the last 4 characters of an account number at most. It reads nothing else: no balances, transactions or cards, and user endpoints answer 401. Tokens are stored hashed; revoke one at any time.
- **Endpoint:** `POST /loyalty/ingest/snapshot` is rate-limited by the global throttler, size-limited (30,000 characters) and validated. It is idempotent per page hash and household member, so the same page text for two members is two captures. A `householdMemberId` that is not in your household is refused.
- Page text is never stored (checked by an integration test).

## Risks you should know
- **Program terms.** Some programs' terms restrict "robots, spiders, scripts" (verified for Chase's site terms; unverified for most others). This extension runs only on your click, reads only the page in front of you and never signs in, but you should read your programs' terms; the popup asks you to confirm that before capturing.
- **Unverified parsing.** The reading rules are generic and untested against real pages; check the result in PointWise (the audit trail shows exactly what was read and what was done with it).
- Store distribution is not done; this is an unpacked developer build.
