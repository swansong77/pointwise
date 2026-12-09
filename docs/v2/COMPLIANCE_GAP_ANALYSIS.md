# PointWise V2 — Compliance & Privacy Gap Analysis

> **Branch:** `pointwise-v2`  
> **Standards Evaluated:** Privacy by Design, Least Privilege, Data Minimization, Consent First, Zero Trust, GDPR/CCPA User Rights, Plaid Production Readiness  
> **Updated:** 2026-12-09 (Weeks 1–4 Hardening Complete)

---

## 1. Compliance Control Matrix

| Principle / Domain | Current Implementation (`pointwise-v2`) | Status | Gaps & Required Actions |
|---|---|---|---|
| **Zero PAN Storage** | Only `lastFour` (`WalletCard`) and `accountLast4` (`LoyaltyAccount`) are persisted; `redactForModel()` strips 12–19 digit sequences. | **Compliant** | None. |
| **Consent-First AI & Cloud Sharing** | `AiService.run()`, `CopilotService`, and `SearchAskService` (`UNKNOWN` fallback) require `AiSettings.consentedAt` / local models (`OLLAMA`/`MOCK`) unless `cloudShareConsentAt` + provider allowlist (`AiDisclosure` 90d audit); `purchase-plan/3` URL/SKU matching runs locally without leaking wallet PII. | **Compliant** | Periodic regression checks on new `PUBLIC` tool schemas. |
| **PII & Secret Redaction** | `redactForModel()` strips cards, emails, SSNs, phones, alphanumeric account IDs, and `pw_pat_`/`sk-`/JWT tokens, enforced centrally in `ModelRouter.chat()` (`router.ts`) and defense-in-depth in `AiService`, `OrchestratorService`, `BenefitClassifyService`, and `SearchAskService`. | **Compliant (Centralized Wk 4)** | Periodically review logs across `sync-runner` and `capture/` MIME parsing for unexpected error-message PII. |
| **GDPR / CCPA Export & Erasure** | `UserBundleService` (`DATA_RULES` in `domain/data-registry.ts`) covers all 123 models including Week 4 billing/referral/affiliate/boost records while strictly excluding `passwordHash`, `tokenHash`, `*Enc`, `TwoFactor`, `RecoveryCode`, `ProgramCredential`, and `PersonalAccessToken`. | **Mostly Compliant** | Verify hard-purge SLA (`deletedAt` grace period cleanup job) and cascade cleanup for soft-linked string IDs (`OPP-42`). |
| **OAuth Consent & Read-Only Scopes** | `loyaltysync`/`benefitsync` enforce `assertReadOnlyScopes()` on OAuth PKCE, require explicit consent checkbox (`consentAt`, `consentText`) on `/connect/:token`, and gate `ADD_OFFER` on `ADD_OFFERS` permission + 72h `OfferEnrollmentRequest`. | **Compliant** | Complete `ProviderPolicy.termsReviewed` review for starter recipes before enabling beyond `LOCAL`/extension. |
| **Credential Storage Minimization** | `CREDENTIAL_ENC_KEY` is off by default (`docker-compose.prod.yml`); `LOCAL` `sync-runner` stores no password unless `FILL_SIGN_IN` is explicitly checked; `BackupService` re-encrypts backups under passphrase. | **Compliant** | Document `.pwbackup` `includeEnv` handling and add `TOKEN_ENC_KEY`/`CREDENTIAL_ENC_KEY` key-rotation CLI. |
| **Plaid Production Compliance (`L-7`)** | Plaid integration (`connections.ts`) implements ES256 webhook verification and encrypted token storage (`TOKEN_ENC_KEY`). | **Gated** | Complete Plaid production security questionnaire, token retention policy, and privacy disclosure updates prior to `PLAID_ENV=production`. |
| **Commercial Billing & PCI Scope** | Supports `BILLING_PROVIDER=mock|stripe|lemonsqueezy` using hosted Checkout + Customer Portal + signed raw-body HMAC webhooks (`BillingWebhookEvent`), keeping PointWise within **SAQ-A** PCI scope (zero cardholder data handled). | **Compliant (SAQ-A)** | Ensure HTTPS webhook endpoints and secret rotation prior to live Stripe/LemonSqueezy launch. |
| **Data Retention & Minimization** | `InboundEmail`, `AiDisclosure`, and `CopilotBriefing` have 90-day purge jobs (`copilot-cleanup` / `CaptureService`). | **Partial** | Add configurable retention/archival jobs for `LoyaltyObservation`, `OfferEvent`, `AuditLog`, `AnalyticsEvent`, and `SyncRun` (`OPP-47`). |
