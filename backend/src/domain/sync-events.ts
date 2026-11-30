/**
 * Events from the sync services (LoyaltySync, BenefitSync) on the shared contract `sync-platform/event@1`
 * (sync-platform/src/events/contract.ts). Pure: signature check and the envelope type.
 *   X-Sync-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">   (X-LoyaltySync-Signature accepted too)
 */
import { createHmac, timingSafeEqual } from 'crypto';

export const SYNC_TOLERANCE_SEC = 300;
export const SYNC_EVENT_SCHEMA = 'sync-platform/event@1';

export function verifySyncSignature(secret: string, body: string, header: string | undefined | null, now: Date = new Date()): boolean {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => p.trim().split('=') as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1 || Math.abs(now.getTime() / 1000 - t) > SYNC_TOLERANCE_SEC) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(`${t}.${body}`).digest('hex'), 'utf8');
  const got = Buffer.from(parts.v1, 'utf8');
  return want.length === got.length && timingSafeEqual(want, got);
}

export type SyncTier = 'API' | 'EMAIL' | 'AGENT';

export interface SyncSubject {
  id: string;
  kind: string;
  provider: string;
  type: string | null;
  last4: string | null;
  label: string | null;
}

export interface SyncEvent {
  schema?: string;
  service?: string;
  id: string;
  type: string;
  occurredAt: string;
  household: { id: string; externalRef: string };
  member: { id: string; externalRef: string | null; displayName: string };
  subject?: SyncSubject | null;
  /** before the shared contract LoyaltySync called the subject "account" */
  account?: { id: string; provider: string; programType: string; last4: string | null } | null;
  link: { id: string; tier: SyncTier } | null;
  reliability: number | null;
  observations: Array<{ provider: string; entity: string; field: string; value: unknown; rule: string; ruleConfidence: number; observedAt: string }>;
  detail: Record<string, unknown>;
}

/** The envelope is for this service (events without a schema are LoyaltySync's earlier format). */
export const isFor = (e: SyncEvent, service: 'loyaltysync' | 'benefitsync') => (!e.schema && service === 'loyaltysync') || (e.schema === SYNC_EVENT_SCHEMA && e.service === service);
