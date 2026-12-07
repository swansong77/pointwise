/**
 * Plausibility checks on incoming values (docs/sync-orchestrator.md). A reading that would be accepted on freshness and
 * reliability alone can still be wrong: a parser that picked the wrong number, a page for another member, a pending
 * balance read as the balance. Such a change is held for the member's decision instead of silently replacing the
 * stored value. Pure.
 */

/** a drop larger than this share of the stored balance… */
export const DROP_SHARE = 0.5;
/** …and at least this many points is implausible without a reason */
export const DROP_MIN_POINTS = 5_000;
/** an official API is trusted even for a large drop */
export const TRUSTED_RELIABILITY = 100;
/** redemptions, expirations and transfers out explain a drop */
export const DROP_REASONS = new Set(['REDEEM', 'EXPIRE', 'TRANSFER_OUT']);

export interface DropCheck {
  before: number | null;
  after: number;
  reliability: number;
  /** points the same reading or recent activity (about 30 days) says went out */
  explainedPoints: number;
}

/** Returns why a balance change should be held, or null when it is plausible. */
export function implausibleDrop(c: DropCheck): string | null {
  if (c.before == null || c.before <= 0 || c.after >= c.before || c.reliability >= TRUSTED_RELIABILITY) return null;
  const unexplained = c.before - c.after - Math.max(0, c.explainedPoints);
  if (unexplained < DROP_MIN_POINTS || unexplained < c.before * DROP_SHARE) return null;
  return `The balance would fall from ${c.before.toLocaleString('en-US')} to ${c.after.toLocaleString('en-US')} with no redemption, expiry or transfer to explain it; check it before it replaces the stored value.`;
}
