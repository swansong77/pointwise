# sync-platform

_Date: 2026-11-30 · Code: [`sync-platform/`](../sync-platform) · Used by: [LoyaltySync](loyaltysync-architecture.md), [BenefitSync](benefitsync-architecture.md)_

The sync services are separate products, each with its own database, container and release. They are built on one shared platform, so the security and account-safety rules are the same everywhere and are written once.

```
PointWise (orchestration and intelligence)
   ├── LoyaltySync   loyalty balances, status, certificates, travel credits, cash back
   ├── BenefitSync   card credits, statement credits, enrollment, merchant offers, best card
   ├── OfferSync     (future)
   └── TravelSync    (future)
        all on sync-platform: vault · governor · scheduler · approvals · provider health · connector SDK · events · audit · tenancy
```

## What it provides

| Area | Files | What it does |
|---|---|---|
| Vault | `src/vault/` | `SecretVault`. Local AES-256-GCM envelope encryption by default, with an optional HashiCorp Vault OSS adapter |
| Sync safety | `src/safety/` | The governor, frequency tiers, activity score, backoff, session reuse, thresholds, dispatch, health and risk scores, and `actions.ts` for actions the member approves |
| Connector SDK | `src/connectors/` | `IConnector`, the OAuth base with PKCE, HTTP limits, the registry, the browser engine (`PageDriver`, push-back detectors, declared actions) and read-only Gmail and Graph mailbox connectors |
| Sync runner | `src/sync/` | Runs one link: governor, then the authentication ladder, then read, validate, normalize, the domain hook, then approved actions. Also the counters and the scheduler |
| Events | `src/events/` | The versioned contract `sync-platform/event@1`, HMAC signing, and the outbox with delivery |
| Tenancy and audit | `src/tenancy/`, `src/audit/` | Hashed API keys with scopes, tenant isolation, signed page tokens, and an append-only audit log |
| Gateway | `src/gateway/` | The shared tenant API (households, members, links, approvals, events, webhook), the operator API (tenants, policies, health, audit) and the hosted consent and approval pages |
| Models | `prisma/platform.prisma` | Tenant, ApiKey, AuditLog, VaultSecret, Household, Member, ProviderPolicy, ProviderLink (with `permissions`), LinkSyncState, HumanApproval, LinkCounter, ProviderHealthDaily, SyncRun and OutboxEvent |

## How a service uses it

A service supplies four things:
- **`SyncDomain`:** where observations go (`apply`), what counts as activity, actions to take after a read (`afterRead`), the daily scan, fixture providers, and extra consent options.
- **A provider catalog:** names and default frequencies.
- **A connector registry.**
- **Its own routes.**

Everything else is mounted from the platform (`PLATFORM_CONTROLLERS`, `platformProviders(config)`, `bootstrapService`).

### Why the code is copied in rather than imported as a package

Each service builds from its own folder and generates its own Prisma client. A compiled shared package would need to import a Prisma client it cannot resolve. So `sync-platform` is source code:

- **Copying:** `node ../sync-platform/scripts/sync-into.js .` (`npm run platform:sync`) copies `src/` into `<service>/src/platform/`. Every copied file is marked as generated.
- **The schema:** each service's `prisma/schema.prisma` is assembled from `head.prisma`, `platform.prisma` and the service's `domain.prisma`. A domain model can add a relation to a platform model with a `// platform:extend <Model>` block.
- **Drift check:** `npm run platform:check` fails when a copy differs. It runs in each service, in `docker/validate-portfolio.sh`, and should run in CI.
- **Editing:** change files in `sync-platform/`, never in a service's `src/platform/`.

## Event contract

```json
{ "schema": "sync-platform/event@1", "service": "benefitsync", "id": "…", "type": "OfferAdded", "occurredAt": "…",
  "household": { "id": "…", "externalRef": "…" }, "member": { "id": "…", "externalRef": "…", "displayName": "…" },
  "subject": { "id": "…", "kind": "CARD", "provider": "AMEX", "type": "AMEX_PLATINUM", "last4": "1001", "label": null },
  "link": { "id": "…", "tier": "AGENT" }, "reliability": 70, "observations": [ … ], "detail": { … } }
```

- **Headers:** `X-Sync-Signature: t=<unix>,v1=<HMAC-SHA256(secret, "t.body")>`, `X-Sync-Event-Id` and `X-Sync-Service`.
- **Delivery:** at least once. Receivers check the schema, the service and the signature (5-minute tolerance), and deduplicate by `id`.
- **Shared event types:** `SyncDisabled` and `ApprovalRequested`. Each service adds its own.
- **In PointWise:** `backend/src/domain/sync-events.ts` handles both services and records processed events in `SyncReceipt`. It still accepts LoyaltySync's earlier header and envelope.

## Tests

`cd sync-platform && npm test` runs 63 tests:
- the safety rules, at 95% line and 90% branch coverage;
- the vault;
- the browser engine against a fixture site, including an approved action that is confirmed by reading the page again;
- OAuth, HTTP limits and the mailbox sources;
- signing and tenancy;
- the action caps.
