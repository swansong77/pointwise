# Guide 1: Local development

Run PointWise on your own computer to change the code, try a feature or run the tests. This is not the guide for running PointWise for real use: that is [Guide 2](02-self-host-install.md).

**Time:** about 15 minutes the first time. **Result:** the web app at http://localhost:3000, the API at http://localhost:4000, sample data to look at, and the test suites passing.

## What you need

| Tool | Version | Check with |
|---|---|---|
| Docker Desktop (or Docker Engine) with Compose v2 | any recent | `docker compose version` |
| Node.js | 22 LTS (`.nvmrc`; the Docker images use 22). Needed for Path B, the tests and PointWise Sync | `node --version` (with nvm: `nvm use`) |
| Git | any | `git --version` |
| make (optional) | any | `make --version`. Built into Linux distributions (`apt install make`); on a Mac it comes with the Command Line Tools (`xcode-select --install`). Every `make` target is a shorter name for a command shown in this guide |

About 6 GB of free disk space and 8 GB of RAM are comfortable.

## Pick a path

- **Path A, everything in Docker** (steps 1 to 3). Nothing to install except Docker. Code changes need a rebuild. Best for trying PointWise or running the full end-to-end tests.
- **Path B, apps on your machine, database in Docker** (steps 1 and 4 to 7). Edits show up immediately (hot reload). Best for day-to-day development.

You can use both: Path A's database containers are the ones Path B uses.

**Check your machine at any time:** `make doctor` (or `bash scripts/doctor.sh`). It reports missing tools, settings files that disagree, packages that need installing, a stopped database, taken ports, a missing browser and which apps answer. It changes nothing.

## 1. Get the code

```bash
git clone <your repository address> pointwise
cd pointwise
```

The folders you will meet:

- `backend/`: the NestJS API and its background jobs. `backend/prisma/` holds the data model and migrations; `database/schema.prisma` is a reference copy of it.
- `frontend/`: the Next.js web app.
- `loyaltysync/` and `benefitsync/`: the sync services. Their shared code lives in `sync-platform/`.
- `sync-runner/`: PointWise Sync, which runs on your own computer.
- `scripts/`: `setup.sh`, `doctor.sh` and `send-test-alert.sh`.
- `docker/`: helper scripts.
- `docs/`: the guides and reference pages.
- `playwright/` and `cypress/`: the end-to-end tests.
- `deploy/`: production (see Guide 2).

## 2. Path A: start everything in Docker

```bash
bash start.sh          # or: make up
```

That one command:
1. Checks Docker and the ports.
2. Writes `.env` from `.env.example` if you have none (`--fresh-secrets` uses random secrets instead of the development defaults), and sets the time zone (`TZ`, default `America/New_York`; see below).
3. Builds everything and starts it: the web app, the API and its workers, LoyaltySync, BenefitSync and their fictional demo providers. The first build takes 5–15 minutes.
4. Waits until each service is healthy.
5. Checks, by signing in as the demo member, that PointWise reaches both sync services.
6. Prints every address and the sample accounts.

Other useful forms:

| Command | What it does |
|---|---|
| `bash start.sh --no-build` | Starts quickly with the images you already have |
| `bash start.sh --status` | Only checks what is running |
| `bash start.sh --stop` | Stops everything; data is kept |
| `bash start.sh --reset` | Deletes all local data (it asks first) |
| `bash start.sh --no-demo-providers` | Leaves the mock providers out |
| `bash start.sh --timezone America/Chicago` | Sets the time zone (`TZ` in `.env`) and starts |

### Time zone

PointWise runs on **America/New_York** unless you choose another zone. That name follows daylight saving time by itself (EDT in summer, EST in winter); do not use a fixed abbreviation such as `EDT`, which would be an hour off all winter, and which `start.sh` refuses.

- Choose it once: `bash start.sh --timezone America/Los_Angeles` (any IANA name: `America/Chicago`, `America/Denver`, `Europe/London`, `UTC`). It is saved as `TZ=` in `.env`; an `.env` from before this setting gets the default added.
- Or edit `TZ=` in `.env` and run `bash start.sh --no-build`.
- It sets the clocks of the API, workers, web app, LoyaltySync and BenefitSync: log times, the default hour for a new scheduled offer sync, dates the server renders. The database stays on UTC and the background job schedule is in UTC, so changing it never moves stored data.
- Path B (below): `TZ=America/New_York` is in `backend/.env.example` and `frontend/.env.example`.

The plain Docker way still works: `docker compose up -d --build`, then `docker compose ps`.

Open http://localhost:3000.

## 3. Sign in with the sample accounts

The stack fills itself with sample members, a made-up card catalog for them, and the curated real-card catalog (`SEED_CATALOG=both`; the fictional cards are hidden from the public catalog). These accounts exist **only on a development stack**, because their passwords are public:

| Account | Password | What it is |
|---|---|---|
| `demo@pointwise.local` | `Demo12345!` | a member with cards, benefits and offers |
| `family@pointwise.local` | `Family12345!` | a household with a spouse and children (Pro plan) |
| `admin@pointwise.local` | `Admin12345!` | an administrator |

Other things running on your computer while the stack is up:

| Address | What |
|---|---|
| http://localhost:3000 | the web app |
| http://localhost:4000/api/docs | the API reference (Swagger) |
| http://localhost:8025 | MailHog: every e-mail the app sends lands here, none leave your computer (try Forgot password) |
| http://localhost:5050 | pgAdmin, to look into the database |

Stop with `docker compose down`. Add `-v` to also delete the database and start from scratch.

If you only wanted to look around, you are done. Everything below is for changing code.

## 4. Path B: start only the services the apps need

**The fast way** does steps 4 to 6 in one go, and is safe to run again:

```bash
make setup             # or: bash scripts/setup.sh   (--help lists its options)
make dev-api           # terminal 1: API on http://localhost:4000, reloads when you save
make dev-web           # terminal 2: web app on http://localhost:3000
```

`make setup` does the following:

- Checks Node.js, npm, Docker, git and openssl.
- Writes `.env`, `backend/.env` and `frontend/.env.local`, copying the shared secrets from `.env` into the other two so they match. It never overwrites a file you have. A new `.env` gets random secrets unless a local database already exists, which would still use the development defaults.
- Runs `npm ci` in each package whose lockfile changed, and `prisma generate`.
- Downloads Playwright's Chromium once, for PointWise Sync and the sync services' browser tests. Leave that out with `--skip-browsers`.
- Starts Postgres, Redis and MailHog, and creates `pointwise_test`.
- Migrates and builds the API, and seeds sample data when the database has no members yet.

The manual steps below do the same thing, one at a time.

```bash
docker compose up -d postgres redis mailhog
docker compose ps postgres redis mailhog      # all healthy
```

If you started the whole stack in step 2, stop the apps first so they do not take the ports: `docker compose stop frontend backend worker scheduler notification-service`.

## 5. Run the API

```bash
cd backend
cp .env.example .env          # already points at localhost:5432, :6379 and :1025, with the same secrets as the Docker stack
npm ci
npx prisma generate
npx prisma migrate deploy     # creates the tables
npm run build
npm run seed                  # sample catalog and the accounts above
npm run start:dev             # API on http://localhost:4000, restarts when you save a file
```

Check it: `curl http://localhost:4000/health` answers `{"status":"ok","db":"up",...}`.

Scheduled and queued work (offer scans, digests, briefings) runs in separate processes. You only need them when you are working on a job. In another terminal, from `backend/`:

```bash
npm run start:worker           # runs queued jobs                   (make dev-worker)
npm run start:scheduler        # registers the cron schedule        (make dev-scheduler)
npm run start:notification     # delivers e-mail and push messages  (make dev-notification)
```

They run the compiled code, so run `npm run build` again after changing a job.

Or run one job by hand, as an administrator, with `POST /api/v1/admin/jobs/<name>/run` (see the Swagger page).

### Which data to seed

`SEED_CATALOG` chooses what `npm run seed` creates:

| Value | You get |
|---|---|
| `demo` (default) | made-up cards and issuers, plus the sample members. What the tests expect. |
| `real` | the curated real-card list only, plus an empty admin and demo account |
| `both` | sample members plus the real-card list |

Set `SEED_DEMO_USERS=false` to create no members. The seed is safe to run again.

## 6. Run the web app

```bash
cd frontend
cp .env.example .env.local
npm ci
npm run dev                    # http://localhost:3000, hot reload
```

The web app forwards `/api/v1/*` to the API at `API_INTERNAL_URL` (default `http://localhost:4000`), so the browser only ever talks to port 3000.

## 7. Change something and check it

A typical loop:

1. Edit code. The API and the web app reload by themselves.
2. Type-check: `npm run lint` (in `backend/` or `frontend/`; it runs `tsc --noEmit`).
3. Run the tests for what you touched (next section).
4. Look at it in the browser.

### Changing the database

1. Edit `backend/prisma/schema.prisma`.
2. Create a migration folder under `backend/prisma/migrations/` named `<UTC timestamp>_<what_changed>` containing a `migration.sql`. Use the newest existing folder as a model, and put the timestamp after the last one.
3. `npx prisma migrate deploy` then `npx prisma generate`.
4. If members' data lives in the new table, register it in `backend/src/domain/data-registry.ts` so export, backup and account deletion include it. A test fails if you forget.

> `backend/prisma/schema.prisma` is the canonical schema. `npm run prisma:sync` copies it to `database/schema.prisma`, which is kept only as a reference copy.

## Tests

| What | Command (from the folder) | Needs |
|---|---|---|
| Every package's unit tests | `make test` (coverage: `make test-cov`) | `make setup` once |
| Type check and copy check | `make lint` (`tsc --noEmit` in each package; there is no ESLint) | `make setup` once |
| Backend unit tests | `cd backend && npm test` (coverage: `npm run test:cov`) | nothing else |
| Backend integration tests | `cd backend && DATABASE_URL=postgresql://pointwise:pointwise@localhost:5432/pointwise_test npm run test:integration` | Postgres and Redis up, and an empty `pointwise_test` database (below) |
| Web app tests | `cd frontend && npm test` | nothing else |
| All integration tests (API, LoyaltySync, BenefitSync) | `make test-integration` | Postgres and Redis up (`make infra`); the sync services' tests also use Playwright's Chromium |
| End-to-end, Playwright | `docker compose --profile e2e run --rm e2e` | the whole stack up |
| End-to-end, Cypress | `docker compose --profile cypress run --rm cypress` | the whole stack up |

Create the integration-test database once:

```bash
docker compose exec postgres createdb -U pointwise pointwise_test
```

Or run the backend tests entirely inside Docker, without installing Node: `docker compose --profile test run --rm backend-tests`.

> **Run end-to-end tests against a throwaway database, not the one you use.** They sign up test members and change data. `docker/validate-portfolio.sh` shows how: it sets `POINTWISE_DB=pointwise_e2e` so the stack uses its own database while the suite runs, then puts the stack back. If you keep real data in your development database, copy that approach.

Test files sit next to what they test: `backend/test/unit`, `backend/test/integration`, `frontend/src/**/*.test.tsx`, `playwright/tests`, `cypress/cypress/e2e`.

## Webhooks, e-mail and sessions, locally

Nothing here needs a real mail server, bank or account.

| What | How to try it |
|---|---|
| **Outgoing e-mail** (reminders, password reset, digests) | Everything the app sends lands in MailHog at http://localhost:8025. Try **Forgot password** on the sign-in page |
| **Alert e-mails** (forwarded card alerts become transactions, [auto-capture.md](../auto-capture.md)) | 1. Uncomment the three `INBOUND_*` example lines in `.env` (Docker) or `backend/.env` (Path B).<br>2. Restart the API (`bash start.sh --no-build`, or stop and start `make dev-api`).<br>3. Run `make send-test-alert` (or `bash scripts/send-test-alert.sh --amount 23.45 --merchant "UBER *TRIP" --last4 4321`).<br>It signs in as the demo member, finds the member's forwarding address and posts a made-up Chase alert, as an inbound mail provider would. `PROCESSED` means it became a transaction on the card with those digits; `NEEDS_CARD` means it waits under **Which card?** on the Import page. `--file message.eml` posts your own message. The automated version is `backend/test/integration/capture.int-spec.ts` |
| **Sync service events** (LoyaltySync and BenefitSync to PointWise, signed webhooks) | Run them in Docker (`bash start.sh`): the services post to `http://backend:4000/api/v1/integrations/<service>/webhook`. Connect the demo providers (below) and watch them arrive with `docker compose logs -f backend loyaltysync`. Their signature checks are tested in `backend/test/unit/loyalty/loyaltysync-events.spec.ts` and `backend/test/unit/offers/benefitsync-events.spec.ts` |
| **Plaid webhooks** | They need a public HTTPS address (`PLAID_WEBHOOK_URL`). Locally, the daily `sync-bank-connections` job does the same work; run it now as an administrator with `POST /api/v1/admin/jobs/sync-bank-connections/run` (Swagger) |
| **Session persistence** (a sign-in kept between reads) | Headless, in the services: `cd loyaltysync && npm run test:integration` signs in to the mock site in Chromium, then reads again without signing in. In your own browser: each program account has its own profile under `~/.pointwise-sync/profiles/<service>/<provider>`. `bash sync.sh test <PROVIDER>` twice shows the second read reusing the sign-in. Set `POINTWISE_SYNC_HOME=/tmp/pw-sync` to try it without touching your real profiles |

## LoyaltySync

[LoyaltySync](../loyaltysync-architecture.md) is a separate service that keeps loyalty balances up to date and sends them to PointWise as signed events. PointWise itself never signs in to a loyalty program. **It is on by default.**

1. `bash start.sh` (or `docker compose up -d`) starts:
   - `loyaltysync` on port 4100;
   - `loyaltysync-worker`;
   - the fictional `loyaltysync-mock` program on 4199.

   At first start it creates its own `loyaltysync` database and registers PointWise as a tenant. The key and secret come from `.env`, or from the development defaults in `docker-compose.yml`.
2. To turn it off for PointWise, set `LOYALTYSYNC_URL=` (empty) in `.env`. To leave out the mock program, set `LS_MOCK_PROVIDER_URL=` (or use `bash start.sh --no-demo-providers`).
3. To use your own secrets, see the LoyaltySync block in `.env.example`, or run `bash start.sh --fresh-secrets`. Keys look like `lsk_<prefix>_<secret>`.
4. Open **Settings → Integrations**, choose **Mock Airline (demo) — Account pages**, and pick an account. On LoyaltySync's page, sign in with `demo` / `demo-pass`. Two other test users exist: `mfa` / `mfa-pass` asks for code `123456`, and `captcha` shows a CAPTCHA, which LoyaltySync stops on.
5. Mailbox sync needs free OAuth clients: `LS_GOOGLE_CLIENT_ID`/`_SECRET` or `LS_MICROSOFT_CLIENT_ID`/`_SECRET`, with the redirect URI `<LS_PUBLIC_URL>/oauth/callback`.
6. Operator API: send `Authorization: Bearer $LS_ADMIN_KEY` to `/v1/admin/providers/health` (also served as an `.html` page), `/v1/admin/audit` and `PUT /v1/admin/providers/:provider/:tier` (terms review, frequency, caps).
7. Run its tests from `loyaltysync/`. The integration tests use a `loyaltysync_test` database on the local Postgres:

   ```
   npm test
   npm run test:integration
   npm run core:check
   ```

## BenefitSync

[BenefitSync](../benefitsync-architecture.md) tracks card benefits and merchant offers and, when you allow it, adds the offers you approve. PointWise never signs in to an issuer. **It is on by default.**

1. It runs as `benefitsync` on port 4200 and `benefitsync-worker`, with the fictional `benefitsync-mock` issuer on 4299.
2. To turn it off for PointWise, set `BENEFITSYNC_URL=` (empty). To leave out the mock issuer, set `BS_MOCK_ISSUER_URL=`.
3. In **Settings → Integrations**, choose **Mock Bank (demo)**. On BenefitSync's page, tick "also add offers I approve" if you want that, and sign in with `demo` / `demo-pass`. Its offers appear in Offers → Automation. Approving one sends it to BenefitSync, which adds it on its next run.
4. Both services share [sync-platform](../sync-platform.md). After editing it, run `cd sync-platform && npm run sync:all`. `npm run check:all` must pass.
5. Tests, from `benefitsync/`, use a `benefitsync_test` database:

   ```
   npm test
   npm run test:integration
   npm run platform:check
   ```

## Real accounts: recipes and PointWise Sync

The demo providers are fictional. To keep your **real** memberships up to date, both services read the programs' own account pages with Playwright, using **recipes**: data that says where to sign in and which element holds which value. The full guide is [sync-recipes-and-runner.md](../sync-recipes-and-runner.md).

```bash
bash sync.sh setup        # pick your programs; for each you see its terms note and type yes; this Mac is paired
bash sync.sh test HH_HONORS     # read once in your browser and print what was read
bash sync.sh teach HH_HONORS    # point at the values on the page when a starter recipe misses one
```

1. Airlines, hotels and banks run in **your own browser** on this Mac, through PointWise Sync (`sync-runner/`). You sign in there yourself, and no password is stored, unless you tick **Let PointWise Sync fill in my sign-in** on the Connect page (see below). Cash-back portals and the demo sites run **headless** in the service.
2. Every starter recipe is **off** until you turn it on, and is **unverified** until you test it. Chase's terms forbid automation: it warns you more strongly.
3. Then connect each membership in **Settings → Integrations**. The first read opens a Chrome window: sign in there (verification codes too).
4. `bash sync.sh agent install` starts PointWise Sync at login. `bash sync.sh status` shows what is on.
5. Tests: `cd sync-runner && npm test` runs teach mode, sign-in, the job loop and `sync.sh` in real Chrome.

### Filling in your sign-in in your own browser

For a program that runs in your browser, the Connect page (Settings → Integrations → *Continue to LoyaltySync* or *BenefitSync*) has **Let PointWise Sync fill in my sign-in, so scheduled reads work without me**. Tick it and enter your username and password:

- The password is encrypted in that service's vault, as for a headless program. PointWise never sees it.
- When PointWise Sync claims a read (or an offer to add) for that connection, the service sends the credential with that one job, and only to a paired PointWise Sync over HTTPS or on the same computer. Over plain `http://` across a network it is refused, and the refusal is logged. Every release is in the service's audit log (`SECRET_READ`, `RELEASED_TO_RUNNER`).
- PointWise Sync types it into the program's sign-in form, uses it for that sign-in only and keeps it nowhere: not on disk, not in its log, not in the result.
- A CAPTCHA or verification code still waits for you in the window. A password the program does not accept is not tried again: the window asks you to sign in yourself.
- To change the password, connect again and type the new one; to keep the saved one, leave the field empty. Untick the box to delete it.

A program is still either headless or in your browser (`bash sync.sh engine <P> local|headless`); both use the same saved password. If a site refuses a sign-in, the run stops and backs off as before: nothing switches engines on its own.

## When something goes wrong

| Symptom | Fix |
|---|---|
| `sync.sh`: "PointWise Sync is not running on your computer" on a run | `bash sync.sh runner start` (or `agent install`); a LOCAL provider is read only while the runner runs |
| `sync.sh test`: "Recipe needs teaching: … not found" | the site changed or the starter guessed wrong: `bash sync.sh teach <PROVIDER>` |
| `port is already allocated` (3000, 4000, 5432, 6379) | something else uses it. Stop it, or `docker compose stop` the service you are about to run on your machine. |
| `Can't reach database server at localhost:5432` | `docker compose up -d postgres` and wait for healthy |
| `Environment variable not found: DATABASE_URL` | you are not in `backend/`, or `.env` is missing: `cp .env.example .env` |
| the web app shows network errors | the API is not running on 4000. Check `curl localhost:4000/health`. |
| `Type '…' is not assignable` after pulling new code | `npx prisma generate` in `backend/` (the data model changed) |
| the data model changed and the API refuses to start | `npx prisma migrate deploy` |
| emails do not arrive | they go to MailHog at http://localhost:8025, never to real inboxes |
| you want a clean slate | Docker stack: `bash start.sh --reset`, then `bash start.sh`. Only the API's database (Path B): `make db-reset YES=1` |
| not sure what is wrong | `make doctor` lists what is missing, mismatched or not running |
| Google/Apple sign-in fails with 403 "Invalid internal secret" (Path B) | `INTERNAL_API_SECRET` differs between `backend/.env` and `frontend/.env.local`. Make them the same and restart both |
| `TOKEN_ENC_KEY must be set` | `backend/.env` is from before this setting: add `TOKEN_ENC_KEY=` with the value from `.env` |
| macOS asks "Do you want the application node to accept incoming network connections?" | `next dev` and the API listen on every network interface. **Deny** is fine: your browser on this Mac still reaches localhost. Allow it only to open the app from your phone on the same network |
| `start.sh` or `make setup` says port 5432 or 6379 is taken | a Postgres or Redis installed on the Mac is running: `brew services stop postgresql@16 redis` (or the name `brew services list` shows), then try again |
| odd errors after switching Node versions | `nvm use` (reads `.nvmrc`), then `bash scripts/setup.sh` reinstalls the packages that need it |
| `start.sh` says a port is taken (4100, 4200, 4199, 4299 too) | another program listens there; `lsof -nP -iTCP:<port> -sTCP:LISTEN` shows which |
| Settings → Integrations says a sync service is not set up | `bash start.sh --status`; check `docker compose logs loyaltysync benefitsync` |

## Rules for this project

These apply to code and to anything you commit:

- **No real personal data in the repository.** Never commit statements, workbooks, database dumps, logs or real card numbers, e-mail addresses or names. `.gitignore` covers the usual places; look at `git status` before every commit.
- **Free solutions only.** Do not add a paid API, aggregator or hosting dependency. A paid option may be written down in `docs/`, never wired in.
- **No automation against bank or card-issuer sites.** No logins, scraping or bots. Assisted activation, where the member does the clicking, is the pattern.
- **Card data stays local.** Raw card data never goes to an AI provider. Only the opt-in, pseudonymized view described in `docs/architecture-decisions.md` (ADR-004a) may.

## Next

[Guide 2](02-self-host-install.md) puts PointWise on a server. [Guide 3](03-automated-deployment.md) makes updating it automatic.
