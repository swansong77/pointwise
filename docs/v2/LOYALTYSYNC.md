# PointWise V2 — LoyaltySync Architecture & Improvement Spec

> **Branch:** `pointwise-v2`  
> **Code Scope:** `loyaltysync/`, `sync-platform/`, `sync-runner/`, `backend/src/loyaltysync/`, `backend/src/loyalty/`  
> **Updated:** 2026-12-08 (Post–Week 1 Fixes)

---

## 1. Current Implementation Audit

- **Service Boundary:** `loyaltysync/` is an independent NestJS 11 microservice (`:4100`, `23` Prisma models on `LS_DATABASE_URL`, Redis via `LS_REDIS_URL`) communicating with `backend/` via `LOYALTYSYNC_API_KEY` and HMAC-signed outbox webhooks (`/api/v1/integrations/loyaltysync/webhook`).
- **Catalog Coverage (`loyaltysync/src/core/providers.ts`):** `71` real providers (`22` airlines, `10` hotels, `9` banks, `30` cashback/dining/retail/car/entertainment) plus `2` mocks (`MOCK_HOTEL_API`, `MOCK_AIRLINE_WEB`).
- **Auth & Vault (`sync-platform/src/vault/`, `connectors/sdk/oauth.ts`):**
  - **Preferred Auth (OAuth PKCE):** `OAuthApiConnector` + `oauth-base.ts` enforce `assertReadOnlyScopes()`, store tokens in `LocalEnvelopeVault` (AES-256-GCM per-tenant wrapped DEK) or `HashiCorpVault`, and rotate refresh tokens via `vault.rotate()`. Currently only `MOCK_HOTEL_API`, `GMAIL`, and `OUTLOOK` OAuth connectors are registered.
  - **Email Tier:** `PROGRAM_RULES` (`loyaltysync/src/core/vendor/loyalty-email.ts`) parses 33 loyalty programs from Gmail/Outlook/forwarded mail (`verified: false`).
  - **Agent Tier (`LOCAL` / `HEADLESS`):** `sync-runner/` runs recipes in the user's persistent Chrome profile (`~/.pointwise-sync/profiles/`), storing no password unless `FILL_SIGN_IN` is consented and releasing credentials only over HTTPS or `localhost` (`safeToRelease()`).
- **Consent & Audit:** `ConnectController` enforces explicit `consentAt` + `consentText` on `/connect/:token`; `AuditService` logs append-only redacted events (`scrub()`).

---

## 2. Week 1 Fixes Landed on `pointwise-v2`
1. **Queue Isolation (`scheduler.service.ts`):** Separated `LOCAL` runner links onto `sync-local` (`concurrency: 100`) so 15-minute `RunnerService` polls cannot block API/headless `sync` workers (`concurrency: 20`). Persisted provider `lastStart` pacing timestamps in Redis.
2. **Warehouse Accuracy (`loyaltysync/src/warehouse/warehouse.service.ts`):**
   - `StatusSnapshot` is now created whenever `progress`, `required`, `validThrough`, or `level` changes (previously skipped when `statusLevel` string stayed the same).
   - `Certificate` observations now update `name`, `quantity`, `valueCents`, `pointCap`, and `expiresAt` on existing `externalKey` matches instead of skipping via `if (exists) continue;`.

---

## 3. Open Gaps & Week 3–Q3 Roadmap
1. **OAuth Program Connectors & Verified Starter Recipes (`OPP-24`):** All 33 email rules and starter `recipes/*.json` are `verified: false`; `AA_AADVANTAGE`/`DL_SKYMILES` hit headless 403, `WOH_HYATT` hits 429, `AMEX_MR` (`method: "extension"`), and `CHASE_UR`/`C1_MILES` (`method: "manual"`) are blocked from automated agent runs. Verify top 30 recipes via `sync-runner` (`LOCAL`) + extension bridge.
2. **Expand Email Rules:** Close the gap from `33` email rules to the full `71` catalog providers.
3. **`ADR-036` Credential Handoff (`OPP-31`):** Implement the receiver for `LoyaltyCredentialsService.use(..., 'pointwise-sync')` so consented users do not maintain duplicate credentials across PointWise and LoyaltySync.
4. **Certificate & Expiration Policy Closure (`OPP-13`, `OPP-19`):** Auto-mint `LoyaltyCertificate` rows from `UserBenefit` certificates and seed verified expiration rules for the top 80 US programs (replacing `549` `UNKNOWN` policies).
5. **Vanished Certificate Reconciliation:** Mark `Certificate.used = true` when a full authoritative read omits a previously active certificate.
