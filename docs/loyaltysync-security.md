# LoyaltySync security

_Date: 2026-11-29 · Related: [loyaltysync-architecture.md](loyaltysync-architecture.md), [loyaltysync-sync-safety.md](loyaltysync-sync-safety.md)_

## What must never happen

1. **An AI model sees a password, cookie, token, passkey or MFA secret.** No code path gives one to a model. Email parsing is deterministic. Recommendations are computed from normalized numbers. Any later rewording by a model gets only those results, never accounts or messages.
2. **A secret is stored in plain text, logged or returned.** Secrets live only in the vault. Links hold opaque references. The audit log removes secret-looking keys. APIs return masked usernames and the last four digits of account numbers.
3. **One tenant reads another's data.** Every query is scoped by the API key's tenant, and the integration test proves it.
4. **The service bypasses a provider's protections.** It never solves a CAPTCHA, bypasses MFA, rotates IPs, spoofs fingerprints or retries aggressively ([sync safety](loyaltysync-sync-safety.md)).
5. **PointWise handles credentials.** It never does. Members type credentials into LoyaltySync's hosted page, and PointWise only receives signed events.

## Credential vault

`SecretVault` (`src/vault/vault.ts`) offers `put`, `get`, `rotate` and `delete`, with opaque references.

| Adapter | Status | Notes |
|---|---|---|
| `LocalEnvelopeVault` | **Default**, free | AES-256-GCM. A master key (`LS_MASTER_KEY`, at least 32 characters, SHA-256) wraps one data key per tenant, and the data key seals each secret. The tenant id and reference are bound as additional authenticated data, so a value moved to another tenant or reference fails to open. Stored in `VaultSecret` |
| `HashiCorpVault` | Optional, free and self-hosted | KV version 2, tenant-scoped paths (`<mount>/data/<tenant>/<id>`). Enable with `LS_VAULT=hashicorp`, `LS_HCV_ADDR` and `LS_HCV_TOKEN` |
| Azure Key Vault | Documented only (paid) | Same interface: `setSecret` / `getSecret` with a secret name per reference, and managed identity for authentication |
| AWS Secrets Manager | Documented only (paid) | Same interface: `PutSecretValue` / `GetSecretValue`, a KMS key per tenant |

**Stored credential model:** `{ provider, username, vaultReference }` on `ProviderLink`, where `username` is shown masked. The agent tier's password, the browser session (cookies), OAuth access and refresh tokens, and the PKCE verifier (which lives only until the OAuth callback) are all vault entries.

**Rotation:**
- **OAuth refresh tokens** rotate whenever the provider issues new ones; the mock provider enforces single use.
- **Browser sessions** are re-sealed after every run.
- **The master key** is rotated by re-wrapping each tenant's data key. The secrets themselves need no re-encryption.

## Authentication, RBAC and tenant isolation

- **API keys:** formatted `lsk_<prefix>_<secret>`. Only the SHA-256 is stored, and the key is shown once.
- **Scopes:**

  | Scope | Allows |
  |---|---|
  | `accounts:read` | Read accounts, approvals and events |
  | `sync:run` | Start syncs, resume links, send hints |
  | `connect:write` | Manage households, members and links, and forward emails |
  | `webhooks:manage` | Set the webhook URL and rotate its secret |
  | `admin` | Platform operator only, with no tenant |

- **Admin key:** `LS_ADMIN_KEY` is registered hashed at start-up. Tenant routes refuse it, and admin routes refuse tenant keys.
- **Hosted pages:** connect, OAuth callback and approve pages use short-lived, purpose-bound, HMAC-signed tokens (30 min to connect, 15 min for OAuth state, 24 h to approve). Their forms post to the same URL, under the CSP `form-action 'self'` and `frame-ancestors 'none'`.
- **Webhooks:** HMAC-SHA256 over `timestamp.body`, a 5-minute tolerance and an event id for deduplication. Plain-HTTP targets are allowed only for allow-listed internal hosts (`LS_WEBHOOK_HTTP_HOSTS`); everything else needs HTTPS. Redirects are not followed.

## Data protection

- **Account numbers:** sealed with the tenant's data key (`accountNumberEnc`). Only the last four digits are stored in clear or returned.
- **Email:** message bodies are parsed in memory and never stored. Only messages from known loyalty sender domains are listed (Gmail query, Graph filter). Scopes are read-only, and `assertReadOnlyScopes` rejects any write, send, modify or full-access scope.
- **Connectors:** every outbound request is checked against the connector's `allowedHosts`. Responses are capped at 2 MB with a timeout, and redirects off the allowed hosts fail.
- **Audit:** the log is append-only. The service has no update or delete path for it.

## Threat model (summary)

| Threat | Control |
|---|---|
| Stolen database dump | Secrets sealed with tenant data keys wrapped by a master key that is not in the database. API keys hashed |
| Stolen API key | Scoped to one tenant and revocable (`revokedAt`); last use recorded |
| A tenant probing another tenant | Tenant taken from the key, ids checked against it, and a foreign id returns 404, the same as a missing one |
| A forged webhook to PointWise | HMAC signature, timestamp tolerance, deduplication by event id |
| A replayed connect or approval link | Signed, expiring tokens; an approval is single-use (`status` OPEN → COMPLETED) |
| Server-side request forgery through connectors | Host allow-list per connector; no redirects off-host |
| Account lockout or ban | Sync-safety thresholds, backoff, and manual-only HIGH-risk providers |
| Prompt injection via email content | No model reads messages; the parsers are deterministic |

## Readiness

- **Dependencies:** run `npm audit --omit=dev` in `loyaltysync/` in CI.
- **Images:** scan with Trivy (`trivy image pointwise/loyaltysync:local`). The runtime image runs as `node`, and the optional browser engine is not installed by default.
- **Penetration-test checklist:**
  - cross-tenant id substitution on every route;
  - token tampering and expiry on the hosted pages;
  - webhook signature bypass;
  - host allow-list bypass (DNS, redirects);
  - vault additional-data swap;
  - rate limits on the hosted pages;
  - audit log completeness.
- **Not built:** per-tenant rate limits at the gateway (use the ingress), and key expiry dates.
