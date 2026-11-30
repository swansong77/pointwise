// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Runs one link: governor → authenticate (session → refresh → sign-in) → sync → validate → normalize → warehouse,
 * then lets the governor decide the link's next state. Every step is audited; nothing here retries.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { SyncTier } from '@prisma/client';
import { randomInt } from 'crypto';
import { PROVIDER_CATALOG, ProviderCatalog, SyncSignal, SyncSignalError, Tier, TIER_RELIABILITY } from '../core/types';
import { AuditService } from '../audit/audit.service';
import { ConnectorContext, Engine } from '../connectors/sdk/connector';
import { CONNECTOR_REGISTRY, ConnectorRegistry } from '../connectors/sdk/registry';
import { OutboxService } from '../events/outbox.service';
import { PrismaService } from '../prisma.service';
import { activityScore, isInactive } from '../safety/activity';
import { decide, afterRun, Decision, RunOutcome, Trigger, MIN_GAP_HOURS } from '../safety/governor';
import { rates } from '../safety/health';
import { riskClass } from '../safety/risk';
import { nextAuth } from '../safety/session';
import { capsFor, Caps } from '../safety/thresholds';
import { SECRET_VAULT, SecretVault } from '../vault/vault';
import { CountersService } from './counters.service';
import { LinkRef, SYNC_DOMAIN, SyncDomain } from './domain';

export interface RunReport {
  linkId: string;
  status: 'OK' | 'PARTIAL' | 'FAILED' | 'THROTTLED' | 'NEEDS_APPROVAL' | 'SKIPPED';
  decision: string;
  signal: SyncSignal | null;
  observations: number;
  changes: number;
  rejected: number;
}

const APPROVAL_TTL_DAYS = 7;
const SIGNAL_STATUS: Partial<Record<SyncSignal, RunReport['status']>> = { THROTTLED: 'THROTTLED', CAPTCHA: 'NEEDS_APPROVAL', MFA_REQUIRED: 'NEEDS_APPROVAL' };
const rng = () => randomInt(0, 1_000_000) / 1_000_000;

@Injectable()
export class SyncService {
  private readonly log = new Logger('Sync');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly counters: CountersService,
    private readonly outbox: OutboxService,
    @Inject(SYNC_DOMAIN) private readonly domain: SyncDomain,
    @Inject(PROVIDER_CATALOG) private readonly catalog: ProviderCatalog,
    @Inject(CONNECTOR_REGISTRY) private readonly registry: ConnectorRegistry,
    @Inject(SECRET_VAULT) private readonly vault: SecretVault,
  ) {}

  /** True when this link's runs happen in the member's own browser (the local runner), which can take minutes. */
  async isLocal(linkId: string): Promise<boolean> {
    const link = await this.prisma.providerLink.findUnique({ where: { id: linkId }, select: { provider: true, tier: true } });
    const c = link && this.registry.get(link.provider, link.tier as Tier);
    if (!c?.meta.engines) return false;
    const p = await this.prisma.providerPolicy.findUnique({ where: { provider_tier: { provider: link!.provider, tier: link!.tier } }, select: { engine: true } });
    return ((p?.engine as Engine | null) ?? c.meta.defaultEngine) === 'LOCAL';
  }

  /**
   * A run a person is waiting on. In the member's own browser it may wait for them to sign in, so it continues in the
   * background and the answer is QUEUED; the result arrives as events like any other run.
   */
  async runOrQueue(linkId: string, trigger: Trigger, opts: { mfaCode?: string | null } = {}): Promise<Omit<RunReport, 'status'> & { status: RunReport['status'] | 'QUEUED' }> {
    if (!(await this.isLocal(linkId))) return this.run(linkId, trigger, opts);
    this.run(linkId, trigger, opts).catch((e) => this.log.warn(`link ${linkId}: ${(e as Error).message}`));
    return { linkId, status: 'QUEUED', decision: 'reading in your own browser through PointWise Sync', signal: null, observations: 0, changes: 0, rejected: 0 };
  }

  async run(linkId: string, trigger: Trigger, opts: { now?: Date; mfaCode?: string | null } = {}): Promise<RunReport> {
    const now = opts.now ?? new Date();
    const link = await this.prisma.providerLink.findUniqueOrThrow({ where: { id: linkId }, include: { state: true } });
    const tier = link.tier as Tier;
    const report = (status: RunReport['status'], decision: string, extra: Partial<RunReport> = {}): RunReport => ({ linkId, status, decision, signal: null, observations: 0, changes: 0, rejected: 0, ...extra });
    const connector = this.registry.get(link.provider, tier);
    const policy = await this.prisma.providerPolicy.findUnique({ where: { provider_tier: { provider: link.provider, tier: link.tier } } });
    const health = await this.counters.health(link.provider, link.tier, now);
    const risk = riskClass(tier, rates(health), policy?.riskOverride ?? null);
    const caps = capsFor(tier, risk, (policy?.caps as Partial<Caps> | null) ?? null);
    const { day, week } = await this.counters.linkCounters(link.id, now);
    day.logins = await this.counters.loginsToday(link.id, now);
    const refs = (link.vaultRefs ?? {}) as Record<string, string>;
    const openApproval = (await this.prisma.humanApproval.count({ where: { linkId, status: 'OPEN' } })) > 0;
    const state = link.state ?? (await this.prisma.linkSyncState.create({ data: { linkId, nextRunAt: now } }));
    const ref: LinkRef = { id: link.id, tenantId: link.tenantId, memberId: link.memberId, provider: link.provider, tier, permissions: link.permissions };
    const activityIn = await this.domain.activityFor(ref, now);
    const activity = activityScore(activityIn);
    const frequency = policy?.frequency ?? this.catalog.info(link.provider).frequency;
    // recipe connectors run in the member's own browser (LOCAL) or headless here; the runner's profile is its session
    const engine: Engine | undefined = connector?.meta.engines ? ((policy?.engine as Engine | null) ?? connector.meta.defaultEngine) : undefined;
    const local = engine === 'LOCAL';
    const hasSession = !!refs.session || (local && !!link.consentAt);

    const decision: Decision = connector
      ? decide({
          now,
          trigger,
          tier,
          status: link.status,
          consented: !!link.consentAt,
          termsReviewed: !!policy?.termsReviewed,
          risk,
          backoffUntil: state.backoffUntil,
          openApproval,
          lastSyncAt: link.lastSyncAt,
          caps,
          day,
          week,
          auth: { hasSession, sessionExpiresAt: !local && refs.sessionExpiresAt ? new Date(refs.sessionExpiresAt) : null, hasRefreshToken: !!refs.oauth, loginAuthorized: tier === 'AGENT' && !!refs.credential && !!link.consentAt },
        })
      : { action: 'SKIP', reason: 'no connector registered for this provider and tier' };

    const scheduleIn = { now, frequency, activity, inactive: isInactive(activityIn), risk, failureCount: state.failureCount, tierOverride: state.tierOverride, tierOverrideUntil: state.tierOverrideUntil };

    if (decision.action !== 'RUN') {
      await this.prisma.syncRun.create({ data: { tenantId: link.tenantId, linkId, trigger, status: decision.action === 'APPROVAL' ? 'NEEDS_APPROVAL' : 'SKIPPED', decision: decision.reason.slice(0, 200), finishedAt: now } });
      await this.audit.log({ tenantId: link.tenantId, actor: 'governor', action: 'SYNC_ATTEMPT', provider: link.provider, linkId, outcome: decision.action, detail: { reason: decision.reason, trigger, risk } });
      if (decision.action === 'SKIP' && decision.threshold) await this.applyState(link, afterRun(scheduleIn, { threshold: decision.threshold }, rng), now, decision.reason);
      else if (decision.action === 'APPROVAL') await this.openApproval(link, 'CONSENT', 'Sign in again to reconnect this account', now, 'NEEDS_ATTENTION');
      else if (trigger === 'SCHEDULED' && state.backoffUntil && state.backoffUntil > now) {
        // picked up early (a lease ran out): come back when the backoff ends, not before
        await this.prisma.linkSyncState.update({ where: { linkId }, data: { nextRunAt: state.backoffUntil } });
      } else if (trigger === 'SCHEDULED') {
        // skipped for a reason that won't clear by itself soon (consent, terms, risk): look again at the normal interval
        await this.prisma.linkSyncState.update({ where: { linkId }, data: { nextRunAt: afterRun(scheduleIn, { ok: true }, rng).nextRunAt, activityScore: activity } });
      }
      return report(decision.action === 'APPROVAL' ? 'NEEDS_APPROVAL' : 'SKIPPED', decision.reason);
    }

    const started = Date.now();
    const run = await this.prisma.syncRun.create({ data: { tenantId: link.tenantId, linkId, trigger, status: 'PARTIAL', decision: decision.reason.slice(0, 200) } });
    await this.counters.bumpLink(linkId, now, 'syncs');
    await this.counters.bumpHealth(link.provider, link.tier, now, 'syncs');
    const ctx: ConnectorContext = {
      tenantId: link.tenantId,
      linkId,
      memberId: link.memberId,
      username: link.username,
      vault: this.vault,
      vaultRefs: { ...refs },
      saveRef: async (name, ref) => {
        ctx.vaultRefs[name] = ref;
        await this.prisma.providerLink.update({ where: { id: linkId }, data: { vaultRefs: ctx.vaultRefs } });
      },
      now,
      hintFields: trigger === 'HINT' ? state.hintFields : [],
      permissions: link.permissions,
      mfaCode: opts.mfaCode ?? null,
      engine,
      onLogin: async (ok) => {
        await this.audit.log({ tenantId: link.tenantId, actor: 'connector', action: 'LOGIN_ATTEMPT', provider: link.provider, linkId, outcome: ok ? 'OK' : 'FAILED' });
        await this.counters.bumpHealth(link.provider, link.tier, now, 'logins');
        if (!ok) {
          await this.counters.bumpLink(linkId, now, 'loginFailures');
          await this.counters.bumpHealth(link.provider, link.tier, now, 'loginFailures');
        }
      },
      audit: (action, outcome, detail) => this.audit.log({ tenantId: link.tenantId, actor: 'connector', action, provider: link.provider, linkId, outcome, detail }),
    };

    let outcome: RunOutcome = { ok: true };
    let result = report('OK', decision.reason);
    try {
      let step = decision.auth;
      const authIn = { now, hasSession, sessionExpiresAt: !local && refs.sessionExpiresAt ? new Date(refs.sessionExpiresAt) : null, hasRefreshToken: !!refs.oauth, loginAuthorized: tier === 'AGENT' && !!refs.credential, loginAllowed: (day.logins ?? 0) < caps.loginsPerDay && day.loginFailures < caps.loginFailuresPerDay };
      for (;;) {
        try {
          await connector!.authenticate(ctx, step);
          break;
        } catch (e) {
          if (!(e instanceof SyncSignalError) || e.signal !== 'SESSION_EXPIRED') throw e;
          await this.counters.bumpHealth(link.provider, link.tier, now, 'sessionExpiries');
          const next = nextAuth(step, authIn);
          if (next === 'NEEDS_MEMBER') throw e;
          step = next;
        }
      }
      const since = link.lastSuccessAt && trigger !== 'RESUME' ? link.lastSuccessAt : null;
      const raw = await connector!.sync(ctx, since);
      const v = connector!.validate(raw, now);
      const obs = connector!.normalize(v.ok, ctx);
      const applied = await this.domain.apply({ tenantId: link.tenantId, memberId: link.memberId, linkId, tier, reliability: connector!.meta.reliability ?? TIER_RELIABILITY[tier], now }, obs);
      // approved actions only after a clean read, inside the same governed run; a push-back throws like any other
      const acted = this.domain.afterRead && connector!.act ? await this.domain.afterRead(ref, connector!, ctx, now) : { actions: 0 };
      await this.counters.bumpHealth(link.provider, link.tier, now, 'successes');
      result = report(v.rejected.length ? 'PARTIAL' : 'OK', decision.reason, { observations: obs.length, changes: applied.changes, rejected: v.rejected.length });
      await this.prisma.syncRun.update({ where: { id: run.id }, data: { status: result.status, records: raw.length, observations: obs.length, finishedAt: new Date(), error: v.rejected.length ? v.rejected.map((r) => r.reason).slice(0, 5).join('; ').slice(0, 500) : null } });
      await this.audit.log({ tenantId: link.tenantId, actor: 'connector', action: 'SYNC_ATTEMPT', provider: link.provider, linkId, outcome: result.status, durationMs: Date.now() - started, detail: { trigger, records: raw.length, observations: obs.length, changes: applied.changes, actions: acted.actions } });
    } catch (e) {
      const signal: SyncSignal = e instanceof SyncSignalError ? e.signal : 'UNAVAILABLE';
      outcome = { ok: false, signal };
      if (!(e instanceof SyncSignalError)) this.log.warn(`link ${linkId}: ${(e as Error).message}`);
      const field = ({ CAPTCHA: 'captchas', MFA_REQUIRED: 'mfas', THROTTLED: 'throttles' } as const)[signal as 'CAPTCHA' | 'MFA_REQUIRED' | 'THROTTLED'];
      if (field) await this.counters.bumpHealth(link.provider, link.tier, now, field);
      if (signal === 'CAPTCHA') await this.counters.bumpLink(linkId, now, 'captchas');
      if (signal === 'MFA_REQUIRED') await this.counters.bumpLink(linkId, now, 'mfas');
      const action = signal === 'CAPTCHA' ? 'CAPTCHA' : signal === 'MFA_REQUIRED' ? 'MFA' : signal === 'THROTTLED' || signal === 'ACCESS_DENIED' || signal === 'RESTRICTED' ? 'THROTTLE' : 'SYNC_ATTEMPT';
      await this.audit.log({ tenantId: link.tenantId, actor: 'connector', action, provider: link.provider, linkId, outcome: signal, durationMs: Date.now() - started, detail: { trigger, message: e instanceof SyncSignalError ? e.message : 'internal error' } });
      const status = SIGNAL_STATUS[signal] ?? 'FAILED';
      await this.prisma.syncRun.update({ where: { id: run.id }, data: { status, finishedAt: new Date(), error: `${signal}: ${e instanceof SyncSignalError ? e.message : 'internal error'}`.slice(0, 500) } });
      result = report(status, decision.reason, { signal });
    } finally {
      await connector!.release?.(ctx);
    }

    const update = afterRun(scheduleIn, outcome, rng);
    await this.applyState(link, update, now, null, outcome.ok);
    if (!outcome.ok && outcome.signal === 'SESSION_EXPIRED') await this.openApproval(link, 'CONSENT', local ? 'Sign in when the PointWise Sync window on your computer asks, then reconnect here' : tier === 'AGENT' ? 'Sign in again to reconnect this account' : 'Authorize this connection again', now, 'NEEDS_ATTENTION');
    if (update.approval)
      await this.openApproval(
        link,
        update.approval,
        local
          ? `${update.approval === 'MFA' ? 'The program asked for a verification code' : 'The program asked for a CAPTCHA'}. Resume, then complete it in the PointWise Sync window on your computer.`
          : update.approval === 'MFA'
            ? 'Enter the verification code the program sent you'
            : 'The site asked for a CAPTCHA. Sign in once in your own browser, then resume.',
        now,
        null,
      );
    return result;
  }

  private async applyState(link: { id: string; tenantId: string; memberId: string; provider: string; tier: SyncTier }, u: ReturnType<typeof afterRun>, now: Date, reason: string | null, success = false) {
    await this.prisma.linkSyncState.update({ where: { linkId: link.id }, data: { nextRunAt: u.nextRunAt, failureCount: u.failureCount, backoffUntil: u.backoffUntil, tierOverride: u.tierOverride, tierOverrideUntil: u.tierOverrideUntil, disabledReason: u.disabledReason ?? (success ? null : undefined), hintFields: [] } });
    await this.prisma.providerLink.update({ where: { id: link.id }, data: { lastSyncAt: reason ? undefined : now, lastSuccessAt: success ? now : undefined, status: u.status ?? (success ? 'ACTIVE' : undefined) } });
    if (u.backoffUntil) await this.audit.log({ tenantId: link.tenantId, actor: 'governor', action: 'BACKOFF', provider: link.provider, linkId: link.id, outcome: `UNTIL_${u.failureCount}`, detail: { until: u.backoffUntil.toISOString() } });
    if (u.tierOverride && reason) await this.audit.log({ tenantId: link.tenantId, actor: 'governor', action: 'THROTTLE', provider: link.provider, linkId: link.id, outcome: `DEMOTED_${u.tierOverride}`, detail: { reason } });
    if (u.status === 'DISABLED' || u.status === 'PAUSED') {
      await this.audit.log({ tenantId: link.tenantId, actor: 'governor', action: 'DISABLED', provider: link.provider, linkId: link.id, outcome: u.status, detail: { reason: u.disabledReason } });
      await this.prisma.$transaction((tx) => this.outbox.enqueue(tx, { tenantId: link.tenantId, memberId: link.memberId, subject: null, linkId: link.id, tier: link.tier as Tier, reliability: null, type: 'SyncDisabled', dedupeKey: `SyncDisabled:${link.id}:${now.toISOString()}`, observations: [], detail: { provider: link.provider, status: u.status, reason: u.disabledReason, message: u.notify }, now }));
    }
  }

  async openApproval(link: { id: string; tenantId: string; memberId: string; provider: string; tier: SyncTier }, kind: 'CAPTCHA' | 'MFA' | 'CONSENT' | 'RESUME', prompt: string, now: Date, status: 'NEEDS_ATTENTION' | null) {
    const existing = await this.prisma.humanApproval.findFirst({ where: { linkId: link.id, status: 'OPEN', kind } });
    if (existing) return existing;
    const a = await this.prisma.humanApproval.create({ data: { tenantId: link.tenantId, linkId: link.id, kind, prompt, expiresAt: new Date(now.getTime() + APPROVAL_TTL_DAYS * 86_400_000) } });
    if (status) await this.prisma.providerLink.update({ where: { id: link.id }, data: { status } });
    await this.audit.log({ tenantId: link.tenantId, actor: 'governor', action: 'APPROVAL', provider: link.provider, linkId: link.id, outcome: `OPENED_${kind}` });
    await this.prisma.$transaction((tx) => this.outbox.enqueue(tx, { tenantId: link.tenantId, memberId: link.memberId, subject: null, linkId: link.id, tier: link.tier as Tier, reliability: null, type: 'ApprovalRequested', dedupeKey: `ApprovalRequested:${a.id}`, observations: [], detail: { approvalId: a.id, kind, prompt, provider: link.provider }, now }));
    return a;
  }

  /**
   * Event-based refresh: ask for a targeted sync of some fields. The run still goes through the governor; this only
   * brings the next run forward, never sooner than the tier's minimum gap.
   */
  async hint(linkId: string, fields: string[], now = new Date()): Promise<Date> {
    const link = await this.prisma.providerLink.findUniqueOrThrow({ where: { id: linkId }, include: { state: true } });
    const earliest = link.lastSyncAt ? new Date(Math.max(now.getTime(), link.lastSyncAt.getTime() + MIN_GAP_HOURS[link.tier as Tier] * 3_600_000)) : now;
    const current = link.state?.nextRunAt ?? earliest;
    const next = current < earliest ? current : earliest;
    const merged = [...new Set([...(link.state?.hintFields ?? []), ...fields])].slice(0, 10);
    await this.prisma.linkSyncState.upsert({ where: { linkId }, create: { linkId, nextRunAt: next, hintFields: merged }, update: { nextRunAt: next, hintFields: merged } });
    await this.audit.log({ tenantId: link.tenantId, actor: 'hint', action: 'SYNC_ATTEMPT', provider: link.provider, linkId, outcome: 'HINTED', detail: { fields: merged, at: next.toISOString() } });
    return next;
  }
}

