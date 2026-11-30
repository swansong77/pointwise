// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Adaptive backoff. Throttling, denial, CAPTCHA, restriction, a failed sign-in or an unavailable provider all count
 * as a failure: 6 h, then 24 h, then 72 h, and the fourth failure disables automatic sync and tells the member.
 * A success resets the count. There are no other retries anywhere (queue jobs run once; this decides the next run).
 */
import { SyncSignal } from '../core/types';

export const BACKOFF_HOURS = [6, 24, 72] as const;
export const DISABLE_AFTER = 4;

/** Signals that mean "the provider is pushing back": back off. MFA and an expired session are not failures. */
export const BACKOFF_SIGNALS: ReadonlySet<SyncSignal> = new Set<SyncSignal>(['THROTTLED', 'ACCESS_DENIED', 'CAPTCHA', 'RESTRICTED', 'LOGIN_FAILED', 'UNAVAILABLE']);

export interface BackoffState {
  failureCount: number;
  backoffUntil: Date | null;
  disabled: boolean;
}

export function onFailure(prev: Pick<BackoffState, 'failureCount'>, now: Date): BackoffState {
  const failureCount = prev.failureCount + 1;
  if (failureCount >= DISABLE_AFTER) return { failureCount, backoffUntil: null, disabled: true };
  const hours = BACKOFF_HOURS[failureCount - 1];
  return { failureCount, backoffUntil: new Date(now.getTime() + hours * 3_600_000), disabled: false };
}

export const onSuccess = (): BackoffState => ({ failureCount: 0, backoffUntil: null, disabled: false });

export const inBackoff = (backoffUntil: Date | null | undefined, now: Date): boolean => !!backoffUntil && backoffUntil.getTime() > now.getTime();
