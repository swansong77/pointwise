/**
 * Per-account sign-in throttling (security finding M-4).
 *
 * The first few wrong passwords cost nothing. After that each further try must wait longer: 1 s, 2 s, 4 s … up to 15 minutes. The
 * account is never locked outright, because a hard lock would let anyone who knows an email address keep its owner out.
 * The same rule applies to addresses that have no account, so the response never reveals whether one exists.
 */
export interface LoginThrottlePolicy {
  /** wrong passwords allowed with no wait */
  freeTries: number;
  /** wait after the first counted failure, in seconds */
  baseDelaySec: number;
  /** longest wait, in seconds */
  maxDelaySec: number;
  /** a run of failures is forgotten after this long with no attempt, in seconds */
  windowSec: number;
  /** the account owner is told once a run reaches this many failures */
  notifyAt: number;
}

export const DEFAULT_LOGIN_THROTTLE: LoginThrottlePolicy = { freeTries: 5, baseDelaySec: 1, maxDelaySec: 900, windowSec: 24 * 3600, notifyAt: 10 };

/** Policy from the environment (LOGIN_FREE_TRIES, LOGIN_MAX_DELAY_SEC), falling back to the defaults for missing or bad values. */
export function loginThrottlePolicy(env: Record<string, string | undefined> = process.env): LoginThrottlePolicy {
  const int = (v: string | undefined, min: number, max: number, dflt: number) => {
    const n = Number(v);
    return v !== undefined && v !== '' && Number.isInteger(n) && n >= min && n <= max ? n : dflt;
  };
  return {
    ...DEFAULT_LOGIN_THROTTLE,
    freeTries: int(env.LOGIN_FREE_TRIES, 1, 1000, DEFAULT_LOGIN_THROTTLE.freeTries),
    maxDelaySec: int(env.LOGIN_MAX_DELAY_SEC, 1, 86_400, DEFAULT_LOGIN_THROTTLE.maxDelaySec),
  };
}

/** Seconds the next attempt must wait after `failures` consecutive wrong passwords. */
export function delayAfter(failures: number, p: LoginThrottlePolicy = DEFAULT_LOGIN_THROTTLE): number {
  if (failures < p.freeTries) return 0;
  const step = failures - p.freeTries; // 0 → base, 1 → 2×base, …
  return Math.min(p.maxDelaySec, p.baseDelaySec * 2 ** Math.min(step, 30));
}

/** The key part that identifies an account: the email, trimmed and lower-cased, so case variants share one counter. */
export function normalizeLoginEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Human wording for a wait, e.g. "30 seconds", "1 minute", "15 minutes". */
export function describeWait(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`;
  const m = Math.ceil(s / 60);
  return `${m} minute${m === 1 ? '' : 's'}`;
}
