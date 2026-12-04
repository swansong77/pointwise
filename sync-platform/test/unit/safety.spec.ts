import { activityScore, isInactive } from '../../src/safety/activity';
import { BACKOFF_HOURS, inBackoff, onFailure, onSuccess } from '../../src/safety/backoff';
import { DEFAULT_LIMITS, nextWindow, planDispatch, seededRng, shuffle } from '../../src/safety/dispatch';
import { demote, effectiveFrequency, intervalHours } from '../../src/safety/frequency';
import { afterRun, decide, GovernorInput, ScheduleInput } from '../../src/safety/governor';
import { DailyCounters, healthScore, rates, reliabilityScore, riskScore } from '../../src/safety/health';
import { riskClass } from '../../src/safety/risk';
import { chooseAuth, nextAuth } from '../../src/safety/session';
import { capsFor, dayBucket, DEFAULT_CAPS, evaluate, weekBucket } from '../../src/safety/thresholds';

const NOW = new Date('2026-11-29T12:00:00Z');
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
const zero = { syncs: 0, loginFailures: 0, captchas: 0, mfas: 0 };

describe('frequency tiers', () => {
  it('defaults: daily, weekly, monthly', () => {
    expect(intervalHours({ frequency: 'HIGH', activity: 0, risk: 'LOW' })).toBe(24);
    expect(intervalHours({ frequency: 'MEDIUM', activity: 0, risk: 'LOW' })).toBe(168);
    expect(intervalHours({ frequency: 'LOW', activity: 0, risk: 'LOW' })).toBe(720);
  });
  it('activity shortens only down to the floor, never faster than daily', () => {
    expect(intervalHours({ frequency: 'MEDIUM', activity: 100, risk: 'LOW' })).toBe(72);
    expect(intervalHours({ frequency: 'LOW', activity: 100, risk: 'LOW' })).toBe(168);
    expect(intervalHours({ frequency: 'HIGH', activity: 100, risk: 'LOW' })).toBe(24);
    expect(intervalHours({ frequency: 'MEDIUM', activity: 50, risk: 'LOW' })).toBe(120);
    expect(intervalHours({ frequency: 'HIGH', activity: 500, risk: 'LOW' })).toBe(24);
    expect(intervalHours({ frequency: 'MEDIUM', activity: -5, risk: 'LOW' })).toBe(168);
  });
  it('risk lengthens the interval; HIGH risk is manual only', () => {
    expect(intervalHours({ frequency: 'HIGH', activity: 0, risk: 'MEDIUM' })).toBe(36);
    expect(intervalHours({ frequency: 'HIGH', activity: 0, risk: 'HIGH' })).toBeNull();
  });
  it('inactive accounts and overrides slow down, never speed up', () => {
    expect(intervalHours({ frequency: 'HIGH', activity: 0, risk: 'LOW', inactive: true })).toBe(720);
    expect(effectiveFrequency({ frequency: 'HIGH', override: 'MEDIUM' })).toBe('MEDIUM');
    expect(effectiveFrequency({ frequency: 'LOW', override: 'HIGH' })).toBe('LOW');
    expect(effectiveFrequency({ frequency: 'MEDIUM', override: null })).toBe('MEDIUM');
    expect(demote('HIGH')).toBe('MEDIUM');
    expect(demote('MEDIUM')).toBe('LOW');
    expect(demote('LOW')).toBe('LOW');
  });
});

describe('activity score', () => {
  it('is 0 with nothing going on', () => {
    expect(activityScore({ now: NOW })).toBe(0);
  });
  it('adds up recent changes, travel and expiries, capped at 100', () => {
    expect(activityScore({ now: NOW, lastBalanceChangeAt: days(-3), recentTransactions: 6, upcomingTravelAt: days(10), nearestCertificateExpiry: days(20), statusExpiry: days(25), lastMemberActiveAt: days(-1) })).toBe(100);
    expect(activityScore({ now: NOW, lastBalanceChangeAt: days(-20) })).toBe(15);
    expect(activityScore({ now: NOW, recentTransactions: 1 })).toBe(15);
    expect(activityScore({ now: NOW, upcomingTravelAt: days(45) })).toBe(15);
    expect(activityScore({ now: NOW, nearestCertificateExpiry: days(50) })).toBe(15);
    expect(activityScore({ now: NOW, nearestCertificateExpiry: days(80) })).toBe(10);
    expect(activityScore({ now: NOW, pointsExpiry: days(70) })).toBe(10);
    expect(activityScore({ now: NOW, pointsExpiry: days(-3), upcomingTravelAt: days(-1) })).toBe(0);
    expect(activityScore({ now: NOW, lastBalanceChangeAt: days(-90), lastMemberActiveAt: days(-30), nearestCertificateExpiry: days(200) })).toBe(0);
  });
  it('inactive: no change for a year, no visits for 90 days, nothing coming up', () => {
    expect(isInactive({ now: NOW })).toBe(true);
    expect(isInactive({ now: NOW, lastBalanceChangeAt: days(-400), lastMemberActiveAt: days(-100) })).toBe(true);
    // a connection that has never read anything is new, not dormant (its first run was being scheduled weeks away)
    expect(isInactive({ now: NOW }, false)).toBe(false);
    // a member the app reports as active recently is not dormant either
    expect(isInactive({ now: NOW, lastMemberActiveAt: days(-2) })).toBe(false);
    expect(isInactive({ now: NOW, lastBalanceChangeAt: days(-100) })).toBe(false);
    expect(isInactive({ now: NOW, lastMemberActiveAt: days(-10) })).toBe(false);
    expect(isInactive({ now: NOW, nearestCertificateExpiry: days(20) })).toBe(false);
  });
});

describe('adaptive backoff', () => {
  it('6 h, 24 h, 72 h, then disabled', () => {
    const a = onFailure({ failureCount: 0 }, NOW);
    expect(a).toEqual({ failureCount: 1, backoffUntil: hours(6), disabled: false });
    const b = onFailure(a, NOW);
    expect(b.backoffUntil).toEqual(hours(24));
    const c = onFailure(b, NOW);
    expect(c.backoffUntil).toEqual(hours(72));
    expect(onFailure(c, NOW)).toEqual({ failureCount: 4, backoffUntil: null, disabled: true });
    expect(BACKOFF_HOURS).toEqual([6, 24, 72]);
  });
  it('success resets; inBackoff compares to now', () => {
    expect(onSuccess()).toEqual({ failureCount: 0, backoffUntil: null, disabled: false });
    expect(inBackoff(hours(1), NOW)).toBe(true);
    expect(inBackoff(hours(-1), NOW)).toBe(false);
    expect(inBackoff(null, NOW)).toBe(false);
  });
});

describe('session reuse', () => {
  const base = { now: NOW, hasSession: false, hasRefreshToken: false, loginAuthorized: false, loginAllowed: true };
  it('prefers session, then refresh token, then an authorized sign-in', () => {
    expect(chooseAuth({ ...base, hasSession: true, hasRefreshToken: true, loginAuthorized: true })).toBe('SESSION');
    expect(chooseAuth({ ...base, hasSession: true, sessionExpiresAt: hours(1) })).toBe('SESSION');
    expect(chooseAuth({ ...base, hasSession: true, sessionExpiresAt: new Date(NOW.getTime() + 60_000), hasRefreshToken: true })).toBe('REFRESH');
    expect(chooseAuth({ ...base, hasRefreshToken: true })).toBe('REFRESH');
    expect(chooseAuth({ ...base, loginAuthorized: true })).toBe('LOGIN');
    expect(chooseAuth({ ...base, loginAuthorized: true, loginAllowed: false })).toBe('NEEDS_MEMBER');
    expect(chooseAuth(base)).toBe('NEEDS_MEMBER');
  });
  it('steps down the ladder when a step is no longer accepted', () => {
    const i = { ...base, hasSession: true, hasRefreshToken: true, loginAuthorized: true };
    expect(nextAuth('SESSION', i)).toBe('REFRESH');
    expect(nextAuth('REFRESH', i)).toBe('LOGIN');
    expect(nextAuth('LOGIN', i)).toBe('NEEDS_MEMBER');
    expect(nextAuth('SESSION', { ...base, hasSession: true })).toBe('NEEDS_MEMBER');
  });
});

describe('safety thresholds', () => {
  const caps = DEFAULT_CAPS.AGENT;
  it('passes under every cap', () => {
    expect(evaluate(zero, zero, caps)).toEqual({ action: 'NONE', reason: null, loginAllowed: true });
  });
  it('pauses on failed sign-ins, demotes on CAPTCHA or MFA, skips over the sync caps', () => {
    expect(evaluate({ ...zero, loginFailures: 2 }, zero, caps).action).toBe('PAUSE');
    expect(evaluate(zero, { ...zero, captchas: 2 }, caps).action).toBe('DEMOTE');
    expect(evaluate(zero, { ...zero, mfas: 3 }, caps).action).toBe('DEMOTE');
    expect(evaluate({ ...zero, syncs: 2 }, zero, caps)).toMatchObject({ action: 'SKIP', reason: '2 syncs today (cap 2)' });
    expect(evaluate(zero, { ...zero, syncs: 8 }, caps).action).toBe('SKIP');
  });
  it('a used-up sign-in allowance blocks sign-ins but not session reuse', () => {
    expect(evaluate({ ...zero, logins: 1 }, zero, caps)).toMatchObject({ action: 'NONE', loginAllowed: false });
  });
  it('HIGH risk halves the caps (at least 1); custom caps replace defaults', () => {
    expect(capsFor('AGENT', 'HIGH')).toEqual({ syncsPerDay: 1, syncsPerWeek: 4, loginsPerDay: 1, loginFailuresPerDay: 1, captchasPerWeek: 1, mfasPerWeek: 1 });
    expect(capsFor('API', 'LOW', { syncsPerDay: 1 }).syncsPerDay).toBe(1);
    expect(capsFor('EMAIL', 'MEDIUM', null)).toEqual(DEFAULT_CAPS.EMAIL);
  });
  it('buckets by UTC day and ISO week', () => {
    expect(dayBucket(NOW)).toBe('d:2026-11-29');
    expect(weekBucket(NOW)).toBe('w:2026-W48');
    expect(weekBucket(new Date('2027-01-01T00:00:00Z'))).toBe('w:2026-W53');
    expect(weekBucket(new Date('2026-01-05T00:00:00Z'))).toBe('w:2026-W02');
  });
});

describe('distributed scheduling', () => {
  it('a seeded generator is reproducible and in [0, 1)', () => {
    const a = seededRng(7);
    const b = seededRng(7);
    const xs = Array.from({ length: 100 }, () => a());
    expect(xs).toEqual(Array.from({ length: 100 }, () => b()));
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
  });
  it('the next window is never sooner than the interval and at most 25% later', () => {
    const rng = seededRng(1);
    for (let i = 0; i < 200; i++) {
      const at = nextWindow(NOW, 24, rng).getTime() - NOW.getTime();
      expect(at).toBeGreaterThanOrEqual(24 * 3_600_000);
      expect(at).toBeLessThanOrEqual(30 * 3_600_000);
    }
  });
  it('shuffle keeps every element', () => {
    expect(shuffle([1, 2, 3, 4, 5], seededRng(3)).sort()).toEqual([1, 2, 3, 4, 5]);
  });
  it('never exceeds the limits and spaces starts against one provider (property test)', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const rng = seededRng(seed);
      const cands = Array.from({ length: 60 }, (_, i) => ({ linkId: `l${i}`, provider: `P${i % 4}`, memberId: `m${i % 15}`, priority: Math.floor(rng() * 100) }));
      const plan = planDispatch(cands, NOW, rng, DEFAULT_LIMITS, { P0: new Date(NOW.getTime() + 30_000) });
      expect(plan.length).toBeLessThanOrEqual(DEFAULT_LIMITS.global);
      const per = (k: 'provider') => plan.reduce((m, p) => m.set(p[k], (m.get(p[k]) ?? 0) + 1), new Map<string, number>());
      for (const n of per('provider').values()) expect(n).toBeLessThanOrEqual(DEFAULT_LIMITS.perProvider);
      const members = plan.map((p) => cands.find((c) => c.linkId === p.linkId)!.memberId);
      expect(new Set(members).size).toBe(members.length);
      for (const prov of new Set(plan.map((p) => p.provider))) {
        const starts = plan.filter((p) => p.provider === prov).map((p) => p.startAt.getTime());
        for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(DEFAULT_LIMITS.minGapMs);
        expect(Math.min(...starts)).toBeGreaterThanOrEqual(NOW.getTime());
      }
      const p0 = plan.filter((p) => p.provider === 'P0');
      if (p0.length) expect(p0[0].startAt.getTime()).toBeGreaterThanOrEqual(NOW.getTime() + 30_000 + DEFAULT_LIMITS.minGapMs);
      expect(plan.map((p) => p.startAt.getTime())).toEqual([...plan.map((p) => p.startAt.getTime())].sort((a, b) => a - b));
    }
  });
  it('higher priority goes first when the batch is full', () => {
    const cands = [{ linkId: 'low', provider: 'A', memberId: 'x', priority: 0 }, { linkId: 'high', provider: 'A', memberId: 'y', priority: 90 }];
    expect(planDispatch(cands, NOW, seededRng(2), { ...DEFAULT_LIMITS, global: 1 })[0].linkId).toBe('high');
  });
});

describe('health, reliability and risk scores', () => {
  const row = (ago: number, o: Partial<DailyCounters> = {}): DailyCounters => ({ day: days(-ago), syncs: 10, successes: 10, logins: 2, loginFailures: 0, captchas: 0, mfas: 0, throttles: 0, sessionExpiries: 0, ...o });
  it('rates and a recency-weighted health score', () => {
    const r = rates([row(0, { successes: 5, captchas: 1, mfas: 2, throttles: 3, loginFailures: 1, sessionExpiries: 1 }), row(1)]);
    expect(r).toMatchObject({ syncs: 20, successRate: 0.75, loginSuccessRate: 0.75, captchaRate: 0.05, mfaRate: 0.1, throttleRate: 0.15, sessionExpiryRate: 0.05 });
    expect(rates([])).toMatchObject({ syncs: 0, successRate: 0, loginSuccessRate: 1 });
    expect(healthScore([], NOW)).toBe(100);
    expect(healthScore([row(0, { successes: 0 }), row(10)], NOW)).toBeLessThan(50);
    expect(healthScore([row(0), row(10, { successes: 0 })], NOW)).toBeGreaterThan(50);
    expect(healthScore([row(-1)], NOW)).toBe(100);
  });
  it('reliability falls from 100 at one interval to 0 at three', () => {
    expect(reliabilityScore(null, 24, NOW)).toBe(0);
    expect(reliabilityScore(hours(-10), 24, NOW)).toBe(100);
    expect(reliabilityScore(hours(-48), 24, NOW)).toBe(50);
    expect(reliabilityScore(hours(-100), 24, NOW)).toBe(0);
    expect(reliabilityScore(days(-20), null, NOW)).toBe(100);
  });
  it('risk score grows with CAPTCHA, MFA, throttling, failures and class', () => {
    const calm = rates([row(0)]);
    expect(riskScore(calm, 'LOW')).toBe(0);
    expect(riskScore(calm, 'HIGH')).toBe(50);
    expect(riskScore(rates([row(0, { captchas: 10, throttles: 10 })]), 'MEDIUM')).toBe(100);
  });
  it('risk class: API low, agent medium, hostile agent high; overrides win; small samples never raise', () => {
    const hostile = rates([row(0, { captchas: 2 })]);
    expect(riskClass('API', null)).toBe('LOW');
    expect(riskClass('EMAIL', hostile)).toBe('LOW');
    expect(riskClass('AGENT', null)).toBe('MEDIUM');
    expect(riskClass('AGENT', hostile)).toBe('HIGH');
    expect(riskClass('AGENT', rates([row(0, { mfas: 4 })]))).toBe('HIGH');
    expect(riskClass('AGENT', rates([row(0)]))).toBe('MEDIUM');
    expect(riskClass('API', rates([row(0, { throttles: 3 })]))).toBe('MEDIUM');
    expect(riskClass('API', rates([row(0)]))).toBe('LOW');
    expect(riskClass('AGENT', rates([{ ...row(0), syncs: 2, captchas: 2 }]))).toBe('MEDIUM');
    expect(riskClass('API', hostile, 'HIGH')).toBe('HIGH');
  });
});

describe('SyncGovernor.decide', () => {
  const g = (o: Partial<GovernorInput> = {}): GovernorInput => ({
    now: NOW,
    trigger: 'SCHEDULED',
    tier: 'AGENT',
    status: 'ACTIVE',
    consented: true,
    termsReviewed: true,
    risk: 'MEDIUM',
    backoffUntil: null,
    openApproval: false,
    lastSyncAt: days(-1),
    caps: DEFAULT_CAPS.AGENT,
    day: zero,
    week: zero,
    auth: { hasSession: true, hasRefreshToken: false, loginAuthorized: true },
    ...o,
  });
  it('runs with the cheapest authentication', () => {
    expect(decide(g())).toMatchObject({ action: 'RUN', auth: 'SESSION' });
    expect(decide(g({ auth: { hasSession: false, hasRefreshToken: true, loginAuthorized: true } }))).toMatchObject({ action: 'RUN', auth: 'REFRESH' });
    expect(decide(g({ auth: { hasSession: false, hasRefreshToken: false, loginAuthorized: true } }))).toMatchObject({ action: 'RUN', auth: 'LOGIN' });
  });
  it('asks the member when nothing can be used', () => {
    expect(decide(g({ auth: { hasSession: false, hasRefreshToken: false, loginAuthorized: false } }))).toEqual({ action: 'APPROVAL', reason: 'the member must sign in again' });
    expect(decide(g({ auth: { hasSession: false, hasRefreshToken: false, loginAuthorized: true }, day: { ...zero, logins: 1 } }))).toEqual({ action: 'APPROVAL', reason: 'sign-in limit reached for today' });
  });
  it('refuses for link state, consent, terms, open approvals, backoff and risk', () => {
    expect(decide(g({ status: 'REVOKED' })).action).toBe('SKIP');
    expect(decide(g({ status: 'DISABLED' })).action).toBe('SKIP');
    expect(decide(g({ status: 'PAUSED' })).action).toBe('SKIP');
    expect(decide(g({ status: 'PAUSED', trigger: 'RESUME' })).action).toBe('RUN');
    expect(decide(g({ consented: false })).reason).toBe('no member consent');
    expect(decide(g({ status: 'PENDING_CONSENT' })).reason).toBe('no member consent');
    expect(decide(g({ termsReviewed: false })).reason).toMatch(/terms not reviewed/);
    expect(decide(g({ tier: 'EMAIL', termsReviewed: false })).action).toBe('RUN');
    // sites that refuse automated browsers, or whose terms forbid automation, are never run, even when turned on
    expect(decide(g({ method: 'extension' }))).toMatchObject({ action: 'SKIP', reason: expect.stringMatching(/browser extension/) });
    expect(decide(g({ method: 'manual', trigger: 'MANUAL' }))).toMatchObject({ action: 'SKIP', reason: expect.stringMatching(/terms forbid/) });
    expect(decide(g({ method: 'manual', trigger: 'OVERRIDE' })).action).toBe('SKIP');
    expect(decide(g({ method: 'agent' })).action).toBe('RUN');
    expect(decide(g({ openApproval: true })).reason).toMatch(/approval/);
    expect(decide(g({ backoffUntil: hours(3) })).reason).toMatch(/backing off/);
    expect(decide(g({ risk: 'HIGH' })).reason).toMatch(/manual sync only/);
    expect(decide(g({ risk: 'HIGH', trigger: 'HINT', lastSyncAt: days(-2) })).reason).toMatch(/manual sync only/);
    expect(decide(g({ risk: 'HIGH', trigger: 'MANUAL' })).action).toBe('RUN');
  });
  it('keeps a minimum gap for hints and manual syncs', () => {
    expect(decide(g({ trigger: 'MANUAL', lastSyncAt: hours(-2) })).reason).toMatch(/minimum 12 h/);
    expect(decide(g({ trigger: 'MANUAL', tier: 'API', lastSyncAt: hours(-2) })).action).toBe('RUN');
    expect(decide(g({ trigger: 'HINT', lastSyncAt: null })).action).toBe('RUN');
  });
  it('says which refusals the member may override: the gap, and a back-off after the site was not available', () => {
    expect(decide(g({ trigger: 'MANUAL', lastSyncAt: hours(-2) }))).toMatchObject({ action: 'SKIP', overridable: true });
    // not available (an outage or our fault): may be overridden, and then runs
    expect(decide(g({ trigger: 'MANUAL', backoffUntil: hours(3), backoffSignal: 'UNAVAILABLE' }))).toMatchObject({ action: 'SKIP', overridable: true, reason: expect.stringMatching(/not available/) });
    expect(decide(g({ trigger: 'OVERRIDE', backoffUntil: hours(3), backoffSignal: 'UNAVAILABLE', lastSyncAt: hours(-2) })).action).toBe('RUN');
    // the site pushed back: never
    for (const sig of ['ACCESS_DENIED', 'THROTTLED', 'CAPTCHA', 'LOGIN_FAILED', 'RESTRICTED', null]) {
      expect((decide(g({ trigger: 'MANUAL', backoffUntil: hours(3), backoffSignal: sig })) as { overridable?: boolean }).overridable).toBeUndefined();
      expect(decide(g({ trigger: 'OVERRIDE', backoffUntil: hours(3), backoffSignal: sig, lastSyncAt: hours(-2) })).reason).toMatch(/backing off/);
    }
    // a daily cap is not overridable
    expect(decide(g({ trigger: 'OVERRIDE', lastSyncAt: hours(-2), day: { ...zero, syncs: 2 } }))).toMatchObject({ action: 'SKIP' });
    expect((decide(g({ trigger: 'OVERRIDE', lastSyncAt: hours(-2), day: { ...zero, syncs: 2 } })) as { overridable?: boolean }).overridable).toBeUndefined();
  });

  it('a member may override the minimum gap, down to 15 minutes; every other limit still holds', () => {
    expect(decide(g({ trigger: 'OVERRIDE', lastSyncAt: hours(-2) })).action).toBe('RUN');
    expect(decide(g({ trigger: 'OVERRIDE', lastSyncAt: new Date(NOW.getTime() - 20 * 60_000) })).action).toBe('RUN');
    expect(decide(g({ trigger: 'OVERRIDE', lastSyncAt: new Date(NOW.getTime() - 5 * 60_000) })).reason).toMatch(/minimum 15 min, even when you override/);
    // a site that pushed back, an open approval, the daily caps and high-risk-manual-only are not overridden
    expect(decide(g({ trigger: 'OVERRIDE', lastSyncAt: hours(-2), backoffUntil: hours(3) })).reason).toMatch(/backing off/);
    expect(decide(g({ trigger: 'OVERRIDE', lastSyncAt: hours(-2), openApproval: true })).reason).toMatch(/approval/);
    expect(decide(g({ trigger: 'OVERRIDE', lastSyncAt: hours(-2), day: { ...zero, syncs: 2 } })).action).toBe('SKIP');
    expect(decide(g({ trigger: 'OVERRIDE', lastSyncAt: hours(-2), day: { ...zero, loginFailures: 2 } }))).toMatchObject({ action: 'SKIP', threshold: 'PAUSE' });
    expect(decide(g({ trigger: 'OVERRIDE', lastSyncAt: hours(-2), auth: { hasSession: false, hasRefreshToken: false, loginAuthorized: true }, day: { ...zero, logins: 1 } })).action).toBe('APPROVAL');
  });
  it('applies the thresholds', () => {
    expect(decide(g({ day: { ...zero, loginFailures: 2 } }))).toMatchObject({ action: 'SKIP', threshold: 'PAUSE' });
    expect(decide(g({ day: { ...zero, syncs: 2 } }))).toMatchObject({ action: 'SKIP', threshold: undefined });
    expect(decide(g({ week: { ...zero, captchas: 2 } }))).toMatchObject({ action: 'SKIP', threshold: 'DEMOTE' });
    expect(decide(g({ week: { ...zero, captchas: 2 }, trigger: 'MANUAL', lastSyncAt: days(-1) })).action).toBe('RUN');
  });
});

describe('SyncGovernor.afterRun', () => {
  const s = (o: Partial<ScheduleInput> = {}): ScheduleInput => ({ now: NOW, frequency: 'HIGH', activity: 0, inactive: false, risk: 'LOW', failureCount: 0, tierOverride: null, tierOverrideUntil: null, ...o });
  const rng = seededRng(9);
  it('success schedules inside the next window and clears failures', () => {
    const u = afterRun(s({ failureCount: 2 }), { ok: true }, rng);
    expect(u.failureCount).toBe(0);
    expect(u.nextRunAt.getTime()).toBeGreaterThanOrEqual(hours(24).getTime());
    expect(u.status).toBeUndefined();
  });
  it('the full backoff sequence ends disabled with a notice', () => {
    let failureCount = 0;
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) {
      const u = afterRun(s({ failureCount }), { ok: false, signal: 'THROTTLED' }, rng);
      seen.push((u.backoffUntil!.getTime() - NOW.getTime()) / 3_600_000);
      expect(u.nextRunAt).toEqual(u.backoffUntil);
      failureCount = u.failureCount;
    }
    expect(seen).toEqual([6, 24, 72]);
    const last = afterRun(s({ failureCount }), { ok: false, signal: 'ACCESS_DENIED' }, rng);
    expect(last).toMatchObject({ status: 'DISABLED', failureCount: 4, backoffUntil: null });
    expect(last.notify).toMatch(/turned off/);
  });
  it('CAPTCHA backs off and asks the member; MFA asks without counting a failure', () => {
    expect(afterRun(s(), { ok: false, signal: 'CAPTCHA' }, rng)).toMatchObject({ approval: 'CAPTCHA', status: 'NEEDS_ATTENTION', failureCount: 1 });
    expect(afterRun(s({ failureCount: 3 }), { ok: false, signal: 'CAPTCHA' }, rng)).toMatchObject({ approval: 'CAPTCHA', status: 'DISABLED' });
    expect(afterRun(s(), { ok: false, signal: 'MFA_REQUIRED' }, rng)).toMatchObject({ approval: 'MFA', status: 'NEEDS_ATTENTION', failureCount: 0 });
  });
  it('an expired session alone is not a failure', () => {
    expect(afterRun(s({ failureCount: 1 }), { ok: false, signal: 'SESSION_EXPIRED' }, rng)).toMatchObject({ failureCount: 1, backoffUntil: null });
  });
  it('thresholds: demote for 7 days, or pause with a notice', () => {
    const d = afterRun(s(), { threshold: 'DEMOTE' }, rng);
    expect(d.tierOverride).toBe('MEDIUM');
    expect(d.tierOverrideUntil).toEqual(days(7));
    expect(d.nextRunAt.getTime()).toBeGreaterThanOrEqual(hours(168).getTime());
    expect(afterRun(s(), { threshold: 'PAUSE' }, rng)).toMatchObject({ status: 'PAUSED' });
    // an active override is kept; an expired one is dropped
    expect(afterRun(s({ tierOverride: 'LOW', tierOverrideUntil: days(2) }), { ok: true }, rng).tierOverride).toBe('LOW');
    expect(afterRun(s({ tierOverride: 'LOW', tierOverrideUntil: days(-1) }), { ok: true }, rng).tierOverride).toBeNull();
  });
  it('manual-only providers are not scheduled', () => {
    expect(afterRun(s({ risk: 'HIGH' }), { ok: true }, rng).nextRunAt.getTime()).toBeGreaterThan(days(3000).getTime());
  });
});
