# Information architecture review

_Date: 2026-11-29 · Companion to [navigation-review.md](navigation-review.md)_

This inventories every page in `frontend/src/app/(app)` as of this review, classifies it and assigns it to one section. Routes did not move; the mapping lives in `frontend/src/lib/nav.ts`, and `frontend/test/nav.test.ts` keeps it complete.

**Classes:** **P** primary (a section hub) · **S** secondary (a tab) · **D** detail view · **U** utility · **A** admin · **AI** AI page · **R** report.

## 1. Inventory and mapping

### Pages that were in the old sidebar (32 + 6 admin)

| Old sidebar label | Route | Class | Section → tab |
|---|---|---|---|
| Dashboard | `/dashboard` | P | Home → Today (now the Chief of Staff briefing) |
| Chief of Staff | `/chief-of-staff` | AI | Home → Chief of Staff |
| Copilot | `/copilot` | AI / P | AI Copilot → Copilot (hub) |
| Assistant | `/assistant` | AI | AI Copilot → AI Chat |
| Search History | `/search` | U | AI Copilot → Search History |
| Wallet | `/wallet` | S | Cards & Benefits → Wallet |
| Portfolio | `/portfolio` | S / R | Cards & Benefits → Portfolio |
| Benefits | `/benefits` | S | Cards & Benefits → Benefits |
| Benefit Audit | `/benefits/audit` | S / R | Cards & Benefits → Benefits → Audit |
| Reconcile | `/benefits/reconciliation` | S | Cards & Benefits → Benefits → Reconcile |
| Spending | `/spending` | S | Cards & Benefits → Spending |
| 5/24 | `/five24` | S | Cards & Benefits → 5/24 |
| Next Card | `/next-card` | S | Cards & Benefits → Applications |
| Travel | `/travel` | S | Planning → Travel Planner |
| Household | `/household` | P | Household → Members |
| Import | `/import` | U | Settings → Import |
| Offers | `/offers` | S | Cards & Benefits → Offers → My offers |
| Offer Inventory | `/offers/inventory` | S | Cards & Benefits → Offers → Inventory |
| Expirations | `/offers/expirations` | S | Cards & Benefits → Offers → Expirations |
| Savings | `/offers/savings` | R | Cards & Benefits → Offers → Savings |
| Cash-back sites | `/cashback` | S | Loyalty → Shopping Programs |
| Household Offers | `/offers/household` | S | Household → Shared Offers |
| Offer Automation | `/offers/automation` | S | Cards & Benefits → Offers → Automation (its Sync tab is also Settings → Sync Status) |
| Offer Market | `/offers/market` | R | Cards & Benefits → Offers → Market |
| Offer Intelligence | `/offers/intel` | S | Cards & Benefits → Offers → Intelligence |
| Plan a Purchase | `/offers/plan` | S | Planning → Shopping Planner |
| Loyalty Assets | `/loyalty` | P | Loyalty → Overview |
| Nearby | `/nearby` | U | Planning → Nearby |
| Merchants | `/merchants` | S | Cards & Benefits → Offers → Merchants |
| Brand Logos | `/brands` | U | Settings → Brand Logos |
| Calculator | `/calculator` | U | Planning → Calculator |
| Settings | `/settings` | U | Settings → Settings |
| Admin | `/admin` | A | Settings → Admin (admins only; holds the Audit log) |
| AI & MCP | `/admin/ai` | A | Settings → AI & MCP |
| Card Data | `/admin/catalog` | A | Settings → Card Data |
| Cash-back sites (admin) | `/admin/cashback` | A | Settings → Cash-back Admin (no longer has the same name as the member page) |
| Operations | `/admin/ops` | A | Settings → System Health |
| Backup & Migration | `/admin/backup` | A | Settings → Backup |

### Pages that were not in the sidebar

| Route | Class | Now |
|---|---|---|
| `/notifications` | U | Home → Notifications (before, only the bell linked here) |
| `/wallet/[id]` | D | Inside Cards & Benefits → Wallet |
| `/merchants/[slug]` | D | Inside Cards & Benefits → Offers → Merchants |
| `/categories/[slug]` | D | Inside Cards & Benefits → Wallet |
| `/my`, `/my/*` | — | Unchanged. A household member signed in as themselves still gets a short flat list (`MEMBER_NAV`) |

### Views inside pages (kept, now linkable)

| Page | In-page views | Change |
|---|---|---|
| `/loyalty` | 12 tabs: overview, miles, points, transfers, certificates, status, expirations, valuation, household, award, refresh, imports | The open tab is in `?tab=`. Airlines (miles), Points Balances, Elite Status (status), Transfer Bonuses and Award Planner (award) link straight to it |
| `/offers/automation` | Offer Inbox, Offer History, Savings Dashboard, Sync Dashboard, Accounts, Rules & Mode | The open view is in `?tab=`; Settings → Sync Status opens `?tab=sync` |
| `/chief-of-staff` | Jump links: command, recovery, fees, governance, roadmap, life, household, board | Unchanged (the backend links to these anchors) |
| `/offers/intel` | Opportunities, Missed, Activation, Inventory & import, Audit trail | Unchanged |
| Chief of Staff "Action Center" panel | — | Taken out into `ActionCenterPanel`; it's now also its own page at `/action-center` |

## 2. New pages

| Route | Class | What it shows (today) |
|---|---|---|
| `/cards` | P | The Cards & Benefits hub: card, offer and savings totals; expiring offers and at-risk bonuses; upcoming annual fees; 5/24 and bonus health |
| `/certificates` | P | The Certificates hub: counts by kind, potential value, what's expiring, and the top redemption opportunities (from `/loyalty/certificates`) |
| `/planning` | P | The Planning hub: future purchases and planned spend (from `/offers/intel/planned`) |
| `/analytics` | P / R | The Analytics hub: saved, credits, missed and 30-day spend (from `/offers/intel/savings` and `/spending/summary`), plus savings by month |
| `/action-center` | P | Value and points at risk, the Action Center grouped by when to act, and shortcuts by kind (expiring offers, certificates and points, unused benefits, applications, travel, shopping, high-value tasks) |

## 3. Coming-soon pages (stubs)

Each one says what it will do and links to existing pages; the text is in `frontend/src/lib/stubs.ts`.

| Route | Section | Data it will need |
|---|---|---|
| `/cards/credits` | Cards & Benefits | Benefit periods and usage; partly in Benefits and Reconcile |
| `/cards/annual-fees` | Cards & Benefits | Renewals (`/dashboard`) and the fee review (`ChiefFees`) |
| `/planning/goals`, `/planning/opportunities` | Planning | Copilot goals; offer intel opportunities |
| `/analytics/{household,offers,rewards,spending,forecasting}` | Analytics | Savings, spending, valuation and forecast endpoints, and a value-created score |
| `/copilot/{recommendations,reports,agents}` | AI Copilot | Chief actions, briefings and board report, automation job status |
| `/household/dashboard`, `/household/permissions` | Household | `ChiefHousehold` and member visibility settings |
| `/settings/integrations` | Settings | Import sources and sync status |

## 4. Duplicates removed

| Before | After |
|---|---|
| "Cash-back sites" as both a member page and an admin page with the same label | The member page is "Shopping Programs" (Loyalty); the admin one is "Cash-back Admin" |
| 🧭 used for Copilot, Next Card and Plan a Purchase | Icons now belong to sections only; each section has a unique icon |
| Offers sub-pages as 10 separate sidebar entries | One Offers tab with sub-links |
| Benefits, Benefit Audit and Reconcile as 3 entries | One Benefits tab with sub-links |
| Chief of Staff and Action Center proposed under both Home and AI Copilot | Home only |
| Household Offers under both Offers and Household | Household → Shared Offers only |

## 5. Gaps left on purpose

- **Upcoming travel on Home.** There is no trip itinerary model yet (award trips are saved searches), so Home doesn't show one. Planning → Award Planner covers it for now.
- **Agents.** The only agent configuration is the admin AI "Assistants" tab. A user-facing Agent Center is a stub.
- **Analytics sub-reports.** Only the hub has real numbers. The sub-reports are stubs until the backend analytics module exposes them.
- **Audit Logs as its own tab.** It's a panel on `/admin`, so it isn't separately linkable yet.

## 6. Update (2026-11-29): Loyalty Membership Tracker

These coming-soon pages are now real ([loyalty-tracker-spreadsheet.md](loyalty-tracker-spreadsheet.md)):

| Route | What it shows |
|---|---|
| `/loyalty/hotels`, `/loyalty/bank-rewards` | Household hotel points and bank points by program, with each member's share |
| `/loyalty/directory` | Every program and bank currency, with its expiry policy and planning value |
| `/certificates/{free-nights,companion,upgrades,travel-credits}` | Certificates of one kind: reserve, mark used, add |
| `/certificates/expirations` | The expiration dashboard (30 / 60 / 90 / 180 days, colour bands) |
| `/certificates/opportunities` | Where each certificate is worth the most, the most urgent first |
| `/analytics/value-created` | Value Created: lifetime, this year, this month, household and per member |

Also new on existing pages: the household summary on the Loyalty overview, cash-back balances on Shopping Programs, the redemption planner on Planning, and the tracker import and export on Import.


## 7. Update (2026-11-29): LoyaltySync

`/settings/integrations` is no longer a coming-soon page. It lists LoyaltySync connections (state, notices and "Act on it" links, Sync now, Resume and Disconnect) and starts new ones on LoyaltySync's own consent page. When LoyaltySync is not configured, it says so and points to the other sources. See [loyaltysync-architecture.md](loyaltysync-architecture.md).
