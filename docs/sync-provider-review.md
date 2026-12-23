# Sync provider review (2026-11-30)

Every real program LoyaltySync and BenefitSync can read was checked on its **public sign-in page only**: one page load
per program, no account, nothing typed, in a throwaway browser profile. A real Chrome window (the way PointWise Sync
runs a program "in your own browser") and a headless browser (the way a service runs a "headless" program) were both
tried. An account read (balance, status, credits, offers) needs the member signed in, so it is checked with
`bash sync.sh test <PROVIDER>` by someone who has the account.

Nothing here works around a site's protection: where a site refuses automated browsers, the recipe stops and backs off.

## Results

| Program | Code | Engine | Real Chrome | Headless | What was fixed or found |
|---|---|---|---|---|---|
| American Airlines AAdvantage | AA_AADVANTAGE | your browser | fields found | blocked (403) | the "Log in" button is a custom `adc-button` element |
| Alaska Atmos Rewards (Mileage Plan) | AS_MILEAGEPLAN | your browser | fields found | fields found | an invisible CAPTCHA on the page was taken for a real one; renamed (Mileage Plan is now Atmos Rewards) |
| JetBlue TrueBlue | B6_TRUEBLUE | your browser | fields found | fields found | — |
| Delta SkyMiles | DL_SKYMILES | your browser | fields found | blocked | — |
| Hilton Honors | HH_HONORS | your browser | fields found; **account read verified** (balance and status) | blocked (403) | — |
| IHG One Rewards | IHG_ONE | your browser | fields found | blocked (403) | — |
| Marriott Bonvoy | MAR_BONVOY | your browser | fields found | fields found | the username field ("Email or Member Number") was not matched |
| Rakuten | RAKUTEN | headless | fields found | fields found | — |
| TopCashback | TOPCASHBACK | **your browser** (was headless) | fields found, visible CAPTCHA | blocked (403) | a visible reCAPTCHA on sign-in, so it now runs where the member completes it; the site search button was being clicked instead of "Log in" |
| United MileagePlus | UA_MILEAGEPLUS | your browser | **no form** | connection dropped | sign-in is a pop-up behind a "Sign in" button: record it with `bash sync.sh teach UA_MILEAGEPLUS` |
| Southwest Rapid Rewards | WN_RAPIDREWARDS | your browser | fields found | fields found | — |
| World of Hyatt | WOH_HYATT | your browser | **throttled (429)** | blocked (403) | refuses automated browsers; expect it to stop and back off |
| American Express | AMEX | your browser | fields found; **sign-in refused** | fields found | accepts no sign-in from an automated browser, filled in or typed by the member: use the PointWise Cards extension in your normal browser |
| Bank of America | BOA | your browser | fields found | blocked (403) | the sign-in button is not a submit button; a hidden field matched the username |
| Capital One | CAPITAL_ONE | your browser | fields found | fields found | — |
| Chase | CHASE | your browser | not checked | — | terms forbid automation: stays off |
| Citi | CITI | your browser | fields found | fields found | the sign-in address redirects to the home page, where the form is; its "Sign On" button is not a submit button |
| Wells Fargo | WELLS_FARGO | your browser | fields found | fields found | its "Sign on" button is not a submit button |

"Blocked" in the headless column is why most programs run in your own browser.

## Engine fixes that apply to every recipe

- **Sign-in selectors with fallbacks.** A selector may list alternatives separated by `||`, tried in order; the first
  with a *visible* match wins. The generic sign-in button is now: the submit button inside the password's own form, else
  a button labelled "Sign in", "Log in", "Sign on" or "Log on", else any submit button. Before, the first submit button
  on the page was clicked, which on some sites is the site search.
- **Visible elements only** for filling and clicking (pages keep hidden copies of fields and buttons).
- **CAPTCHA only when it is on screen.** A real browser reports whether a CAPTCHA is visible; an invisible one that
  some sign-in pages always carry no longer stops a run.
- **Identity checks count as verification** ("verify your identity", "confirm it's you", "security code"), and in your
  own browser the window stays where the site left it after the sign-in is filled in, so the member can finish it.
- **A new connection keeps its program's schedule.** A connection that had never read anything counted as a dormant
  member and its first scheduled run was set weeks away. PointWise now also tells both services daily when each
  connected household last used it (`sync-member-activity`, a date only), so only a really dormant household syncs less.

## Programs and banks added on 2026-12-01

Starter recipes for every other program and bank in the catalogs: 59 loyalty programs (LoyaltySync) and 33 banks and card issuers (BenefitSync). Each sign-in page was checked once in a real Chrome window, public page only, nothing typed. Account pages and the value selectors are best guesses until `bash sync.sh test <CODE>` runs on a real account; `bash sync.sh teach <CODE>` fixes what it cannot read. All run in your own browser and start off.

The bank points programs (Chase Ultimate Rewards, Amex Membership Rewards, Citi ThankYou, Capital One Miles, Bank of America and Wells Fargo Rewards) sign in the same way as their bank's recipe. BenefitSync recipes for the new banks read cards only; adding merchant offers stays with the six banks that had recipes.


### LoyaltySync

| Program | Code | Sign-in page (2026-12-01) |
|---|---|---|
| Accor Live Limitless | ACCOR_ALL | sign-in opens from a button: sign in yourself, or `teach` it |
| Air Canada Aeroplan | AC_AEROPLAN | sign-in opens from a button: sign in yourself, or `teach` it |
| AMC Stubs | AMC_STUBS | sign-in opens from a button: sign in yourself, or `teach` it |
| American Express Membership Rewards | AMEX_MR | fields found; Amex refused automated sign-in on 2026-11-30 |
| ANA Mileage Club | NH_ANA | sign-in opens from a button: sign in yourself, or `teach` it |
| Avianca LifeMiles | AV_LIFEMILES | refused automated browsers (Access Denied) |
| Avis Preferred | AVIS_PREFERRED | fields found (username first, then password) |
| Bank of America Rewards | BOA_POINTS | fields found |
| Best Western Rewards | BW_REWARDS | refused automated browsers (Access Denied) |
| Bilt Rewards | BILT_POINTS | sign-in opens from a button: sign in yourself, or `teach` it |
| BPme Rewards | BPME_REWARDS | sign-in opens from a button: sign in yourself, or `teach` it |
| British Airways Executive Club | BA_AVIOS | fields found, visible CAPTCHA (you complete it) |
| Caesars Rewards | CAESARS_REWARDS | fields found |
| Capital One Miles | C1_MILES | fields found |
| Capital One Shopping | CAPONE_SHOPPING | emailed sign-in link, no password |
| Cathay Asia Miles | CX_ASIAMILES | sign-in opens from a button: sign in yourself, or `teach` it |
| Chase Ultimate Rewards | CHASE_UR | terms forbid automation: stays off |
| Chipotle Rewards | CHIPOTLE_REWARDS | sign-in opens from a button: sign in yourself, or `teach` it |
| Choice Privileges | CHOICE_PRIV | refused automated browsers (Access Denied) |
| Citi ThankYou Rewards | CITI_TYP | fields found |
| CVS ExtraCare | CVS_EXTRACARE | fields found (username first, then password) |
| Dunkin' Rewards | DUNKIN_REWARDS | sign-in opens from a button: sign in yourself, or `teach` it |
| Emirates Skywards | EK_SKYWARDS | fields found |
| Enterprise Plus | ENTERPRISE_PLUS | sign-in opens from a button; visible CAPTCHA |
| Etihad Guest | EY_GUEST | fields found |
| Flying Blue (Air France-KLM) | AF_FLYINGBLUE | sign-in opens from a button: sign in yourself, or `teach` it |
| Frontier Miles | F9_FRONTIER | sign-in opens from a button: sign in yourself, or `teach` it |
| HawaiianMiles | HA_HAWAIIANMILES | did not load in time |
| Hertz Gold Plus Rewards | HERTZ | sign-in opens from a button: sign in yourself, or `teach` it |
| Ibotta | IBOTTA | fields found, visible CAPTCHA (you complete it) |
| Kohl's Rewards | KOHLS_REWARDS | refused automated browsers (Access Denied) |
| Kroger Rewards | KROGER_REWARDS | fields found |
| Lufthansa Miles & More | LH_MILESMORE | fields found (username first, then password) |
| MGM Rewards | MGM_REWARDS | fields found (username first, then password) |
| My Best Buy | BESTBUY_MYBBY | fields found (username first, then password) |
| MyPanera | PANERA_MYPANERA | did not load in time |
| National Emerald Club | NATIONAL | fields found, visible CAPTCHA (you complete it) |
| Nordstrom Nordy Club | NORDY_CLUB | fields found |
| PayPal Rewards | PAYPAL_REWARDS | refused automated browsers (Access Denied) |
| PenFed Rewards | PENFED_POINTS | fields found |
| Qatar Privilege Club | QR_PRIVILEGE | fields found |
| Radisson Rewards | RADISSON_REWARDS | fields found |
| Regal Crown Club | REGAL_CROWN | sign-in opens from a button: sign in yourself, or `teach` it |
| RetailMeNot | RETAILMENOT | fields found (username first, then password) |
| Sephora Beauty Insider | SEPHORA_BI | fields found |
| Shell Fuel Rewards | FUEL_REWARDS | sign-in opens from a button: sign in yourself, or `teach` it |
| Singapore KrisFlyer | SQ_KRISFLYER | sign-in opens from a button: sign in yourself, or `teach` it |
| Sonesta Travel Pass | SONESTA_TRAVELPASS | did not load in time |
| Spirit Free Spirit | NK_FREESPIRIT | site did not answer |
| Starbucks Rewards | STARBUCKS | fields found |
| Target Circle | TARGET_CIRCLE | sign-in opens from a button: sign in yourself, or `teach` it |
| Turkish Airlines Miles&Smiles | TK_MILESSMILES | sign-in opens from a button: sign in yourself, or `teach` it |
| U.S. Bank Rewards | USB_REWARDS | fields found |
| Ulta Beauty Rewards | ULTA_REWARDS | sign-in opens from a button: sign in yourself, or `teach` it |
| Virgin Atlantic Flying Club | VS_FLYINGCLUB | sign-in opens from a button: sign in yourself, or `teach` it |
| Walgreens myWalgreens | WALGREENS_CASH | fields found |
| Walmart Rewards | WALMART_REWARDS | fields found (username first, then password) |
| Wells Fargo Rewards | WF_REWARDS | fields found |
| Wyndham Rewards | WYN_REWARDS | fields found |

### BenefitSync

| Program | Code | Sign-in page (2026-12-01) |
|---|---|---|
| Alliant Credit Union | ALLIANT | refused automated browsers (Access Denied) |
| America First Credit Union | AMERICA_FIRST | fields found (username first, then password) |
| Barclays | BARCLAYS | fields found |
| BECU | BECU | fields found |
| Bilt | BILT | sign-in opens from a button: sign in yourself, or `teach` it |
| BMO | BMO | fields found |
| Bread Financial | BREAD | sign-in opens from a button: sign in yourself, or `teach` it |
| Citizens | CITIZENS | sign-in opens from a button: sign in yourself, or `teach` it |
| Digital Federal Credit Union | DCU | fields found |
| Discover | DISCOVER | fields found |
| Elan Financial Services | ELAN | fields found |
| Fifth Third | FIFTH_THIRD | fields found |
| First National Bank of Omaha | FNBO | sign-in opens from a button: sign in yourself, or `teach` it |
| First Tech Federal Credit Union | FIRST_TECH | fields found |
| Golden 1 Credit Union | GOLDEN1 | sign-in opens from a button: sign in yourself, or `teach` it |
| Goldman Sachs | GOLDMAN_SACHS | sign-in opens from a button: sign in yourself, or `teach` it |
| Huntington | HUNTINGTON | fields found |
| KeyBank | KEYBANK | fields found |
| Mountain America Credit Union | MOUNTAIN_AMERICA | sign-in opens from a button: sign in yourself, or `teach` it |
| Navy Federal Credit Union | NAVY_FEDERAL | fields found |
| PenFed Credit Union | PENFED | fields found |
| PNC | PNC | sign-in opens from a button: sign in yourself, or `teach` it |
| Randolph-Brooks Federal Credit Union | RBFCU | fields found |
| Regions | REGIONS | fields found (username first, then password) |
| Robinhood | ROBINHOOD | fields found |
| San Diego County Credit Union | SDCCU | fields found |
| SchoolsFirst Federal Credit Union | SCHOOLSFIRST | fields found |
| Security Service Federal Credit Union | SECURITY_SERVICE | fields found |
| State Employees’ Credit Union | SECU | sign-in opens from a button: sign in yourself, or `teach` it |
| Synchrony | SYNCHRONY | fields found |
| TD Bank | TD_BANK | fields found |
| Truist | TRUIST | fields found |
| U.S. Bank | US_BANK | fields found |

## Address check and recipe revision (2026-12-23)

The 222 sign-in and account addresses in the recipes were each requested once, signed out. No address left its program's
own hosts; 21 answered 404, and some sites refuse or drop such requests, which says nothing about the address.

- Replaced from links on the site itself: Alaska and HawaiianMiles (both `alaskaair.com/atmosrewards`), Rakuten, and the
  sign-in addresses of Bilt, RBFCU and SchoolsFirst.
- Still 404 when signed out: the account address of 16 programs (their recipe notes say so). The sync now reads the page
  the sign-in leads to.
- Every loyalty recipe has text fallbacks for its balance, and every program with tiers lists its own. Chipotle has no tiers,
  so its status page was removed. Certificates were added for Marriott, Hyatt, IHG, Delta, Alaska and HawaiianMiles.
- Bank recipes accept every common way of writing a card number and leave deposit and loan accounts out.

**No recipe became verified by this.** Only Hilton has been read with a real account. Run `bash sync.sh test <PROVIDER>` with
your own account, and `bash sync.sh teach <PROVIDER>` where a value is missing.
