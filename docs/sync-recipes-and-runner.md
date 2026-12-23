# Real status updates with Playwright: recipes, two engines, PointWise Sync

LoyaltySync and BenefitSync can read your real loyalty and card accounts with Playwright. This page covers:

- what a **recipe** is;
- where the browser runs (**your own browser** or **headless**);
- how to turn a program on;
- how to **teach** a recipe when a site changes.

PointWise itself still never signs in anywhere ([no bank automation](../README.md)). Only the two sync services do, under their safety rules.

## Three steps

```bash
bash start.sh          # the whole stack (once)
bash sync.sh setup     # pick your programs, turn each one on, pair this computer
```

Then open PointWise → **Settings → Integrations** and connect each membership.

The first time a program is read, a Chrome window opens on your Mac. Sign in there yourself, including any verification code. After that, the saved profile keeps you signed in.

## Where the browser runs

Each program has an engine. The recipe sets the default, and you can change it with `bash sync.sh engine <P> local|headless|default`.

| | **Your browser** (`LOCAL`) | **Headless** (`HEADLESS`) |
|---|---|---|
| Where | PointWise Sync (`sync-runner/`) on your Mac, in a real Chrome window with its own saved profile | Chromium inside the LoyaltySync or BenefitSync container |
| Default for | Airlines, hotels and banks (heavy bot detection) | Cash-back portals, and the demo sites |
| Your password | Never stored. You sign in in the window. | Stored encrypted in the service's vault |
| Sign-in, MFA, CAPTCHA | The window comes forward, a notification and a banner tell you what to do, and you do it there. The run continues by itself. | MFA during a run you started: the browser waits up to 5 minutes while you type the code in PointWise. Otherwise, and for any CAPTCHA, the run stops and asks you through an approval. |
| Runs while | Your Mac is on and PointWise Sync is running (`bash sync.sh agent install` starts it at login) | Always |

Either way, the service's **governor** decides whether a run may happen at all: consent, the provider being turned on, caps, backoff and risk ([loyaltysync-sync-safety.md](loyaltysync-sync-safety.md)).

For a LOCAL provider, the run hands the work to your paired runner as a **RunnerJob** and waits for the result. The result then goes through the same validation, warehouse, events, health counters and audit as a headless run:

```
scheduler → governor (RUN?) → RecipeConnector
   HEADLESS: Chromium here ── recipe-run.ts ──────────────────────┐
   LOCAL:    RunnerJob (queued) ⇢ PointWise Sync claims it         │
             (GET /v1/runner/jobs) → your Chrome profile → recipe   │
             → POST /v1/runner/jobs/:id/result ─────────────────────┤
                                                                    ▼
                         validate → normalize → warehouse → signed event → PointWise
```

Neither engine works around a site:

- **Nothing solves a CAPTCHA or skips a verification code.** You do it.
- **The browser is honest:** a normal user agent, with no stealth or fingerprint tricks.
- **A runner reports only plain values:** records of the recipe's kinds, or one signal. The service refuses anything else (`RunnerResultSchema`).
- **Passwords.** By default the runner never sees a password: you sign in yourself. If you allow saved sign-in on the Connect page, the job for one run carries it (unless you tick **Let PointWise Sync fill in my sign-in** on the Connect page: then the service keeps it encrypted (envelope encryption with the service's master key), releases it only to your paired computer for one run (audited), and deletes it when you untick the box); the runner types it in and never writes it to disk. Teach mode records which field you typed into, never what you typed.

## Turning a program on

Every starter recipe is registered but **off**. Turn programs on one at a time:

```bash
bash sync.sh enable HH_HONORS          # shows the terms note; type "yes"
bash sync.sh disable HH_HONORS         # off again; nothing is deleted
bash sync.sh providers                 # what is on, where it runs, verified or not
```

`enable` shows the program's terms note. Turning a program on is **your decision, for your own accounts**: many programs restrict automated access, and a site can lock an account it thinks is automated.

Chase's terms explicitly name "AI agents… robots, spiders, scripts" as unauthorized use, so Chase shows a stronger warning. The decision is recorded on the provider policy as `acceptedBy` and `acceptedAt`, together with a `POLICY` audit entry.

## Recipes

A recipe is JSON (`pointwise-recipe@1`, validated by `sync-platform/src/connectors/agent/recipe.ts`). It holds:

- the program's hosts, which are the only places the browser may go;
- the sign-in page and its fields;
- how to tell that you are signed in;
- the pages to read. Each page holds either single **fields** (a selector, an optional attribute, a parser: `number`, `unsigned-number`, `money`, `date`, `percent`, `boolean` or `text`, and an optional regex or value map) or a **list** (an item selector plus fields read inside each item);
  - **every visible match** of a single field's selector is tried, short texts first, and the first that parses is used;
  - `oneOf` lists the only values a field can have (a program's tiers). The longest whole-word match counts, "Member since 2011" and "5 nights to Platinum" do not, and three or more different tiers on the page (a comparison table) give nothing;
  - `pageText` patterns are searched in the visible page text when no element gave a value. They need a label ("Available points 12,345"), so an advertised bonus is not read as a balance;
  - a list's `skip` pattern leaves out items that are not records (a checking account among the cards);
  - an account address that answers 404 does not count as signed in. After signing in, the page the sign-in led to is read instead;
- for BenefitSync, the optional `ADD_OFFER` action: the offer's own button. It is used only with the member's ADD_OFFERS permission and their approval of that one offer, within the action caps.

**Starters** are `loyaltysync/recipes/*.json` (12 programs) and `benefitsync/recipes/*.json` (6 issuers). They are **unverified best guesses** written from the sites' public structure, so expect to teach some of them.

Check one any time:

```bash
bash sync.sh test HH_HONORS       # reads once in your browser and prints what it read; saves nothing
```

## Teach mode

```bash
bash sync.sh teach HH_HONORS      # or: bash sync.sh teach new
```

1. A Chrome window opens on the program, using the same profile the runner uses.
2. Sign in yourself. PointWise Sync notes **which** fields you used, never what you typed.
3. Use the small toolbar (bottom right): press **Points or miles balance**, then click the number on the page. Do the same for status, expiry, member number, and the certificate list (click one certificate). For BenefitSync: the card list, credits and offers, and an offer's **Add** button.
4. Visit other pages of your account and mark those values too. Then press **Save**.
5. The recipe is checked straight away, and you see what it read. It is saved to `~/.pointwise-sync/recipes/recorded/` and, after your yes, uploaded (`PUT /v1/admin/recipes/:provider`). A taught recipe replaces the starter and is never overwritten by it.

The selector generator (`sync-runner/src/teach-page.ts`) picks the most stable selector it can find, in this order:

1. a test id or other data attribute;
2. an id that doesn't look generated;
3. an aria label without numbers;
4. stable class names;
5. a short path from the nearest stable ancestor.

It checks that the selector matches exactly one element, or every item of a list alike.

## The runner

| Command | |
|---|---|
| `bash sync.sh runner start` / `stop` / `status` | in the background (log: `~/.pointwise-sync/runner.log`) |
| `bash sync.sh agent install` / `remove` | start at login (macOS launchd: `~/Library/LaunchAgents/com.pointwise.sync-runner.plist`) |
| `bash sync.sh pair` | pair again (one-time codes, ten minutes; the runner key has scope `runner` only) |

**Profiles.** Each program account gets its own profile: `~/.pointwise-sync/profiles/<service>/<provider>`. A second household member's account at the same program gets `…/<provider>-<link>`.

**When the runner is off.** If no runner has been seen for two minutes, a LOCAL run fails fast (`UNAVAILABLE`) and backs off like any other failure.

**Browser.** The runner uses your installed Google Chrome. Without it, `sync.sh` downloads Playwright's Chromium once.

**Self-hosted server.**

- Caddy passes `/<service>/v1/runner/*` through, so a runner on another computer can pair: set `LS_RUNNER_URL=https://your-host/loyaltysync` and `BS_RUNNER_URL=…/benefitsync` in its environment.
- The operator API is published only on the server's own `127.0.0.1:4100/4200`, so run `sync.sh enable` and the other operator commands on the server itself.

## API

| | |
|---|---|
| `GET /v1/providers` (tenant) | each connector now has `enabled`, `engine` and `recipe: { verified, source }` |
| `PUT /v1/admin/providers/:p/AGENT` | `termsReviewed`, `acceptedBy`, `engine` (`LOCAL`, `HEADLESS` or `null`) |
| `GET /v1/admin/recipes`, `GET`/`PUT /v1/admin/recipes/:p` | list, read, upload a taught recipe (fixture providers and other services' recipes are refused) |
| `POST /v1/admin/runners/pair-code`, `GET /v1/admin/runners`, `DELETE /v1/admin/runners/:id` | pairing and unpairing |
| `POST /v1/runner/pair` (public, one-time code) | returns the runner's key |
| `GET /v1/runner/jobs?wait=25`, `POST /v1/runner/jobs/:id/result`, `GET /v1/runner/recipes[/:p]` | runner scope |

New tables in both services (migration `20270105000000_recipes_runner`):

- `Recipe`, `Runner`, `RunnerPairCode` and `RunnerJob`;
- on `ProviderPolicy`: `engine`, `acceptedBy` and `acceptedAt`.

## Tests

| | |
|---|---|
| `sync-platform/test/unit/recipe.spec.ts` | recipe format and parsers; the run against a fake site (sign-in, session reuse, hints, CAPTCHA, MFA with and without a code, host leaving); help from the member; the connector on both engines; the runner result schema |
| `loyaltysync/test/unit/recipes.spec.ts`, `benefitsync/test/unit/recipes.spec.ts` | every starter recipe is valid and in the catalog; records pass the service's validation; Chase is flagged |
| `loyaltysync/test/integration/recipes.int-spec.ts` | real headless Chromium on the mock site: sign-in, then session reuse without a second sign-in, and a CAPTCHA stop. Also pairing and runner-key scope; LOCAL consent without a password; a job's result applied through the governor; a signal turned into an approval; malformed results refused; an offline runner; unpairing; a taught recipe surviving a restart |
| `benefitsync/test/integration/recipes.int-spec.ts` | cards, credits, enrollments and offers read in Chromium; an approved offer added with its own button and confirmed |
| `sync-runner/test/*.test.ts` (on the Mac, real Chrome) | teach mode's selectors, with typed values never sent; the marked values turned into a recipe that reads them back; your own sign-in remembered by the profile; the job loop against a fake service; `sync.sh` enable (yes gate, warning), disable, engine and pair |

The real programs can't be tested here, because there are no accounts to test with. That is why starters ship `verified: false`. Confirm each one with `bash sync.sh test`, and re-teach any that fail.
