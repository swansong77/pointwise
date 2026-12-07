/**
 * BenefitSync → PointWise (pure): which PointWise benefit a reported use belongs to, and an offer event as an
 * inventory item for the existing snapshot funnel. No database access here.
 */
import { InvItem } from './offer-snapshot-diff';
import { SyncEvent } from './sync-events';

export interface BenefitUseDetail {
  instanceId: string;
  definitionCode: string;
  name: string;
  category: string;
  periodStart: string;
  periodEnd: string;
  valueCents: number;
  usedCents: number;
  amountCents: number;
  source: 'API' | 'EMAIL' | 'AGENT' | 'USER';
}

/**
 * How much of a BenefitSync usage to record: its period total (usedCents) less what PointWise already has for that
 * period from any channel, so the extension, a statement credit and BenefitSync never count one credit twice. Without a
 * period total, the event's own amount, capped the same way.
 */
export function topUpCents(usedCents: number | null | undefined, amountCents: number, recordedCents: number): number {
  const total = usedCents && usedCents > 0 ? usedCents : recordedCents + amountCents;
  return Math.max(0, Math.min(total - recordedCents, total));
}

export interface OfferDetail {
  offerId: string;
  externalKey: string;
  program: string;
  merchant: string;
  title: string;
  spendCents: number | null;
  rewardCents: number | null;
  percentBp: number | null;
  capCents: number | null;
  expiresAt: string | null;
  state: 'AVAILABLE' | 'ADDED' | 'USED' | 'EXPIRED' | 'REMOVED';
  requestId?: string;
  status?: string;
  result?: string;
}

export const OFFER_EVENTS = new Set(['OfferAvailable', 'OfferAdded', 'OfferUsed', 'OfferExpiring', 'OfferEnrollmentResult']);

const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9+ ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !['credit', 'the', 'and', 'for', 'benefit'].includes(w)));

/**
 * The best PointWise benefit for a reported use: the same name (ignoring punctuation and "credit"), else the most
 * shared words, else the same category; a benefit worth less than the reported period value is still a match (issuers
 * round), but one whose per-period amount is under a third of it is not.
 */
export function matchUserBenefit<T extends { id: string; name: string; amountPerPeriodCents: number; categorySlug?: string | null }>(d: Pick<BenefitUseDetail, 'name' | 'category' | 'valueCents'>, benefits: readonly T[]): T | null {
  const want = words(d.name);
  let best: { b: T; s: number } | null = null;
  for (const b of benefits) {
    if (d.valueCents && b.amountPerPeriodCents && b.amountPerPeriodCents * 3 < d.valueCents) continue;
    const have = words(b.name);
    const shared = [...want].filter((w) => have.has(w)).length;
    let s = shared ? 10 * shared + (shared === want.size && shared === have.size ? 50 : 0) : 0;
    if (!s && b.categorySlug && d.category && b.categorySlug.toLowerCase().includes(d.category.toLowerCase())) s = 5;
    if (s && (!best || s > best.s)) best = { b, s };
  }
  return best?.b ?? null;
}

/** An offer event as one inventory item (externalId = BenefitSync's offer id, cardKey = BenefitSync's card id). */
export function offerItem(e: SyncEvent, d: OfferDetail): InvItem {
  const percent = d.percentBp ? d.percentBp / 100 : null;
  return {
    externalId: d.offerId,
    cardKey: e.subject?.id ?? '',
    merchantText: d.merchant.slice(0, 120),
    title: d.title.slice(0, 240),
    offerType: d.rewardCents ? 'STATEMENT_CREDIT' : percent ? 'CASHBACK_PERCENT' : 'STATEMENT_CREDIT',
    valueCents: d.rewardCents ?? d.capCents ?? 0,
    minSpendCents: d.spendCents ?? null,
    percent,
    points: null,
    category: null,
    endsAt: d.expiresAt ? new Date(d.expiresAt) : null,
    enrolled: d.state === 'ADDED' || d.state === 'USED' || (e.type === 'OfferEnrollmentResult' && d.status === 'DONE'),
  };
}
