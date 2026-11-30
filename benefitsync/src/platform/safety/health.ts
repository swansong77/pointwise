// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Login health monitoring. From daily counters: rates, a Health Score (recency-weighted success), a Reliability
 * Score (how fresh the data is against its interval) and a Risk Score (CAPTCHA, MFA, throttling, failed sign-ins
 * and the provider's class). All 0–100.
 */
import { Risk } from '../core/types';

export interface DailyCounters {
  day: Date;
  syncs: number;
  successes: number;
  logins: number;
  loginFailures: number;
  captchas: number;
  mfas: number;
  throttles: number;
  sessionExpiries: number;
}

export interface Rates {
  syncs: number;
  successRate: number;
  loginSuccessRate: number;
  captchaRate: number;
  mfaRate: number;
  throttleRate: number;
  sessionExpiryRate: number;
}

const ratio = (n: number, d: number) => (d > 0 ? n / d : 0);

export function rates(rows: readonly DailyCounters[]): Rates {
  const sum = (k: keyof Omit<DailyCounters, 'day'>) => rows.reduce((s, r) => s + r[k], 0);
  const syncs = sum('syncs');
  const logins = sum('logins');
  return {
    syncs,
    successRate: ratio(sum('successes'), syncs),
    loginSuccessRate: logins ? 1 - ratio(sum('loginFailures'), logins) : 1,
    captchaRate: ratio(sum('captchas'), syncs),
    mfaRate: ratio(sum('mfas'), syncs),
    throttleRate: ratio(sum('throttles'), syncs),
    sessionExpiryRate: ratio(sum('sessionExpiries'), syncs),
  };
}

/** Recent days count more (0.85 per day of age). No history yet = 100: nothing has gone wrong. */
export function healthScore(rows: readonly DailyCounters[], now: Date): number {
  let w = 0;
  let ok = 0;
  for (const r of rows) {
    const age = Math.max(0, Math.floor((now.getTime() - r.day.getTime()) / 86_400_000));
    const k = Math.pow(0.85, age);
    w += k * r.syncs;
    ok += k * r.successes;
  }
  return w > 0 ? Math.round((100 * ok) / w) : 100;
}

/** 100 while the data is within one interval, falling to 0 at three intervals; never synced = 0. */
export function reliabilityScore(lastSuccessAt: Date | null | undefined, intervalHours: number | null, now: Date): number {
  if (!lastSuccessAt) return 0;
  const interval = intervalHours ?? 30 * 24;
  const ageH = (now.getTime() - lastSuccessAt.getTime()) / 3_600_000;
  if (ageH <= interval) return 100;
  return Math.max(0, Math.round(100 - (50 * (ageH - interval)) / interval));
}

const CLASS_BASE: Record<Risk, number> = { LOW: 0, MEDIUM: 20, HIGH: 50 };

export function riskScore(r: Rates, cls: Risk): number {
  const s = CLASS_BASE[cls] + r.captchaRate * 150 + r.mfaRate * 60 + r.throttleRate * 100 + (1 - r.loginSuccessRate) * 80;
  return Math.min(100, Math.round(s));
}
