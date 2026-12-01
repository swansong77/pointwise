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
| American Express | AMEX | your browser | fields found; **sign-in refused** | fields found | accepts no sign-in from an automated browser, filled in or typed by the member: use the PointWise Offers extension in your normal browser |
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
