// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * The event contract every sync service emits (versioned). Receivers check `schema` and `service`, verify the
 * signature (signing.ts) and deduplicate by `id`. Payloads carry observations — never credentials, never full account
 * numbers.
 */
import { createHash } from 'crypto';
import { Observation, Tier } from '../core/types';

export const EVENT_SCHEMA = 'sync-platform/event@1';

/** Platform events; each service adds its own types (PointsUpdated, BenefitUsed, OfferAdded, …). */
export type PlatformEventType = 'SyncDisabled' | 'ApprovalRequested' | 'SyncResult';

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

// ───────── SyncResult: one normalized summary per run, whatever the pipeline ─────────

export type SyncMethod = 'SCRAPE' | 'OAUTH' | 'EMAIL';
export const SYNC_METHOD: Record<Tier, SyncMethod> = { AGENT: 'SCRAPE', API: 'OAUTH', EMAIL: 'EMAIL' };

export interface SyncBenefit {
  /** FREE_NIGHT, COMPANION, UPGRADE, TRAVEL_CREDIT, ECREDIT, LOUNGE, STATEMENT_CREDIT, OFFER, … */
  kind: string;
  name: string;
  expiresAt: string | null;
  valueCents: number | null;
  usedCents?: number | null;
  totalCents?: number | null;
  /** offers: AVAILABLE, ADDED, USED, EXPIRED */
  state?: string | null;
}

export interface SyncSubAccount {
  externalKey: string;
  subType: string;
  label: string;
  last4: string | null;
  balance: number;
  pendingBalance?: number | null;
  status?: string;
  observedAt: string;
}

export interface SyncSummary {
  balances: { primary: number; pending: number | null; unit: 'POINTS' | 'CENTS' } | null;
  eliteStatus: { tier: string; progress: Record<string, number>; expiresAt: string | null } | null;
  benefits: SyncBenefit[];
  subAccounts?: SyncSubAccount[];
  reportedTotal?: number | null;
}

export interface SyncResult extends SyncSummary {
  linkId: string;
  accountId: string | null;
  providerCode: string;
  syncMethod: SyncMethod;
  /** sha-256 of the canonical summary (not the time): equal hash, nothing changed */
  rawSnapshotHash: string;
  observedAt: string;
}

/** JSON with keys sorted at every level, so the same content always hashes the same. */
export function canonical(v: unknown): string {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v instanceof Date ? v.toISOString() : v);
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(',')}}`;
}

/** Benefits are sorted too, so the order a page lists them in does not count as a change. */
export function snapshotHash(s: SyncSummary): string {
  const benefits = [...s.benefits].map(canonical).sort();
  return createHash('sha256').update(canonical({ balances: s.balances, eliteStatus: s.eliteStatus, benefits })).digest('hex');
}
