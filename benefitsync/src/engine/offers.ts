/**
 * Merchant offers: what an offer is worth for a purchase, how states move, and which to add first.
 */
import { OfferState } from '../core/types';

export interface OfferTerms {
  spendCents?: number | null;
  rewardCents?: number | null;
  percentBp?: number | null;
  capCents?: number | null;
}

/** Value of an offer for one purchase of `amountCents` (0 when the purchase does not qualify). */
export function offerValue(o: OfferTerms, amountCents: number): number {
  if (o.spendCents && amountCents < o.spendCents) return 0;
  if (o.rewardCents) return o.rewardCents;
  if (o.percentBp) return Math.min(Math.round((amountCents * o.percentBp) / 10_000), o.capCents ?? Infinity);
  return 0;
}

/** The most an offer can ever give (for ranking). */
export const offerMax = (o: OfferTerms) => o.rewardCents ?? o.capCents ?? (o.percentBp ? Math.round((o.percentBp * 100_00) / 10_000) : 0);

const ORDER: OfferState[] = ['AVAILABLE', 'ADDED', 'USED'];

/**
 * The state to store when a read reports `seen` for an offer currently `stored`. An offer never goes back from USED
 * or ADDED to AVAILABLE because a page forgot it; EXPIRED and REMOVED are final.
 */
export function nextOfferState(stored: OfferState | null, seen: OfferState, expiresAt: Date | null | undefined, now: Date): OfferState {
  if (expiresAt && expiresAt.getTime() <= now.getTime() && seen !== 'USED') return 'EXPIRED';
  if (!stored) return seen;
  if (stored === 'EXPIRED' || stored === 'REMOVED') return stored;
  if (seen === 'EXPIRED' || seen === 'REMOVED') return seen;
  return ORDER.indexOf(seen) >= ORDER.indexOf(stored) ? seen : stored;
}

/** An offer the reads stopped showing for a while is gone (unless it was used). */
export function vanished(stored: OfferState, lastSeenAt: Date, now: Date, graceDays = 7): OfferState | null {
  if (stored === 'USED' || stored === 'EXPIRED' || stored === 'REMOVED') return null;
  return now.getTime() - lastSeenAt.getTime() > graceDays * 86_400_000 ? 'REMOVED' : null;
}

/** Rank offers worth adding: value, then how soon they expire. */
export function rankToAdd<T extends OfferTerms & { state: OfferState; expiresAt?: Date | null }>(offers: readonly T[], now: Date): T[] {
  return offers
    .filter((o) => o.state === 'AVAILABLE' && (!o.expiresAt || o.expiresAt > now))
    .sort((a, b) => offerMax(b) - offerMax(a) || (a.expiresAt?.getTime() ?? Infinity) - (b.expiresAt?.getTime() ?? Infinity));
}
