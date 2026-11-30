// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Account safety thresholds, per link and per provider tier. Over a sync cap: skip until the bucket rolls over.
 * Over a CAPTCHA or MFA cap: demote the link one frequency tier for 7 days. Over the failed-sign-in cap: pause the
 * link until the member acts, so repeated attempts can never lock the account.
 */
import { Risk, Tier } from '../core/types';

export interface Caps {
  syncsPerDay: number;
  syncsPerWeek: number;
  loginsPerDay: number;
  loginFailuresPerDay: number;
  captchasPerWeek: number;
  mfasPerWeek: number;
}

export const DEFAULT_CAPS: Record<Tier, Caps> = {
  API: { syncsPerDay: 6, syncsPerWeek: 30, loginsPerDay: 2, loginFailuresPerDay: 2, captchasPerWeek: 1, mfasPerWeek: 3 },
  EMAIL: { syncsPerDay: 4, syncsPerWeek: 20, loginsPerDay: 2, loginFailuresPerDay: 2, captchasPerWeek: 1, mfasPerWeek: 3 },
  AGENT: { syncsPerDay: 2, syncsPerWeek: 8, loginsPerDay: 1, loginFailuresPerDay: 2, captchasPerWeek: 2, mfasPerWeek: 3 },
};

/** HIGH risk halves every cap (at least 1); an operator's per-provider caps replace the defaults field by field. */
export function capsFor(tier: Tier, risk: Risk, custom?: Partial<Caps> | null): Caps {
  const base = { ...DEFAULT_CAPS[tier], ...(custom ?? {}) };
  if (risk !== 'HIGH') return base;
  return Object.fromEntries(Object.entries(base).map(([k, v]) => [k, Math.max(1, Math.floor(v / 2))])) as unknown as Caps;
}

export interface Counters {
  syncs: number;
  logins?: number;
  loginFailures: number;
  captchas: number;
  mfas: number;
}

export type ThresholdAction = 'NONE' | 'SKIP' | 'DEMOTE' | 'PAUSE';

export interface ThresholdVerdict {
  action: ThresholdAction;
  reason: string | null;
  loginAllowed: boolean;
}

/** `day` and `week` are this link's counters for the current day and ISO week. */
export function evaluate(day: Counters, week: Counters, caps: Caps): ThresholdVerdict {
  const loginAllowed = (day.logins ?? 0) < caps.loginsPerDay && day.loginFailures < caps.loginFailuresPerDay;
  if (day.loginFailures >= caps.loginFailuresPerDay) return { action: 'PAUSE', reason: `${day.loginFailures} failed sign-ins today (cap ${caps.loginFailuresPerDay})`, loginAllowed: false };
  if (week.captchas >= caps.captchasPerWeek) return { action: 'DEMOTE', reason: `${week.captchas} CAPTCHAs this week (cap ${caps.captchasPerWeek})`, loginAllowed };
  if (week.mfas >= caps.mfasPerWeek) return { action: 'DEMOTE', reason: `${week.mfas} MFA prompts this week (cap ${caps.mfasPerWeek})`, loginAllowed };
  if (day.syncs >= caps.syncsPerDay) return { action: 'SKIP', reason: `${day.syncs} syncs today (cap ${caps.syncsPerDay})`, loginAllowed };
  if (week.syncs >= caps.syncsPerWeek) return { action: 'SKIP', reason: `${week.syncs} syncs this week (cap ${caps.syncsPerWeek})`, loginAllowed };
  return { action: 'NONE', reason: null, loginAllowed };
}

export const DEMOTE_DAYS = 7;

/** Counter buckets: one per UTC day and one per ISO week. */
export const dayBucket = (d: Date) => `d:${d.toISOString().slice(0, 10)}`;
export function weekBucket(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow);
  const y = t.getUTCFullYear();
  const wk = Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / 86_400_000 + 1) / 7);
  return `w:${y}-W${String(wk).padStart(2, '0')}`;
}
