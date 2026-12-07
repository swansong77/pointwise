# Loyalty Membership Tracker

_Date: 2026-11-29, v2 layout 2026-12-04, v5 layout 2026-12-04, v5 + settings and Trips 2026-12-07 · Related: [loyalty-automation-architecture.md](loyalty-automation-architecture.md), [excel-import-design.md](excel-import-design.md)_

The Loyalty Membership Tracker covers points, elite status, certificates, travel credits, cash back and merchant rewards for every household member. It is the loyalty counterpart of the Credit Card Benefits Tracker workbook. PointWise imports it from Excel, CSV or a Google Sheet, and exports it with the same columns, so a file can go out, be edited and come back.

| | Where |
|---|---|
| Download the empty tracker | **Import → Loyalty Membership Tracker → Download the empty tracker** (`GET /api/v1/imports/loyalty/template.xlsx`, public, no data and no household names) |
| Export your tracker | **Export my tracker** (`GET /api/v1/loyalty/export.xlsx`), in the same ten-tab layout, or one tab as CSV (`GET /api/v1/loyalty/export.csv?sheet=programs\|certificates\|credits\|status\|cashback\|trips`) |
| Import | Upload a file (`POST /api/v1/imports/loyalty`) or paste a Google Sheets link (`POST /api/v1/imports/loyalty/sheet-url`). Either one makes a **preview**; nothing changes until **Import these rows** (`POST /api/v1/imports/loyalty/:id/commit`). |

## 1. Workbook layout

The workbook (v5) has ten tabs. The import reads the six data tabs and quietly skips the four helper tabs:

| Tab | Read by the import |
|---|---|
| Summary | No: totals for Me, Spouse, Children and the household, and one row per child ("By child"), from `COUNTIFS`/`SUMIFS` over the data tabs |
| Loyalty_Programs | Yes |
| Certificates | Yes |
| Credits | Yes |
| Elite Status | Yes |
| Cashback | Yes |
| Trips | Yes (added 2026-12-07): Owner, Kind (Flight, Hotel, Car, Train, Cruise, Other), Provider, Trip, From, To, Origin, Destination, Confirmation (last 4), Points Used, Cash Paid, Notes. A row needs Trip and From. Only the last 4 characters of a confirmation are kept, and a trip already in Trips (same person, trip and start date) is a duplicate. |
| Expiration Dashboard | No: formulas only |
| Dropdown options | No: the lists behind the drop-downs |
| Dependent lists | No: program → tiers, certificate types and credit types; account owner → household member |

A tab with any other name is reported as skipped. A file with none of the data tabs is an error. The empty template and the export are built by the same code (`backend/src/loyalty/loyalty-workbook.ts`), so an exported file imports back as duplicates. Yellow cells are the ones to fill in. Each data tab is formatted, with its formulas and drop-downs, for 500 rows or more (Loyalty_Programs rows 2–512, the others rows 2–501). Rows whose identifying cells are empty are not rows: the import ignores them without a word. Those cells are Program Name on Loyalty_Programs, Program + Certificate Type on Certificates, Program + Credit Type on Credits, Program + Status Level on Elite Status, and Merchant on Cashback.

### Loyalty_Programs

| Column | Meaning | Notes |
|---|---|---|
| Program Type | Airline, Hotel, Credit Card Rewards, Cashback, Merchant Rewards, Dining Program, Cruise Line, Rental Car, Shopping Portal, Gas Rewards, Entertainment Rewards, Other | Drop-down. Free text is mapped too ("bank points" means Credit Card Rewards, "fuel" means Gas Rewards). |
| Program Name | e.g. Hilton Honors, AAdvantage, Amex Membership Rewards | Matched to the registry by code, by a common name ("Chase", "Bonvoy", "Mileage Plan") or by similar words. An unmatched name becomes a custom program. |
| Account Owner | The person's name | Each child has their own name here, with Household Member "Child". In the export, the drop-down takes only the household's names. |
| Household Member | A relationship: Me, Spouse, Partner, Child, Parent, Business Partner, Other | Pairs the name with a role. The other tabs name people by role (Owner = "Spouse"), so "Sam" / Spouse here and "Spouse" there are the same person. A role several people share (three children) is named by the person's name on the other tabs instead. The drop-down follows the Account Owner (Dependent lists J:K). |
| Account Number | `XY012345`, `987654321z` | **Only the last 4 characters are kept, as written** (`2345`, `321z`). The full number is never stored from an import. A sign-in e-mail typed here is not an account number: nothing is kept, and the row's preview line says so (it is not listed as a problem in the file). The column is formatted as a whole number so long numbers do not turn into `1.23E+11`. |
| Status Tier | e.g. Diamond | |
| Points Balance | `250,000`, `310k`, or money (`$12.34`) for cash programs | Cash programs (Walmart Cash, Target Circle, Walgreens Cash, CVS ExtraBucks, Shell and BPme savings) keep the balance in cents. |
| Point Value (CPP) | `1.5`, `1.5¢` or `$0.015` | Sets this account's own valuation and overrides the program's planning value. |
| Estimated Value | Points × CPP | A formula in the workbook; the import ignores it and recomputes it. |
| Last Updated | | |
| Expiration Date | The date the program shows | Overrides PointWise's prediction for this account. |
| Status Expiration | | |
| Active | Yes / No | **No** keeps the account for history but leaves it out of totals and alerts. |
| Last Activity | Date | Kept as the account's last activity (feeds the expiry prediction). |
| Expiry Months | 12, 18, 24, 36, 48, 60, 120 | With Last Activity, the workbook fills Expiration Date (`EDATE`). |
| Expiry Rule, Cards / Notes | Free text | Kept together as the account's notes. |
| Credit Balance ($) | Formula | The available credits on the Credits tab for this person and program. Not imported (the Credits tab is). |
| Total Value (points + credit) | Formula | Estimated Value + Credit Balance. Not imported. |

A row whose program is a cash-back site PointWise knows (Rakuten, TopCashback and so on) becomes a **cash-back balance**, not a loyalty account.

A row with Program Type **Membership** becomes a **membership** (Loyalty → Status & Memberships), not a points account. So does a row of type Other or blank whose name says what it is. Its type comes from the name:

| Name | Membership type |
|---|---|
| Global Entry, TSA PreCheck, NEXUS, SENTRI | that program |
| Passport, U.S. Passport, Korean Passport… | Passport |
| CLEAR, Priority Pass, DragonPass | that program |
| A club or lounge (United Club, Admirals Club) | Airline club |
| A hotel name | Hotel membership |
| Anything else (Costco Executive) | Other, with the name as written |

The membership keeps the name, the person, the last 4 of Account Number (its member number), Expiration Date and the notes. Points Balance and Point Value stay blank. A row matches a membership of the same person, type and name, or the person's only one of that type ("U.S. Passport" for "Passport"). A different expiry is an update. If an earlier import put the membership on Loyalty programs as a 0-point custom program of the same name and person, importing it again moves it: the membership is created and that account is removed. The export writes memberships back as Membership rows.

### Loyalty_Programs: the edit form's settings (columns T–W, added 2026-12-07)

| Column | Values | On import |
|---|---|---|
| T Archived | Yes / No | Sets Archived; blank leaves it as it is |
| U Don't Expire | Yes / No | Sets Don't expire; blank leaves it as it is |
| V Updating | Background, Manual only, Don't update | Background updating on, off, or Don't update; blank leaves it as it is |
| W Goal (points) | a number | The account's goal |

**Expiry Months (O) and Expiry Rule (P)** now carry the account's own expiry rule (the expiration rules engine).
- **Export:** only an account's own rule is written, never the program's. An activity rule fills Expiry Months, so Expiration Date can be worked out from Last Activity.
- **Import:** these rules are understood: never expires; while the card is open; N months (or years) after earning; N months of inactivity. Expiry Months on its own means months without activity. Such a rule becomes the account's rule instead of a note; any other text stays in the notes, as before.

### Certificates

| Column | Notes |
|---|---|
| Owner | Me, Spouse, Child, or a person's name (each child's, when there is more than one) |
| Program | Matched to the registry when possible |
| Certificate Type | Sets the category. "Free night", "anniversary night", "Cat 1-4" and "35K" mean **Free night**. "Companion" means **Companion**. "Upgrade" and "suite" mean **Upgrade**. "TravelBank", "voucher" and "flight credit" mean **Travel credit**. Anything else, such as a club access award, is **Other**. A "35K/50K" in the name sets the point cap, and "Cat 1-4" is kept as the subtype. |
| Quantity | 0–99. **0** means none held yet (a card's yearly night not issued): the row is listed as skipped and nothing is imported. |
| Issue Date, Expiration Date | The expiration date may not be before the issue date. |
| Estimated Value | The value of the **whole row**. For a travel credit it is the credit's cash value. |
| Restrictions | Free text; rules PointWise understands are parsed. |
| Status | Available, Reserved, Used, Expired. "Booked" and "held" mean Reserved; "redeemed" means Used. A Reserved certificate still counts as unused and still gets expiry alerts. |
| Notes | |

### Credits

Travel and statement credits with a cash value: TravelBank cash, Southwest Travel Funds, a card's travel or hotel credit. Each one is kept as a **travel credit** (the same record as one added on the Certificates page), valued at its balance.

| Column | Notes |
|---|---|
| Owner, Program, Credit Type | Program + Credit Type identify the row. The Credit Type drop-down follows the Program (Dependent lists M:N). |
| Balance ($) | Money. Blank means not known yet ($0). |
| Expiration Date | Days left (column K) counts down from it. |
| Status | Available, Reserved, Used, Expired |
| Source / Card | The card or benefit it comes from. Two credits of one type from two cards (TravelBank cash from two United cards) are two credits. Kept as the credit's subtype. |
| Annual Value ($), Resets | Kept in the credit's terms ("Resets: Calendar year. Annual value: $100.00"). |
| Last Updated, Days left | Not imported (Days left is a formula). |
| Notes | Kept in the credit's terms. |

A certificate or credit whose program is not in the registry keeps the program's name as written (`LoyaltyCertificate.programName`, migration `20270108000000_certificate_program_name`), so the export writes it back.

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
| Owner, Merchant | A cash-back site PointWise knows (Rakuten, TopCashback…) becomes that site's cash-back balance. Anything else, such as a card's cash back (Discover it, Blue Cash Everyday), becomes a **cash balance account** of that name, valued at 1¢ per cent. |
| Balance, Pending, Lifetime Earned | Money |
| Expiration Date | |

### Expiration Dashboard

This sheet holds formulas only, and they recalculate from `TODAY()` every time the file is opened:
- certificates expiring in **0–30, 31–60, 61–90 and 91–180 days** (count and value; unused certificates only);
- **Points Expiring**: program, owner, balance, expiration date, days left and estimated lost value, for every row of Loyalty_Programs.

Colour rules on this sheet and on every expiration column: **grey** expired · **red** under 30 days · **orange** 30–90 · **yellow** 90–180 · **green** healthy. The web page uses the same bands (`domain/loyalty-expiry-dashboard.ts`).

### Dropdown options and Dependent lists
These two tabs hold the lists behind the drop-downs:
- **Dropdown options:** program types, certificate statuses, household relationships, Yes/No, account owners, owners, program names, status tiers, point values, months, certificate types, cash-back merchants and credit types.
- **Dependent lists:** which names go with which type or program, so a drop-down offers only what fits its row.

The reference lists are public program facts (`backend/src/loyalty/tracker-lists.ts`). The household's names are the only personal part of these tabs:
- **In the template:** the Account Owner list (Dropdown options F), Account Owner → Household Member (Dependent lists J:K) and the "By child" names on Summary are empty, with notes to type the names in. The Owner list (Dropdown options G) is Me, Spouse and Child.
- **In the export:** they hold the household's own members. The Owner list adds each child's name when there is more than one.

### Summary

Columns: one per person with a role of their own ("Alex (Me)", "Sam (Spouse)"), **Children**, then **Household** (the template's are Me, Spouse, Children). A column counts the Loyalty_Programs rows whose Household Member is its role, and the other tabs' rows whose Owner is that role or, for Children, "Child" or a name listed under By child. Below the totals by program type, **By child** has one row per child (at least three): programs tracked, points value, cash back + available certificates and credits, and the total, by the child's name (Account Owner on Loyalty_Programs, Owner elsewhere).

### The template is built, not stored

The empty tracker is generated by the same code as the export, from the public lists in `tracker-lists.ts`, so it holds no household data and no file metadata (author, folder) from anyone's copy. It follows the v5 layout, with these deliberate differences from a member's own v5 copy:
- no household names (Account Owner list, Dependent lists J:K, By child);
- Account Owner is a strict drop-down only once names are listed (an empty strict list would refuse everything);
- the Credits expiry colours follow the credit's Status (F), not Resets (I);
- the By child rows total cash back, certificates and credits under a heading, and Total value adds them;
- Elite Status keeps its date formats, and its drop-downs cover rows 2–501 like the other tabs;
- the Expiration Dashboard lists every Loyalty_Programs row (2–512).

## 2. Import rules

- **Headers are found by name**, anywhere in the first 25 rows, so title rows above them are fine. Every column except the required ones may be missing.
- **Which sheet is which:** the four helper tabs are skipped first (Dependent lists has a Program and a Credit Type column, and is not the Credits tab). A sheet named after one of the five data tabs is read as that one when its columns fit. Otherwise (a single Google Sheet tab, a CSV) the sheet goes to the kind whose columns match the most headers.
- **Several sheets in one CSV:** add a `Sheet` column (Loyalty_Programs, Certificates, Credits, Elite Status, Cashback) and put every row in one file.
- **Row numbers** in the preview are the spreadsheet's own (row 2 is the first row under the header), per tab.
- **Owners** (`ownerResolver` in `domain/loyalty-import.ts`). Every tab's owner is resolved to one household member:
  - "Me", "Self", or the primary member's own name means the primary member, whatever name Loyalty_Programs gives them.
  - A role on its own ("Spouse" on Certificates) means the one person the file pairs with that role ("Sam" / Spouse on Loyalty_Programs). Failing that, it means the one household member with that role.
  - A new name with a role a household has one of (spouse, partner) is the member who already has that role. So is a new name with another role (a child) when the file names one person with that role and the household has exactly one.
  - Two children are never merged, and neither are two "Other" people.
  - A role that fits several people ("Child" in a family with three children) is **an error on that row**, naming who it could be ("Jo, Max or Lee"), so it never becomes a new member called "Child". Write the person's name instead.
  - A name that is still unknown becomes a household member (this needs Pro), with the relationship its rows state.
- **Duplicates.** Each row is marked:
  - **NEW** when the household does not have it yet.
  - **UPDATE** when it does, with different values.
  - **DUPLICATE** when it is the same, or repeats an earlier row in the same file. Duplicates are not applied.

  How rows are matched:
  - Accounts by owner + program (its registry code, so two names for one program are one) + last 4. Two different programs on consecutive rows are never duplicates.
  - Certificates by owner + program + certificate type + expiration date. Two that differ only in their restrictions (an anniversary night from each of two cards) are two certificates. Each row matches one tracked certificate, so editing a certificate's restrictions later does not make a second one.
  - Credits by owner + program + credit type + source card. A changed balance, status or date is an update.
  - Status by owner + program, where the newest row is the current one.
  - Cash back by owner + site.
- **Validation:** a row with only part of its identifier (a program without a credit type or status level, a certificate type missing where a program is given), a negative or impossible balance, a quantity outside 0–99, an expiry before the issue date and a negative value are **errors**, and the row is not imported. A date that is not a date, an unknown status or progress that cannot be read are **warnings**: the value is left out and the row is imported.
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
| Household Loyalty Summary: bank programs, airlines, hotels, others, certificates, program credits (their own line, never part of certificates), cash back, by member | `GET /loyalty/summary`; Loyalty overview, Loyalty → Hotels and Bank Rewards |
| Program credits: each program's credits listed one by one (type, balance, yearly value and reset rule, expiry, member, source card), with the program's points value beside them, never added into it. Filter by member; add, edit, mark used or expired, delete | `GET/POST /loyalty/program-credits`, `PATCH/DELETE /loyalty/program-credits/:id`; Loyalty → Program credits |
| Expiration dashboard with 30 / 60 / 90 / 180-day buckets, colours, priority score, value lost and a suggestion for each item | `GET /loyalty/expiration-dashboard`; Certificates → Expirations |
| Certificates by kind, with reserve and mark-used | Certificates → Free Nights / Companion / Upgrades / Travel Credits |
| Cash-back balances | `GET/PUT /loyalty/cashback`; Loyalty → Shopping Programs |
| Redemption planner ("family trip to Hawaii") | `POST /loyalty/redemption-plan`, AI tool `plan_redemption`, search; Planning |
| Expiration protection: daily alerts for points, certificates, travel credits, status, memberships and cash back, each with value at stake and priority | `scan-loyalty-expirations` job |
| Chief of Staff: travel credits expiring, cash back to cash out, certificates to use, transfers a saved trip needs | `domain/cos-extra.ts` |
| Value Created: lifetime, this year, this month, household and per member | `GET /analytics/value-created`; Analytics → Value Created; Chief of Staff `valueCreatedThisYearCents` |
| Search: "Which free nights expire in 90 days?", "How many Hilton points do we have?", "Show all airline balances", "Show all family loyalty accounts", "Which certificates should be used first?" | `domain/query-understanding.ts`, `search-router.ts`, `answer-compose.ts`; memberships, cash back and travel credits are now indexed |
