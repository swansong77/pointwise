/**
 * LoyaltySync → PointWise (pure). Verifies the webhook signature and turns an event into the observations
 * LoyaltyIngestService.apply already understands. The same signature scheme is in loyaltysync/src/events/signing.ts:
 *   X-LoyaltySync-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">
 */
import { ParsedObservation } from './loyalty-email';
import { sanitizePoints } from './balance-reconciliation';
import { SourceType } from './loyalty-provenance';
import { SyncEvent, verifySyncSignature } from './sync-events';

/** Kept for callers of the earlier name. */
export const verifyLoyaltySyncSignature = verifySyncSignature;

export type LsTier = 'API' | 'EMAIL' | 'AGENT';

export type LsEvent = SyncEvent;

export interface MappedSubAccount {
  cardName: string;
  last4: string | null;
  balance: number;
  pendingBalance?: number | null;
  status?: 'ACTIVE' | 'STALE' | 'UNAVAILABLE' | 'ARCHIVED';
  subType?: 'CARD' | 'SUB_POOL' | 'SHARED_MEMBER' | 'PROMO_BUCKET';
  observedAt: Date;
}

export interface MappedEvent {
  kind: 'OBSERVATIONS' | 'NOTICE' | 'IGNORED';
  provider: string | null;
  sourceType: SourceType;
  reliability: number | null;
  observations: ParsedObservation[];
  subAccounts?: MappedSubAccount[];
  reportedTotal?: number | null;
  /** for SyncDisabled / ApprovalRequested */
  notice: { status: string | null; text: string; actionUrl: string | null } | null;
  last4: string | null;
}

/** API tier is an official integration; email reads the member's mail; the agent tier is an aggregator. */
export const sourceTypeFor = (tier: LsTier | null | undefined): SourceType => (tier === 'API' ? 'OFFICIAL_API' : tier === 'EMAIL' ? 'EMAIL' : 'AGGREGATOR');

/**
 * A reading's reliability: the event's own, else its tier's. An agent read (an automated browser on the member's own
 * pages) is worth what the browser extension's read is (70), not an aggregator's 90; a SyncResult carries no reliability
 * of its own, and without this it would outrank the member's mail.
 */
export const AGENT_RELIABILITY = 70;
export const reliabilityFor = (tier: LsTier | null | undefined, given: number | null | undefined): number | null => (given ?? (tier === 'AGENT' || !tier ? AGENT_RELIABILITY : null));

const CERT: Record<string, 'FREE_NIGHT' | 'COMPANION' | 'UPGRADE' | 'TRAVEL_CREDIT' | 'OTHER'> = { FREE_NIGHT: 'FREE_NIGHT', COMPANION: 'COMPANION', UPGRADE: 'UPGRADE', TRAVEL_CREDIT: 'TRAVEL_CREDIT', ECREDIT: 'TRAVEL_CREDIT', TRAVEL_BANK: 'TRAVEL_CREDIT', OTHER: 'OTHER' };
const asDate = (v: unknown): Date | null => {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
};
const DATE_FIELDS = new Set(['expiresAt', 'statusDeadline']);
const NUM_FIELDS = new Set(['balance', 'pendingBalance', 'lifetimePoints']);

export function mapLoyaltySyncEvent(e: LsEvent): MappedEvent {
  const subject = e.subject ?? (e.account ? { provider: e.account.provider, last4: e.account.last4 } : null);
  const base: MappedEvent = { kind: 'IGNORED', provider: subject?.provider ?? e.observations[0]?.provider ?? null, sourceType: sourceTypeFor(e.link?.tier ?? null), reliability: reliabilityFor(e.link?.tier ?? null, e.reliability), observations: [], notice: null, last4: subject?.last4 ?? null };
  if (e.type === 'SyncDisabled' || e.type === 'ApprovalRequested') {
    const d = e.detail as { status?: string; message?: string; prompt?: string; kind?: string; approveUrl?: string };
    return { ...base, kind: 'NOTICE', notice: { status: e.type === 'SyncDisabled' ? (d.status ?? 'DISABLED') : 'NEEDS_ATTENTION', text: (d.message ?? d.prompt ?? (e.type === 'SyncDisabled' ? 'Automatic sync was turned off.' : 'LoyaltySync needs you to act.')).slice(0, 300), actionUrl: d.approveUrl ?? null } };
  }
  const out: ParsedObservation[] = [];
  const subAccounts: MappedSubAccount[] = [];
  const rawSubs = Array.isArray((e.detail as { subAccounts?: unknown[] })?.subAccounts)
    ? ((e.detail as { subAccounts: Array<Record<string, unknown>> }).subAccounts ?? [])
    : [];
  for (const s of rawSubs) {
    if (!s || typeof s.label !== 'string') continue;
    const cleanBal = sanitizePoints(s.balance);
    if (cleanBal === null) continue;
    const subObs = asDate(s.observedAt) ?? new Date(e.occurredAt);
    subAccounts.push({
      cardName: String(s.label).slice(0, 120),
      last4: typeof s.last4 === 'string' ? s.last4 : null,
      balance: cleanBal,
      pendingBalance: s.pendingBalance != null ? sanitizePoints(s.pendingBalance) : null,
      status: s.status === 'STALE' || s.status === 'UNAVAILABLE' || s.status === 'ARCHIVED' ? s.status : 'ACTIVE',
      subType: s.subType === 'SUB_POOL' ? 'SUB_POOL' : 'CARD',
      observedAt: subObs,
    });
  }
  const detailReported = (e.detail as { reportedTotal?: unknown })?.reportedTotal;
  const reportedTotal = detailReported !== undefined ? sanitizePoints(detailReported) : undefined;
  for (const o of e.observations) {
    const observedAt = asDate(o.observedAt) ?? new Date(e.occurredAt);
    const at = { rule: `loyaltysync:${o.rule}`.slice(0, 60), ruleConfidence: Math.max(0, Math.min(100, o.ruleConfidence)), observedAt };
    if (o.entity === 'SUB_ACCOUNT' && o.field === 'cardBalance' && o.value && typeof o.value === 'object') {
      const v = o.value as { label?: string; last4?: string | null; balance?: unknown; pendingBalance?: unknown; status?: string };
      const cleanBal = sanitizePoints(v.balance);
      if (v.label && cleanBal !== null && !subAccounts.some((x) => x.cardName === v.label && x.last4 === (v.last4 ?? null))) {
        subAccounts.push({
          cardName: String(v.label).slice(0, 120),
          last4: v.last4 ?? null,
          balance: cleanBal,
          pendingBalance: v.pendingBalance != null ? sanitizePoints(v.pendingBalance) : null,
          status: 'ACTIVE',
          subType: 'CARD',
          observedAt,
        });
      }
    } else if (o.entity === 'ACCOUNT' && NUM_FIELDS.has(o.field) && typeof o.value === 'number' && o.value >= 0) out.push({ entity: 'ACCOUNT', field: o.field, value: Math.round(o.value), ...at });
    else if (o.entity === 'ACCOUNT' && DATE_FIELDS.has(o.field) && asDate(o.value)) out.push({ entity: 'ACCOUNT', field: o.field, value: asDate(o.value), ...at });
    else if (o.entity === 'ACCOUNT' && o.field === 'statusLevel' && typeof o.value === 'string') out.push({ entity: 'ACCOUNT', field: 'statusLevel', value: o.value.slice(0, 60), ...at });
    else if (o.entity === 'STATUS' && o.value && typeof o.value === 'object') {
      const v = o.value as { level?: string; expiresAt?: string | null };
      if (v.level) out.push({ entity: 'STATUS', field: 'status', value: { level: String(v.level).slice(0, 60), expiresAt: asDate(v.expiresAt) }, ...at });
    } else if (o.entity === 'CERTIFICATE' && o.value && typeof o.value === 'object') {
      const v = o.value as { category?: string; name?: string; expiresAt?: string | null; quantity?: number; pointCap?: number | null };
      if (!v.name) continue;
      out.push({ entity: 'CERTIFICATE', field: 'certificate', value: { category: CERT[v.category ?? ''] ?? 'OTHER', name: String(v.name).slice(0, 160), expiresAt: asDate(v.expiresAt), quantity: Math.max(1, Number(v.quantity ?? 1) || 1), pointCap: typeof v.pointCap === 'number' ? v.pointCap : null }, ...at });
    }
    // CASHBACK observations are not loyalty-account fields; they are reported, not applied (see docs)
  }
  if (e.type === 'PointsExpiring' && typeof e.detail.points === 'number' && out.some((o) => o.field === 'expiresAt')) {
    const at = out.find((o) => o.field === 'expiresAt')!;
    out.push({ entity: 'ACCOUNT', field: 'expiringPoints', value: e.detail.points, rule: at.rule, ruleConfidence: at.ruleConfidence, observedAt: at.observedAt });
  }
  return out.length || subAccounts.length
    ? {
        ...base,
        kind: 'OBSERVATIONS',
        observations: out,
        ...(subAccounts.length ? { subAccounts } : {}),
        ...(reportedTotal !== undefined ? { reportedTotal } : {}),
      }
    : base;
}

/**
 * A SyncResult is the link's whole current state. Its points balance and elite status become ordinary observations,
 * so a newly connected account gets them even when nothing changed on LoyaltySync's side (no PointsUpdated then).
 * Cash balances (unit CENTS) are not loyalty-account fields and are left out, like CASHBACK observations.
 */
export function syncResultObservations(e: LsEvent): LsEvent['observations'] {
  if (e.type !== 'SyncResult') return [];
  const d = e.detail as {
    providerCode?: string;
    balances?: { primary?: number; pending?: number | null; unit?: string } | null;
    eliteStatus?: { tier?: string; expiresAt?: string | null } | null;
    benefits?: Array<{ kind?: string; name?: string; expiresAt?: string | null; valueCents?: number | null }> | null;
  };
  const provider = d.providerCode ?? e.subject?.provider ?? '';
  const at = { provider, rule: 'syncresult', ruleConfidence: 95, observedAt: e.occurredAt };
  const out: LsEvent['observations'] = [];
  const b = d.balances;
  if (b && b.unit === 'POINTS' && typeof b.primary === 'number') {
    out.push({ ...at, entity: 'ACCOUNT', field: 'balance', value: b.primary });
    if (typeof b.pending === 'number') out.push({ ...at, entity: 'ACCOUNT', field: 'pendingBalance', value: b.pending });
  }
  const st = d.eliteStatus;
  if (st?.tier) {
    out.push({ ...at, entity: 'ACCOUNT', field: 'statusLevel', value: st.tier });
    out.push({ ...at, entity: 'STATUS', field: 'status', value: { level: st.tier, expiresAt: st.expiresAt ?? null } });
  }
  for (const item of d.benefits ?? []) {
    if (!item?.name) continue;
    const cat = CERT[item.kind ?? ''] ?? (item.kind === 'CERTIFICATE' ? 'OTHER' : null);
    if (!cat) continue;
    const qtyMatch = /\s+[x×](\d+)$/i.exec(item.name);
    const name = (qtyMatch ? item.name.slice(0, qtyMatch.index) : item.name).trim();
    const quantity = qtyMatch ? Math.max(1, Number(qtyMatch[1])) : 1;
    out.push({
      ...at,
      entity: 'CERTIFICATE',
      field: 'certificate',
      value: {
        category: cat,
        name,
        expiresAt: item.expiresAt ?? null,
        quantity,
        ...(typeof item.valueCents === 'number' ? { valueCents: item.valueCents } : {}),
      },
    });
  }
  return out;
}
