import { openPrompts, recordLivePrompt, relayCode } from '../common/sync-prompts';
import { BadRequestException, Injectable, Logger, NotFoundException, Optional, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { LsEvent, mapLoyaltySyncEvent, syncResultObservations } from '../domain/loyaltysync-events';
import { isFor, verifySyncSignature } from '../domain/sync-events';
import { LoyaltyCredentialsService } from '../loyalty/loyalty-credentials.service';
import { LoyaltyIngestService } from '../loyalty/loyalty-ingest.service';
import { NotificationsService } from '../notifications/notifications.service';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { LoyaltyKind } from '@prisma/client';
import { linkHealth } from '../common/sync-link-health';

/** Programs in the service's catalog with no way to connect yet (no recipe): the member can record one with teach mode. */
function recordable(p: { connectors: Array<{ provider: string }>; catalog?: Array<{ code: string; name: string }> }) {
  const have = new Set(p.connectors.map((c) => c.provider));
  return (p.catalog ?? []).filter((c) => !have.has(c.code) && !c.code.startsWith('MOCK_')).map((c) => ({ provider: c.code, name: c.name }));
}
import { LoyaltySyncClient, loyaltySyncConfigured, LsLinkView } from './loyaltysync.client';

/** LoyaltySync program kinds PointWise also has; anything else is OTHER. */
const KINDS = new Set<string>(['AIRLINE', 'HOTEL', 'SHOPPING', 'DINING', 'CRUISE', 'RETAIL', 'GAS', 'ENTERTAINMENT', 'MERCHANT']);

/** PointWise relationships → LoyaltySync's (same names; anything else is OTHER). */
const REL = new Set(['SELF', 'SPOUSE', 'CHILD', 'PARENT', 'BUSINESS_PARTNER']);

@Injectable()
export class LoyaltySyncService {
  private readonly log = new Logger('LoyaltySync');

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: LoyaltySyncClient,
    private readonly ingest: LoyaltyIngestService,
    private readonly notifications: NotificationsService,
    private readonly loyalty: LoyaltyService,
    @Optional() private readonly credentials?: LoyaltyCredentialsService,
  ) {}

  async status(userId: string) {
    const enabled = loyaltySyncConfigured();
    const links = await this.prisma.loyaltySyncLink.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
    let connectors: Array<{ provider: string; tier: string; name: string }> = [];
    let rec: Array<{ provider: string; name: string }> = [];
    let remote: Array<LsLinkView | null> = links.map(() => null);
    if (enabled) {
      // LoyaltySync's own view of each link: its state changes there (consent, a disconnect on its page, a back-off), and
      // a link that is backing off is still ACTIVE, so the status alone would say it is syncing
      [connectors, remote] = await Promise.all([
        this.client.providers().then((p) => ((rec = recordable(p)), p.connectors)).catch(() => []),
        Promise.all(links.map((l) => this.client.link(l.remoteLinkId).catch(() => null))),
      ]);
      for (const [i, l] of links.entries()) {
        const r = remote[i];
        if (!r || r.status === l.status) continue;
        const u = await this.prisma.loyaltySyncLink.update({ where: { id: l.id }, data: { status: r.status, ...(r.status === 'ACTIVE' ? { notice: null, actionUrl: null } : {}) } });
        Object.assign(l, { status: u.status, notice: u.notice, actionUrl: u.actionUrl });
      }
    }
    // whose account each connection is (two members can each connect the same program)
    const names = new Map((await this.prisma.profile.findMany({ where: { id: { in: links.map((l) => l.profileId) } }, select: { id: true, nickname: true } })).map((p) => [p.id, p.nickname]));
    return {
      enabled,
      connectors,
      recordable: rec,
      links: links.map((l, i) => ({ id: l.id, provider: l.provider, tier: l.tier, status: l.status, notice: l.notice, actionUrl: l.actionUrl, loyaltyAccountId: l.loyaltyAccountId, lastEventAt: l.lastEventAt, lastResultAt: l.lastResultAt, lastCheckedAt: l.lastCheckedAt, health: linkHealth(remote[i]), member: names.get(l.profileId) ?? null, username: remote[i]?.username ?? null })),
    };
  }

  /** Starts a connection for one of the member's loyalty accounts (or a mailbox). Returns LoyaltySync's consent page. */
  async connect(userId: string, dto: { provider: string; tier: 'API' | 'EMAIL' | 'AGENT'; loyaltyAccountId?: string; profileId?: string }) {
    let profileId = dto.profileId;
    let accountId = dto.loyaltyAccountId ?? null;
    if (accountId) {
      const a = await this.prisma.loyaltyAccount.findFirst({ where: { id: accountId, userId }, select: { profileId: true } });
      if (!a) throw new NotFoundException('Loyalty account not found');
      if (profileId && profileId !== a.profileId) throw new BadRequestException('That loyalty account belongs to another household member');
      profileId = a.profileId;
    } else if (dto.tier !== 'EMAIL' && !profileId) throw new BadRequestException('Choose the household member, or the loyalty account to keep up to date');
    const profile = profileId ? await this.prisma.profile.findFirst({ where: { id: profileId, userId } }) : await this.prisma.profile.findFirst({ where: { userId, relationship: 'SELF' } });
    if (!profile) throw new NotFoundException('Household member not found');
    // no account chosen: the member's account for this program, made now if they have none yet
    if (!accountId && dto.tier !== 'EMAIL') accountId = await this.accountFor(userId, profile.id, dto.provider);
    const h = await this.client.household(userId, 'PointWise household');
    const m = await this.client.member(h.id, profile.id, profile.nickname, REL.has(profile.relationship) ? profile.relationship : 'OTHER');
    const r = await this.client.createLink(m.id, dto.provider, dto.tier);
    let credentialHandedOff = false;
    if (dto.tier === 'AGENT' && accountId && this.credentials) {
      const cred = await this.credentials.use(userId, accountId, 'pointwise-sync').catch(() => null);
      if (cred) {
        const res = await this.client.setCredential(r.link.id, cred.login, cred.password).catch((e) => {
          this.log.warn(`credential handoff failed for link ${r.link.id}: ${(e as Error).message}`);
          return null;
        });
        credentialHandedOff = !!res?.stored;
      }
    }
    await this.prisma.loyaltySyncLink.upsert({
      where: { userId_remoteLinkId: { userId, remoteLinkId: r.link.id } },
      create: { userId, profileId: profile.id, loyaltyAccountId: accountId, remoteMemberId: m.id, remoteLinkId: r.link.id, provider: r.link.provider, tier: r.link.tier, status: r.link.status },
      update: { loyaltyAccountId: accountId ?? undefined, status: r.link.status },
    });
    return { connectUrl: r.connectUrl, loyaltyAccountId: accountId, credentialHandedOff };
  }

  /**
   * The member's PointWise account for a LoyaltySync program: the one they already have, else a new one at 0 that the
   * first sync fills in. A program PointWise's registry does not know (the demo sites) gets an account named after it.
   */
  private async accountFor(userId: string, profileId: string, provider: string): Promise<string> {
    const code = provider.toUpperCase();
    const program = await this.prisma.loyaltyProgram.findUnique({ where: { code }, select: { id: true } });
    if (program) {
      const have = await this.prisma.loyaltyAccount.findFirst({ where: { userId, profileId, programId: program.id }, orderBy: { createdAt: 'asc' }, select: { id: true } });
      if (have) return have.id;
      return (await this.loyalty.createAccount(userId, { profileId, programCode: code, balance: 0 })).id;
    }
    const c = (await this.client.providers().catch(() => ({ connectors: [] as Array<{ provider: string; name: string; kinds: string[] }> }))).connectors.find((x) => x.provider === code);
    const name = (c?.name ?? code).slice(0, 80);
    const have = await this.prisma.loyaltyAccount.findFirst({ where: { userId, profileId, customName: name }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    if (have) return have.id;
    const kind = KINDS.has(c?.kinds?.[0] ?? '') ? (c!.kinds[0] as LoyaltyKind) : 'OTHER';
    return (await this.loyalty.createAccount(userId, { profileId, customName: name, customKind: kind, balance: 0 })).id;
  }

  private async own(userId: string, id: string) {
    const l = await this.prisma.loyaltySyncLink.findFirst({ where: { id, userId } });
    if (!l) throw new NotFoundException('Connection not found');
    return l;
  }

  async refresh(userId: string, id: string) {
    const l = await this.own(userId, id);
    const remote = await this.client.link(l.remoteLinkId);
    await this.prisma.loyaltySyncLink.update({ where: { id }, data: { status: remote.status } });
    return remote;
  }

  /**
   * Tells the service when each connected household last used PointWise (its newest sign-in or token refresh), so a
   * dormant household's syncs slow down and an active one's do not. Only a date per remote member; nothing else.
   */
  async reportActivity(): Promise<number> {
    if (!loyaltySyncConfigured()) return 0;
    const links = await this.prisma.loyaltySyncLink.findMany({ where: { status: { not: 'REVOKED' } }, select: { userId: true, remoteMemberId: true }, distinct: ['remoteMemberId'] });
    let sent = 0;
    for (const l of links) {
      const t = await this.prisma.refreshToken.findFirst({ where: { userId: l.userId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
      if (!t) continue;
      await this.client.activity(l.remoteMemberId, t.createdAt).then(() => sent++).catch((e) => this.log.warn(`activity for a member: ${(e as Error).message}`));
    }
    return sent;
  }

  /**
   * The sync orchestrator's nudge for a due account: a hint, never a forced run, so the service's own minimum gap, caps
   * and backoff decide when. Returns when the service plans to read it, or null when the service is not configured.
   */
  async hint(userId: string, id: string, fields: string[]): Promise<Date | null> {
    if (!loyaltySyncConfigured()) return null;
    const l = await this.own(userId, id);
    const r = await this.client.hint(l.remoteLinkId, fields);
    return r?.nextRunAt ? new Date(r.nextRunAt) : null;
  }

  async syncNow(userId: string, id: string, override = false) {
    const l = await this.own(userId, id);
    const r = await this.client.sync(l.remoteLinkId, override);
    // a clean run says whether anything changed; "checked, no changes" is worth showing too
    if ((r.status === 'OK' || r.status === 'PARTIAL') && r.changed !== undefined) await this.prisma.loyaltySyncLink.update({ where: { id }, data: { lastCheckedAt: new Date(), ...(r.changed ? { lastResultAt: new Date() } : {}) } });
    return r;
  }

  prompts(userId: string) {
    return openPrompts(this.prisma, userId, 'loyaltysync');
  }

  sendCode(userId: string, promptId: string, code: unknown) {
    return relayCode(this.prisma, 'loyaltysync', userId, promptId, code, (approvalId, c) => this.client.submitCode(approvalId, c));
  }

  async resume(userId: string, id: string) {
    const l = await this.own(userId, id);
    const r = await this.client.resume(l.remoteLinkId);
    await this.prisma.loyaltySyncLink.update({ where: { id }, data: { status: 'ACTIVE', notice: null, actionUrl: null } });
    return r;
  }

  async disconnect(userId: string, id: string) {
    const l = await this.own(userId, id);
    await this.client.disconnect(l.remoteLinkId).catch((e) => this.log.warn(`remote disconnect failed: ${(e as Error).message}`));
    await this.prisma.loyaltySyncLink.delete({ where: { id } });
    return { removed: true };
  }

  /**
   * Signed event from LoyaltySync. Verified, deduplicated by event id, then applied through the same ingest funnel as
   * email and statements (provenance, reliability, conflicts). Returns what happened, for the receipt.
   */
  async webhook(raw: Buffer, signature: string | undefined, now = new Date()): Promise<{ outcome: string }> {
    const body = raw.toString('utf8');
    if (!verifySyncSignature(process.env.LOYALTYSYNC_WEBHOOK_SECRET ?? '', body, signature, now)) throw new UnauthorizedException('Bad signature');
    let e: LsEvent;
    try {
      e = JSON.parse(body) as LsEvent;
    } catch {
      throw new BadRequestException('Not JSON');
    }
    if (!e?.id || !e.type || !e.member?.id || !isFor(e, 'loyaltysync')) throw new BadRequestException('Not a LoyaltySync event');
    if (await this.prisma.syncReceipt.findUnique({ where: { eventId: e.id } })) return { outcome: 'DUPLICATE' };
    const outcome = await this.handle(e, now);
    await this.prisma.syncReceipt.create({ data: { eventId: e.id.slice(0, 64), service: 'loyaltysync', userId: outcome.userId, type: e.type.slice(0, 40), outcome: outcome.outcome.slice(0, 40) } }).catch(() => undefined);
    return { outcome: outcome.outcome };
  }

  private async handle(e: LsEvent, now: Date): Promise<{ userId: string | null; outcome: string }> {
    // events from the daily scan carry no link: the member's link for the same provider is the one that made the account
    const provider = e.subject?.provider ?? e.account?.provider ?? e.observations[0]?.provider ?? null;
    const link = e.link
      ? await this.prisma.loyaltySyncLink.findFirst({ where: { remoteLinkId: e.link.id } })
      : provider
        ? await this.prisma.loyaltySyncLink.findFirst({ where: { remoteMemberId: e.member.id, provider, loyaltyAccountId: { not: null } } })
        : null;
    const anyLink = link ?? (await this.prisma.loyaltySyncLink.findFirst({ where: { remoteMemberId: e.member.id } }));
    if (!anyLink) return { userId: null, outcome: 'UNKNOWN_MEMBER' };
    const userId = anyLink.userId;
    if (e.type === 'SyncResult' && link) {
      const d = e.detail as { rawSnapshotHash?: string };
      await this.prisma.loyaltySyncLink.update({ where: { id: link.id }, data: { lastSnapshotHash: String(d.rawSnapshotHash ?? '').slice(0, 64) || null, lastResultAt: now, lastCheckedAt: now, lastEventAt: now } });
      // the whole current state: applied like any observations, so a new connection is current at once
      const obs = link.loyaltyAccountId ? syncResultObservations(e) : [];
      if (!obs.length) return { userId, outcome: 'RESULT' };
      e = { ...e, observations: obs };
    }
    const m = mapLoyaltySyncEvent(e);
    if (e.type === 'ApprovalRequested' && link && (await recordLivePrompt(this.prisma, 'loyaltysync', userId, link, e.detail as Record<string, unknown>))) {
      await this.prisma.loyaltySyncLink.update({ where: { id: link.id }, data: { lastEventAt: now } });
      await this.notifications.notify(userId, 'LOYALTY_STALE', `${link.provider}: enter your verification code`, 'The sign-in is waiting for the code the program just sent you. Enter it in PointWise within five minutes.', '/settings/integrations', `ls:${e.id}`, { profileId: link.profileId });
      return { userId, outcome: 'LIVE_PROMPT' };
    }
    if (m.kind === 'NOTICE' && link) {
      await this.prisma.loyaltySyncLink.update({ where: { id: link.id }, data: { status: m.notice!.status ?? link.status, notice: m.notice!.text, actionUrl: m.notice!.actionUrl, lastEventAt: now } });
      await this.notifications.notify(userId, 'LOYALTY_STALE', `${link.provider}: ${e.type === 'SyncDisabled' ? 'automatic sync is off' : 'action needed'}`, m.notice!.text, '/settings/integrations', `ls:${e.id}`, { profileId: link.profileId });
      return { userId, outcome: 'NOTICE' };
    }
    if (m.kind !== 'OBSERVATIONS') return { userId, outcome: 'IGNORED' };
    // an account-scoped link updates exactly the account it was made for; a mailbox link resolves by program code
    const target = link?.loyaltyAccountId ?? null;
    let programCode = m.provider ?? 'UNKNOWN';
    if (target) {
      const a = await this.prisma.loyaltyAccount.findFirst({ where: { id: target, userId }, include: { program: { select: { code: true } }, currency: { select: { code: true } } } });
      if (!a) return { userId, outcome: 'ACCOUNT_GONE' };
      programCode = a.program?.code ?? a.currency?.code ?? programCode;
    }
    const r = await this.ingest.apply(
      {
        userId,
        programCode,
        sourceType: m.sourceType,
        method: `loyaltysync:${e.link?.tier ?? 'scan'}:${m.provider ?? ''}`.slice(0, 60),
        evidenceHash: `ls:${e.id}`,
        memberDigits: m.last4,
        profileId: anyLink.profileId,
        accountId: target ?? undefined,
        reliability: m.reliability ?? undefined,
        ...(m.subAccounts?.length ? { cards: m.subAccounts } : {}),
        ...(m.reportedTotal !== undefined ? { reportedTotal: m.reportedTotal } : {}),
        now,
      },
      m.observations,
    );
    if (link) await this.prisma.loyaltySyncLink.update({ where: { id: link.id }, data: { lastEventAt: now, ...(link.status === 'PENDING_CONSENT' || link.status === 'NEEDS_ATTENTION' ? { status: 'ACTIVE', notice: null, actionUrl: null } : {}) } });
    return { userId, outcome: r.unmatched ? 'UNMATCHED' : `APPLIED_${r.applied}` };
  }
}
