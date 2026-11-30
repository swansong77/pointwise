# LoyaltySync

A separate, multi-tenant service that keeps loyalty data in sync: points, elite status, certificates, travel credits and cash back, across a household. It reads through three tiers:

- **API:** OAuth with PKCE.
- **Email:** read-only Gmail or Outlook, plus forwarded mail.
- **Agent:** a browser engine reading the member's own account pages.

Every sync passes through one safety gate that puts the account first. Results go to tenants as signed events. PointWise is one tenant, and it never signs in anywhere itself.

- Architecture: [docs/loyaltysync-architecture.md](../docs/loyaltysync-architecture.md)
- Sync safety (tiers, backoff, thresholds, CAPTCHA and MFA): [docs/loyaltysync-sync-safety.md](../docs/loyaltysync-sync-safety.md)
- Security (vault, RBAC, tenant isolation, threat model): [docs/loyaltysync-security.md](../docs/loyaltysync-security.md)
- Writing a connector: [docs/loyaltysync-connector-sdk.md](../docs/loyaltysync-connector-sdk.md)

## Run

```
npm ci && npx prisma generate
LS_DATABASE_URL=postgresql://pointwise:pointwise@localhost:5432/loyaltysync npx prisma migrate deploy
ROLE=all LS_DATABASE_URL=... LS_MOCK_PROVIDER_URL=http://localhost:4199 npm run build && node dist/main.js
node mock-site/server.js        # the fictional provider, on :4199
```

Or with Docker, from the repository root: `docker compose --profile loyaltysync --profile loyaltysync-demo up -d`. See the [local development guide](../docs/guides/01-local-development.md#loyaltysync-optional).

## Test

```
npm test                  # unit: safety rules (95/90 coverage gate), vault, connectors against the mock site, events, recommendations
npm run test:integration  # Postgres (loyaltysync_test): tenancy, consent, OAuth, governed syncs, backoff, CAPTCHA/MFA, webhooks
npm run core:check        # the shared email parser matches PointWise's
```

## Layout

| Folder | What it holds |
|---|---|
| `src/gateway` | API v1 and the hosted pages |
| `src/tenancy` | Keys, scopes and tokens |
| `src/vault` | The secret vault |
| `src/connectors` | The SDK and the three tiers |
| `src/safety` | The governor and its pure rules |
| `src/sync` | Runs, counters and the scheduler |
| `src/warehouse` | Accounts, history and certificates |
| `src/events` | The outbox, signing, delivery and expiry scan |
| `src/recommend` | Recommendations |
| `src/audit` | The append-only audit log |
| `src/core/vendor` | The parsers shared with PointWise (generated) |
| `mock-site` | The fictional provider |
