# PointWise V2 — AI Strategy, Governance & Universal Search

> **Branch:** `pointwise-v2`  
> **Code Scope:** `backend/src/ai/`, `backend/src/copilot/`, `backend/src/search/`, `backend/src/offers/offer-analysis.service.ts`  
> **Updated:** 2026-12-08 (Post–Week 1 AI Governance Hardening)

---

## 1. Current AI & Governance Architecture

### A. Multi-Provider Router & Privacy Boundaries
- **Providers (`backend/src/ai/router.ts`, `providers/*.ts`):** Supports Anthropic, OpenAI, Azure OpenAI, Gemini, OpenAI-compatible (xAI, Mistral, DeepSeek, OpenRouter, OpenClaw), Ollama, and Mock, with failover `modelChain`, circuit breakers, monthly token budgets (`AI_MONTHLY_TOKEN_BUDGET`), and `AiUsage` tracking.
- **30 Agent Profiles & 38 Tools (`agents.ts`, `tools.ts`):**
  - **5 `PUBLIC` tools** (`search_card_catalog`, `compare_cards`, `get_card_offer_history`, `get_transfer_partners`, `search_card_terms`) may return data to cloud LLMs.
  - **33 `USER` tools** execute server-side; `AiService.run()` terminates the model loop and formats answers server-side (`composePrivateAnswer()`), marking turns `private: true` so `modelHistory()` never replays them.
  - Write tools create `AiPendingAction` confirmation gates (`AiService.decide`).
- **AI Governance & PII Redaction (Hardened in Week 1):**
  - `redactForModel()` (`backend/src/ai/privacy.ts`) strips 12–19 digit card numbers, SSNs, email addresses, phone numbers, account/routing/FFN identifiers, and `pw_pat_*`/`sk-*`/Bearer/JWT tokens.
  - `AiService.run()` applies `redactForModel()` before persisting `AiConversation.title` and `AiMessage` user turns as well as before model replay.
  - `OrchestratorService` enforces `mayReceive('USER', providerKind)` (local `OLLAMA`/`MOCK` only for `USER` steps). Cloud narration of redacted summaries requires explicit `AiSettings.cloudShareConsentAt` + provider allowlist (`buildView()` pseudonymization + `leaks()` guard + 90-day `AiDisclosure` log).

### B. Deterministic Universal Search (`backend/src/search/`)
- `SearchService` + `SearchAskService` power `⌘K` (`CommandBar`) and `/search` with zero LLM calls when AI Mode is off:
  - 15 deterministic intents (`SHOPPING`, `OFFER_SEARCH`, `EXPIRATION_REVIEW`, `POINTS_LOOKUP`, `CERTIFICATE_REVIEW`, etc.) via `understand()` -> `routeFor()` -> `ToolRegistry` -> `composeAnswer()`.
  - Conversational follow-up `Slots` in `SearchSession`.

### C. Shopping Planner (`OfferAnalysisService.plan`, `purchase-plan/2`)
- `POST /api/v1/offers/intel/plan` evaluates card earn, issuer offers, `PortalRate`, `buildStack()` (with 50% haircut on risky pairs), unused credits, certificates, welcome bonus progress, transfer partner uplift, and 2-card splits.

---

## 2. Target V2 Upgrades (Weeks 3–4 & Q3)
1. **AI Shopping Mode (`purchase-plan/3`, `OPP-17`):** Accept product URL/SKU/travel-plan input, resolve merchant & MCC exclusions (Costco Visa-only, Walmart/Target grocery exclusions), compare N candidate merchants side-by-side, and score extended warranty / purchase protection (`OPP-46`).
2. **Closed-Loop Calibration (`OPP-23`):** Feed `PlannedPurchase.actualCents` vs `expectedCents` and `MISSED_DETECTED` events back into `scoreOpportunity()` and `buildStack()` confidence.
3. **Hybrid Universal Search (`OPP-18`):** Move `SearchService` `Memo` maps to Redis (`OPP-26`), add PostgreSQL `tsvector` + optional `pgvector` semantic retrieval over public catalog/offers/merchants, and add privacy-safe intent extraction fallback when `understand()` hits `UNKNOWN`.
4. **Workspace Context Bus (`OPP-29`):** Carry `{ activeMemberId, activeCardId, activeMerchantId, activePlannedPurchaseId, activeTripId }` across `⌘K` CommandBar <-> `/offers/plan` <-> `/copilot`.
