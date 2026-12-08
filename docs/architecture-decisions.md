# Architecture decisions (ADR log)

Format: Context · Options · Decision · Consequences · Status. Evidence and its status (verified / unverified) are in the linked research documents. Standing constraints: **free solutions only**, no card data to AI providers, no bank-credential automation, no real statement data in the repository.

---
## ADR-001 — Transaction import: email + PDF/CSV first, aggregator optional
- **Context:** no issuer exposes a consumer API (`bank-api-research.md`); aggregators are paid beyond a small trial (`account-aggregation-research.md`).
- **Options:** A direct issuer APIs (unavailable) · B aggregator · C user exports/emails.
- **Decision:** C is the primary path; B (Plaid Trial, ≤10 Items) stays optional behind `BANK_PROVIDER`, never upgraded; refactor Plaid behind a `BankProvider` interface.
- **Consequences:** works for every issuer at $0; parser maintenance is the cost, controlled by validating each statement against its printed totals.
- **Status:** accepted.

## ADR-002 — Mailbox ingestion via a connector interface; IMAP first
- **Context:** `email-ingestion-research.md` (provider details partly unverified).
- **Options:** forwarding filter only · IMAP · Gmail/Graph OAuth · hosted parser (paid).
- **Decision:** `MailboxConnector` interface; IMAP adapter first, then Gmail (`gmail.readonly`) and Microsoft Graph (`Mail.Read`) adapters once their facts were verified from official docs (2026-11-25); the owner registers their own free OAuth apps; sealed single-use-style state, refresh token only stored (encrypted); bodies processed in memory and never stored; issuer allow-list + DKIM/DMARC.
- **Consequences:** free, provider-neutral; Google *Personal* mode (one account) avoids verification, *Testing* mode needs weekly re-consent; Microsoft needs no verification for `Mail.Read`.
- **Status:** accepted; implemented.

## ADR-003 — Offers: auto-publish only issuer-verified changes
- **Context:** `offer-sources-research.md`; offers must stay current without admin toil but wrong data is costly.
- **Options:** always review · auto-publish everything · auto-publish when verified.
- **Decision:** publish automatically only when extracted from the issuer's own domain for a known card with plausible values and a bounded change ratio; all else to review; every publish audited with source + diff.
- **Consequences:** fresh data for public offers; lead-site data never publishes itself.
- **Status:** accepted.

## ADR-004 — AI privacy boundary: engines compute, models explain public data
- **Context:** standing rule that AI providers never receive card data; agents are requested to reason about portfolios.
- **Options:** deterministic engines + AI narration of public data · minimized-summary opt-in · public-only.
- **Decision:** privacy class per tool/step; USER steps are server-side engines; a model sees USER results only when its provider is local.
- **Consequences:** auditable and private; narration quality for USER results depends on a local model or templates.
- **Status:** accepted (user-confirmed).

## ADR-005 — Orchestration: declarative workflows with an audit log
- **Context:** one-agent-per-request tool loop cannot express multi-agent flows or reproduce reasoning.
- **Options:** LLM-planned multi-agent chat · hard-coded service calls · declarative workflow of typed steps.
- **Decision:** declarative workflows; each step = agent profile + deterministic engine + optional narration; `AgentRun`/`AgentStep` store inputs hash, output, engine/prompt version, model, duration.
- **Consequences:** deterministic, testable, reproducible; less open-ended than an LLM planner.
- **Status:** accepted.

## ADR-006 — OpenClaw via the OpenAI-compatible adapter and MCP
- **Context:** `openclaw-integration.md` (verified from official docs, defaults partly unverified).
- **Options:** custom adapter · OpenAI-compatible preset + MCP · skip.
- **Decision:** preset on the OpenAI-compatible adapter (`http://127.0.0.1:18789/v1`, model `openclaw/default`); PointWise public tools exposed to OpenClaw via MCP; OpenClaw treated as non-local by default, so it gets PUBLIC data only.
- **Consequences:** no adapter code; security follows OpenClaw's single-operator model (loopback/Tailscale only).
- **Status:** accepted; endpoint default-enablement to be confirmed against a running gateway.

## ADR-007 — Prompt versioning in the database
- **Options:** prompts in code · DB-editable (current) · versioned templates.
- **Decision:** `PromptTemplate` (key, version, body, status); runs record the version; rollback by republishing.
- **Status:** accepted.

## ADR-008 — Recommendation confidence and weights
- **Context:** `recommendation-scorer.md`; new inputs (goals, recent applications, business eligibility, balances, benefit utilization, offer expiry).
- **Decision:** a single versioned weights/config object (no magic numbers in code); confidence = base minus penalties with named reasons; **application probability is an estimate** banded from the self-reported credit band and issuer velocity rules, always labelled as such; each recommendation stores its input snapshot and per-factor contributions (`Recommendation`, `RecommendationFactor`).
- **Consequences:** explainable and reproducible; probabilities are indicative only.
- **Status:** accepted.

---
## ADR-009 — Offer intake: user-side and email-side only; reliability scale
- **Context:** `offer-activation-research.md` — issuers publish no consumer offers API; verified terms (Chase, Rakuten) prohibit scripts/bots; the project forbids server-side bank logins.
- **Options:** server-side automation with credentials · user-side extension · paste/import + mailbox + statements + public pages.
- **Decision:** the third now, extension designed later. Every offer stores its source and a reliability score: 100 official issuer data, 90 account data (e.g. statement credit), 75 email, 50 AI-inferred, 25 user-entered. Confidence of any recommendation is capped by the weakest supporting source and by verification status.
- **Status:** accepted.

## ADR-010 — Assisted activation
- **Decision:** link to the issuer's public offers page and record the user's activation; verify later from a credit or email; flag activations that never produced a credit. No bot activation.
- **Consequences:** slower than automation but compliant; verification closes the loop.
- **Status:** accepted.

## ADR-011 — Merchant identity and opportunity score
- **Decision:** canonical merchants with aliases, MCC, parent company and industry; resolution = normalised descriptor + alias table + MCC + fuzzy fallback with a confidence value; low confidence never drives a recommendation. Opportunity score 0–100 from named factors with weights in one versioned config (`OPP_WEIGHTS`); each factor returns its contribution and reason, and the weights are stored with the result.
- **Status:** accepted.

## ADR-012 — Evidence-required recommendations and stacking
- **Decision:** a recommendation (plan, missed-offer alert, opportunity) is generated only with at least one supporting evidence item (offer ref, transaction ids, rate) and is stored as an `OfferEvent` with evidence and confidence. Stacking rules are data (`STACK_RULES`), marked verified/unverified, and conflicts are shown as warnings.
- **Status:** accepted.

---
## ADR-013 — Loyalty accounts are member-entered; no program logins
- **Context:** the brief asks for AwardWallet-like tracking. Programs offer consumers no API, and the standing rule forbids logging in with credentials or scraping.
- **Decision:** balances and dates are entered by the member (later: parsed from emails/imports they provide). Each account records `source` and `refreshedAt`; every prediction states its confidence.
- **Consequences:** works for any program, including ones not in the registry (custom accounts); freshness depends on the member. **Status:** accepted.

## ADR-014 — Expiration predictions carry a policy, a source and a confidence
- **Decision:** policy type + months + reset conditions per program and bank currency; the member's own date wins; unverified policies cap confidence at 50–60 and unknown ones at 15–20; FIXED policies are computed from earning lots (FIFO) rather than assumed. Alerts fire once per asset, expiry date and threshold.
- **Consequences:** honest about what is known; wrong policies are correctable by admins and overridable per account. **Status:** accepted.

## ADR-015 — Asset valuation definitions
- **Decision:** current / potential / at-risk / expired / recovered / net annual are defined once in `loyalty-valuation.ts` (points at the program's ¢ per point, certificates at stored potential value, status at member-entered annual value, memberships pro-rated, unused card credits from the benefit tracker). Valuations are planning estimates, shown with that label.
- **Status:** accepted.

## ADR-016 — Award planning reuses the transfer planner and states its estimates
- **Decision:** award trips call the existing `planAward` per candidate program (balances first, then lowest-cost transfers, with active bonuses) and rank the results with the trip's preferences, expiring points and certificates. Without the exact points the price is a coarse table flagged as an estimate; transfer time beyond the departure date is penalised.
- **Status:** accepted.

---
## ADR-017 — Loyalty automation: hybrid sources behind one ingestion funnel
- **Context:** `loyalty-aggregation-research.md`, `loyalty-architecture-review.md`. No free permitted consumer API or aggregator returns loyalty balances; AwardWallet's API is business-only and its parsing uses the user's program passwords; Chase and Rakuten terms prohibit scripts and bots (verified).
- **Options:** official APIs · aggregators · email · server-side browser automation · hybrid.
- **Decision:** hybrid of email, statement PDFs, a user-side browser extension and manual entry. All observations enter through `LoyaltyIngestService.apply`; API and aggregator adapters share an interface but stay disabled. Server-side automation is rejected.
- **Consequences:** no credentials held, free, auditable; freshness depends on the user's own data, which the UI states. **Status:** accepted.

## ADR-018 — Source reliability and conflict policy
- **Decision:** Official API 100, Aggregator 90, Email 80, Statement 75, Extension 70, AI-detected 50, Manual 25. A lower-reliability observation never overwrites a higher one; the same value confirms; different values from sources within 10 points are a conflict for the user; stale high-confidence data is flagged and newer lower observations wait as pending. Manual edits go through the same funnel.
- **Status:** accepted.

## ADR-019 — Browser extension security model
- **Decision:** Manifest V3, read-only, user-initiated capture, no credentials read or sent, no remote code, personal access token scoped `loyalty:ingest` (revocable, expiring, rate- and size-limited). Terms risk per program is shown before enabling.
- **Status:** accepted.

## ADR-020 — Refresh tiers
- **Decision:** CRITICAL / HIGH / NORMAL / LOW by expiry, pending changes and stale data; event-driven, daily, weekly, scheduled and manual refresh; refresh confidence decays with age; stale accounts produce a "needs refresh" action rather than a silent gap.

---
## ADR-021 — Offer snapshots: one funnel, one diff
- **Context:** offers reach PointWise from a server-side connector, the member's browser extension, offer emails and pasted lists; each shows the issuer's inventory for one card at one time.
- **Decision:** every source feeds one function (`OfferSyncService.applyInventory`). It hashes the inventory (identical hash = no-op), diffs it against the stored items of that account (`domain/offer-snapshot-diff.ts`: new, updated, removed, expired, redeemed, newly enrolled, reappeared), writes an `OfferEvent` for each change, and keeps the current state in `OfferSnapshotItem`, unique per account, card and issuer offer id. A partial source (an email) never removes anything; a collapsed inventory (over 40 percent smaller) is a warning, not a mass removal.
- **Consequences:** one place to audit and test; the same offer on two members' cards is two rows and two enrollments (never merged).
- **Status:** accepted.

## ADR-022 — Connector contract, vault and the opt-in server-side login
- **Context:** the member asked for automated login and enrollment across six issuers, knowingly overriding the earlier rule against server-side bank logins (ADR-009, ADR-010). Chase's verified terms prohibit "agents, including AI agents or agentic AI, robots, spiders, scripts" and require agent traffic to be labelled. The other issuers' terms were not readable. No real issuer account is available to test against.
- **Options:** (a) refuse; (b) build it on by default; (c) build the framework, ship the real issuer flows as unverified data, **off by default**, and prove everything against a mock issuer.
- **Decision:** (c). A connector implements login, MFA, inventory, enrollments, enroll and health (`offer-automation/connector.ts`); new issuers are a new connector or flow definition and a registry line. Real issuer flows are inert without an optional browser add-on and are switched on only by `OFFER_CONNECTORS_ENABLED=true` plus a per-account opt-in with a recorded acknowledgement of the terms risk. Logins, sessions and device-trust markers are AES-256-GCM encrypted, write-only through the API, redacted from every audit row, event, notification and AI tool. Three bad logins lock the account; traffic is paced, one account at a time, capped per day.
- **Consequences:** the member keeps the choice and the risk is visible; no real issuer flow is claimed to work; passkeys cannot be completed by a server and are user-assisted.
- **Status:** accepted (supersedes the "not built" position of ADR-010 for this feature only; assisted activation remains the default).

## ADR-023 — Enrollment modes, rules and smart scoring
- **Decision:** three modes: recommend only (default), bulk approval, automatic. Rules are always/never over merchant, category, minimum value, offer type, keyword and spend history; a never-rule always wins; always-rules enroll without approval only in automatic mode. Every offer gets six 0-100 sub-scores (value, expiration, merchant preference, travel, household, likelihood of use) and an overall score with reasons, in one versioned weight table (`domain/offer-smart-enroll.ts`). Automatic mode needs an explicit filter; a score floor alone enrolls nothing. An enrollment counts as SUCCESS only after the issuer's enrollments are read back and show the offer; otherwise it is PARTIAL.
- **Status:** accepted.

## ADR-024 — Offer sources and the extension
- **Decision:** the extension (extension-offers/) is user-initiated, issuer-domain-only, reads visible text and sends it to the member's own server with an `offers:ingest` token; "Enroll selected" presses the issuer's own Add button on the open page for offers the member approved, only on click. Offer emails from a known issuer add offers for the member's "Offer Emails" account. Page selectors are text heuristics, unverified.
- **Status:** accepted.


---
## ADR-025 — One registry drives backup, restore, export and import
- **Context:** the schema has 90 models and grows; a hand-written exporter per model would silently miss new ones.
- **Decision:** `domain/data-registry.ts` classifies every model (member data, catalog and configuration, short-lived), says how a member's rows are found (a relation path to the user id), which columns are never exported, which columns hold ids of other models, how rows match on a merge, and which columns are secrets. Insert order comes from the schema's foreign keys (cycles broken at an optional key). A unit test compares the registry with the Prisma schema and fails if a model is unclassified, a column named *Enc is not a listed secret, or a path is not a real chain of relations.
- **Consequences:** a new model cannot be forgotten; the same engine serves backups (all models, ids kept) and member import (member models, ids remapped).
- **Status:** accepted.

## ADR-026 — Passphrase-encrypted backups; secrets re-encrypted
- **Context:** secrets are encrypted with TOKEN_ENC_KEY, there is no key rotation, and a database copy to a server with another key would break every secret.
- **Options:** copy ciphertext (needs the same key on the new server); leave secrets out (everything must be reconnected); decrypt into the backup and protect the file with a passphrase.
- **Decision:** the third (the member's choice). The backup stream is gzip then AES-256-GCM frames under a scrypt key; secrets are stored decrypted inside it and re-encrypted with the target key on restore. A member's own export never contains secrets.
- **Consequences:** moves work across keys; the passphrase is the only protection and is never stored; a backup is as sensitive as the database.
- **Status:** accepted.

## ADR-027 — Restore safety
- **Decision:** verify the whole file before touching anything; require the same database version; make a pre-restore backup; one transaction (truncate, insert in foreign-key order, check every model's count and checksum against the manifest); roll back on any difference; maintenance mode off afterwards. Maintenance mode (a SystemSetting) answers 503 to everyone but administrators, health checks and sign-in.
- **Status:** accepted.


---
## ADR-028 — Category rates: what ranks, what is confirmed
- **Context:** "Best Card by Category" is only as good as the earning rates. The list of 112 curated cards was written from general knowledge; 211 more come from issuer listing pages; 54 of those have no rates; the engine ignored caps, treated categories as flat and could not tell a travel-portal rate from a general one.
- **Decision:** (1) A rate carries `conditional` (needs a portal, a linked account or similar; shown on the card, never used to rank), `verifiedAt` and `sourceUrl`. (2) Airlines, Hotels, Car rental and Transit are sub-categories of Travel: a travel rate applies to them, a sub-category rate does not apply to Travel. (3) A capped rate is blended with the card's base rate for the part of the member's yearly spend above the cap when the spending profile gives that spend; otherwise the headline rate ranks and the cap is shown. (4) Each ranked card says whether an issuer page confirmed the rate it used. (5) The ranking stays a rate comparison: annual fees are not in it (the portfolio and next-card pages net them). (6) About 60 popular cards were checked against the issuers' own pages (rate-verification.ts); pages that could not be read leave the card unverified; a rate that looks wrong and cannot be checked is made conditional until someone confirms it. (7) docs/rewards-audit.md is generated from the data by rules that run in the unit tests.
- **Consequences:** a portal bonus can no longer make a card "best at travel"; a capped card stops winning for a heavy spender; unverified rates are visible; gaps (cards with no recorded rates) are listed, not hidden.
- **Status:** accepted.


---
## ADR-029 — Scheduled refresh of rotating categories (scoped override of no-issuer-automation)
- **Context:** the standing rule forbids automating issuer sites. Quarterly rotating categories (Freedom Flex, Discover it) change every quarter and a hand-kept calendar goes stale. On 2026-11-26 the owner explicitly overrode the rule for this feature.
- **Decision:** the daily job `update-rotating-categories` (04:00 UTC, `ROTATING_AUTO_FETCH`, on by default) may read an issuer's PUBLIC announcement page listed in `seed/rotating-sources.ts`, only when the current quarter (or the next, in the last 45 days) is missing. It uses the catalog-refresh `PageFetcher`: https, allow-listed issuer domains, robots.txt, one request per host per interval, no cookies or credentials. A conservative parser applies a quarter only when the page states one quarter and one rate with recognised categories; otherwise admins are told once a day and import the quarter by hand. Pages known to be unreadable are marked and not requested. `GET /admin/rotating-categories/settings` shows the state.
- **Not covered:** logins, credentials, activating a category for a member, any page behind a login, offers, portals, or any other feature. Each of those still follows the standing rule.
- **Consequences:** quarters appear without a code change when an issuer's page is readable; a wrong or unreadable page degrades to an admin notice, never to a wrong calendar. Issuer terms against automated access are the operator's to check; the job is polite and can be switched off.
- **Status:** accepted.

## ADR-004a — Opt-in redacted view for cloud models (amends ADR-004)
- **Context:** AI Mode (Copilot) should reason about the household's whole portfolio. On 2026-11-26 the owner chose to allow cloud models to receive a redacted, pseudonymized view instead of keeping all private data local.
- **Decision:** raw USER data still goes only to local providers. A new privacy class `REDACTED` may go to a cloud provider only when the member has given a separate consent (`cloudShareConsentAt`, off by default) and the provider is on their allow-list. The view is built by an allow-list serializer: members become "Member A (spouse)", card products, programs and merchants keep their public names, amounts and balances are rounded, dates are relative. Names, emails, card numbers and last four, account and login identifiers, statement lines, addresses, birth years and free-text notes are never included. Every request is stored in `AiDisclosure` and shown to the member. Models only write prose: they never call user tools, and actions come only from the server allow-list. Without consent the deterministic engines answer alone.
- **Consequences:** better prose when a cloud key is supplied; pseudonymized facts can still identify a household in combination, which rounding, consent, the allow-list and the viewer reduce but do not remove.
- **Status:** accepted (user-confirmed).

## ADR-030 — Household members get their own sign-in as a linked login, not a separate account
- **Context:** a household is one owner account with members as `Profile` rows. Members asked for their own credentials, their own mailboxes and their own notifications and briefings. Every table is keyed by the owner's `userId`.
- **Decision:** a member's own sign-in is a `User` row linked to their profile (`Profile.loginUserId`). It holds only the member's channels (preferences, later mailboxes, alert address, push, briefings); household data stays with the owner so household-wide features keep working. Credentials come from a single-use invitation link (SHA-256 stored, 7 days). The server resolves the member's scope from the database on every request and denies every route that is not marked `@MemberSafe()`; the owner chooses per member whether they see only their own data (default) or also the household overview, read only.
- **Rejected:** fully separate accounts joined by invitation (would need a data migration between accounts and every household query rewritten); a login that impersonates the owner (one missed filter would leak the household).
- **Consequences:** safe by default and incremental (each route is opened deliberately); phases 2 and 3 can attach channels to the member's own user without moving data; revocation is immediate. Members cannot write household data until routes are opened for them.
- **Status:** accepted (user-confirmed design, 2026-12).

## ADR-031 — Balance refresh in the member's own browser; how each provider may be read (amends ADR-019)
- **Context:** members want an AwardWallet-like refresh: the page opens, the saved sign-in is filled, they do two-factor, the balance is read. PointWise Sync already does this with a playwright-driven Chrome and an opt-in saved sign-in, but American Express (and Hyatt, PayPal and others) refuse that automated browser. Making it look non-automated would work around bot protection, which PointWise does not do.
- **Decision:**
  1. The loyalty-capture extension gains **Refresh**, started only by the member's click. It opens each chosen program's account page in a visible tab of their own browser. If they are signed in, it reads the visible text (form fields and passwords stripped, as before) and sends it to their own server. If not, the tab comes forward: the browser's own password manager may fill the sign-in, and the member finishes two-factor or any human check. The extension never types, clicks or reads on a sign-in page, never retries a refusal, never runs on a timer, and acts only on the chosen programs' own domains. New permissions: `tabs`, `notifications`, a background worker, and site access requested at runtime per chosen program.
  2. Every recipe has a **method**: `agent` (PointWise Sync or headless may read it once the owner turns it on), `extension` (only the extension reads it; no automated run is ever scheduled), or `manual` (the terms forbid automated access: capture by hand, or e-mail). The governor skips `extension` and `manual` providers even when turned on, and the admin API refuses to turn them on. Program rules in the backend carry `refresh.auto`, false where terms forbid scripts (Chase; Capital One, pending a word-for-word check).
- **Rejected:** stealth or fingerprint changes to the automated browser; solving CAPTCHAs or verification codes; storing bank passwords in PointWise itself.
- **Consequences:** Amex and other sites that block automation can be refreshed with one click plus the member's own sign-in; automation stays where sites accept it; terms-forbidden providers cannot be automated by mistake. Research and the per-bank matrix: docs/balance-refresh-research.md.
- **Status:** accepted (user-confirmed approach, 2026-12).

## ADR-032 — The extension covers the whole program catalog, in a side panel (amends ADR-019, ADR-031)
- **Context:**
  - The extension knew only the 33 programs with tuned parsing rules.
  - Members hold more: accounts linked to a co-brand currency (`FRONTIER_MILES`), programs only the LoyaltySync recipes know, and custom programs with no code (Korean Air SKYPASS).
  - The 340px popup was one long form, and it closed whenever Chrome showed a permission prompt.
  - The home server is reached over Tailscale (https) and over the LAN (plain http), and the extension refused the LAN address.
- **Decision:**
  1. **One catalog.** `backend/src/domain/program-catalog.ts` merges the tuned rules, the recipes (copied into `program-sites.generated.ts`), the registry and a few extra programs. It assigns a category and a unit, ties each program's codes together with aliases, and gives each site to one program only. The extension's list is generated from it.
  2. **Programs without tuned rules** are read by a generic rule. Such a reading, or any partial one, is not saved until the member reviews it. The reviewed values are saved as the member's own entry (source Manual, forced).
  3. **Custom accounts** are matched by name when that is unambiguous; otherwise the member links a site to the account, once. Captures can name the account (`accountId`), checked against the household and the member.
  4. **UI:** a Chrome side panel (permission `sidePanel`) with This page, Programs, Activity and Settings. The popup becomes a card for the open tab.
  5. **Server addresses:** several, tried in order. Plain http is allowed only for localhost, private IPv4 ranges and `.local` names, with a warning. `http://*/*` joins the optional host permissions; access is still requested per exact origin, on the member's click.
- **Unchanged:** click-only; visible text only; never signs in, types or clicks on a site; the program's own domains (or a site the member linked) only; household-member scoping; last 4 characters of an account number at most.
- **Consequences:** every catalog program (about 76) can be captured. A program gains tuned rules without any change to the extension. Refresh can open more programs, so the terms acknowledgement stays per program. Recipes marked `prohibited` or `method: "manual"` stay by hand only.
- **Status:** accepted (user-confirmed approach, 2026-12).

## ADR-033 — The Cards extension: every bank, the latest statement, benefit credits (amends ADR-019, ADR-032)
- **Context:**
  - The Offers extension knew six hardcoded issuers.
  - It needed a pasted account id and had no member picker.
  - It refused the home server's LAN address.
  - Statements reached PointWise only by upload or by email, and benefit credit progress only through BenefitSync.
- **Decision:**
  1. **One issuer catalog.** `backend/src/domain/issuer-catalog.ts` merges the issuer registry with the BenefitSync recipes, copied into `issuer-sites.generated.ts`. Each bank gets its own domains, credits and offers pages, a terms note, and a `scripted` flag (false when the recipe is `prohibited` or `method: "manual"`). The extension's list is generated from it.
  2. **The latest statement**, always on the member's click, in their own signed-in tab:
     - a download they start while a 3-minute watch is on (permission `downloads`), fetched again in the page's own session;
     - a statement link on the open page that they choose (only when `scripted`);
     - a file they drop.
  3. **Preview first.** The server matches the statement to the member's card (chosen card, else digits, else the member's only card at the bank). It flags another member's digits or name and detects duplicates by file hash and by period. Automatic import is a per-bank opt-in and applies only to a clean match.
  4. **OFX/QFX** joins PDF and CSV (`domain/spend-ofx.ts`). FITID is the row key, and only the account's last digits are kept.
  5. **Benefit credits** read from the issuer's tracker page (`domain/benefit-tracker.ts`) top usage up to what the issuer shows. They are stored as `UsageSource.EXTENSION` (verified) and never lower usage.
  6. **Scope:** `cards:ingest`, issued together with `offers:ingest` on new extension tokens. Offers name the member and the bank instead of an account id.
  7. **Shared code** with the loyalty extension (`extension-common/`): the side panel layout, addresses (Tailscale https, then LAN http on private hosts only) and household members.
- **Unchanged:** the PointWise backend never contacts a bank; the extension never signs in, types, or reads form fields or passwords; household-member scoping; at most the last 4 digits (5 for Amex); no AI sees statement data.
- **Consequences:** every bank in the registry is detected, and statements from any bank can be dropped. Fetching a statement again works only for same-site https downloads, so blob or one-time downloads fall back to dropping the file. Previews and file bytes are never written to extension storage.
- **Status:** accepted (user-confirmed approach, 2026-12).

## ADR-034 — Unified sync status; opt-in reading on visit; the page relay (amends ADR-031, ADR-032, ADR-033)
- **Context:**
  - Four schedulers each kept their own records (the loyalty refresh engine, offer sync, LoyaltySync/BenefitSync, mailboxes and bank connections), and only loyalty accounts had a refresh view.
  - Mail at a household-wide address about a program two members hold stopped at "More than one … account".
  - The extensions acted only on a click in their own panel. An REA pass on AwardWallet ([awardwallet-sync-rea.md](awardwallet-sync-rea.md)) showed a web-app-driven, extension-assisted refresh.
- **Decision:**
  1. **One status.** `SyncTarget` holds one row per loyalty account, card's credits, offers account and card's transactions. It is rebuilt from the channels' own records, and the `sync-orchestrate` job nudges only what a channel the member set up can refresh: a mailbox sync, a PointWise Sync hint or a bank sync. Backoff is 1/4/12/24 h, then FAILED after 5 attempts. Everything else becomes an action for the member ([sync-orchestrator.md](sync-orchestrator.md)).
  2. **Opt-in reading on visit.** Off by default, it is chosen per program or bank in each extension's Settings. A page is read without a click only when every one of these holds:
     - the site's terms allow reading on the member's behalf (never Chase or Capital One);
     - the extension already has access to the site;
     - the tab is the known account, tracker or offers page;
     - the member is chosen and PointWise says the item is due;
     - it has not been read automatically in the last 12 hours.
     
     Otherwise the visit only sets a badge.
  3. **Refresh stale accounts** from the web app. The extensions register a relay content script on the member's own PointWise addresses only (the ones in their Settings that they already gave access to). `externally_connectable` cannot list a LAN address or a `*.ts.net` name. The extension checks the sender's origin and the member, then refreshes only what the server's own due list says.
  4. **Whose e-mail.** A household-wide e-mail is matched by member digits, then by the member's e-mail address or alias, then by the greeting. Otherwise it waits as NEEDS_MEMBER, keeping its parsed facts only, never the body.
- **Unchanged:**
  - Neither PointWise nor the extensions ever sign in, type, click on a bank or program site (except the approved offer Add buttons), read sign-in pages, solve CAPTCHAs, run on a timer, or retry a refused page.
  - Visible text only.
  - Household-member scoping and mismatch checks.
  - At most the last 4 digits (5 for Amex).
  - Nothing reaches an AI provider.
- **Declined from AwardWallet:** server-driven remote control of the browser, cookie and storage export, recording a site's network traffic, CAPTCHA answers, and content scripts on every site.
- **Status:** accepted (user-confirmed approach, 2026-12-06).


## ADR-035 — The program catalog is merged with AwardWallet's; point values from AwardWallet's open feed (amends the card refresh engine's "no copying" rule)
- **Context:** PointWise knew about 80 programs, spread over four code files. AwardWallet's "Add Award Program to Track" page embeds its whole catalog: 592 programs in 12 categories, with other names, sites and update methods ([awardwallet-parity-spec.md](awardwallet-parity-spec.md)). AwardWallet also publishes average point values as an open feed whose license allows use with attribution.
- **Decision (user-confirmed, 2026-12-07):**
  1. **Catalog.** This install may use a capture of AwardWallet's catalog. The capture is a local file (`backend/data/awardwallet-catalog.json`, git-ignored) because the repository is public: the catalog is not redistributed. `pointwise-admin catalog-import <file> [--apply]` merges it:
     - entries that are PointWise programs or bank currencies are **linked** (a known-code table, then name matching), keeping PointWise's name, value and expiry policy;
     - the rest are **added** with category, other names, sites, popularity and update methods, and expiry policy UNKNOWN.
     
     Logos and art are not copied. Per-program expiry rules and elite tiers were not captured.
  2. **New kinds:** TRAIN, CARD_REWARDS, SURVEY, PARKING, ACTIVITY (AwardWallet's categories).
  3. **Accounts typed in by hand** whose name is now a catalog program are linked by `catalog-map-accounts`, a dry run unless `--apply`. Nothing is deleted and balances are unchanged.
  4. **Values.** The weekly `refresh-point-values` job reads `loyalty.awardwallet.com/v1/point-mile-values/list` (free, no key). The value shown for an account is the account's own value, then the member's, then AwardWallet's, then the program default. Wherever these values appear, PointWise shows *"Point and mile values are calculated and managed by AwardWallet."* with a link to awardwallet.com/point-mile-values.
- **Unchanged:** nothing is fetched from AwardWallet with the member's session at run time. The catalog import is a one-off local file, and values come from the public feed.
- **Status:** accepted (user-confirmed approach, 2026-12-07).

## ADR-036 — Program sign-ins may be stored on the PointWise server (amends ADR-019, ADR-031, ADR-034)
- **Context:** AwardWallet's edit form keeps each program's sign-in, for its own updating and for auto-login. Until now PointWise held no program passwords.
- **Decision (user-confirmed, 2026-12-07):**
  1. **Opt-in per account.** A sign-in (login, up to two extra fields, password) is stored in `ProgramCredential`. It is encrypted with AES-256-GCM under `CREDENTIAL_ENC_KEY`, separate from `TOKEN_ENC_KEY`. Without that key the feature is off.
  2. **Where a sign-in goes.** Only to:
     - the **owner**, after they re-enter their PointWise password. Five wrong tries in 15 minutes lock reveal.
     - the **extension**, for auto-login. This needs a `loyalty:autologin` token, which is only issued when asked for, and Auto-login on for that account. The extension fills the program's own sign-in form in the member's browser.
     - **PointWise Sync runs** for the account (the handoff is wired in Phase 4).
     
     The edit form shows only the masked login.
  3. **Audit.** Every save, reveal, refused reveal, use and removal goes to `CredentialAudit`, and the owner can see it.
  4. **Never:**
     - for Chase or Capital One (their terms);
     - for an archived account, or one set to Don't update;
     - in logs, API lists or a member's own data export.
     
     A system backup keeps the sign-ins, re-encrypted under the restoring server's `CREDENTIAL_ENC_KEY`.
- **Unchanged:** PointWise's server never signs in to a program site itself, never solves a CAPTCHA, and never automates Chase or Capital One. Household-member scoping applies to every route.
- **Status:** accepted (user-confirmed approach, 2026-12-07).
- **Update (2026-12-08): balance sources are combinable.**
  - `credentialMode` is now only the **live source**: `EXTENSION` (the member's browser), `SERVER_VAULT` (a stored sign-in) or `MANUAL` (none). Program e-mails are a separate per-account toggle, `LoyaltyAccount.emailUpdates`, and typing a balance is always allowed (a member override).
  - Migration `20270120000000_balance_sources`: "I type it in" → none with e-mails off; "Program e-mails" → none with e-mails on; everything else keeps e-mails on.
  - E-mails for an account with e-mails off are logged as `KEPT` and change nothing. An older reading never replaces a newer one (unchanged, `decideUpdate`).
  - **What a stored sign-in does today:** PointWise Sync has no connector for real programs yet (only demo connectors). So for Amex, Citi, PenFed and the like, a stored sign-in lets the extension sign in by itself. The PointWise Sync handoff runs only for accounts with an active PointWise Sync link. Chase and Capital One remain excluded.
