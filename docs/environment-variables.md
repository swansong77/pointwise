# Environment variables

Every setting PointWise, LoyaltySync and BenefitSync read, where it goes, and what happens without it.

**Where settings live**

| File | Used by | Written by |
|---|---|---|
| `.env` (from [`.env.example`](../.env.example)) | the Docker development stack: `docker-compose.yml` passes these to every container | `bash start.sh`, `bash scripts/setup.sh` |
| `backend/.env` (from [`backend/.env.example`](../backend/.env.example)) | the API, worker, scheduler and seed when they run on your machine (Guide 1, Path B) | `bash scripts/setup.sh` |
| `frontend/.env.local` (from [`frontend/.env.example`](../frontend/.env.example)) | the web app when it runs on your machine (`npm run dev`) | `bash scripts/setup.sh` |
| `.env` on a server (from [`deploy/production.env.example`](../deploy/production.env.example)) | `docker-compose.prod.yml` | `deploy/install.sh` (fresh secrets), `deploy/migrate.sh` |

All of them are ignored by git. **Default** below is what applies when the variable is unset. For the Docker stack that is the value in `docker-compose.yml`; a server's installer writes its own production values. **Required** means the service does not start, or the feature named does not work, without it.

When the same secret appears in two files, the values must match. `bash scripts/doctor.sh` (`make doctor`) checks this.

| Must match | Where |
|---|---|
| `INTERNAL_API_SECRET` | the API (`backend/.env`) and the web app (`frontend/.env.local`). Otherwise Google/Apple sign-in fails with 403 |
| `TOKEN_ENC_KEY` | `.env` and `backend/.env`, if both ways of running share one database. Otherwise saved secrets cannot be read |
| `LOYALTYSYNC_API_KEY` / `_WEBHOOK_SECRET`, `BENEFITSYNC_*` | PointWise and the sync service. The compose files pass one value to both sides |

## Core app

| Variable | Required? | Default / example | Purpose |
|---|---|---|---|
| `TZ` | no | `America/New_York` | Clock of every app service: logs, the default hour for scheduled syncs, dates the server renders. Use an IANA name, not an abbreviation such as `EDT`. The database and the job schedule stay on UTC |
| `NODE_ENV` | no | `production` in Docker, `development` in `backend/.env` | Node.js mode |
| `PORT` | no | `4000` | The API's port |
| `APP_URL` | yes | `http://localhost:3000` | The web address used in e-mail links. Also the passkey origin |
| `CORS_ORIGINS` | yes | `http://localhost:3000` | Browser origins allowed to call the API directly |
| `API_INTERNAL_URL` | yes (web) | `http://localhost:4000`; in Docker `http://backend:4000` | Where the web app's server forwards `/api/v1/*` |
| `NEXT_PUBLIC_API_URL` | no | `http://localhost:4000` (a build argument) | Baked into the web image at build time |
| `NEXTAUTH_URL` | yes (web) | `http://localhost:3000` | The web app's own address for NextAuth redirects |
| `BILLING_PROVIDER` | no | `mock` | Plans and billing: `mock` (default, instant activation), `stripe`, or `lemonsqueezy` (hosted checkout/portal + signed webhooks) |
| `APP_PUBLIC_URL` | no | `APP_URL` / first `CORS_ORIGINS` | Origin used for Stripe/LemonSqueezy return and portal redirect URLs |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | when `stripe` | empty | Stripe API key & HMAC webhook secret (`POST /api/v1/subscription/webhook/stripe`) |
| `STRIPE_PRICE_MONTH`, `_YEAR`, `_LIFETIME` | when `stripe` | empty | Stripe recurring/one-time price IDs for Pro tiers |
| `LEMONSQUEEZY_API_KEY`, `LEMONSQUEEZY_WEBHOOK_SECRET`, `LEMONSQUEEZY_STORE_ID` | when `lemonsqueezy` | empty | LemonSqueezy API key, HMAC secret (`POST /api/v1/subscription/webhook/lemonsqueezy`), and store ID |
| `LEMONSQUEEZY_VARIANT_MONTH`, `_YEAR`, `_LIFETIME` | when `lemonsqueezy` | empty | LemonSqueezy product variant IDs for Pro tiers |
| `PUBLIC_SIGNUP` | no | `true` (dev); a server install writes `false` | `false` closes the sign-up page; administrators add members |
| `SWAGGER_ENABLED` | no | on | `false` hides the API reference at `/api/docs` |
| `TRUST_PROXY` | no | `loopback, uniquelocal` | Express `trust proxy` setting, which decides how client IPs are read behind Caddy |
| `APP_VERSION` | no | `0.1.0` | Shown on the admin status page and in export bundles |
| `ROTATING_AUTO_FETCH` | no | `true` | The daily job reads issuers' **public** rotating-category pages when a quarter is missing |
| `OFFER_AUTO_PUBLISH` | no | `true` | Publishes issuer-verified offer changes from the scheduled refresh; `false` always waits for review |
| `CARD_SOURCE_ALLOWED_DOMAINS` | no | empty | Extra issuer domains the catalog refresh may read, beyond the built-in list |
| `CARD_SOURCE_MIN_INTERVAL_MS` | no | `5000` | Minimum wait between catalog requests to one host |
| `CASHBACK_READ_MIN_INTERVAL_MS`, `CASHBACK_READ_MAX` | no | `5000`, `25` | Pacing of cash-back portal reads |
| `OFFER_MOCK_ENABLED` | no | on | `false` switches off the fictional mock issuer in offer automation |
| `OFFER_SYNC_PACING` | no | on | `off` removes the waits between offer-sync steps (tests) |
| `PDF_MAX_PAGES` | no | `40` | Page limit for the sandboxed statement PDF reader |

## Database and queue

| Variable | Required? | Default / example | Purpose |
|---|---|---|---|
| `DATABASE_URL` | yes | `postgresql://pointwise:pointwise@localhost:5432/pointwise?schema=public`; in Docker it is built from `POSTGRES_PASSWORD` and `POINTWISE_DB` | The API's database |
| `POSTGRES_PASSWORD` | yes | `pointwise` | Password of the `pointwise` Postgres user. It applies only when the database volume is first created |
| `POINTWISE_DB` | no | `pointwise` | The API's database name in Docker. `docker/validate-portfolio.sh` points it at `pointwise_e2e` during end-to-end runs |
| `REDIS_URL` | yes | `redis://localhost:6379`; in Docker `redis://redis:6379` | BullMQ queues and caches |
| `RUN_MIGRATIONS` | no | `true` on the API container | Applies migrations when the API container starts |
| `RUN_SEED` | no | `true` (dev stack) | Runs the seed when the API container starts |
| `SEED_CATALOG` | no | `demo` for `npm run seed`; `both` for the Docker stack | `demo`: a fictional catalog and sample members (what the tests expect). `real`: the curated real-card list. `both`: both of them |
| `SEED_RETIRE_DEMO` | no | `true` | With `both`, hides the fictional cards from the public catalog; demo accounts keep theirs |
| `SEED_DEMO_USERS` | no | on | `false` creates no sample members |
| `LS_DATABASE_URL`, `BS_DATABASE_URL` | yes (sync) | `.../loyaltysync`, `.../benefitsync` on the same Postgres | The sync services' own databases |
| `LS_REDIS_URL`, `BS_REDIS_URL` | yes (sync) | `redis://redis:6379/2`, `/3` | The sync services' queues |
| `LS_TEST_DATABASE_URL`, `BS_TEST_DATABASE_URL` | no | `.../loyaltysync_test`, `.../benefitsync_test` on localhost | Integration-test databases, created by the tests themselves |

## Security and secrets

Run `bash start.sh --fresh-secrets` or `bash scripts/setup.sh` on a fresh machine to replace the public development values with random ones. A server always gets random ones.

| Variable | Required? | Default / example | Purpose |
|---|---|---|---|
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | yes | `dev-…-change-me-…` | Sign access and refresh tokens (at least 32 characters). Changing them signs everyone out |
| `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL_DAYS` | no | `900` s, `30` days | Token lifetimes |
| `INTERNAL_API_SECRET` | yes | `dev-internal-secret-change-me` | Proves to the API that a request comes from the web app's server (OAuth exchange, sign-in throttling). It must match in both |
| `NEXTAUTH_SECRET` | yes (web) | `dev-nextauth-secret-…` | Encrypts the web app's session cookie |
| `TOKEN_ENC_KEY` | yes | `dev-token-encryption-key-…` | AES-256-GCM key for secrets at rest: bank tokens, mailbox tokens, and secrets inside backups (at least 32 characters). **Never change it once there is data** |
| `CREDENTIAL_ENC_KEY` | no | `dev-credential-encryption-key-…` (dev only) | AES-256-GCM key for stored program sign-ins (ADR-036), separate from `TOKEN_ENC_KEY` (at least 32 characters). Empty turns stored sign-ins off. Backups re-encrypt them; never change it in place once sign-ins are stored |
| `AW_VALUES_DISABLED` | no | unset | `true` stops the weekly fetch of AwardWallet's published point values |
| `AW_VALUES_URL` | no | AwardWallet's feed | Another address for the point values feed (a saved copy) |
| `RATE_LIMIT_PER_MIN` | no | `100` | Requests per minute per client |
| `AUTH_RATE_LIMIT_PER_MIN` | no | `30` | Sign-in and sign-up requests per minute per client |
| `LOGIN_FREE_TRIES`, `LOGIN_MAX_DELAY_SEC` | no | `5`, `900` | Wrong passwords allowed before waits start, and the longest wait, per account |
| `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGINS` | no | derived from `APP_URL` | Serve passkeys for another host name or extra origins |
| `BACKUP_PASSPHRASE` | no | empty | Turns on the nightly encrypted backup (at least 12 characters). Without it a backup cannot be read |
| `BACKUP_DIR` | no | `/var/backups/pointwise`; `../backups` in `backend/.env` | Where backups are written |
| `BACKUP_KEEP`, `BACKUP_MAX_MB` | no | `7`, `2048` | Number of nightly backups kept; size limit for a restore upload |
| `BACKUP_INCLUDE_EPHEMERAL` | no | `false` | Also back up sessions and other short-lived rows |
| `PW_PASSPHRASE` | CLI only | none | Passphrase for `pointwise-admin.js backup/restore` (`deploy/backup.sh`, `deploy/restore.sh`) |

## Sign-in, e-mail and notifications

| Variable | Required? | Default / example | Purpose |
|---|---|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | no | empty | "Sign in with Google" on the web app (NextAuth). A free OAuth client |
| `APPLE_ID`, `APPLE_SECRET` | no | empty | "Sign in with Apple" |
| `SMTP_HOST`, `SMTP_PORT` | yes (mail) | `mailhog`, `1025` in Docker; `localhost`, `1025` in `backend/.env` | Outgoing mail. In development everything goes to MailHog (http://localhost:8025) |
| `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_SECURE` | no | empty, `false` | SMTP login; `SMTP_SECURE=true` for port 465 |
| `MAIL_FROM` | no | `PointWise <no-reply@pointwise.local>` | Sender address |
| `MAIL_DISABLED` | no | off (dev); `true` on a new server until SMTP is set | `true` sends no mail |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | no | empty | Web push. Generate them with `npx web-push generate-vapid-keys`; without them push is off |
| `VAPID_SUBJECT` | no | `mailto:alerts@pointwise.local` | Push contact (`mailto:` or `https:`). An empty value uses the default |

## Bank connections and alert e-mails (automatic capture)

| Variable | Required? | Default / example | Purpose |
|---|---|---|---|
| `BANK_PROVIDER` | no | `none` | `plaid` turns on bank connections |
| `PLAID_ENV`, `PLAID_CLIENT_ID`, `PLAID_SECRET` | with Plaid | `sandbox` | Plaid keys (sandbox keys are free) |
| `PLAID_WEBHOOK_URL` | no | empty | Public HTTPS address of `/api/v1/connections/plaid/webhook`, so new transactions arrive without waiting for the daily sync |
| `INBOUND_EMAIL_DOMAIN` | for alert e-mails | empty (off) | Domain of members' forwarding addresses (`u-<token>@domain`) |
| `INBOUND_EMAIL_SECRET` | for alert e-mails | empty (off) | Shared secret your inbound mail provider sends in `X-Inbound-Secret` to `POST /api/v1/inbound/email` (at least 24 random characters) |
| `INBOUND_AUTHSERV_ID` | no | empty | The authserv-id your provider writes in `Authentication-Results`. Only that header's DKIM/DMARC verdict is trusted |
| `INBOUND_EXTRA_SENDER_DOMAINS` | no | empty | Extra card-issuer sender domains (credit unions and similar) |
| `MAILBOX_ALLOW_PRIVATE_HOSTS` | no | `false` | Development only: allow IMAP hosts on private networks (blocked to prevent SSRF) |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | no | empty | Read-only Gmail connection for importing statements and alerts (your own free app registration) |
| `MICROSOFT_OAUTH_CLIENT_ID`, `MICROSOFT_OAUTH_CLIENT_SECRET` | no | empty | The same for Outlook |
| `SYNC_ORCHESTRATOR_ENABLED` | no | `true` | `false` stops the `sync-orchestrate` job from nudging channels (mailbox sync, PointWise Sync hints, bank sync). The sync status is still shown ([sync-orchestrator.md](sync-orchestrator.md)) |
| `SYNC_ORCHESTRATOR_MAX_PER_RUN` | no | `50` | At most this many targets dispatched per run, across all households |

To try alert e-mails locally:

1. Uncomment the `INBOUND_*` examples in `.env` (or `backend/.env`) and restart the API.
2. Run `bash scripts/send-test-alert.sh`.

## AI (all optional)

Raw card data never goes to an AI provider (ADR-004a in `docs/architecture-decisions.md`).

| Variable | Required? | Default / example | Purpose |
|---|---|---|---|
| `AI_ENABLE_MOCK` | no | `true` | An offline demo model, so the AI features work without any key |
| `AI_MONTHLY_TOKEN_BUDGET`, `AI_RATE_LIMIT_PER_MIN` | no | `2000000`, `20` | Spending and rate limits |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `AZURE_OPENAI_API_KEY`, `XAI_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY` | no | empty | Cloud model keys, paid by you to the provider |
| `OLLAMA_BASE_URL` | no | `http://host.docker.internal:11434/v1` | A local Ollama (free) |
| `OPENCLAW_BASE_URL`, `OPENCLAW_GATEWAY_TOKEN` | no | `http://host.docker.internal:18789/v1`, empty | A self-hosted OpenClaw gateway |
| `MCP_ALLOWED_HOSTS` | no | empty | MCP servers allowed over plain http (internal hosts only); all others must use https |
| `CARD_RESEARCH_MODEL` | no | empty | Preferred model for the admin card-research agent |
| `CARD_RESEARCH_LEAD_DOMAINS` | no | `doctorofcredit.com,thepointsguy.com,milemoa.com` | Sites the research agent may read for leads only; an empty value means none |
| `MOCK_RESEARCH_BASE_URL` | no | a demo URL | The mock model's card-research answer (tests) |

## LoyaltySync and BenefitSync (sync pipelines)

Each service reads its own settings with the prefix `LS_` (LoyaltySync) or `BS_` (BenefitSync). The table shows `LS_`; every `LS_` row exists as `BS_` too. PointWise itself never signs in anywhere; these services do, under their safety rules ([sync-platform.md](sync-platform.md)).

**PointWise ↔ the services**

| Variable | Required? | Default / example | Purpose |
|---|---|---|---|
| `LOYALTYSYNC_URL`, `BENEFITSYNC_URL` | no | `http://loyaltysync:4100`, `http://benefitsync:4200` in Docker | Where PointWise reaches each service. Set it **empty** to turn the integration off. Path B leaves them unset (off) |
| `LOYALTYSYNC_API_KEY`, `BENEFITSYNC_API_KEY` | with the service | `lsk_devpointwise_…` | PointWise's key on the service (`lsk_<prefix>_<secret>`). The compose files also pass it to the service as `LS_BOOTSTRAP_TENANT_KEY` |
| `LOYALTYSYNC_WEBHOOK_SECRET`, `BENEFITSYNC_WEBHOOK_SECRET` | with the service | `dev-…-webhook-secret-…` | Signs the events the service sends to PointWise (passed on as `LS_BOOTSTRAP_WEBHOOK_SECRET`) |
| `LS_BOOTSTRAP_WEBHOOK_URL` | set by compose | `http://backend:4000/api/v1/integrations/loyaltysync/webhook` | Where events go |
| `LS_WEBHOOK_HTTP_HOSTS` | set by compose | `backend` | Hosts allowed to receive webhooks over plain http (all others need https) |

**The service itself**

| Variable | Required? | Default / example | Purpose |
|---|---|---|---|
| `LS_PORT` | no | `4100` (BenefitSync `4200`) | Port |
| `LS_MASTER_KEY` | yes | `dev-loyaltysync-master-key-…` | Wraps each tenant's data key, which encrypts saved sign-ins and tokens (at least 32 characters). **Never change it once there is data**; `deploy/migrate.sh` re-keys when moving servers |
| `LS_ADMIN_KEY` | yes | `lsk_devadmin_…` | Operator key for `/v1/admin/*` (provider health, audit, terms review) |
| `LS_VAULT` | no | `local` | `local` (encrypted in Postgres) or `hashicorp` (Vault OSS, with `LS_HCV_ADDR` and `LS_HCV_TOKEN`) |
| `LS_PUBLIC_URL` | yes | `http://localhost:4100` | The address members' browsers open for the consent and sign-in pages |
| `LS_TICK_MS` | no | `60000` | How often the scheduler looks for due work |

**Mailbox sync (OAuth)**

| Variable | Required? | Default / example | Purpose |
|---|---|---|---|
| `LS_GOOGLE_CLIENT_ID`, `LS_GOOGLE_CLIENT_SECRET` | no | empty | Read-only Gmail access, through your own free OAuth client. Redirect URI: `<LS_PUBLIC_URL>/oauth/callback` |
| `LS_MICROSOFT_CLIENT_ID`, `LS_MICROSOFT_CLIENT_SECRET` | no | empty | The same for Outlook |

**Demo providers**

| Variable | Required? | Default / example | Purpose |
|---|---|---|---|
| `LS_MOCK_PROVIDER_URL`, `BS_MOCK_ISSUER_URL` | no | `http://loyaltysync-mock:4199`, `http://benefitsync-mock:4299` | The fictional demo program and issuer. Set it **empty** to leave them out (`bash start.sh --no-demo-providers`) |
| `LS_MOCK_PROVIDER_PUBLIC_URL`, `BS_MOCK_ISSUER_PUBLIC_URL` | no | `http://localhost:4199`, `:4299` | Their addresses in your browser |

**User-assisted session sync (real accounts, recipes, PointWise Sync)**

| Variable | Required? | Default / example | Purpose |
|---|---|---|---|
| `LS_AGENT_DRIVER` | no | `playwright` | `playwright` runs headless Chromium inside the service image; `fetch` uses plain HTTP, which is enough only for the demo sites. A provider set to `local` (`bash sync.sh engine <P> local`) runs in your own browser instead |
| `LS_RUNNER_URL` | no | `LS_PUBLIC_URL` | Where PointWise Sync (`sync-runner/`, on your Mac) reaches the service. Use it when the service runs on another machine; across a network the address must be HTTPS or an SSH tunnel to localhost |
| `PLAYWRIGHT_CHROMIUM_PATH`, `LS_CHROMIUM_PATH` | no | Playwright's own Chromium | Use another Chromium binary (services and PointWise Sync) |

## Production server only

These appear only in a server's `.env` ([`deploy/production.env.example`](../deploy/production.env.example), Guide 2).

| Variable | Purpose |
|---|---|
| `PW_PUBLIC_URL` | The address people type (no trailing slash). It sets `APP_URL`, `NEXTAUTH_URL`, `CORS_ORIGINS` and `LS_PUBLIC_URL`/`BS_PUBLIC_URL` |
| `PW_SITE_ADDRESS` | What Caddy answers on: a host name for automatic HTTPS, or `http://host` |
| `PW_HTTP_PORT`, `PW_HTTPS_PORT` | Host ports (80, 443) |
| `PW_ACCESS`, `PW_BIND_PREFIX`, `PW_CADDYFILE`, `PW_TAILSCALE_HOST` | Tailscale access (`deploy/install.sh --tailscale`: `PW_ACCESS=tailscale`) or hybrid access (`--hybrid` / `deploy/hybrid.sh`: `PW_ACCESS=hybrid`, `PW_CADDYFILE=Caddyfile.hybrid`, Caddy on every network with Tailscale's certificate) |
| `PW_CERT_DIR` | Hybrid access: where the certificate for the ts.net name is kept (default `./deploy/certs`, mounted read-only into Caddy at `/certs`; never committed) |
| `PW_LAN_ADDRESS` | Hybrid access: this server's LAN address, recorded for messages and checks (`deploy/hybrid.sh --refresh` updates it) |
| `PW_PREVIOUS_*` | The settings before `deploy/tailscale.sh` or `deploy/hybrid.sh` changed them, so `--off` can restore them |
| `PW_BACKEND_IMAGE`, `PW_FRONTEND_IMAGE`, `PW_LOYALTYSYNC_IMAGE`, `PW_BENEFITSYNC_IMAGE` | Pull prebuilt images instead of building on the server |

## Test-only

| Variable | Used by | Purpose |
|---|---|---|
| `BASE_URL`, `API_URL`, `MAILHOG_URL` | Playwright and Cypress containers | Where the end-to-end tests find the web app, the API and MailHog |
| `PDF_DEBUG` | the API | Logs the PDF reader's internals |
