# Loyalty Membership Tracker

_Date: 2026-11-29 · Related: [loyalty-automation-architecture.md](loyalty-automation-architecture.md), [excel-import-design.md](excel-import-design.md)_

The Loyalty Membership Tracker covers points, elite status, certificates, travel credits, cash back and merchant rewards for every household member. It is the loyalty counterpart of the Credit Card Benefits Tracker workbook. PointWise imports it from Excel, CSV or a Google Sheet, and exports it with the same columns, so a file can go out, be edited and come back.

| | Where |
|---|---|
| Download the empty tracker | **Import → Loyalty Membership Tracker → Download the empty tracker** (`GET /api/v1/imports/loyalty/template.xlsx`, public, no data) |
| Export your tracker | **Export my tracker** (`GET /api/v1/loyalty/export.xlsx`), or one sheet as CSV (`GET /api/v1/loyalty/export.csv?sheet=programs\|certificates\|status\|cashback`) |
| Import | Upload a file (`POST /api/v1/imports/loyalty`) or paste a Google Sheets link (`POST /api/v1/imports/loyalty/sheet-url`). Either one makes a **preview**; nothing changes until **Import these rows** (`POST /api/v1/imports/loyalty/:id/commit`). |

## 1. Workbook layout

The workbook has six sheets. The import reads the first four and skips the rest.

### Loyalty_Programs

| Column | Meaning | Notes |
|---|---|---|
| Program Type | Airline, Hotel, Credit Card Rewards, Cashback, Merchant Rewards, Dining Program, Cruise Line, Rental Car, Shopping Portal, Gas Rewards, Entertainment Rewards, Other | Drop-down. Free text is mapped too ("bank points" means Credit Card Rewards, "fuel" means Gas Rewards). |
| Program Name | e.g. Hilton Honors, AAdvantage, Amex Membership Rewards | Matched to the registry by code, by a common name ("Chase", "Bonvoy", "Mileage Plan") or by similar words. An unmatched name becomes a custom program. |
| Account Owner | The person's name | |
| Household Member | A name, or a relationship: Me, Spouse, Child, Parent, Business Partner | When one of these two columns holds a relationship, it sets the relationship of a member created by the import. |
| Account Number | | **Only the last 4 characters are kept.** The full number is never stored from an import. |
| Status Tier | e.g. Diamond | |
| Points Balance | `250,000`, `310k`, or money (`$12.34`) for cash programs | Cash programs (Walmart Cash, Target Circle, Walgreens Cash, CVS ExtraBucks, Shell and BPme savings) keep the balance in cents. |
| Point Value (CPP) | `1.5`, `1.5¢` or `$0.015` | Sets this account's own valuation and overrides the program's planning value. |
| Estimated Value | Points × CPP | A formula in the workbook; the import ignores it and recomputes it. |
| Last Updated | | |
| Expiration Date | The date the program shows | Overrides PointWise's prediction for this account. |
| Status Expiration | | |
| Active | Yes / No | **No** keeps the account for history but leaves it out of totals and alerts. |

A row whose program is a cash-back site PointWise knows (Rakuten, TopCashback and so on) becomes a **cash-back balance**, not a loyalty account.

### Certificates

| Column | Notes |
|---|---|
| Owner | |
| Program | Matched to the registry when possible |
| Certificate Type | Sets the category. "Free night", "anniversary night", "Cat 1-4" and "35K" mean **Free night**. "Companion" means **Companion**. "Upgrade" and "suite" mean **Upgrade**. "TravelBank", "voucher" and "flight credit" mean **Travel credit**. Anything else, such as a club access award, is **Other**. A "35K/50K" in the name sets the point cap, and "Cat 1-4" is kept as the subtype. |
| Quantity | 1–99 |
| Issue Date, Expiration Date | The expiration date may not be before the issue date. |
| Estimated Value | The value of the **whole row**. For a travel credit it is the credit's cash value. |
| Restrictions | Free text; rules PointWise understands are parsed. |
| Status | Available, Reserved, Used, Expired. "Booked" and "held" mean Reserved; "redeemed" means Used. A Reserved certificate still counts as unused and still gets expiry alerts. |
| Notes | |

### Elite Status

| Column | Notes |
|---|---|
| Owner, Program, Status Level | Required. The status kind (airline, hotel, rental car, cruise, card) comes from the program and level names. |
| Earned Date, Expiration Date | |
| Lifetime Status | Yes / No. A lifetime status never expires and gets no alerts. |
| Progress to Next Level | `45/60 nights`, `30,000 of 50,000 PQP` or `75%` |
| Estimated Value | Yearly value of the status |
| Benefits | Separated by `;`, `,` or new lines |

### Cashback

| Column | Notes |
|---|---|
| Owner, Merchant | The merchant must be a cash-back site PointWise knows. Other rows are listed as skipped, with a note to add them as a Merchant Rewards program instead. |
| Balance, Pending, Lifetime Earned | Money |
| Expiration Date | |

### Expiration Dashboard

This sheet holds formulas only, and they recalculate from `TODAY()` every time the file is opened:
- certificates expiring in **0–30, 31–60, 61–90 and 91–180 days** (count and value; unused certificates only);
- **Points Expiring**: program, owner, balance, expiration date, days left and estimated lost value, for every row of Loyalty_Programs.

Colour rules on this sheet and on every expiration column: **grey** expired · **red** under 30 days · **orange** 30–90 · **yellow** 90–180 · **green** healthy. The web page uses the same bands (`domain/loyalty-expiry-dashboard.ts`).

### Dropdown options
This sheet holds the lists behind the drop-downs: program types, certificate statuses, household relationships and Yes/No.

## 2. Import rules

- **Headers are found by name**, anywhere in the first 25 rows, so title rows above them are fine. Every column except the required ones may be missing.
- **Which sheet is which:** a sheet named after one of the four is read as that one when its columns fit. Otherwise (a single Google Sheet tab, a CSV) the sheet goes to the kind whose columns match the most headers.
- **Several sheets in one CSV:** add a `Sheet` column (Loyalty_Programs, Certificates, Elite Status, Cashback) and put every row in one file.
- **Owners:** "Me", "Self", or the owner's own name means the account owner. A new name becomes a household member (this needs Pro), and their relationship comes from any row that states one.
- **Duplicates.** Each row is marked:
  - **NEW** when the household does not have it yet.
  - **UPDATE** when it does, with different values.
  - **DUPLICATE** when it is the same, or repeats an earlier row in the same file. Duplicates are not applied.

  How rows are matched:
  - Accounts by owner + program, and by last 4 digits when both sides have them.
  - Certificates by owner + name + expiration date.
  - Status by owner + program, where the newest row is the current one.
  - Cash back by owner + site.
- **Validation:** a missing program or certificate type, a negative or impossible balance, a quantity outside 1–99, an expiry before the issue date and a negative value are **errors**, and the row is not imported. A date that is not a date, an unknown status or progress that cannot be read are **warnings**: the value is left out and the row is imported.
- **Provenance:** balances go through the same loyalty funnel as every other source (`LoyaltyIngestService.apply`), with source *manual*, because a spreadsheet is what the member typed. An imported number therefore never silently replaces a fresher one read from a program email; that case goes to the conflict queue.
- **Committing:** rows are applied one at a time. A row that fails is reported in the result, and the rest still go in. A job can be committed once.

## 3. Google Sheets

Paste the sheet's link. PointWise accepts only `https://docs.google.com/spreadsheets/d/…` links:
- a sheet shared as **"Anyone with the link can view"**, read through its CSV export of that tab;
- **File → Share → Publish to the web → CSV**.

The server fetches that one URL, follows redirects only between Google's own hosts, stops at 10 seconds or 5 MB, and never logs the link. There is no Google account connection and no API key, so it costs nothing. A private sheet answers with a sign-in page, and PointWise says so. For a private sheet, use **File → Download → Microsoft Excel (.xlsx)** and upload the file.

## 4. Where the spec's tables live

The requirements named four tables. They are existing PointWise models, extended rather than duplicated (migration `20270101000000_loyalty_tracker`):

| Spec table | PointWise model | Added in this change |
|---|---|---|
| `loyalty_programs` (household, owner, type, name, account number, status, balance, expiration, value, last sync) | `LoyaltyAccount` (+ `LoyaltyProgram` / `RewardCurrency` registry) | `active`; program kinds `GAS`, `ENTERTAINMENT`, `MERCHANT`; 17 merchant, gas, entertainment and rental programs in the registry. The account number is stored encrypted with its last 4 shown; `refreshedAt` and the provenance fields record the last sync. |
| `loyalty_status` | `EliteStatus` | `earnedAt`, `lifetime` |
| `loyalty_certificates` | `LoyaltyCertificate` | categories `TRAVEL_CREDIT` and `OTHER`; status `RESERVED`; `valueCents` (a credit's cash value) |
| `cashback_accounts` | `UserCashbackAccount` | `balanceCents`, `pendingCents`, `lifetimeCents`, `expiresAt`, `balanceUpdatedAt`, `balanceSource` |
| Household relationships | `Profile.relationship` | `BUSINESS_PARTNER` (Me, Spouse, Child and Parent already existed). Authorized users stay `WalletCard.cardholder`; business accounts stay `Profile.hasBusiness`. |

`backend/prisma/schema.prisma` is now the canonical schema. `npm run prisma:sync` copies it to `database/schema.prisma`; before this change it copied the older file the other way.

## 5. What uses the tracker data

| Feature | Where |
|---|---|
| Household Loyalty Summary: bank programs, airlines, hotels, others, certificates, cash back, by member | `GET /loyalty/summary`; Loyalty overview, Loyalty → Hotels and Bank Rewards |
| Expiration dashboard with 30 / 60 / 90 / 180-day buckets, colours, priority score, value lost and a suggestion for each item | `GET /loyalty/expiration-dashboard`; Certificates → Expirations |
| Certificates by kind, with reserve and mark-used | Certificates → Free Nights / Companion / Upgrades / Travel Credits |
| Cash-back balances | `GET/PUT /loyalty/cashback`; Loyalty → Shopping Programs |
| Redemption planner ("family trip to Hawaii") | `POST /loyalty/redemption-plan`, AI tool `plan_redemption`, search; Planning |
| Expiration protection: daily alerts for points, certificates, travel credits, status, memberships and cash back, each with value at stake and priority | `scan-loyalty-expirations` job |
| Chief of Staff: travel credits expiring, cash back to cash out, certificates to use, transfers a saved trip needs | `domain/cos-extra.ts` |
| Value Created: lifetime, this year, this month, household and per member | `GET /analytics/value-created`; Analytics → Value Created; Chief of Staff `valueCreatedThisYearCents` |
| Search: "Which free nights expire in 90 days?", "How many Hilton points do we have?", "Show all airline balances", "Show all family loyalty accounts", "Which certificates should be used first?" | `domain/query-understanding.ts`, `search-router.ts`, `answer-compose.ts`; memberships, cash back and travel credits are now indexed |
