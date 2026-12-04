// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * SyncGovernor: the one gate every sync passes through. Pure: given a link's state, policy, counters and the trigger,
 * it says whether to run (and how to authenticate) or why not; after a run it says what the link's state becomes.
 * Principle: when freshness and account safety conflict, safety wins.
 */
import { Frequency, Risk, SyncSignal, Tier } from '../core/types';
import { BACKOFF_SIGNALS, inBackoff, onFailure, onSuccess } from './backoff';
import { demote, effectiveFrequency, intervalHours } from './frequency';
import { AuthStep, chooseAuth } from './session';
import { Caps, Counters, DEMOTE_DAYS, evaluate } from './thresholds';
import { nextWindow, Rng } from './dispatch';

/** OVERRIDE: a manual sync the member confirmed despite the minimum gap (see OVERRIDE_MIN_GAP_MINUTES) */
export type Trigger = 'SCHEDULED' | 'HINT' | 'MANUAL' | 'RESUME' | 'OVERRIDE';
export type LinkStatus = 'PENDING_CONSENT' | 'ACTIVE' | 'NEEDS_ATTENTION' | 'PAUSED' | 'DISABLED' | 'REVOKED';

export interface GovernorInput {
  now: Date;
  trigger: Trigger;
  tier: Tier;
  status: LinkStatus;
  consented: boolean;
  /** API and AGENT connectors need the operator to have reviewed the provider's terms; EMAIL reads the member's own mailbox */
  termsReviewed: boolean;
  /** recipe providers: how they may be read; 'extension' and 'manual' are never run automatically (recipe.ts) */
  method?: 'agent' | 'extension' | 'manual';
  risk: Risk;
  backoffUntil: Date | null;
  /** what the site sent that started the back-off (the last failed run's signal); null when unknown */
  backoffSignal?: string | null;
  openApproval: boolean;
  lastSyncAt: Date | null;
  caps: Caps;
  day: Counters;
  week: Counters;
  auth: { hasSession: boolean; sessionExpiresAt?: Date | null; hasRefreshToken: boolean; loginAuthorized: boolean };
}

export type Decision =
  | { action: 'RUN'; auth: Exclude<AuthStep, 'NEEDS_MEMBER'>; reason: string }
  /** overridable: the member may confirm "sync anyway" (trigger OVERRIDE) to get past this refusal */
  | { action: 'SKIP'; reason: string; threshold?: 'DEMOTE' | 'PAUSE'; overridable?: boolean }
  | { action: 'APPROVAL'; reason: string };

/** The shortest gap a targeted (hint) or manual refresh may have after the last sync. */
export const MIN_GAP_HOURS: Record<Tier, number> = { API: 1, EMAIL: 1, AGENT: 12 };
/**
 * A member may sync again before MIN_GAP_HOURS by confirming it (trigger OVERRIDE). Only the gap is lifted, down to this
 * floor (a double click never signs in twice); a back-off after the site pushed back, the sign-in caps, an open approval
 * and "high-risk: manual only" all still apply.
 */
export const OVERRIDE_MIN_GAP_MINUTES = 15;

export function decide(i: GovernorInput): Decision {
  if (i.status === 'REVOKED' || i.status === 'DISABLED') return { action: 'SKIP', reason: `link ${i.status.toLowerCase()}` };
  if (i.status === 'PAUSED' && i.trigger !== 'RESUME') return { action: 'SKIP', reason: 'link paused until the member acts' };
  if (!i.consented || i.status === 'PENDING_CONSENT') return { action: 'SKIP', reason: 'no member consent' };
  if (i.tier !== 'EMAIL' && !i.termsReviewed) return { action: 'SKIP', reason: 'provider terms not reviewed: connector disabled' };
  if (i.method === 'extension') return { action: 'SKIP', reason: 'this site refuses automated browsers: read it with the PointWise browser extension, in your own browser' };
  if (i.method === 'manual') return { action: 'SKIP', reason: "this provider's terms forbid automated access: capture its page by hand" };
  if (i.openApproval) return { action: 'SKIP', reason: 'waiting for the member to complete an approval' };
  // a back-off after the site was not available (an outage, or a fault on our side) may be overridden by the member; one
  // after the site pushed back (a block, a rate limit, a CAPTCHA, a refused sign-in, a restriction) may not
  const outage = i.backoffSignal === 'UNAVAILABLE';
  if (inBackoff(i.backoffUntil, i.now) && !(outage && i.trigger === 'OVERRIDE'))
    return { action: 'SKIP', reason: `backing off until ${i.backoffUntil!.toISOString()}${outage ? ' (the site was not available)' : ''}`, ...(outage ? { overridable: true } : {}) };
  if (i.risk === 'HIGH' && (i.trigger === 'SCHEDULED' || i.trigger === 'HINT')) return { action: 'SKIP', reason: 'high-risk provider: manual sync only' };
  if (i.trigger !== 'SCHEDULED' && i.lastSyncAt) {
    const gapH = (i.now.getTime() - i.lastSyncAt.getTime()) / 3_600_000;
    if (i.trigger === 'OVERRIDE') {
      if (gapH * 60 < OVERRIDE_MIN_GAP_MINUTES) return { action: 'SKIP', reason: `last sync ${Math.round(gapH * 60)} min ago (minimum ${OVERRIDE_MIN_GAP_MINUTES} min, even when you override)` };
    } else if (gapH < MIN_GAP_HOURS[i.tier]) return { action: 'SKIP', reason: `last sync ${gapH.toFixed(1)} h ago (minimum ${MIN_GAP_HOURS[i.tier]} h)`, overridable: true };
  }
  const t = evaluate(i.day, i.week, i.caps);
  if (t.action === 'PAUSE' || t.action === 'SKIP') return { action: 'SKIP', reason: t.reason!, threshold: t.action === 'PAUSE' ? 'PAUSE' : undefined };
  if (t.action === 'DEMOTE' && (i.trigger === 'SCHEDULED' || i.trigger === 'HINT')) return { action: 'SKIP', reason: t.reason!, threshold: 'DEMOTE' };
  const step = chooseAuth({ now: i.now, ...i.auth, loginAllowed: t.loginAllowed });
  if (step === 'NEEDS_MEMBER') return { action: 'APPROVAL', reason: i.auth.loginAuthorized ? 'sign-in limit reached for today' : 'the member must sign in again' };
  return { action: 'RUN', auth: step, reason: step === 'LOGIN' ? 'member-authorized sign-in (no reusable session)' : `reusing ${step.toLowerCase()}` };
}

export type RunOutcome = { ok: true } | { ok: false; signal: SyncSignal };

export interface ScheduleInput {
  now: Date;
  frequency: Frequency;
  activity: number;
  inactive: boolean;
  risk: Risk;
  failureCount: number;
  tierOverride: Frequency | null;
  tierOverrideUntil: Date | null;
}

export interface StateUpdate {
  nextRunAt: Date;
  failureCount: number;
  backoffUntil: Date | null;
  /** set when the link must stop syncing on its own */
  status?: 'DISABLED' | 'PAUSED' | 'NEEDS_ATTENTION';
  disabledReason?: string | null;
  tierOverride: Frequency | null;
  tierOverrideUntil: Date | null;
  /** a HumanApproval to open */
  approval?: 'CAPTCHA' | 'MFA';
  /** tell the member (SyncDisabled) */
  notify?: string;
}

const FAR_FUTURE_DAYS = 3650;

/** What the link's schedule becomes after a run (or a threshold skip). */
export function afterRun(s: ScheduleInput, outcome: RunOutcome | { threshold: 'DEMOTE' | 'PAUSE' }, rng: Rng): StateUpdate {
  const override = s.tierOverride && s.tierOverrideUntil && s.tierOverrideUntil > s.now ? s.tierOverride : null;
  const schedule = (o: Frequency | null) => {
    const h = intervalHours({ frequency: s.frequency, activity: s.activity, risk: s.risk, inactive: s.inactive, override: o });
    return h === null ? new Date(s.now.getTime() + FAR_FUTURE_DAYS * 86_400_000) : nextWindow(s.now, h, rng);
  };
  const base = { failureCount: s.failureCount, backoffUntil: null as Date | null, tierOverride: override, tierOverrideUntil: override ? s.tierOverrideUntil : null };

  if ('threshold' in outcome) {
    if (outcome.threshold === 'PAUSE') return { ...base, nextRunAt: schedule(override), status: 'PAUSED', disabledReason: 'too many failed sign-ins today', notify: 'Automatic sync paused after repeated failed sign-ins. Sign in once yourself, then resume.' };
    const demoted = demote(effectiveFrequency({ frequency: s.frequency, inactive: s.inactive, override }));
    const until = new Date(s.now.getTime() + DEMOTE_DAYS * 86_400_000);
    return { ...base, tierOverride: demoted, tierOverrideUntil: until, nextRunAt: schedule(demoted) };
  }
  if (outcome.ok) return { ...base, ...onSuccess(), nextRunAt: schedule(override) };

  const sig = outcome.signal;
  if (sig === 'MFA_REQUIRED') return { ...base, nextRunAt: schedule(override), status: 'NEEDS_ATTENTION', approval: 'MFA' };
  if (sig === 'SESSION_EXPIRED') return { ...base, nextRunAt: schedule(override) };
  if (BACKOFF_SIGNALS.has(sig)) {
    const b = onFailure({ failureCount: s.failureCount }, s.now);
    if (b.disabled)
      return { ...base, failureCount: b.failureCount, nextRunAt: new Date(s.now.getTime() + FAR_FUTURE_DAYS * 86_400_000), status: 'DISABLED', disabledReason: `${b.failureCount} failures in a row (last: ${sig})`, approval: sig === 'CAPTCHA' ? 'CAPTCHA' : undefined, notify: 'Automatic sync was turned off after repeated failures. Showing the last known balance.' };
    return { ...base, failureCount: b.failureCount, backoffUntil: b.backoffUntil, nextRunAt: b.backoffUntil!, approval: sig === 'CAPTCHA' ? 'CAPTCHA' : undefined, status: sig === 'CAPTCHA' ? 'NEEDS_ATTENTION' : undefined };
  }
  return { ...base, nextRunAt: schedule(override) };
}
