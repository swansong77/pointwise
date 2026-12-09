# PointWise V2 — Compliance & Privacy Gap Analysis

> **Branch:** `pointwise-v2`  
> **Standards Evaluated:** Privacy by Design, Least Privilege, Data Minimization, Consent First, Zero Trust, GDPR/CCPA User Rights, Plaid Production Readiness  
> **Updated:** 2026-12-08

---

## 1. Compliance Control Matrix

| Principle / Domain | Current Implementation (`pointwise-v2`) | Status | Gaps & Required Actions |
|---|---|---|---|
| **Zero PAN Storage** | Only `lastFour` (`WalletCard`) and `accountLast4` (`LoyaltyAccount`) are persisted; `redactForModel()` strips 12–19 digit sequences. | **Compliant** | None. |
| **Consent-First AI & Cloud Sharing** | `AiService.run()` requires `AiSettings.consentedAt`; `USER` workflows restrict narration to local models (`OLLAMA`/`MOCK`) unless explicit `cloudShareConsentAt` + provider allowlist (`AiDisclosure` 90d audit). | **Compliant** | Audit new AI Shopping Mode (`purchase-plan/3`) features to ensure URL/SKU enrichment sends zero user portfolio data. |
| **PII & Secret Redaction** | `redactForModel()` strips cards, emails, SSNs, phones, account IDs, and `pw_pat_`/`sk-`/JWT tokens before LLM call and `AiMessage`/`AiConversation` storage; `AuditService.scrub()` redacts credential keys. | **Compliant (Hardened Wk 1)** | Periodically review logs across `sync-runner` and `capture/` MIME parsing for unexpected error-message PII. |
| **GDPR / CCPA Export & Erasure** | `UserBundleService` (`DATA_RULES` in `domain/data-registry.ts`) exports/deletes user-owned records and strictly excludes `passwordHash`, `tokenHash`, `*Enc`, `TwoFactor`, `RecoveryCode`, `ProgramCredential`, and `PersonalAccessToken`. `AuthService` respects `deletedAt`. | **Mostly Compliant** | Verify hard-purge SLA (`deletedAt` grace period cleanup job) and cascade cleanup for soft-linked string IDs (`OPP-42`). |
| **OAuth Consent & Read-Only Scopes** | `loyaltysync`/`benefitsync` enforce `assertReadOnlyScopes()` on OAuth PKCE, require explicit consent checkbox (`consentAt`, `consentText`) on `/connect/:token`, and gate `ADD_OFFER` on `ADD_OFFERS` permission + 72h `OfferEnrollmentRequest`. | **Compliant** | Complete `ProviderPolicy.termsReviewed` review for starter recipes before enabling beyond `LOCAL`/extension. |
| **Credential Storage Minimization** | `CREDENTIAL_ENC_KEY` is off by default (`docker-compose.prod.yml`); `LOCAL` `sync-runner` stores no password unless `FILL_SIGN_IN` is explicitly checked; `BackupService` re-encrypts backups under passphrase. | **Compliant** | Document `.pwbackup` `includeEnv` handling and add `TOKEN_ENC_KEY`/`CREDENTIAL_ENC_KEY` key-rotation CLI. |
| **Plaid Production Compliance (`L-7`)** | Plaid integration (`connections.ts`) implements ES256 webhook verification and encrypted token storage (`TOKEN_ENC_KEY`). | **Gated** | Complete Plaid production security questionnaire, token retention policy, and privacy disclosure updates prior to `PLAID_ENV=production`. |
| **Commercial Billing & PCI Scope** | `BILLING_PROVIDER=mock` currently active (zero cardholder data handled). | **Compliant (Pre-Billing)** | When integrating Stripe/LemonSqueezy (`OPP-02`), use hosted Checkout + Billing Portal + signed webhooks exclusively to remain **SAQ-A** PCI scope. |
| **Data Retention & Minimization** | `InboundEmail`, `AiDisclosure`, and `CopilotBriefing` have 90-day purge jobs (`copilot-cleanup` / `CaptureService`). | **Partial** | Add configurable retention/archival jobs for `LoyaltyObservation`, `OfferEvent`, `AuditLog`, `AnalyticsEvent`, and `SyncRun` (`OPP-47`). |
