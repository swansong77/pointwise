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
import { PlatformConfig as Config, CONFIG } from '../config';
import { SYNC_METHOD, SyncResult, snapshotHash } from '../events/contract';
import { LinkRef, SYNC_DOMAIN, SyncDomain } from './domain';

export interface RunReport {
  linkId: string;
  status: 'OK' | 'PARTIAL' | 'FAILED' | 'THROTTLED' | 'NEEDS_APPROVAL' | 'SKIPPED';
  decision: string;
  signal: SyncSignal | null;
  observations: number;
  changes: number;
  rejected: number;
  /** a clean run: whether the link's SyncResult snapshot changed (false = checked, nothing new) */
  changed?: boolean;
  /** refused, but the member may confirm "sync anyway" (the minimum gap, or a back-off after an outage) */
  overridable?: boolean;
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
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  /** how often a live MFA wait looks for the member's code (tests shorten it) */
  pollMs = 1000;
  private queue: ((linkId: string, trigger: Trigger) => Promise<{ wait(ms: number): Promise<RunReport | null> }>) | null = null;

  /** The scheduler hands its queue over when it starts with Redis: runs a person started then go through it at priority 1. */
  useQueue(q: typeof this.queue) {
    this.queue = q;
  }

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
  /** the signal of the link's last failed run ("ACCESS_DENIED: …" → ACCESS_DENIED) */
  private async lastSignal(linkId: string): Promise<string | null> {
    const r = await this.prisma.syncRun.findFirst({ where: { linkId, status: { in: ['FAILED', 'THROTTLED'] } }, orderBy: { startedAt: 'desc' }, select: { error: true } });
    const head = (r?.error ?? '').trim().split(/[\s:]/)[0];
    return head || null;
  }

  async runOrQueue(linkId: string, trigger: Trigger, opts: { mfaCode?: string | null } = {}): Promise<Omit<RunReport, 'status'> & { status: RunReport['status'] | 'QUEUED' }> {
    const queued = (decision: string) => ({ linkId, status: 'QUEUED' as const, decision, signal: null, observations: 0, changes: 0, rejected: 0 });
    if (await this.isLocal(linkId)) {
      // the run waits for the member's runner, so it is not awaited; but the governor decides first, and a refusal (the
      // minimum gap, a back-off) must come back as such, not as "started" with nothing happening on the member's computer
      const since = new Date();
      let report: RunReport | null = null;
      const p = this.run(linkId, trigger, opts).then((r) => (report = r));
      p.catch((e) => this.log.warn(`link ${linkId}: ${(e as Error).message}`));
      for (let i = 0; i < 40 && !report; i++) {
        if (await this.prisma.runnerJob.count({ where: { linkId, createdAt: { gte: since } } })) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      return report ?? queued('reading in your own browser through PointWise Sync');
    }
    const link = await this.prisma.providerLink.findUnique({ where: { id: linkId }, select: { tier: true } });
    // a browser run may wait for the member's verification code: answer within foregroundWaitMs, carry on regardless
    if (link?.tier !== 'AGENT') return this.queue && !opts.mfaCode ? ((await (await this.queue(linkId, trigger)).wait(this.cfg.foregroundWaitMs)) ?? queued('still running')) : this.run(linkId, trigger, opts);
    const since = new Date();
    let done = false;
    const p = this.queue && !opts.mfaCode ? (await this.queue(linkId, trigger)).wait(this.cfg.foregroundWaitMs) : this.run(linkId, trigger, opts);
    p.catch((e) => this.log.warn(`link ${linkId}: ${(e as Error).message}`)).finally(() => (done = true));
    // answer as soon as the run finishes, asks the member for a code (the app then shows the prompt), or time is up
    const asking = (async () => {
      const until = Date.now() + this.cfg.foregroundWaitMs;
      while (!done && Date.now() < until) {
        await new Promise((r) => setTimeout(r, Math.min(300, this.pollMs * 3)));
        if (await this.prisma.humanApproval.count({ where: { linkId, live: true, status: 'OPEN', liveUntil: { gt: since } } })) return 'ASKING' as const;
      }
      return null;
    })();
    const r = await Promise.race([p, asking]);
    if (r === 'ASKING') return queued('waiting for the verification code the program sent you');
    return r ?? queued('still running; it may ask you for a verification code');
  }

  /**
   * The live MFA wait. The program asked for a code and the headless browser is still open: open a live approval,
   * tell the tenant at once (its app asks the member), and wait for the code. One code; the vault holds it only until
   * it is read. Null when none came in time — the run then stops on MFA as before and the approval stays open.
   */
  private async liveCode(link: { id: string; tenantId: string; memberId: string; provider: string; tier: SyncTier }, prompt: string): Promise<string | null> {
    const now = new Date();
    const liveUntil = new Date(now.getTime() + this.cfg.liveMfaSeconds * 1000);
    const open = await this.prisma.humanApproval.findFirst({ where: { linkId: link.id, status: 'OPEN', kind: 'MFA' } });
    const a = open
      ? await this.prisma.humanApproval.update({ where: { id: open.id }, data: { live: true, liveUntil, codeRef: null, prompt: prompt.slice(0, 300) } })
      : await this.prisma.humanApproval.create({ data: { tenantId: link.tenantId, linkId: link.id, kind: 'MFA', prompt: prompt.slice(0, 300), expiresAt: new Date(now.getTime() + APPROVAL_TTL_DAYS * 86_400_000), live: true, liveUntil } });
    await this.audit.log({ tenantId: link.tenantId, actor: 'connector', action: 'MFA', provider: link.provider, linkId: link.id, outcome: 'LIVE_WAIT', detail: { approvalId: a.id, seconds: this.cfg.liveMfaSeconds } });
    await this.prisma.$transaction((tx) => this.outbox.enqueue(tx, { tenantId: link.tenantId, memberId: link.memberId, subject: null, linkId: link.id, tier: link.tier as Tier, reliability: null, type: 'ApprovalRequested', dedupeKey: `ApprovalRequested:${a.id}:live:${liveUntil.getTime()}`, observations: [], detail: { approvalId: a.id, kind: 'MFA', prompt: a.prompt, provider: link.provider, live: true, liveUntil: liveUntil.toISOString() }, now }));
    await this.outbox.deliver(new Date()).catch(() => undefined);
    while (Date.now() < liveUntil.getTime()) {
      await new Promise((r) => setTimeout(r, this.pollMs));
      const cur = await this.prisma.humanApproval.findUnique({ where: { id: a.id }, select: { status: true, codeRef: true } });
      if (!cur || cur.status !== 'OPEN') break;
      if (!cur.codeRef) continue;
      const ref = { ref: cur.codeRef };
      const code = await this.vault.get(link.tenantId, ref).catch(() => null);
      await this.vault.delete(link.tenantId, ref).catch(() => undefined);
      await this.prisma.humanApproval.update({ where: { id: a.id }, data: { codeRef: null, live: false, status: 'COMPLETED', resolvedAt: new Date() } });
      await this.audit.log({ tenantId: link.tenantId, actor: 'member', action: 'MFA', provider: link.provider, linkId: link.id, outcome: 'CODE_RECEIVED' });
      return code;
    }
    await this.prisma.humanApproval.updateMany({ where: { id: a.id }, data: { live: false } });
    await this.audit.log({ tenantId: link.tenantId, actor: 'governor', action: 'MFA', provider: link.provider, linkId: link.id, outcome: 'LIVE_TIMEOUT' });
    return null;
  }

  /**
   * The member's code for a live MFA wait (from the tenant's app or the hosted page). Kept in the vault only until the
   * waiting run reads it. One code per wait; nothing once the wait is over.
   */
  async submitLiveCode(approvalId: string, tenantId: string | null, code: string): Promise<'ACCEPTED' | 'NOT_FOUND' | 'NOT_LIVE' | 'BAD_CODE'> {
    const clean = code.replace(/\s/g, '');
    if (!/^[A-Za-z0-9]{4,12}$/.test(clean)) return 'BAD_CODE';
    const a = await this.prisma.humanApproval.findFirst({ where: { id: approvalId, ...(tenantId ? { tenantId } : {}) }, include: { link: { select: { provider: true } } } });
    if (!a) return 'NOT_FOUND';
    if (a.status !== 'OPEN' || !a.live || !a.liveUntil || a.liveUntil < new Date() || a.codeRef) return 'NOT_LIVE';
    const ref = await this.vault.put(a.tenantId, 'mfacode', clean);
    const set = await this.prisma.humanApproval.updateMany({ where: { id: a.id, codeRef: null, live: true, status: 'OPEN' }, data: { codeRef: ref.ref } });
    if (set.count !== 1) {
      await this.vault.delete(a.tenantId, ref).catch(() => undefined);
      return 'NOT_LIVE';
    }
    await this.audit.log({ tenantId: a.tenantId, actor: tenantId ? 'tenant' : 'member', action: 'MFA', provider: a.link.provider, linkId: a.linkId, outcome: 'CODE_SUBMITTED' });
    return 'ACCEPTED';
  }

  /** After a clean run: the link's summary, hashed. A SyncResult event only when the hash changed. */
  private async recordResult(link: { id: string; tenantId: string; memberId: string; provider: string; tier: SyncTier }, ref: LinkRef, now: Date): Promise<boolean> {
    const s = this.domain.summarize ? await this.domain.summarize(ref) : null;
    if (!s) return false;
    const { accountId, ...summary } = s;
    const rawSnapshotHash = snapshotHash(summary);
    const prev = await this.prisma.linkSyncState.findUnique({ where: { linkId: link.id }, select: { lastSnapshotHash: true } });
    const result: SyncResult = { linkId: link.id, accountId, providerCode: link.provider, syncMethod: SYNC_METHOD[link.tier as Tier], ...summary, rawSnapshotHash, observedAt: now.toISOString() };
    const changed = prev?.lastSnapshotHash !== rawSnapshotHash;
    await this.prisma.linkSyncState.update({ where: { linkId: link.id }, data: { lastCheckedAt: now, ...(changed ? { lastSnapshotHash: rawSnapshotHash, lastResult: result as object } : {}) } });
    if (changed) await this.prisma.$transaction((tx) => this.outbox.enqueue(tx, { tenantId: link.tenantId, memberId: link.memberId, subject: null, linkId: link.id, tier: link.tier as Tier, reliability: null, type: 'SyncResult', dedupeKey: `SyncResult:${link.id}:${rawSnapshotHash}`, observations: [], detail: result as unknown as Record<string, unknown>, now }));
    return changed;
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
          method: connector.meta.recipe?.method,
          risk,
          backoffUntil: state.backoffUntil,
          backoffSignal: state.backoffUntil && state.backoffUntil > now ? await this.lastSignal(linkId) : null,
          openApproval,
          lastSyncAt: link.lastSyncAt,
          caps,
          day,
          week,
          auth: { hasSession, sessionExpiresAt: !local && refs.sessionExpiresAt ? new Date(refs.sessionExpiresAt) : null, hasRefreshToken: !!refs.oauth, loginAuthorized: tier === 'AGENT' && !!refs.credential && !!link.consentAt },
        })
      : { action: 'SKIP', reason: 'no connector registered for this provider and tier' };

    const scheduleIn = { now, frequency, activity, inactive: isInactive(activityIn, !!link.lastSuccessAt), risk, failureCount: state.failureCount, tierOverride: state.tierOverride, tierOverrideUntil: state.tierOverrideUntil };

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
      return report(decision.action === 'APPROVAL' ? 'NEEDS_APPROVAL' : 'SKIPPED', decision.reason, decision.action === 'SKIP' && decision.overridable ? { overridable: true } : {});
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
      // only when a person started the run: nobody is there to type a code into a 3 a.m. scheduled run
      askCode:
        tier === 'AGENT' && !local && (trigger === 'MANUAL' || trigger === 'OVERRIDE' || trigger === 'RESUME')
          ? async (prompt) => {
              liveAsked = true;
              await this.counters.bumpHealth(link.provider, link.tier, now, 'mfas');
              await this.counters.bumpLink(linkId, now, 'mfas');
              return this.liveCode(link, prompt);
            }
          : undefined,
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
    // the live wait already counted this MFA prompt
    let liveAsked = false;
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
      const changed = await this.recordResult(link, ref, now).catch((e) => {
        this.log.warn(`link ${linkId}: summary failed: ${(e as Error).message}`);
        return undefined;
      });
      result = report(v.rejected.length ? 'PARTIAL' : 'OK', decision.reason, { observations: obs.length, changes: applied.changes, rejected: v.rejected.length, ...(changed === undefined ? {} : { changed }) });
      await this.prisma.syncRun.update({ where: { id: run.id }, data: { status: result.status, records: raw.length, observations: obs.length, finishedAt: new Date(), error: v.rejected.length ? v.rejected.map((r) => r.reason).slice(0, 5).join('; ').slice(0, 500) : null } });
      await this.audit.log({ tenantId: link.tenantId, actor: 'connector', action: 'SYNC_ATTEMPT', provider: link.provider, linkId, outcome: result.status, durationMs: Date.now() - started, detail: { trigger, records: raw.length, observations: obs.length, changes: applied.changes, actions: acted.actions } });
    } catch (e) {
      const signal: SyncSignal = e instanceof SyncSignalError ? e.signal : 'UNAVAILABLE';
      outcome = { ok: false, signal };
      if (!(e instanceof SyncSignalError)) this.log.warn(`link ${linkId}: ${(e as Error).message}`);
      const field = ({ CAPTCHA: 'captchas', MFA_REQUIRED: 'mfas', THROTTLED: 'throttles' } as const)[signal as 'CAPTCHA' | 'MFA_REQUIRED' | 'THROTTLED'];
      const counted = signal === 'MFA_REQUIRED' && liveAsked;
      if (field && !counted) await this.counters.bumpHealth(link.provider, link.tier, now, field);
      if (signal === 'CAPTCHA') await this.counters.bumpLink(linkId, now, 'captchas');
      if (signal === 'MFA_REQUIRED' && !counted) await this.counters.bumpLink(linkId, now, 'mfas');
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

