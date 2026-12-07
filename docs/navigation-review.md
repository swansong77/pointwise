# Navigation review

_Date: 2026-11-29 · Companion to [information-architecture-review.md](information-architecture-review.md)_

## 1. Problem

Before this change, the PointWise sidebar (`frontend/src/lib/nav.ts`) was a flat list:

| | Before |
|---|---|
| Sidebar links (member) | **32** |
| Sidebar links (admin) | **38** (32 + 6) |
| Grouping | none: `/offers/*` had 10 separate entries and `/benefits/*` had 3 |
| Duplicates | "Cash-back sites" appeared twice; 🧭 was used for 3 different pages, 🔎/👪/✈️ twice each |
| Mobile | a hamburger that opened all 32 links as a drop-down, plus a floating search button |
| Home | `/dashboard` (stats and best card per category); Chief of Staff was a separate page |
| Unreachable from the menu | `/notifications`; Action Center (a panel inside Chief of Staff) |

On a 1440×900 screen the list needed to be scrolled. On a phone it covered the whole screen. Related features sat far apart: Offers, Offer Inventory and Plan a Purchase were 9 links away from Wallet, and Loyalty was another 10 below.

## 2. Research

What we looked at and the pattern we took from each. Sources checked in this review are linked; the rest is from general product knowledge and is marked *(not re-verified)*.

| Product | Navigation pattern | What PointWise takes from it |
|---|---|---|
| **Linear** | A personal block at the top (Inbox, My issues), then workspace and teams. Favorites can be pinned. ⌘K reaches every page and action. A 2026 refresh dimmed the sidebar so the content stands out ([guide](https://linear.app/enablement/guides/navigating-linear), [2026 UI refresh](https://linear.app/changelog/2026-03-12-ui-refresh)). | Home holds the personal "what needs me" pages. Search is a first-class way to navigate. The sidebar stays quiet. |
| **ClickUp 4.0** | A global icon bar plus a Home sidebar (Inbox, My tasks), with Spaces behind "More". Users criticised items repeated in two sidebars ([global navigation](https://help.clickup.com/hc/en-us/articles/32050886697495-What-is-Global-Navigation), [feedback](https://feedback.clickup.com/feature-requests/p/uiux-keep-navigation-simple-and-standard)). | One sidebar only, with **no page listed in two places** (Chief of Staff and Action Center sit only under Home). |
| **Monarch Money** | Five tabs at the bottom on iPhone, everything else in a side menu; the web sidebar works when collapsed; navigation can be customised ([new mobile navigation](https://www.monarchmoney.com/new-mobile-navigation)). | A **5-item bottom bar** with "More" for the rest. Customisation is a later option (§8). |
| **Copilot Money** | The Dashboard is the fixed home tab (To Review, budgets, upcoming); the other tabs can be reordered ([dashboard tab](https://help.copilot.money/en/articles/6045480-dashboard-tab-overview)). | The home page is a briefing of what needs attention, not a menu. |
| **AwardWallet** | Balances and a trip timeline as separate top-level areas; Trips opens straight to the timeline ([timeline](https://awardwallet.com/blog/track-travel-plans-awardwallet-timeline)). | Loyalty (balances) and Planning (trips) are separate sections. |
| **Notion** *(not re-verified)* | A sidebar of a few top-level areas with nested pages opened in place; quick find. | Show sections only; detail lives inside the section. |
| **Arc** *(not re-verified)* | A minimal sidebar and a command bar as the main way to get around. | Search is the main entry point and is always one key away. |
| **Wealthfront / Empower** *(not re-verified)* | Few top tabs (overview, accounts, planning); the detail is inside each one. | Each section has an overview dashboard before the detail. |
| **CardPointers** (our reference app; see `docs/features.md`) | Bottom tabs on iOS (wallet, offers and so on); offers grouped and filtered inside the Offers tab. | Offers sub-pages become sub-tabs under one Offers tab. |

**Patterns we adopted**
1. **Sections, not pages, in the sidebar.** Every sidebar entry is one of 9 functional areas.
2. **Contextual top tabs.** Inside a section, its pages appear as tabs. A busy tab (Offers, Benefits) has a second row of sub-links that appears only while that tab is open.
3. **A hub dashboard first.** Each new section opens on an overview with numbers, alerts, recommended actions, quick actions, health and recent activity, depending on what that section has data for.
4. **Search as the main entry point.** ⌘K / Ctrl+K on desktop and the bottom-bar Search on phones. Page results show which section they are in, so search also teaches the layout. Suggestions are shown when the bar opens empty.
5. **A briefing as home.** `/dashboard` now opens with the Chief of Staff's priorities.
6. **A mobile bottom bar** (Home, Search, Actions, Copilot, More), with tab strips that scroll sideways and snap.
7. **No duplicate entries.** Each page has exactly one home section.

## 3. The new navigation

### Sidebar (9 items, down from 32 for members and 38 for admins: **−72% / −76%**)

| # | Section | Opens | Top tabs (sub-links) |
|---|---|---|---|
| 1 | 🏠 **Home** | `/dashboard` | Today · Action Center · Chief of Staff · Notifications |
| 2 | 💳 **Cards & Benefits** | `/cards` (hub) | Overview · Wallet · Portfolio · Benefits (All · Audit · Reconcile) · Offers (My offers · Inventory · Expirations · Savings · Automation · Market · Intelligence · Merchants) · Credits* · Annual Fees* · Applications · 5/24 · Spending |
| 3 | ✈️ **Loyalty** | `/loyalty` | Accounts · Overview · Programs & Balances · Program Credits · Status & Memberships · Transfer Bonuses · Sync & Imports (see [Loyalty](#loyalty-one-level)) |
| 4 | 🎟️ **Certificates** | `/certificates` (hub) | Overview · Free Nights · Companion · Upgrades · Travel Credits · Expirations · Redemption Opportunities |
| 5 | 🗺️ **Planning** | `/planning` (hub) | Overview · Shopping Planner · Travel Planner · Award Planner · Goals* · Opportunities* · Nearby · Calculator |
| 6 | 📈 **Analytics** | `/analytics` (hub) | Overview · Value Created · Household* · Offers* · Rewards* · Spending* · Forecasting* |
| 7 | 🧭 **AI Copilot** | `/copilot` | Copilot · AI Chat · Recommendations* · Reports* · Agent Center* · Search History |
| 8 | 👪 **Household** | `/household` | Members · Shared Offers · Family Dashboard* · Permissions* |
| 9 | ⚙️ **Settings** (pinned to the bottom of the sidebar) | `/settings` | Settings · Import · Integrations* · Sync Status · Brand Logos · _admins also see:_ Admin · AI & MCP · Card Data · Cash-back Admin · System Health · Backup |

\* A coming-soon page. It says what it will do and links to the existing pages that already cover part of it, so it's never a dead end. Tabs for these pages carry a small "soon" marker.

**How the proposed layout was adjusted**
- *Chief of Staff* and *Action Center* were proposed under both Home and AI Copilot. They live **only in Home**: ClickUp users complained about exactly this kind of repetition, and Home is where "what do I do next" belongs.
- *Admin* became **Settings** in the sidebar, because most people only need settings. The admin pages appear as extra Settings tabs for administrators only. *Audit Logs* is a panel on `/admin`, and *System Health* is `/admin/ops`.
- *Applications* is the existing Next Card page.
- *Merchants* moved under Offers.
- *Nearby* and *Calculator* went to Planning, because they help decide what to use for a purchase.

### Settings at the foot of the sidebar
On wide screens the sidebar is sticky and as tall as the window: the eight working sections are at the top (scrolling on their own if the window is short) and **Settings** sits at the bottom under a divider (`SectionSidebar`, `FOOTER_SECTIONS`). The same applies to a household member's own sidebar (My settings at the bottom). The phone keeps its bottom bar and More sheet unchanged.

<a id="loyalty-one-level"></a>
### Loyalty: one level (December 2026)
Loyalty used to show two menus at once: the section tabs and, under them, the Loyalty page's own 13-tab row. Seven of those overlapped: Overview and Loyalty dashboard, Airlines/Points Balances and Miles/Points, Elite Status and Status & memberships, Transfer Bonuses twice, and Certificates, Household and Award travel, which are other sections. Now the section tabs are the only menu, and the page shows the view `?tab=` names (`lib/loyalty-nav.ts`).

| Old (menu) | Old address | Now |
|---|---|---|
| Overview · Loyalty dashboard | `/loyalty` | **Overview**: summary, health, valuation (`#valuation`), expirations (`#expirations`) and points per member (`#by-member`) on one page |
| Asset valuation · Expirations · Household | `?tab=valuation` / `expirations` / `household` | Overview, at that part |
| Points Balances · Points | `?tab=points` | **Programs & Balances** `?tab=programs` |
| Airlines · Miles | `?tab=miles` | Programs & Balances, `&type=airlines` |
| Hotels · Bank Rewards · Program Directory | `/loyalty/hotels`, `/bank-rewards`, `/directory` | Programs & Balances, `&type=hotels` / `bank` / `directory` (server redirect) |
| Shopping Programs | `/cashback` | its own page, under Programs & Balances (and linked from its filter) |
| Program credits | `?tab=credits` | **Program Credits** |
| Elite Status · Status & memberships | `?tab=status` | **Status & Memberships** |
| Transfer Bonuses (twice) | `?tab=transfers` | **Transfer Bonuses** |
| Refresh health · Imports & conflicts | `?tab=refresh` / `imports` | **Sync & Imports** `?tab=sync` |
| Certificates | `?tab=certificates` | the **Certificates** section (`/certificates`); its lists can now delete a certificate too |
| Award travel | `?tab=award` | unchanged address, reached from **Planning → Award Planner** |

Each view has its own header (`LOYALTY_HEADERS` in `lib/loyalty-nav.ts`: Loyalty Overview, Programs & Balances, Program Credits, Status & Memberships, Transfer Bonuses, Sync & Imports, Award Planner); nothing above the views is shared except the section tabs. The type filter (All · Airlines · Hotels · Bank rewards · Other programs · Program directory · Shopping programs ↗) is part of Programs & Balances only: a filter on one list, not a second menu. Old `?tab=` values are sent to their new place by the page; the three old sub-pages redirect on the server. Search still finds "Hotel programs", "Bank rewards", "Asset valuation" and the rest (`SEARCH_ALIASES` in `lib/nav.ts`), and backend search links go straight to the new addresses.

### Addresses did not change
Sections group existing routes in `lib/nav.ts`; no page moved (Loyalty's old sub-pages and `?tab=` values redirect, above). Backend notification and search links (for example `/loyalty`, `/offers/inventory`, `/chief-of-staff#fees`), bookmarks and test visits all still work. `?tab=` is new and optional; it was added to `/loyalty` and `/offers/automation` so they can be linked to directly.

### Mobile
- **Bottom bar** (`md:hidden`): 🏠 Home · 🔍 Search · ⚡ Actions · 🧭 Copilot · ☰ More. More opens a sheet with all 9 sections; Esc or a tap outside closes it.
- **Tabs**: the same section tabs scroll sideways with scroll snap, and the active tab scrolls into view.
- The hamburger is now used only by household members signed in as themselves, whose list is short. The floating search button was removed because the bottom bar has Search; the header search icon stays.

## 4. Personas: their top tasks, clicks before and after

The count starts from Home with nothing expanded. "Before" includes the scrolling the 32-item list needed. Every task can also be done with ⌘K plus a search term.

| Persona | Top task | Before | After |
|---|---|---|---|
| New user | Find a card | Wallet (1 click, 6th of 32 links) | Cards & Benefits → Wallet (2), or ⌘K "CSR" |
| New user | See what to do today | Dashboard, then Chief of Staff (2) | **0**: it's the home page |
| Credit card optimizer | Find an offer | Offers (1, after scrolling) | Cards & Benefits → Offers (2), or ⌘K "Chase Offers" |
| Credit card optimizer | Check 5/24 | 5/24 (1, after scrolling) | Cards & Benefits → 5/24 (2) |
| Travel rewards user | Find a certificate | Loyalty Assets → Certificates tab (2, after scrolling) | Certificates (1) |
| Travel rewards user | Review points balances | Loyalty Assets → Points tab (2) | Loyalty → Points Balances (2) |
| Travel rewards user | Plan a trip | Travel (1) | Planning → Travel Planner (2) |
| Power user | Plan a purchase | Plan a Purchase (1, 26th of 32 links) | Planning → Shopping Planner (2) |
| Everyone | Check what's expiring | Expirations, then the Loyalty expirations tab, then Chief of Staff (3 pages) | Action Center (1 tab from Home, 1 tap on a phone) |
| Household manager | Manage members | Household (1) | Household (1) |
| AI Copilot user | Ask AI for advice | Assistant (1) | AI Copilot → AI Chat (2), Copilot on the phone bar (1), or ⌘K |

Some single tasks now take one more click than before (1 → 2). In exchange, the sidebar never scrolls, related pages are together, and search plus Home cover the most common tasks in 0–1 steps.

## 5. Success criteria and how they're checked

| Criterion | Check |
|---|---|
| ≥ 60% fewer sidebar items | `frontend/test/nav.test.ts` checks that there are exactly 9 sections (32 → 9) |
| Every page has a home section; no broken links | `nav.test.ts` checks every `page.tsx` route against `locate()`, and every nav link against an existing route |
| Coming-soon pages are documented | `nav.test.ts` checks that every stub tab has a `STUBS` entry and that there are no orphans |
| Search labels are unambiguous | `nav.test.ts` checks that page search labels are unique |
| Top tasks in ≤ 2 clicks | Playwright `navigation.spec.ts` PW-NAV-02 (desktop and Pixel 7) |
| Action Center reachable in one step | PW-NAV-03 |
| Mobile bottom bar works | PW-NAV-07 (Pixel 7), `frontend/test/section-nav.test.tsx` |
| Accessibility | PW-NAV-06 and smoke PW-SMK-02 run axe on every hub; tabs are `<nav>` links with `aria-current` |

## 6. Implementation map

| Piece | File |
|---|---|
| Section model, `locate()`, `allPages()`, `sectionLabel()` | `frontend/src/lib/nav.ts` |
| Sidebar, section tabs, bottom bar, More sheet | `frontend/src/components/section-nav.tsx` |
| Shell wiring | `frontend/src/components/app-shell.tsx` |
| Hub template | `frontend/src/components/section-hub.tsx` |
| Coming-soon page and its texts | `frontend/src/components/stub-page.tsx`, `frontend/src/lib/stubs.ts` |
| `?tab=` sync | `frontend/src/lib/use-tab-param.ts` (Loyalty, Offer Automation) |
| Hubs | `app/(app)/{cards,certificates,planning,analytics,action-center}/page.tsx` |
| Home briefing | `app/(app)/dashboard/page.tsx` with `ChiefCenter brief` from `components/chief-center.tsx` |
| Search page results with section badges and starter suggestions | `frontend/src/components/command-bar.tsx` |
| Route protection | `frontend/src/middleware.ts`; `/chief-of-staff`, `/copilot` and `/search` were not protected before and now are |

## 7. Adding a page

1. Create the route under `app/(app)/`.
2. Add it as a tab (or a child of a tab) of exactly one section in `SECTIONS`. Give it a `searchLabel` if the tab label alone would be ambiguous in search.
3. `nav.test.ts` fails if the route has no section or the link points nowhere.

## 8. Later

- A collapsible, icon-only sidebar (Monarch, Linear).
- Letting users choose the bottom-bar items and their order (Monarch, Copilot).
- Filling in the coming-soon pages; [information-architecture-review.md](information-architecture-review.md) §5 lists them with the data each one needs.
- Swipe between tabs on phones; today the tab strip scrolls sideways.
