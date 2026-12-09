# PointWise V2 — Threat Model (STRIDE)

> **Branch:** `pointwise-v2`  
> **Scope:** Next.js BFF/Frontend, NestJS Core API & Workers, `LoyaltySync` / `BenefitSync` Vault & Playwright Runners, `sync-runner`, and Chrome Extensions  
> **Updated:** 2026-12-09 (Weeks 1–4 Complete)

---

## 1. Trust Boundaries & High-Value Assets

| Asset | Storage & Protection | Trust Boundary |
|---|---|---|
| **User Auth Secrets & Sessions** | `argon2id` password hash, AES-256-GCM TOTP secrets (`TOKEN_ENC_KEY`), SHA-256 `RefreshToken` hashes | Next.js Edge <-> NestJS API (`INTERNAL_API_SECRET` + OIDC `id_token`) |
| **Financial & PII Data** | PostgreSQL (`pointwise`): cards (last 4 only), transactions, balances, emails (not persisted raw), `ProgramCredential` (`CREDENTIAL_ENC_KEY`) | NestJS API <-> AI Providers (`privacy.ts` + `USER` tool isolation) |
| **External Account Credentials / OAuth Tokens** | `loyaltysync` / `benefitsync` `VaultSecret` (per-tenant wrapped DEK under `LS_MASTER_KEY` / `BS_MASTER_KEY`, or HashiCorp Vault) | Core API <-> Sync Microservices (HMAC webhooks + `lsk_*` API keys) |
| **Browser Extension Tokens** | `chrome.storage.local` (`pw_pat_*` scoped PAT) | Web Page <-> Content Bridge (`bridge-protocol.ts`) <-> Extension SW; local `merchants.generated.ts` gate before `/companion/recommend` |
| **Local Runner Profiles** | `~/.pointwise-sync/profiles/` (user's own machine), paired `ApiKey` (`runner` scope) | User Desktop (`sync-runner`) <-> `LoyaltySync`/`BenefitSync` (`HTTPS` / `localhost` release gate) |

---

## 2. STRIDE Threat Matrix

| Threat Category | Attack Vector | Existing Controls (`pointwise-v2`) | Residual Risk & Next Action |
|---|---|---|---|
| **Spoofing** | Forging `/api/v1/auth/oauth` calls or spoofing `x-client-ip` | Next.js rewrite excludes `/auth/oauth`; `timingSafeEqual` on `INTERNAL_API_SECRET`; **`OAuthVerifierService` verifies Google/Apple RS256 `id_token`s** (Week 1). | **Low:** Migrate HS256 JWTs to EdDSA (`L-1`). |
| **Spoofing** | Household member privilege escalation | `JwtAuthGuard` re-reads `Profile` on every `mem: true` request; `@MemberSafe()` deny-by-default; `middleware.ts` restricts to `/my/*`. | **Very Low.** |
| **Tampering** | Forged Sync / Plaid / Billing / Inbound Email webhooks | Raw-body HMAC verification (`SyncReceipt` idempotency for sync; `BillingWebhookEvent` idempotency for Stripe/LemonSqueezy); Plaid ES256 JWT + SHA-256 check; `INBOUND_EMAIL_SECRET` | **Low.** |
| **Tampering** | Open redirect or XSS via affiliate `/go/*` or Checkout Pill | `assertSafeHttpsUrl()` (`affiliates.module.ts`) enforces strict `https:` targets; Companion `injectCheckoutOverlayScript` renders via `textContent` in a closed ShadowRoot | **Very Low.** |
| **Tampering** | Malicious external MCP tool description / prompt injection | Admin-only registration; SHA-256 `approvedHash` pinning; `"Untrusted external content"` framing. | **Low:** Add response schema/length caps (`L-9`). |
| **Repudiation** | Disputed offer enrollments or credential releases | Append-only `AuditLog` (`scrub()` redacts secret keys), `OfferEvent`, `AiDisclosure` (90-day payload log), `OfferEnrollmentRequest` (`approvedBy`, `approvedAt`, `approvalText`), `RunnerController` `SECRET_READ` audit. | **Low:** Add `x-request-id` correlation across services (`L-6`). |
| **Info Disclosure** | XSS exfiltrating bearer JWT or PAT | Nonce-based CSP (`middleware.ts`), `X-Frame-Options: DENY`, HTML escaping in extensions (`esc()`). | **Medium-Low:** Move JWT out of `session.accessToken` via Next.js BFF proxy (`L-4`). |
| **Info Disclosure** | Card numbers / PII / API keys leaked to cloud LLMs | `USER` tools never return raw results to cloud LLMs; centralized `redactForModel()` inside `ModelRouter.chat()` (`router.ts`) + `AiService`/`OrchestratorService`/`BenefitClassifyService`/`SearchAskService` | **Very Low.** |
| **Info Disclosure** | Plaintext credential interception between `sync-runner` & server | `safeToRelease()` blocks releasing `FILL_SIGN_IN` secrets over plain HTTP unless `localhost`/`127.0.0.1`/`::1`. | **Low:** Enforce HTTPS Caddy termination in prod (`docker-compose.prod.yml`). |
| **Denial of Service** | 15-min `LOCAL` runner jobs starving BullMQ sync workers | **`sync-local` dedicated BullMQ queue (`concurrency: 100`)** separated from `sync` (`concurrency: 20`) + `offer-sync-batch` offloaded from API process (Week 1). | **Medium-Low:** Fan out sequential cron loops (`OPP-33`) & bound Playwright RAM (`OPP-50`). |
| **Elevation of Privilege** | Compromised remote extension host reading wrong page / bridging | `senderAllowed()` verifies server origin; `optional_host_permissions` scoped; `pat` scopes (`loyalty:ingest`, `offers:ingest`, `cards:ingest`, `mcp:read`). | **Low:** Separate `loyalty:autologin` confirmation & shorter default PAT TTL. |
