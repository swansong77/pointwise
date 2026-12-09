# PointWise V2 — LoyaltySync Architecture & Improvement Spec

> **Branch:** `pointwise-v2`  
> **Code Scope:** `loyaltysync/`, `sync-platform/`, `sync-runner/`, `backend/src/loyaltysync/`, `backend/src/loyalty/`  
> **Updated:** 2026-12-09 (Weeks 1–4 Fixes & ADR-036 Handoff Landed)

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

## 2. Weeks 1–4 Improvements Landed on `pointwise-v2`
1. **Queue Isolation (`scheduler.service.ts` — Week 1):** Separated `LOCAL` runner links onto `sync-local` (`concurrency: 100`) and persisted Redis `lastStart` pacing timestamps.
2. **Warehouse Accuracy (`loyaltysync/src/warehouse/warehouse.service.ts` — Week 1):** Updated `StatusSnapshot` on field changes even when `statusLevel` matches, and updated existing `Certificate` matches by `externalKey`.
3. **`ADR-036` Credential Handoff (`OPP-31` — Week 3):** Added `PUT /v1/links/:id/credential` in `sync-platform/src/gateway/tenant.controller.ts`, pre-seeded `vaultRefs.credential` consent UX in `connect.controller.ts`, and wired `LoyaltyCredentialsService.use(..., 'pointwise-sync')` into `LoyaltySyncService.connect()`.
4. **Certificate Auto-Minting & SyncResult Certificates (`OPP-13` — Week 3):** Added `CertificateMintService` (`backend/src/loyalty/certificate-mint.service.ts`) and `detail.benefits` handling in `syncResultObservations()`.

---

## 3. Open Q2–Q3 Roadmap
1. **OAuth Program Connectors & Verified Starter Recipes (`OPP-24`):** Verify top 30 recipes via `sync-runner` (`LOCAL`) + `extension-companion/` bridge (`verified: false` starter recipes).
2. **Expand Email Rules:** Close the gap from `33` email rules to the full `71` catalog providers.
3. **Top-80 Expiration Policies (`OPP-19`) & Vanished Certificate Reconciliation:** Seed verified expiration rules (replacing `549` `UNKNOWN` policies) and mark `Certificate.used = true` when omitted by full authoritative reads.
