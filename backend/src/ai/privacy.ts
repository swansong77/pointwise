import { ChatMessage } from './types';

/**
 * Privacy boundary between PointWise and AI providers (policy set by the product owner):
 * an AI provider never receives the user's card data.
 *
 * - Tools are classified. PUBLIC tools (card catalog) may return results to the model.
 *   USER tools (wallet, benefits, 5/24, household, values, offers) and write tools run on the
 *   server and their results go straight to the user; the model never sees them.
 * - A turn that touched user data is stored as `private` and is never replayed to a model.
 * - Card-number-like digit runs and email addresses are removed from what the user typed before
 *   it is sent to a model.
 */

const CARD_NUMBER = /\b\d(?:[ -]?\d){11,18}\b/g;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/g;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/g;
const ACCOUNT_ID = /\b(?:acct|account|routing|member|ffn|loyalty)(?:\s+(?:num(?:ber)?|id|no))?[\s#:-]*(?=[A-Z0-9-]*\d)[A-Z0-9-]{6,20}\b/gi;
const SECRET_TOKEN = /\b(?:pw_pat_[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/g;

export function redactForModel(text: string): string {
  return text
    .replace(SECRET_TOKEN, '[token removed]')
    .replace(SSN, '[ssn removed]')
    .replace(CARD_NUMBER, '[number removed]')
    .replace(EMAIL, '[email removed]')
    .replace(PHONE, '[phone removed]')
    .replace(ACCOUNT_ID, '[account removed]');
}

/** What may be replayed to a model: no private turns; user text redacted; starts with a user turn. */
export function modelHistory(messages: ChatMessage[]): ChatMessage[] {
  const out = messages
    .filter((m) => !m.private)
    .map((m) => (m.role === 'user' ? { ...m, text: redactForModel(m.text) } : m));
  const first = out.findIndex((m) => m.role === 'user');
  return first < 0 ? [] : out.slice(first);
}

// ───────────── provider locality (ADR-004) ─────────────

export type StepPrivacy = 'PUBLIC' | 'USER';

/**
 * A provider is local when the model runs on the user's own machine: Ollama (and the offline mock).
 * Gateways that may forward to cloud models — OpenClaw, OpenRouter, any OpenAI-compatible endpoint —
 * are NOT local, even on a loopback address, because PointWise cannot see where they send the text.
 */
export function isLocalProvider(kind: string): boolean {
  return kind === 'OLLAMA' || kind === 'MOCK';
}

/** USER-data text may go only to a local provider; PUBLIC text may go anywhere. */
export function mayReceive(privacy: StepPrivacy, providerKind: string): boolean {
  return privacy === 'PUBLIC' || isLocalProvider(providerKind);
}

// ───────────── the redacted view (ADR-004a) ─────────────

/** What a member allowed in the separate cloud-sharing consent (AiSettings). */
export interface CloudShare {
  consentedAt: Date | null;
  /** provider names the member allowed */
  providers: string[];
}

/**
 * A redacted, pseudonymized view (never raw user data) may go to a local provider always, and to a cloud provider only when the
 * member has consented to sharing it and has allowed that provider by name.
 */
export function mayReceiveRedacted(provider: { name: string; kind: string }, share: CloudShare): boolean {
  if (isLocalProvider(provider.kind)) return true;
  return !!share.consentedAt && share.providers.includes(provider.name);
}
