// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * The event contract every sync service emits (versioned). Receivers check `schema` and `service`, verify the
 * signature (signing.ts) and deduplicate by `id`. Payloads carry observations — never credentials, never full account
 * numbers.
 */
import { Observation, Tier } from '../core/types';

export const EVENT_SCHEMA = 'sync-platform/event@1';

/** Platform events; each service adds its own types (PointsUpdated, BenefitUsed, OfferAdded, …). */
export type PlatformEventType = 'SyncDisabled' | 'ApprovalRequested';

/** What the event is about: a loyalty account, a card, an offer, a benefit period. */
export interface EventSubject {
  id: string;
  kind: string;
  provider: string;
  /** service vocabulary: program type, card product, offer program */
  type: string | null;
  last4: string | null;
  label: string | null;
}

export interface EventEnvelope {
  schema: typeof EVENT_SCHEMA;
  service: string;
  id: string;
  type: string;
  occurredAt: string;
  household: { id: string; externalRef: string };
  member: { id: string; externalRef: string | null; displayName: string };
  subject: EventSubject | null;
  link: { id: string; tier: Tier } | null;
  /** reliability of the tier that observed it (API 100, EMAIL 80, AGENT 70) */
  reliability: number | null;
  observations: Array<Omit<Observation, 'observedAt'> & { observedAt: string }>;
  detail: Record<string, unknown>;
}

/** The threshold (days ahead) a date falls into, or null when it is further out or already past. */
export function expiryThreshold(expiresAt: Date, now: Date, thresholds: readonly number[]): number | null {
  const d = (expiresAt.getTime() - now.getTime()) / 86_400_000;
  if (d < 0) return null;
  for (const t of [...thresholds].sort((a, b) => a - b)) if (d <= t) return t;
  return null;
}
