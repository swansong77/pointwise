# AwardWallet parity spec (Phase 1)

Date: 2026-12-06. Method: REA on the signed-in AwardWallet account list (local CDP Chrome), field names and types only. No values, names, numbers or e-mail addresses were kept. 

## A. AwardWallet system design (from REA)

**How the page gets its data.**
- The account list makes no data call: its accounts arrive embedded in the page HTML as one JSON object, about 155 KB for 4 accounts.
- Live updates go over Centrifugo channels: a loyalty-updates channel and a mailbox-status channel.
- The browser extension's state is the page's `browserExt` object: `accounts`, `totals`, `state`, and `onProviderReady`, `onComplete` and `onError` callbacks.

**The embedded object:**
- `accounts[]`, the account rows. Their fields are below.
- `kinds[]`: `ID`, `order`, `name`, `items`. These are the category sections: Credit Cards, Airlines, Hotels…
- `agents[]`: `ID`, `order`, `name`, `owner`, `shareable`, `hidden`. These are the persons and connections.
- `user`: `awPlus`, `disabledExtension`, `forceExtensionV3`.
- `expiringWithinYear`: `nearestExpiring` (program, balance, cash value, sub-account) and `totalCashEquivalent`. This feeds the expiration strip.

### Account row fields

| Group | Fields |
|---|---|
| Identity | `ID`, `TableName`, `ProviderID`, `ProviderCode`, `ProviderName`, `DisplayName`, `DisplayNameFormated`, `Kind` (category), `isCustom`, `ManualCurrencyCode`, `FID` |
| Owner | `AccountOwner`, `FamilyMemberName`, `ConnectedAccount`, `IsShareable` |
| Balance | `Balance`, `BalanceRaw`, `TotalBalance` |
| Change | `LastChange`, `LastChangeRaw`, `LastChangeDate(Ts)`, `ChangeCount`, `ChangesConfirmed`, `ChangedText`, `ChangedOverPeriodPositive`, `TotalBalanceChange` |
| Cash value | `MileValue` (`approximate` and `awEstimate`, each with hint, value and raw), `USDCash`, `USDCashRaw`, `TotalUSDCash`, `TotalUSDCashChange` |
| State | `State` (number), `StateBar`, `ErrorCode`, `AccountStatus`, `StatusIndicators`, `ProgramMessage` (Type, Title, BeforeError, Error, Description, IsNeverUpdatedNoData, IsNeverUpdatedLoginAttention, IsExpiredTemporaryError), `Disabled` (don't update), `IsArchived` |
| Updating | `CanCheck`, `CheckInBrowser`, `BackgroundCheck`, `BackgroundCheckState`, `DisableBackgroundUpdating`, `BalanceWatchStartDate`, `UpdateDate(Ts)`, `SuccessCheckDateTs`, `LastUpdatedDateTs`, `LastDurationWithPlans`, `LastDurationWithoutPlans` |
| Credentials | `SavePassword` (server or local), `PasswordRequired`, `CanSavePassword`, `DisableClientPasswordAccess`, `AutoLogin`, `LoginURL`, `LoginFieldFirst`, `LoginFieldLast`, `PwnedTimes` |
| Permissions | `Access` (`read_password`, `read_number`, `read_balance`, `read_extproperties`, `edit`, `delete`, `autologin`, `autologinExtension(V3)`, `update`, `eligibleUpdate`, `oneUpdate`, `groupUpdate`, `editUpdate`, `tripsUpdate`) |
| Expiry | `ExpirationDate(Ts)`, `ExpirationKnown`, `ExpirationState(Type)`, `ExpirationMode(Type)`, `ExpirationDetails`, `ExpirationBlogPost` |
| Status | `EliteStatuses[]`, `EliteLevelsCount`, `Elitism`, `Rank`, `AllianceAlias`, `AllianceLevel`, `AllianceIcon` |
| Other | `CanReceiveEmail`, `DetectedCards`, `Complex`, `CustomFields`, `KeyWords`, `Goal` |

### Sub-account fields
`SubAccountsArray[]` holds one entry per sub-account: a card, a certificate, a credit or a score.

| Group | Fields |
|---|---|
| Identity | `SubAccountID`, `AccountID`, `DisplayName`, `Code`, `SubAccountCode`, `Kind`, `CreditCardID`, `HasDetectedCard`, `isCoupon`, `IsCashBackOnly`, `CashBackType`, `AnniversaryDate` |
| Visibility | `IsHidden` |
| Balance | `Balance`, `LastBalance`, `BalanceRaw`, `BalanceNoUnit`, `ChangeCount`, `LastChangeDate` |
| Expiry | `ExpirationDate(Ts)`, `ExpirationAutoSet`, `ExpirationKnown`, `ExpirationState(Type)`, `ExpirationLessThan6Months`, `ExpirationMasked`, `ExpirationWarning` |

**What the model shows:**
- **Account state** is a numeric `State`, plus flags: `Disabled`, `IsArchived`, `ChangesConfirmed` (the unconfirmed change), `ErrorCode` and `ProgramMessage` (error or needs action), `BackgroundCheckState`, `BalanceWatchStartDate`.
- **Unconfirmed change** is `ChangesConfirmed: false`, with `ChangedText` ("Updated from X to Y") and `TotalBalanceChange`.
- **Cash equivalent** comes from `MileValue`: the provider's approximate value and AwardWallet's estimate, per point.
- **Permissions** are per account (`Access`), which is how shared connections get read-only access.

**Client routes seen:**
- connections: `aw_user_connections`, `aw_user_family_edit`, `aw_invite_family`;
- coupons and documents (gift cards, vouchers): `aw_coupon_add`, `aw_coupon_edit`, `aw_document_add`;
- `aw_merchant_lookup*`, `aw_merchant_reverse_lookup*`;
- `aw_points_miles_values*`, `aw_points_miles_userset` (values per point, user overrides);
- `aw_timeline_milevalue_customset` (trips);
- `aw_usermailbox_oauth*` (mailbox scanning);
- `aw_award_flight_monitor`, `aw_hotelreward_*`, `aw_extension_install`, `aw_contactus_programsearch`.

## B. Feature parity matrix (AwardWallet → PointWise)

| Module | PointWise today | Gap → phase |
|---|---|---|
| Program catalog | About 80 programs across `program-catalog.ts`, `loyalty-email.ts`, `program-sites.generated.ts` and `seed/loyalty-registry.ts`. `LoyaltyKind` has no TRAIN; domains and aliases live in code only | One DB catalog with AwardWallet categories, domains, aliases, unit, value per point, expiry rule, tiers and sync modes → 2 |
| Add Award Program | A native select (`frontend/src/app/(app)/loyalty/page.tsx:168`) | Search, category tabs, popular programs, Manually Track → 2 |
| Account edit | Delete only, no edit form for the owner | The full edit form: owner, identifier, credential mode, expiry and Don't expire, the automation toggles, Discard/Save → 2 |
| Credentials | None in PointWise (Sync vault only) | An encrypted `ProgramCredential` (ADR-036): Sync handoff, extension auto-login, reveal after re-entering the password → 2 |
| States | `active` only. Observations can be PENDING or CONFLICT. SyncTarget statuses come from PR #81 | `archived`, `doNotUpdate`, `updateMode`. Unconfirmed change from observations, with OK and Confirm all → 2–3 |
| Sub-accounts | Certificates (`accountId`), statuses, memberships. Wallet cards are not linked to currencies | A parent→child view: cards under the currency, certificates and credits under the program, a score → 3 |
| Gift cards, vouchers | None | A manual-track coupon/voucher kind → 2 |
| Persons | Household members, added with name and relationship (Pro-gated). No shared filter | A Persons sidebar with ALL and counts, Add New Person (first, last, e-mail, invite), `MemberFilter` → 3 |
| Dashboard | `ul` rows, no table, no dark mode | Category → person → row table, status stripe, deltas, totals, Active/Archived, Portfolio Balance, dark-mode tokens → 3 |
| Expiry alerts | Engine, alerts and dashboards | A strip on the dashboard and a per-account Don't expire → 3 |
| Balance history | `LoyaltyEvent` and monthly snapshots | A per-account history drawer → 4 |
| Background updating, Balance Watch | SyncTarget and the orchestrator (PR #81) | Per-account toggles feeding SyncTarget → 4 |
| Trips | AwardTrip planner only | An itinerary model and parsing of confirmation mail → 4 |
| Card tools | Merchants, best card, spending list; analytics stubs | Spend Analysis, Merchant Lookup, Transaction Analyzer pages → 4 |
| Values per point | Per program, plus an account override. `UserValuation` is not used for loyalty | Value precedence account → user → program, with the AwardWallet estimate as a source → 2 |

## C. Decisions recorded for Phases 2–5
- **ADR-035 (to write):** copy AwardWallet's catalog data for self-hosted, non-redistributed use. This reverses the "no copying" rule. No logos or art.
- **ADR-036 (to write):** program passwords stored encrypted under a separate key. They may be used by PointWise Sync runs, by extension auto-login, and revealed after re-entering your PointWise password. This reverses ADR-019/031/034 for these uses. PointWise's server still never signs in itself; still no CAPTCHA solving and no Chase or Capital One automation.

## D. The program catalog (captured 2026-12-07)

**Source.** "Add Award Program to Track" (`/account/select-provider`, signed in) embeds AwardWallet's whole program list in the page (`window.providersData`): **592 programs**.

**Saved fields:**
- identity: `ProviderID`, `ProviderCode`, `Name`, `ShortName`, `ProgramName`, `DisplayName`;
- category: `Kind`;
- search: `KeyWords`, which usually include the program's own domains;
- `Corporate`, `Popularity`;
- how it can be updated: `CheckInBrowser`, `CheckInMobileBrowser`, `AIWebParsing`, and the broken flags for server and extension;
- `SuccessRateTotal`.

`Has` (how many accounts you hold) is personal and was not kept. The normalized list is in the scratchpad (`aw-capture/awardwallet-providers.json`) and becomes `backend/src/seed/awardwallet-catalog.json` in Phase 2.

**Categories** (AwardWallet's tabs and `Kind` numbers), with program counts:

| Category | Kind | Programs |
|---|---|---|
| Credit Cards | 6 | 34 |
| Airlines | 1 | 133 |
| Hotels | 2 | 75 |
| Rentals | 3 | 17 |
| Trains | 4 | 11 |
| Cruises | 10 | 15 |
| Shopping | 7 | 150 |
| Dining | 8 | 74 |
| Surveys | 9 | 20 |
| Parking | 12 | 8 |
| Activities | 13 | 21 |
| Other | 5 | 34 |

**The add page's three tabs:** *Automatically track award program*, *Manually track award program*, and *Manually track documents* (gift cards and coupons at `/coupon/add`, documents at `/document/add`). A "popular" grid shows 55 programs.

**Value per point.** AwardWallet publishes values as an open feed:
- the feed: `https://loyalty.awardwallet.com/v1/point-mile-values/list`;
- its spec: OpenAPI 3.1 at `/v1/point-mile-values/openapi-3.1.0.yml`.

The feed's own license: *"Use permitted with attribution to AwardWallet; link to source required."*

**Data:**
- 39 programs: Transferable Points 10, Airline Miles 19, Hotel Points 7, Bank Rewards 3;
- each has `average_value` (cents per point), regional and global values by cabin, and `bookings_sample_size`;
- `ETag` and `meta.data_hash` for caching.

**What PointWise does with it:**
- uses these values as a value source, showing *"Point and mile values are calculated and managed by AwardWallet"* with a link to awardwallet.com/point-mile-values wherever they appear;
- refreshes them weekly with conditional requests.

**Not captured:** per-program expiry rules and elite tiers. They exist only on each program's own add or learn pages (592 pages). Phase 2 keeps PointWise's own expiry policies (`seed/loyalty-registry.ts`) and tiers (`loyalty-email.ts`). It adds detail per program from AwardWallet's add page only for programs you actually track, so it never crawls all 592.

## E. The account edit form (field labels, captured)
- **Fields:**
  - Account Owner (select);
  - the program's own sign-in fields: User ID, a second field such as Country, Password, sometimes "Last 4 digits on your card";
  - **Don't expire**;
  - per-sub-account **hide** checkboxes;
  - **Auto-login**, **Enable "Balance Watch"**, **Background updating**, **Don't update this account**, **Archived Account**;
  - a Goal; Comment (optional);
  - the not-affiliated acknowledgement.
- **Balance Watch** also asks: Source of points, Transfer from, Region, Expected number of points, and Transfer requested (date). It watches for an expected transfer to arrive.
- **Sign-in fields vary by program:** `login`, `login2`, `login3` and `pass` are defined per program.

**For PointWise this means:**
- a per-program credential schema: field labels and kinds, seeded for the programs we know and generic otherwise;
- Balance Watch, which records an expected transfer (source, points, date) and checks more often until it arrives or 14 days pass.

## F. What Phase 2 starts with
1. **ADR-035** (catalog copy, with values used under AwardWallet's attribution license) and **ADR-036** (stored credentials).
2. **The catalog in the database:**
   - `LoyaltyProgram` gains `category` (AwardWallet's 12), `aliases[]`, `domains[]` (from keywords plus our recipes), `unit`, `awCode`, `awId`, `popularity`, `updateModes[]` and `credentialFields`.
   - It is seeded from the 592 programs, merged with PointWise's 4 sources.
   - Existing accounts are mapped by code, alias or name, with a dry-run report and no deletes.
3. **`ProgramValue`:** the value feed, plus valuation precedence account → user → AwardWallet → program default.
4. **The add-program dialog:** the three tabs, search over name, short name, program name and keywords, category chips, and a popular grid.
5. **The edit form** with the fields in E, and `ProgramCredential` under ADR-036.

## G. Phase 2 as built (2026-12-07)
| Piece | Where |
|---|---|
| Schema | Migration `20270117000000_aw_catalog_account_settings`:<br>- new kinds TRAIN, CARD_REWARDS, SURVEY, PARKING and ACTIVITY;<br>- catalog fields on `LoyaltyProgram` and `RewardCurrency` (`awId`, `awCode`, `aliases`, `domains`, `popularity`, `syncModes`, `awValueCents`);<br>- account settings (`archived`, `doNotExpire`, `backgroundUpdating`, `dontUpdate`, `autoLogin`, `credentialMode`, Balance Watch fields, `goalPoints`);<br>- new tables `ProgramCredential` and `CredentialAudit`. |
| Catalog import | `domain/aw-catalog.ts` (parsing, matching, search, value precedence); `loyalty/loyalty-catalog.service.ts`; `pointwise-admin catalog-import <file> [--apply]`, `catalog-map-accounts [--apply]`, `catalog-values [<file>]` |
| Values | Weekly `refresh-point-values` job (Mondays 04:15); attribution in the API (`attribution`) and in the dialog |
| Add a program | `GET /loyalty/catalog?q=&category=&limit=`. In the web app, `components/add-program.tsx` has three tabs: catalog search with category chips and the popular grid; manual tracking; gift cards and vouchers (which go to Certificates) |
| Edit form | `PATCH /loyalty/accounts/:id` (owner, settings, Balance Watch); page `/loyalty/accounts/[id]/edit` (`components/account-edit.tsx`) |
| Stored sign-ins | `GET/PUT/DELETE /loyalty/accounts/:id/credential`, `POST …/credential/reveal`, `GET …/credential/audit`; extension auto-login `GET /loyalty/ingest/credential/:accountId` (token scope `loyalty:autologin`) |
| Sync | Archived and Don't update accounts leave the sync status. Background updating and Balance Watch scheduling are Phase 4. |

A dry run of the 592-program capture against PointWise's registry:
- **34 programs and 9 bank currencies** link to existing rows;
- **549 programs** are added;
- **left unlinked:** AAdvantage (not in AwardWallet's catalog) and the generic "(other)" placeholders.

## H. Phase 3 as built (2026-12-07)
| Piece | Where |
|---|---|
| API | `GET /loyalty/dashboard/accounts?tab=active\|archived&profileId=` returns persons with counts, the portfolio balance, unconfirmed changes, the next 12 months' expiring value, groups (category, then person, then rows) and totals. `POST /loyalty/changes/confirm` takes `{ ids? }`: OK for one change, Confirm all without ids. |
| Rows | `domain/accounts-dashboard.ts`:<br>- **State:** OK, UNCONFIRMED, STALE, NEVER, DISABLED or ARCHIVED, with a colour stripe;<br>- **Account number:** last 4 only;<br>- **Unconfirmed change:** from → to with Δ;<br>- **Last change:** within 30 days;<br>- **Expiry:** no date when Don't expire is on;<br>- **Sub-accounts:** live certificates, current elite status, and the wallet cards that earn a bank's points (last 4 only). |
| Persons | `Profile.firstName` and `lastName` (migration `20270118000000_member_first_last_name`). `POST /household/members` takes `firstName` / `lastName`, and the nickname defaults to the first name. Add New Person can also send an invitation (the existing member invite). |
| Web app | The **Accounts** tab, the first Loyalty view (`/loyalty`; the overview of values and expirations is at `/loyalty?tab=overview`), `components/accounts-dashboard.tsx`, on PointWise's light theme only (no `dark:` styles, so the page never changes with the system's dark mode):<br>- **Header:** Active / Archived tabs with counts; the Portfolio balance card;<br>- **Persons:** a pill bar above the table (All plus each person, with counts), with + Add person and Manage at its end. There is no second sidebar;<br>- **Toolbar:** **+ Add a program ▾** (Add Award Program from the catalog, Manually Track Unlisted Program, Track Gift Card / Voucher / Certificate), Update all (dispatches every due account through its own channel, `POST /sync-status/refresh-stale`), Expand / Collapse all, **Tools ▾** (Spend Analysis, Merchant Lookup, Transaction Analyzer, Best Card for a Purchase, Transfer Partners & Bonuses, Trips & Bookings), filter;<br>- **Banners:** unconfirmed changes with Confirm all; the expiration strip;<br>- **Table:** full width, grouped by category and person, with expandable sub-accounts and a totals row; numbers use `tabular-nums`. Columns: Award program, Account (from 1280px; otherwise under the name), Status (from 640px; otherwise under the name), Balance (with the change underneath), Cash equivalent and Expire (from 768px; otherwise under the balance), Actions;<br>- **Update status per row:** a 4px stripe (green up to date, blue changed and waiting for OK, amber out of date, red failed or needs a sign-in or 2-step code, indigo updating, grey not updated yet, Don't update or archived) and a status badge with how long ago (`statusView`), plus a Fix link when the member must act. The state comes from the account's sync target (`SyncTarget`, key `loyalty:<id>`);<br>- **Balance sources** (edit form, "How PointWise gets the balance"): one optional live source (My browser (extension), Store sign-in on PointWise, or None), plus **Program e-mails** as a separate toggle; typing a balance is always allowed. The row's status cell names them ("Extension + e-mail", "Stored sign-in + e-mail", "E-mail", "By hand").<br>- **Actions per row:** ↻ Refresh runs exactly the account's sources (`POST /sync-status/loyalty/:accountId/retry`), one result line each: its PointWise Sync link (asked now, due or not; a link waiting for a code or sign-in says so); the member's mailbox when e-mails are on, with this account's real outcome ("Updated from e-mail (+1,250)", "An e-mail confirmed the balance", "No new e-mails for X since Dec 4", "No mailbox is connected…"); and an **Open {program}** link when the browser or a stored sign-in is the live source (the extension signs in with it when Auto-login is on). An account typed in by hand only opens its balance field instead; **Type it in** is offered on every row. While PointWise Sync runs, the row shows Updating… and the page polls every 4 s for up to 2 minutes. 🕒 History (the drawer), ✎ Edit. |
| Not changed | Overview stays the Loyalty landing page. Accounts sits next to it, so existing links and notifications still land where they did. |

## I. Phase 4 as built (2026-12-07)
| Piece | Where |
|---|---|
| Schema | Migration `20270119000000_sync_rules_itineraries`:<br>- account fields `watchBaseline`, `expiryPolicyType` and `expiryPolicyMonths`;<br>- an `Itinerary` table (kind, provider, dates, places, points, cash, confirmation last 4 only, source, evidence hash);<br>- a `LOYALTY_WATCH` notification. |
| Balance history | `GET /loyalty/accounts/:id/changes` returns balance events and every source's report with its outcome. A **History** drawer on each dashboard row shows the 12-month bars and the change log. |
| Update rules | `domain/sync-schedule.ts`:<br>- archived and Don't update accounts are never due;<br>- **Balance Watch** makes an account due every 4 hours;<br>- Background updating off means it is updated only when asked;<br>- otherwise the refresh schedule applies.<br>`refresh-status` (and so the sync orchestrator) uses these rules. |
| Balance Watch | Starting a watch records the current balance as a baseline. The hourly `check-balance-watch` job notifies and stops the watch when the balance reaches baseline + 95% of the expected points (any increase when no amount was given), or after 30 days without it. |
| Expiration rules engine | The rule order is Don't expire, then the account's own rule, then the program's. The **Expiry rule** field in the edit form shows the program's rule beside the override, and the account API returns `policy.origin` and `programPolicy`. `PUT /admin/loyalty/programs/:code/policy` corrects a program's or bank currency's rule, with its source; such a rule is marked verified. |
| Trips & bookings | `domain/itinerary-email.ts` reads flight, hotel, car, train and cruise confirmations. `GET/POST/PATCH/DELETE /trips` and `POST /trips/import/email` (the pasted text is read and discarded). Forwarded confirmations are captured from known senders: airlines and hotels (the existing loyalty senders) plus a short list of booking and rental sites. A message counts only if it has a confirmation code and is not a card alert, and it is saved once. The page is `/travel/trips` (Planning → Trips & Bookings), a month-by-month timeline with forms to add a trip or paste an e-mail. |
| Card tools | **Spend Analysis** (`/analytics/spending`) replaces the placeholder and shows spending by category and by card over 30 days, 90 days or a year. Merchant Lookup (`/merchants`), Transaction Analyzer (`/spending`) and Transfer partners (`/loyalty?tab=transfers`) were already pages and are linked from the dashboard sidebar. |
| Not done | Scraping per-program expiry rules from AwardWallet (ADR-035 keeps run time free of AwardWallet sessions). The Sync-run handoff of stored sign-ins to LoyaltySync stays at the service method (`LoyaltyCredentialsService.use(…, 'pointwise-sync')`), because the sync-platform side is a separate service. |

## J. Phase 5 as built (2026-12-07)
| Piece | Where |
|---|---|
| Extension auto-login | `extension/src/autologin.ts`. The side panel offers **Fill sign-in** for an account with Auto-login on and a stored sign-in; `/loyalty/ingest/context` marks those accounts. It fetches the sign-in with a `loyalty:autologin` token and fills it only on the program's own site over https. It fills the sign-in and password the way typing would, never presses Sign in, and drops the sign-in after use. Extension 0.5.0. |
| Tracker workbook | **Loyalty_Programs** gains columns T–W: Archived, Don't Expire, Updating (Background / Manual only / Don't update) and Goal (points). **Expiry Months / Expiry Rule** carry the account's own expiry rule both ways (only an account's own rule is exported). A new **Trips** tab, and `export.csv?sheet=trips`, are read back by the import: trips already in Trips are duplicates, and only the last 4 of a confirmation is kept. See [loyalty-tracker-spreadsheet.md](loyalty-tracker-spreadsheet.md). |
| Parity left as is | Per-program expiry rules from AwardWallet (not scraped; ADR-035). PointWise Sync's use of stored sign-ins (`LoyaltyCredentialsService.use(…, 'pointwise-sync')`) waits for the sync-platform service's side. AwardWallet's credit-score sub-account (PointWise keeps the self-reported credit band and never signs in to a bureau). |
