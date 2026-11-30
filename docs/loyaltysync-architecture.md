# LoyaltySync architecture

_Date: 2026-11-29, updated 2026-11-30 (now built on [sync-platform](sync-platform.md), next to [BenefitSync](benefitsync-architecture.md)) · Code: [`loyaltysync/`](../loyaltysync) · Related: [loyaltysync-sync-safety.md](loyaltysync-sync-safety.md), [loyaltysync-security.md](loyaltysync-security.md), [loyaltysync-connector-sdk.md](loyaltysync-connector-sdk.md), [loyalty-automation-architecture.md](loyalty-automation-architecture.md)_

LoyaltySync is a **separate service**. It tracks loyalty accounts, points, elite status, certificates, travel credits and cash back for households, and keeps them in sync. PointWise is one of its tenants, and any other application can be one too.

**PointWise never signs in to a loyalty program, scrapes a page or runs a bot.** When automated reading is needed, LoyaltySync does it under its own safety rules. PointWise only receives the results, as signed events.

```
 member's browser ──► LoyaltySync hosted pages (consent · credentials · OAuth · MFA / CAPTCHA approvals)
                                │
 PointWise ── API key ──► Gateway (REST v1, tenant-scoped, RBAC scopes, audit)
     ▲                          │
     │                 ┌────────┴─────────┐
     │            SyncGovernor (safety)   Hosted connect / approve
     │                 │
     │     ┌───────────┼───────────────┐
     │   API tier   Email tier     Agent tier         ← connectors (IConnector)
     │   OAuth+PKCE  Gmail/Graph    browser engine     read-only, allow-listed hosts
     │     └───────────┼───────────────┘
     │          validate → normalize (shared parsers)
     │                 │
     │          Warehouse (accounts, append-only history, certificates, cash back)
     │                 │  same transaction
     │          Outbox events ── signed webhook (HMAC-SHA256) ──┐
     │                                                          │
     └── POST /api/v1/integrations/loyaltysync/webhook ◄────────┘
          → LoyaltyIngestService.apply (provenance, reliability, conflicts)
```

## Components

| Component | Where | What it does |
|---|---|---|
| Gateway | `src/gateway/` | REST API v1. Tenant API keys with scopes, every query filtered by the key's tenant, an operator admin API, and hosted pages |
| Tenancy | `src/tenancy/` | Tenants, hashed API keys, scopes (`accounts:read`, `sync:run`, `connect:write`, `webhooks:manage`, `admin`), signed short-lived page tokens |
| Vault | `src/vault/` | `SecretVault`. The default is local AES-256-GCM envelope encryption with one data key per tenant; HashiCorp Vault OSS is optional |
| Connector SDK | `src/connectors/sdk/` | `IConnector` (connect, authenticate, sync, validate, normalize, disconnect), base classes, five templates and a registry |
| API tier | `src/connectors/api/` | A generic OAuth 2 + PKCE connector and the mock provider |
| Email tier | `src/connectors/email/` | Gmail (`gmail.readonly`) and Microsoft Graph (`Mail.Read`), plus forwarded email. Parsed with PointWise's own rules |
| Agent tier | `src/connectors/agent/` | Browser engine behind a `PageDriver` (Playwright, plain HTTP, and later OpenClaw or browser-use), push-back detectors and site scripts |
| Sync safety | `src/safety/` | The governor plus pure rules: frequency, activity, backoff, session reuse, thresholds, dispatch, health and risk |
| Sync | `src/sync/` | Runs one link end to end, holds the counters, and the scheduler (BullMQ, `attempts: 1`) |
| Warehouse | `src/warehouse/` | Accounts, append-only `BalanceSnapshot` / `StatusSnapshot`, certificates and cash back. Full account numbers are sealed |
| Events | `src/events/` | Transactional outbox, signed delivery, the pull API and the daily expiry scan |
| Recommendations | `src/recommend/` | Expiry prevention, transfers, certificate use, status requalification and family pooling (pure) |
| Audit | `src/audit/` | An append-only log of API calls, secret writes, syncs, sign-ins, CAPTCHAs, MFA, throttling, approvals and backoff |

## The three tiers

| Tier | Default reliability | How it reads | Needs |
|---|---|---|---|
| **API** | 100 (PointWise: `OFFICIAL_API`) | OAuth 2 with PKCE, read-only scopes, rotating refresh tokens | The operator has reviewed the provider's terms, and the member has authorized access |
| **Email** | 80 (`EMAIL`) | The member's own mailbox, read-only, only messages from known loyalty senders | The member's OAuth grant. It never signs in to a program |
| **Agent** | 70 (`AGGREGATOR`) | The member's own account pages, read-only, at a careful pace | The operator has reviewed the terms, the member has consented, and the member's credentials are in the vault |

**No real program's API or web script ships.** None of the listed programs offers a public member API today, and every agent script waits for a terms review. The fictional mock provider (`mock-site/`) exercises every path end to end. Mailbox sync works now with free Google and Microsoft OAuth clients.

**One shared parser.** The email tier parses with PointWise's deterministic rules. `npm run core:sync` copies them into `src/core/vendor`, and `core:check` fails when the copies drift. Both services build from their own folders, so neither imports the other's source.

## Events

| Event | When | PointWise does |
|---|---|---|
| `PointsUpdated` | A balance, pending balance or expiry changed | Applies it as balance observations |
| `StatusChanged` | The elite level changed | Applies it as a status observation |
| `CertificateAdded` | A new certificate or travel credit appeared | Records the certificate (deduplicated) |
| `PointsExpiring` / `CertificateExpiring` / `TravelCreditExpiring` | Daily scan, at 90, 60, 30 and 7 days, once per item and threshold | Records an expiry notice. PointWise's own scan raises the alert |
| `SyncDisabled` | Paused or turned off by the safety rules | Updates the connection status and notifies the member |
| `ApprovalRequested` | A CAPTCHA, an MFA prompt or a reconnect is needed | Shows "Act on it" with LoyaltySync's approval link and notifies the member |

**Delivery.** Events are written to the outbox in the same transaction as the change. They are delivered at least once, with retries at 1, 5, 30, 120 and 720 minutes, and stay readable from `GET /v1/events` for tenants without a webhook.

**Signing.** Each delivery carries `X-LoyaltySync-Signature: t=<unix>,v1=<HMAC-SHA256("t.body")>`, with a 5-minute tolerance, and `X-LoyaltySync-Event-Id` for deduplication.

## Data model (its own database)

| Area | Tables |
|---|---|
| Tenancy and RBAC | `Tenant`, `ApiKey`, `AuditLog` |
| Households | `Household`, `Member` (Self, Spouse, Child, Parent, Business Partner, Other). `Member` also holds upcoming travel and last activity for the activity score |
| Links and safety | `ProviderPolicy`, `ProviderLink`, `LinkSyncState`, `HumanApproval`, `LinkCounter`, `ProviderHealthDaily` |
| Warehouse | `LoyaltyAccount`, `BalanceSnapshot`, `StatusSnapshot`, `Certificate`, `CashbackAccount` |
| Sync and events | `SyncRun`, `OutboxEvent`, `VaultSecret` |

Every row a tenant owns carries `tenantId`. Every handler takes the tenant from its API key, never from the request, and an id from another tenant behaves as if it does not exist. The integration test checks this for households, members, links, approvals, events and hints.

## PointWise integration

PointWise's side is small:

- **`backend/src/loyaltysync/`:** the client, the service, and the webhook endpoint `POST /api/v1/integrations/loyaltysync/webhook` (raw body, signature-verified, deduplicated through `LoyaltySyncReceipt`).
- **Mapping:** `domain/loyaltysync-events.ts` maps events to `ParsedObservation[]`. The API tier maps to `OFFICIAL_API`, email to `EMAIL`, and the agent tier to `AGGREGATOR`, each with the event's reliability. Everything goes through `LoyaltyIngestService.apply`. An agent-tier value therefore cannot overrule a fresher official one.
- **Links:** `LoyaltySyncLink` keeps only remote ids and status. A link made for one PointWise account updates exactly that account. A mailbox link is matched by program code within the member's accounts.
- **What PointWise sends:** opaque references (HMACs of its user and profile ids), a display name and the relationship. **Never credentials:** the member types those into LoyaltySync's page, which PointWise opens in a new tab.
- **The page:** **Settings → Integrations** (`/settings/integrations`, previously a placeholder) lists connections, their state, any notice with its "Act on it" link, and Sync now, Resume and Disconnect buttons.
- **Off unless configured:** without `LOYALTYSYNC_URL`, `LOYALTYSYNC_API_KEY` and `LOYALTYSYNC_WEBHOOK_SECRET`, the page says sync is off and nothing else changes.
- **Not mapped yet:** cash-back observations are not mapped to PointWise's `UserCashbackAccount`. That is a small follow-up through `LoyaltyService.setCashbackBalance`.

## Deployment and scale

- **One image, two roles:** `ROLE=api` serves HTTP and the hosted pages; `ROLE=worker` runs the scheduler, delivery and the expiry scan. Both are stateless; state lives in Postgres and Redis.
- **Horizontal scaling:** run more API replicas behind a load balancer. Workers share BullMQ queues (`ls:` prefix), and the scheduler's lease keeps a link from being picked twice.
- **Toward millions of accounts:** partition `BalanceSnapshot` and `AuditLog` by month, move `LinkCounter` to Redis with TTLs (the interface is already per bucket), and run one scheduler per shard of links (hash of `linkId`).
- **Multi-region and multi-cloud:** pin each tenant to a home region. The vault interface takes a regional KMS or Vault, and events carry their own ids, so cross-region replication can deduplicate. This is a deployment design; nothing region-specific is built.
- **Locally:** the compose profiles `loyaltysync` (service and worker) and `loyaltysync-demo` (mock provider). See the [local development guide](guides/01-local-development.md#loyaltysync-optional).
