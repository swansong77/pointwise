/**
 * The per-account update rules (AwardWallet parity, Phase 4): Background updating, Don't update, Archived and
 * Balance Watch decide whether an account is due; a watch ends when the expected points land or after 30 days; an
 * account's own expiry rule overrides its program's.
 */

export const WATCH_INTERVAL_MS = 4 * 3_600_000;
export const WATCH_MAX_DAYS = 30;
/** a transfer counts as arrived at 95% of the expected points (programs round, and fees exist) */
export const WATCH_ARRIVED_SHARE = 0.95;

export interface DueInput {
  nextRefreshAt: Date;
  now: Date;
  backgroundUpdating: boolean;
  dontUpdate: boolean;
  archived: boolean;
  watching: boolean;
  lastObservedAt: Date | null;
}

/** Whether PointWise should try to refresh this account now. */
export function accountDue(i: DueInput): { due: boolean; reason: 'OFF' | 'WATCH' | 'SCHEDULE' | 'MANUAL_ONLY' } {
  if (i.archived || i.dontUpdate) return { due: false, reason: 'OFF' };
  // a watched transfer is checked every 4 hours whatever the schedule says
  if (i.watching) return { due: !i.lastObservedAt || i.now.getTime() - i.lastObservedAt.getTime() >= WATCH_INTERVAL_MS, reason: 'WATCH' };
  if (!i.backgroundUpdating) return { due: false, reason: 'MANUAL_ONLY' };
  return { due: i.nextRefreshAt.getTime() <= i.now.getTime(), reason: 'SCHEDULE' };
}

export interface WatchInput {
  baseline: number | null;
  expected: number | null;
  balance: number;
  startedAt: Date;
  now: Date;
}

/** ARRIVED once the balance has grown by (about) the expected points; TIMED_OUT after 30 days; else WAITING. */
export function watchOutcome(w: WatchInput): { state: 'ARRIVED' | 'WAITING' | 'TIMED_OUT'; gained: number } {
  const gained = w.baseline == null ? 0 : w.balance - w.baseline;
  const arrived = w.baseline != null && (w.expected ? gained >= Math.floor(w.expected * WATCH_ARRIVED_SHARE) : gained > 0);
  if (arrived) return { state: 'ARRIVED', gained };
  if (w.now.getTime() - w.startedAt.getTime() >= WATCH_MAX_DAYS * 86_400_000) return { state: 'TIMED_OUT', gained };
  return { state: 'WAITING', gained };
}

export type PolicyType = 'NEVER' | 'ACTIVITY' | 'FIXED' | 'WHILE_CARD_OPEN' | 'UNKNOWN';

export interface Policy {
  type: PolicyType;
  months: number | null;
  verified: boolean;
  source: string | null;
}

/**
 * The rule an account's expiry is predicted with: Don't expire, then the account's own rule, then the program's.
 * An account's own rule counts as verified (the member read it from their account).
 */
export function effectivePolicy(a: { doNotExpire: boolean; type: PolicyType | null; months: number | null }, program: Policy): Policy & { origin: 'DONT_EXPIRE' | 'ACCOUNT' | 'PROGRAM' } {
  if (a.doNotExpire) return { type: 'NEVER', months: null, verified: true, source: "You set Don't expire", origin: 'DONT_EXPIRE' };
  if (a.type) return { type: a.type, months: a.type === 'ACTIVITY' || a.type === 'FIXED' ? a.months : null, verified: true, source: 'Your rule for this account', origin: 'ACCOUNT' };
  return { ...program, origin: 'PROGRAM' };
}
