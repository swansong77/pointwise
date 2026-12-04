# Balance refresh: how AwardWallet does it, and how PointWise reads each bank

This note supports the browser extension's **Refresh**, the recipe `method` field, and the program rules' `refresh` (ADR-031). The pages were read on 2026-12-03. Every claim about another company links its source; where a page said nothing, this note says so.

## What prompted it

A member tried AwardWallet's American Express update. The app opened its own browser, filled the saved sign-in, the member completed two-factor, and the points balance was read. PointWise Sync does the same flow with an opt-in saved sign-in, but American Express refused its automated browser on 2026-11-30 (`loyaltysync/recipes/AMEX_MR.json`, `benefitsync/recipes/AMEX.json`). So did Hyatt (HTTP 429) and, with "Access Denied", PayPal, Kohl's, Best Western, Choice, LifeMiles and Alliant (`docs/sync-provider-review.md`).

## What AwardWallet publishes

- **The model.** From [awardwallet.com/faqs](https://awardwallet.com/faqs): "AwardWallet is designed to track your award program balances by logging on, on your behalf, to websites that have your balance information."
- **Passwords.**
  - The same page says there are "advantages of storing your passwords in our database, for example we would be able to automatically check your balances for you".
  - It also says: "We also give you the ability to store your passwords locally on your computer in a cookie."
  - On encryption, it says loyalty passwords are "encrypted with 1024 RSA key", and local ones use "Rijndael (similar to AES), 256 bit".
- **Failures.** The FAQ says that after repeated failures "we mark that account as "disabled" automatically".
- **Not found:**
  - a page explaining how Amex, or other programs that block servers, are updated;
  - a list of programs that update only through the mobile app;
  - how verification codes are handled during a refresh;
  - a current browser extension. The FAQ mentions only an old Internet Explorer extension.

  The in-app browser behavior is the member's own observation, and is consistent with the update running on the member's device rather than on AwardWallet's servers. AwardWallet does not document it.
- **Pages that failed:**
  - [awardwallet.com/faq](https://awardwallet.com/faq) returned 404; the FAQ is at `/faqs`.
  - [awardwallet.com/supported-programs](https://awardwallet.com/supported-programs) returned a template with no list.

**What PointWise takes from this:** a site sees an ordinary browser when the browser is ordinary. PointWise's equivalent is the member's own Chrome with the PointWise extension:
- their own sessions;
- their own password manager filling the sign-in;
- the member doing two-factor;
- the extension reading the page once they are signed in.

PointWise does not make its automated browser imitate an ordinary one.

## The four bank programs

| Program | Terms on automated access | Official API for the points balance | PointWise Sync (automated browser) | Method | Extension Refresh |
|---|---|---|---|---|---|
| American Express Membership Rewards | Not read: the [website rules page](https://www.americanexpress.com/us/legal-disclosures/website-rules-and-regulations.html) failed to load ("Header overflow"). Check before relying on it. | None found | **Refused** sign-in, 2026-11-30 | `extension` | **Automatic, on your click** (you confirm the terms note first) |
| Chase Ultimate Rewards | **Forbidden.** [Chase terms of use](https://www.chase.com/digital/resources/terms-of-use), "Unauthorized entry and use": "use of agents, including AI agents or agentic AI, robots, spiders, scripts, services, software" | None found | Not run (prohibited) | `manual` | **By hand only**: open the page yourself, then Capture this page |
| Citi ThankYou | Not read: [citi.com](https://www.citi.com/) returned an empty page, and the guessed terms PDF returned 404. Check before relying on it. | None found | Not tested yet | `agent` (test with you present) | **Automatic, on your click** (you confirm the terms note first) |
| Capital One Miles | **Reported forbidden, to verify word for word.** [Online banking terms](https://www.capitalone.com/legal/corporate/terms), section 17.4(g), from a summary of the page: "any robot, spider, other automatic device, or manual process to monitor or copy the Service" without written permission. The [website terms](https://www.capitalone.com/digital/terms-conditions/) say "Unauthorized use of the Site is prohibited." | None found (no rewards-balance API on the pages read) | Not run | `manual` | **By hand only** (until the clause is checked) |

**Capital One:** the reported clause also names a "manual process to … copy the Service". Read it yourself before capturing Capital One pages at all. E-mail statements are the cautious route.

## The method rule (all providers)

| Situation | Method | How it is read |
|---|---|---|
| The site accepts PointWise Sync (Hilton, verified) | `agent` | PointWise Sync, on its schedule, with your saved sign-in if you allowed it; you do two-factor when asked |
| The site refuses automated browsers (Amex; Hyatt, PayPal and others once confirmed) | `extension` | Refresh in the extension, on your click, in your own browser |
| The terms forbid automated access (Chase; Capital One pending) | `manual` | You open the page and click Capture this page, or e-mail statements and alerts |
| Unknown | `agent`, off until the owner turns it on after reading the terms note | Test once with you present; a refusal moves it to `extension` |

These are enforced in code:
- **The governor** skips `extension` and `manual` providers even when turned on.
- **The admin API** refuses to turn them on.
- **The extension** refreshes only programs whose rule says `refresh.auto: true`.

## Still open

- Read the American Express and Citi terms directly, in a browser, and record the clause here.
- Check Capital One's section 17.4 word for word.
- Calibrate the balance labels (`balanceLabels` in `backend/src/domain/loyalty-email.ts`) against one real capture of each account page. Personal values are replaced before any sample is kept.
- Test Citi once with PointWise Sync, with you present. Record the result here and in the recipe.
- Citi's points page address is not known. The first guess (`/US/ag/rewards-summary`) showed "page … does not exist" on 2026-12-04; the same guess is still in `loyaltysync/recipes/CITI_TYP.json`. Refresh now starts at `https://online.citi.com/` and, after one **Capture this page** on the right page, uses that page (the extension keeps it, without the query).
