# PointWise V2 — Security Review

> **Branch:** `pointwise-v2`  
> **Updated:** 2026-12-09 (Weeks 1–4 Security & Privacy Hardening Complete)

---

## 1. Security Posture Summary

PointWise demonstrates strong foundational security engineering across authentication, cryptographic storage, SSRF prevention, and AI privacy boundaries, with Week 1 closing critical OAuth and AI PII gaps.

### Verified Controls on `pointwise-v2`
- **Password & Lockout:** `argon2id` hashing (`AuthService`), dummy verification on unknown emails, and Redis-backed progressive lockout (`LoginThrottleService`: `LOGIN_FREE_TRIES=5`, `LOGIN_MAX_DELAY_SEC=900`).
- **OAuth `id_token` Verification (`M-1` — CLOSED in Week 1):** `OAuthVerifierService` (`backend/src/auth/oauth-verify.ts`) verifies Google and Apple RS256 OIDC `id_token` signatures against provider JWKS using Node 22 `node:crypto`, checking `iss`, `aud` (`GOOGLE_CLIENT_ID`/`APPLE_ID`), `exp`, `sub`, `email`, and `email_verified`. `frontend/src/lib/auth.ts` forwards `account.id_token`.
- **Sessions & Token Rotation:** Short-lived Bearer JWTs (`900s`), 48-byte SHA-256 `RefreshToken`s with `familyId` rotation, reuse detection revoking the entire family + owner security notification + `AuditLog` entry (added Week 1).
- **2FA & Passkeys:** RFC 6238 TOTP (`TwoFactorService`, AES-256-GCM encrypted secret, atomic `lastStep` replay prevention, SHA-256 recovery codes) and WebAuthn passkeys (`PasskeyService`, `@simplewebauthn/server`, `userVerification: 'required'`).
- **Delegated Member Isolation:** `JwtAuthGuard` queries `Profile` by `loginUserId` on every `payload.mem` request and denies routes lacking `@MemberSafe()`.
- **At-Rest Encryption:** AES-256-GCM (`TOKEN_ENC_KEY`, `CREDENTIAL_ENC_KEY` optional/off-by-default for `ProgramCredential`, `LocalEnvelopeVault` per-tenant DEKs in `loyaltysync`/`benefitsync`).
- **SSRF & Input Controls:** Constant-time secret comparisons (`timingSafeEqual`), `assertPublicHost` on IMAP (`MAILBOX_ALLOW_PRIVATE_HOSTS=false`), Web Push endpoint allowlists, external MCP HTTPS + metadata IP blocking + SHA-256 `approvedHash` pinning, Plaid ES256 webhook verification, strict `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`, and per-request CSP nonces (`frontend/src/middleware.ts`).
- **AI PII & Secret Redaction (Centralized in Week 4):** `redactForModel()` (`backend/src/ai/privacy.ts`) removes card-number digit runs, emails, SSNs, phone numbers, alphanumeric account identifiers, and `pw_pat_*`/`sk-*`/Bearer/JWT tokens. `ModelRouter.chat()` (`backend/src/ai/router.ts`) enforces centralized redaction on `req.system` and every user/assistant/tool message before any provider runs, backed by defense-in-depth calls in `AiService`, `OrchestratorService.narrate()`, `BenefitClassifyService.classify()`, and `SearchAskService`.
- **Hosted Billing & Affiliate Redirect Security (Week 4):** Stripe & LemonSqueezy checkout/portal sessions stay within **SAQ-A** PCI scope with raw-body HMAC signature verification (`billing-providers.ts`) and `BillingWebhookEvent` idempotency; `/go/*` affiliate redirects validate `assertSafeHttpsUrl()` to prevent open redirects/SSRFs.

---

## 2. Open Security Findings & Remediation Roadmap

| ID | Severity | Finding | Current Mitigation | Target Remediation |
|---|---|---|---|---|
| **L-1** | Low | Backend JWTs use symmetric **HS256** (`JWT_ACCESS_SECRET`). | 900s TTL; rotation requires restart/re-login. | Migrate to asymmetric **EdDSA / RS256** with `kid` key rotation (`OPP-45`). |
| **L-4** | Low | NextAuth copies backend `accessToken` into client `session.accessToken` for browser `/api/v1/*` requests. | Strict per-request nonce CSP (`middleware.ts`), `X-Frame-Options: DENY`. | Route browser API calls through a Next.js BFF proxy reading httpOnly JWE cookie server-side (`OPP-44`). |
| **L-6** | Low | Missing distributed `x-request-id` correlation across Next -> NestJS -> BullMQ -> Sync services, and no WAF/alerting on 401/403 spikes. | `RefreshToken` reuse now notifies owner & audits; login failures notify after 10 tries. | Add correlation ID middleware + OpenTelemetry + anomaly alerting (`OPP-40`). |
| **L-7** | Gated | Plaid production data-handling review incomplete. | `BANK_PROVIDER=none` / `PLAID_ENV=sandbox` by default. | Complete Plaid security review before enabling `production` (`OPP-30`). |
| **L-9** | Low | Untrusted output from admin-registered remote MCP servers. | Admin-only, HTTPS, SHA-256 `approvedHash` pinning, `"Untrusted external content"` framing. | Enforce response schema/length caps & periodic re-approval (`OPP-L9`). |
| **S-1** | Info | `docker-compose.yml` carries `dev-*` fallback strings; `docker-compose.prod.yml` leaves `CREDENTIAL_ENC_KEY` optional (`:-`). | `docker-compose.prod.yml` enforces `:?` on core secrets; empty `CREDENTIAL_ENC_KEY` keeps stored program sign-ins disabled. | Add key-rotation CLI for `TOKEN_ENC_KEY`/`CREDENTIAL_ENC_KEY` and HashiCorp Vault guide. |
| **S-2** | Info | `LoginThrottleService` fails open when Redis is unreachable; `ClientIpThrottlerGuard` skips trusted `/auth/refresh` & `/auth/logout` without `x-client-ip`. | Logs Redis warning; refresh protected by single-use rotation & reuse revocation. | Monitor Redis health; forward `x-client-ip` where possible. |
| **S-3** | Low | `extension-companion/`, `extension/` & `extension-offers/` store `pw_pat_*` in `chrome.storage.local` with `optional_host_permissions` (`https://*/*`). | Scope-limited PATs (`companion:recommend`), local `merchants.generated.ts` filtering before backend calls, `senderAllowed()` origin check, CSP-safe `textContent` Shadow DOM overlay. | Add shorter default PAT expiry options & step-up confirmation for `loyalty:autologin`. |
