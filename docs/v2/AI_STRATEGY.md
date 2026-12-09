# PointWise V2 — AI Strategy, Governance & Universal Search

> **Branch:** `pointwise-v2`  
> **Code Scope:** `backend/src/ai/`, `backend/src/copilot/`, `backend/src/search/`, `backend/src/offers/offer-analysis.service.ts`  
> **Updated:** 2026-12-09 (Week 4 AI Shopping Mode v3, Hybrid Search & Centralized Redaction complete)

---

## 1. Current AI & Governance Architecture

### A. Multi-Provider Router & Privacy Boundaries
- **Providers (`backend/src/ai/router.ts`, `providers/*.ts`):** Supports Anthropic, OpenAI, Azure OpenAI, Gemini, OpenAI-compatible (xAI, Mistral, DeepSeek, OpenRouter, OpenClaw), Ollama, and Mock, with failover `modelChain`, circuit breakers, monthly token budgets (`AI_MONTHLY_TOKEN_BUDGET`), and `AiUsage` tracking.
- **30 Agent Profiles & 38 Tools (`agents.ts`, `tools.ts`):**
  - **5 `PUBLIC` tools** (`search_card_catalog`, `compare_cards`, `get_card_offer_history`, `get_transfer_partners`, `search_card_terms`) may return data to cloud LLMs.
  - **33 `USER` tools** execute server-side; `AiService.run()` terminates the model loop and formats answers server-side (`composePrivateAnswer()`), marking turns `private: true` so `modelHistory()` never replays them.
  - Write tools create `AiPendingAction` confirmation gates (`AiService.decide`).
- **AI Governance & Centralized PII Redaction:**
  - `redactForModel()` (`backend/src/ai/privacy.ts`) strips 12–19 digit card numbers, SSNs, email addresses, phone numbers, account/routing/FFN identifiers, and `pw_pat_*`/`sk-*`/Bearer/JWT tokens.
  - `ModelRouter.chat()` (`backend/src/ai/router.ts`) enforces centralized `redactForModel()` on `req.system` and every user/assistant/tool message before any provider adapter runs (backed by defense-in-depth calls in `AiService.run()`, `OrchestratorService.narrate()`, and `BenefitClassifyService.classify()`).

### B. Hybrid Universal Search (`backend/src/search/`)
- `SearchService` indexes `BANK` (Issuers), `AIRLINE` and `HOTEL` entities alongside household/catalog docs, supports optional Redis-backed `sharedDocs()` caching (`REDIS_URL` with in-memory `Memo` fallback), and runs parameterized PostgreSQL `websearch_to_tsquery` full-text search (`fullTextSearch()`).
- `SearchAskService` preserves zero-LLM deterministic routing across 15 intents, falling back on `UNKNOWN` to FTS catalog matches + action links + redacted NL clarification (`redactForModel`) when an allowed model is configured.

### C. AI Shopping Mode v3 (`OfferAnalysisService.plan`, `purchase-plan/3`)
- `POST /api/v1/offers/intel/plan` (`purchase-plan/3`) parses product URLs/SKUs (`parseShoppingInput()`), applies real-world merchant/network exclusions (`merchantExclusionFor()`: Costco Visa-only, Walmart/Target grocery exclusion), evaluates card earn, issuer offers, portals, unused credits, certificates, welcome bonus progress, Extended Warranty / Purchase Protection (`protectionCents`), explicit `bestLoyaltyProgram` output, and optional multi-merchant side-by-side comparisons (`compareMerchants`).

---

## 2. Roadmap Upgrades (Q3)
1. **Closed-Loop Calibration (`OPP-23`):** Feed `PlannedPurchase.actualCents` vs `expectedCents` and `MISSED_DETECTED` events back into `scoreOpportunity()` and `buildStack()` confidence.
2. **Semantic `pgvector` Retrieval:** Optional embeddings over public catalog/offers/merchants on top of PostgreSQL `tsvector` + Redis.
3. **Workspace Context Bus (`OPP-29`):** Carry `{ activeMemberId, activeCardId, activeMerchantId, activePlannedPurchaseId, activeTripId }` across `⌘K` CommandBar <-> `/offers/plan` <-> `/copilot`.
