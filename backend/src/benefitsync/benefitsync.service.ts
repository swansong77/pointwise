/**
 * PointWise as a BenefitSync tenant. Starting connections (the member consents and signs in on BenefitSync's own page),
 * pushing the wallet cards BenefitSync should track, and receiving its signed events: benefit uses land as
 * BenefitUsage on the member's UserBenefit, offer events go through the same snapshot funnel as every other source,
 * and enrollment results mark offers added. PointWise never signs in to an issuer.
 */
import { openPrompts, recordLivePrompt, relayCode } from '../common/sync-prompts';
import { BadRequestException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { BenefitUseDetail, matchUserBenefit, OFFER_EVENTS, OfferDetail, offerItem } from '../domain/benefitsync-events';
import { isFor, SyncEvent, verifySyncSignature } from '../domain/sync-events';
import { NotificationsService } from '../notifications/notifications.service';
import { EnrollmentService } from '../offer-automation/enrollment.service';
import { OfferSyncService } from '../offer-automation/offer-sync.service';
import { linkHealth } from '../common/sync-link-health';

/** Programs in the service's catalog with no way to connect yet (no recipe): the member can record one with teach mode. */
function recordable(p: { connectors: Array<{ provider: string }>; catalog?: Array<{ code: string; name: string }> }) {
  const have = new Set(p.connectors.map((c) => c.provider));
  return (p.catalog ?? []).filter((c) => !have.has(c.code) && !c.code.startsWith('MOCK_')).map((c) => ({ provider: c.code, name: c.name }));
}
import { BenefitSyncClient, benefitSyncConfigured, BsLinkView } from './benefitsync.client';
import { topUpCents } from '../domain/benefitsync-events';

const REL = new Set(['SELF', 'SPOUSE', 'CHILD', 'PARENT', 'BUSINESS_PARTNER']);
/** BenefitSync issuer codes → PointWise issuer names (the offer account belongs to one). */
const ISSUER_NAME: Record<string, string> = { AMEX: 'American Express', CHASE: 'Chase', CITI: 'Citi', CAPITAL_ONE: 'Capital One', BOA: 'Bank of America', WELLS_FARGO: 'Wells Fargo', US_BANK: 'U.S. Bank', MOCK_ISSUER_WEB: 'Mock Bank', MOCK_ISSUER_API: 'Mock Bank' };
const PRODUCT_SLUG_ALIASES: Array<[RegExp, string]> = [
  [/hilton.*aspire/i, 'HILTON_ASPIRE'],
  [/marriott.*brilliant/i, 'MARRIOTT_BRILLIANT'],
  [/amex.*platinum|platinum.*amex|the-platinum-card/i, 'AMEX_PLATINUM'],
  [/amex.*gold|gold.*amex/i, 'AMEX_GOLD'],
  [/sapphire.*reserve/i, 'CHASE_SAPPHIRE_RESERVE'],
  [/strata.*elite/i, 'CITI_STRATA_ELITE'],
  [/venture.*x\b/i, 'CAPITAL_ONE_VENTURE_X'],
];
const productOf = (slug: string) => {
  for (const [re, code] of PRODUCT_SLUG_ALIASES) if (re.test(slug)) return code;
  return slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
};

@Injectable()
export class BenefitSyncService {
  private readonly log = new Logger('BenefitSync');

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: BenefitSyncClient,
    private readonly notifications: NotificationsService,
    private readonly offers: OfferSyncService,
    private readonly enrollment: EnrollmentService,
  ) {}

  async status(userId: string) {
    const enabled = benefitSyncConfigured();
    const links = await this.prisma.benefitSyncLink.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
    let connectors: Array<{ provider: string; tier: string; name: string; actions?: string[] }> = [];
    let rec: Array<{ provider: string; name: string }> = [];
    let remote: Array<BsLinkView | null> = links.map(() => null);
    if (enabled) {
      // BenefitSync's own view of each link: its state changes there (consent, a disconnect on its page, a back-off), and
      // a link that is backing off is still ACTIVE, so the status alone would say it is syncing
      [connectors, remote] = await Promise.all([
        this.client.providers().then((p) => ((rec = recordable(p)), p.connectors)).catch(() => []),
        Promise.all(links.map((l) => this.client.link(l.remoteLinkId).catch(() => null))),
      ]);
      for (const [i, l] of links.entries()) {
        const r = remote[i];
        if (!r) continue;
        if (r.status !== l.status || (r.permissions ?? []).join() !== l.permissions.join()) {
          const u = await this.prisma.benefitSyncLink.update({ where: { id: l.id }, data: { status: r.status, permissions: r.permissions ?? [], ...(r.status === 'ACTIVE' ? { notice: null, actionUrl: null } : {}) } });
          Object.assign(l, { status: u.status, permissions: u.permissions, notice: u.notice, actionUrl: u.actionUrl });
        }
        await this.offerAccountFollows(l);
      }
    }
    // whose account each connection is (two members can each connect the same program)
    const names = new Map((await this.prisma.profile.findMany({ where: { id: { in: links.map((l) => l.profileId) } }, select: { id: true, nickname: true } })).map((p) => [p.id, p.nickname]));
    return {
      enabled,
      connectors,
      recordable: rec,
      links: links.map((l, i) => ({ id: l.id, provider: l.provider, tier: l.tier, status: l.status, permissions: l.permissions, notice: l.notice, actionUrl: l.actionUrl, offerAccountId: l.offerAccountId, lastEventAt: l.lastEventAt, lastResultAt: l.lastResultAt, lastCheckedAt: l.lastCheckedAt, health: linkHealth(remote[i]), member: names.get(l.profileId) ?? null, username: remote[i]?.username ?? null })),
    };
  }

  /**
   * The offer account follows its link: a link revoked on BenefitSync's side (its own page, or an operator) leaves the
   * account and its history, now manual, exactly as Disconnect in PointWise does; a live link keeps it fed by BenefitSync.
   */
  private async offerAccountFollows(l: { offerAccountId: string | null; status: string }) {
    if (!l.offerAccountId) return;
    const live = l.status !== 'REVOKED';
    await this.prisma.offerAccount.updateMany({
      where: { id: l.offerAccountId, connectorKind: live ? 'MANUAL' : 'BENEFITSYNC' },
      data: live ? { connectorKind: 'BENEFITSYNC', syncHealth: 'HEALTHY' } : { connectorKind: 'MANUAL', syncHealth: 'DISABLED' },
    });
  }

  /**
   * The offer account an issuer connection feeds: the one this member already has for this issuer (left behind by an
   * earlier Disconnect, or entered by hand) when no other connection uses it, else a new one. Connecting again no longer
   * makes a second account for the same person and issuer.
   */
  private async offerAccountFor(userId: string, profile: { id: string; nickname: string }, issuer: { id: string; name: string }): Promise<string> {
    const taken = (await this.prisma.benefitSyncLink.findMany({ where: { userId, offerAccountId: { not: null } }, select: { offerAccountId: true } })).map((x) => x.offerAccountId!);
    const mine = await this.prisma.offerAccount.findMany({
      where: { userId, profileId: profile.id, issuerId: issuer.id, connectorKind: { in: ['BENEFITSYNC', 'MANUAL'] }, id: { notIn: taken } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, connectorKind: true },
    });
    const reuse = mine.find((a) => a.connectorKind === 'BENEFITSYNC') ?? mine[0];
    if (reuse) {
      await this.prisma.offerAccount.update({ where: { id: reuse.id }, data: { connectorKind: 'BENEFITSYNC', syncHealth: 'HEALTHY' } });
      return reuse.id;
    }
    return (await this.prisma.offerAccount.create({ data: { userId, issuerId: issuer.id, profileId: profile.id, holderLabel: `${profile.nickname} · ${issuer.name} (BenefitSync)`.slice(0, 80), connectorKind: 'BENEFITSYNC', syncHealth: 'HEALTHY', cadence: 'MANUAL' } })).id;
  }

  private async remoteMember(userId: string, profileId?: string) {
    const profile = profileId ? await this.prisma.profile.findFirst({ where: { id: profileId, userId } }) : await this.prisma.profile.findFirst({ where: { userId, relationship: 'SELF' } });
    if (!profile) throw new NotFoundException('Household member not found');
    const h = await this.client.household(userId, 'PointWise household');
    const m = await this.client.member(h.id, profile.id, profile.nickname, REL.has(profile.relationship) ? profile.relationship : 'OTHER');
    return { profile, householdId: h.id, memberId: m.id };
  }

  /** Tells BenefitSync about the member's wallet cards, so their benefits are tracked even before an issuer link. */
  async pushCards(userId: string) {
    const cards = await this.prisma.walletCard.findMany({ where: { wallet: { userId }, closedAt: null }, include: { card: { select: { slug: true, issuer: { select: { name: true } } } } } });
    let pushed = 0;
    for (const w of cards) {
      const { memberId } = await this.remoteMember(userId, w.profileId ?? undefined);
      const r = await this.client.card(memberId, { issuer: w.card.issuer.name.toUpperCase().replace(/[^A-Z]+/g, '_'), product: productOf(w.card.slug), last4: w.lastFour ?? undefined, walletCardId: w.id });
      await this.prisma.benefitSyncCard.upsert({ where: { walletCardId: w.id }, create: { userId, walletCardId: w.id, remoteCardId: r.card.id, remoteMemberId: memberId }, update: { remoteCardId: r.card.id, remoteMemberId: memberId } });
      pushed++;
    }
    return { pushed };
  }

  /** Starts a connection on BenefitSync's own consent page. Issuer links also get an offer account here. */
  async connect(userId: string, dto: { provider: string; tier: 'API' | 'EMAIL' | 'AGENT'; profileId?: string }) {
    const { profile, memberId } = await this.remoteMember(userId, dto.profileId);
    const r = await this.client.createLink(memberId, dto.provider, dto.tier);
    let offerAccountId: string | null = null;
    if (dto.tier !== 'EMAIL') {
      // the issuer's name as PointWise knows it: the fixed list, else BenefitSync's catalog (which uses PointWise's names)
      const name = ISSUER_NAME[r.link.provider] ?? (await this.client.providers().catch(() => null))?.catalog?.find((c) => c.code === r.link.provider)?.name ?? r.link.provider;
      const issuer = await this.prisma.issuer.upsert({ where: { name }, create: { name }, update: {} });
      const existing = await this.prisma.benefitSyncLink.findFirst({ where: { userId, remoteLinkId: r.link.id } });
      offerAccountId = existing?.offerAccountId ?? (await this.offerAccountFor(userId, profile, issuer));
    }
    await this.prisma.benefitSyncLink.upsert({
      where: { userId_remoteLinkId: { userId, remoteLinkId: r.link.id } },
      create: { userId, profileId: profile.id, offerAccountId, remoteMemberId: memberId, remoteLinkId: r.link.id, provider: r.link.provider, tier: r.link.tier, status: r.link.status },
      update: { status: r.link.status },
    });
    return { connectUrl: r.connectUrl };
  }

  private async own(userId: string, id: string) {
    const l = await this.prisma.benefitSyncLink.findFirst({ where: { id, userId } });
    if (!l) throw new NotFoundException('Connection not found');
    return l;
  }

  /**
   * Tells the service when each connected household last used PointWise (its newest sign-in or token refresh), so a
   * dormant household's syncs slow down and an active one's do not. Only a date per remote member; nothing else.
   */
  async reportActivity(): Promise<number> {
    if (!benefitSyncConfigured()) return 0;
    const links = await this.prisma.benefitSyncLink.findMany({ where: { status: { not: 'REVOKED' } }, select: { userId: true, remoteMemberId: true }, distinct: ['remoteMemberId'] });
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
    if (!benefitSyncConfigured()) return null;
    const l = await this.own(userId, id);
    const r = await this.client.hint(l.remoteLinkId, fields);
    return r?.nextRunAt ? new Date(r.nextRunAt) : null;
  }

  async syncNow(userId: string, id: string, override = false) {
    const r = await this.client.sync((await this.own(userId, id)).remoteLinkId, override);
    if ((r.status === 'OK' || r.status === 'PARTIAL') && r.changed !== undefined) await this.prisma.benefitSyncLink.update({ where: { id }, data: { lastCheckedAt: new Date(), ...(r.changed ? { lastResultAt: new Date() } : {}) } });
    return r;
  }

  prompts(userId: string) {
    return openPrompts(this.prisma, userId, 'benefitsync');
  }

  sendCode(userId: string, promptId: string, code: unknown) {
    return relayCode(this.prisma, 'benefitsync', userId, promptId, code, (approvalId, c) => this.client.submitCode(approvalId, c));
  }

  async resume(userId: string, id: string) {
    const l = await this.own(userId, id);
    const r = await this.client.resume(l.remoteLinkId);
    await this.prisma.benefitSyncLink.update({ where: { id }, data: { status: 'ACTIVE', notice: null, actionUrl: null } });
    return r;
  }

  async disconnect(userId: string, id: string) {
    const l = await this.own(userId, id);
    await this.client.disconnect(l.remoteLinkId).catch((e) => this.log.warn(`remote disconnect failed: ${(e as Error).message}`));
    await this.prisma.benefitSyncLink.delete({ where: { id } });
    // the offer account and its history stay; it becomes manual
    if (l.offerAccountId) await this.prisma.offerAccount.update({ where: { id: l.offerAccountId }, data: { connectorKind: 'MANUAL', syncHealth: 'DISABLED' } });
    return { removed: true };
  }

  async optimize(userId: string, body: { merchant: string; category?: string | null; amountCents: number; kind?: string }) {
    const h = await this.client.household(userId, 'PointWise household');
    return this.client.optimize(h.id, body);
  }

  // ───────── events ─────────

  async webhook(raw: Buffer, signature: string | undefined, now = new Date()): Promise<{ outcome: string }> {
    const body = raw.toString('utf8');
    if (!verifySyncSignature(process.env.BENEFITSYNC_WEBHOOK_SECRET ?? '', body, signature, now)) throw new UnauthorizedException('Bad signature');
    let e: SyncEvent;
    try {
      e = JSON.parse(body) as SyncEvent;
    } catch {
      throw new BadRequestException('Not JSON');
    }
    if (!e?.id || !e.type || !e.member?.id || !isFor(e, 'benefitsync')) throw new BadRequestException('Not a BenefitSync event');
    if (await this.prisma.syncReceipt.findUnique({ where: { eventId: e.id } })) return { outcome: 'DUPLICATE' };
    const r = await this.handle(e, now);
    await this.prisma.syncReceipt.create({ data: { eventId: e.id.slice(0, 64), service: 'benefitsync', userId: r.userId, type: e.type.slice(0, 40), outcome: r.outcome.slice(0, 40) } }).catch(() => undefined);
    return { outcome: r.outcome };
  }

  private async userFor(e: SyncEvent) {
    const link = e.link ? await this.prisma.benefitSyncLink.findFirst({ where: { remoteLinkId: e.link.id } }) : null;
    if (link) return { userId: link.userId, link };
    const anyLink = await this.prisma.benefitSyncLink.findFirst({ where: { remoteMemberId: e.member.id }, orderBy: { offerAccountId: 'asc' } });
    if (anyLink) return { userId: anyLink.userId, link: anyLink };
    const card = await this.prisma.benefitSyncCard.findFirst({ where: { remoteMemberId: e.member.id } });
    return card ? { userId: card.userId, link: null } : null;
  }

  private async handle(e: SyncEvent, now: Date): Promise<{ userId: string | null; outcome: string }> {
    const who = await this.userFor(e);
    if (!who) return { userId: null, outcome: 'UNKNOWN_MEMBER' };
    const { userId, link } = who;
    if (e.type === 'SyncResult' && link) {
      const d = e.detail as { rawSnapshotHash?: string };
      await this.prisma.benefitSyncLink.update({ where: { id: link.id }, data: { lastSnapshotHash: String(d.rawSnapshotHash ?? '').slice(0, 64) || null, lastResultAt: now, lastCheckedAt: now, lastEventAt: now } });
      return { userId, outcome: 'RESULT' };
    }
    if (e.type === 'ApprovalRequested' && link && (await recordLivePrompt(this.prisma, 'benefitsync', userId, link, e.detail as Record<string, unknown>))) {
      await this.prisma.benefitSyncLink.update({ where: { id: link.id }, data: { lastEventAt: now } });
      await this.notifications.notify(userId, 'OFFER_SYNC_FAILED', `${link.provider}: enter your verification code`, 'The sign-in is waiting for the code the issuer just sent you. Enter it in PointWise within five minutes.', '/settings/integrations', `bs:${e.id}`, { profileId: link.profileId });
      return { userId, outcome: 'LIVE_PROMPT' };
    }
    if (e.type === 'SyncDisabled' || e.type === 'ApprovalRequested') {
      if (!link) return { userId, outcome: 'IGNORED' };
      const d = e.detail as { status?: string; message?: string; prompt?: string; approveUrl?: string };
      const text = (d.message ?? d.prompt ?? 'BenefitSync needs you to act.').slice(0, 300);
      const u = await this.prisma.benefitSyncLink.update({ where: { id: link.id }, data: { status: e.type === 'SyncDisabled' ? (d.status ?? 'DISABLED') : 'NEEDS_ATTENTION', notice: text, actionUrl: d.approveUrl ?? null, lastEventAt: now } });
      await this.offerAccountFollows(u);
      await this.notifications.notify(userId, 'OFFER_SYNC_FAILED', `${link.provider}: ${e.type === 'SyncDisabled' ? 'automatic sync is off' : 'action needed'}`, text, '/settings/integrations', `bs:${e.id}`, { profileId: link.profileId });
      return { userId, outcome: 'NOTICE' };
    }
    if (link) await this.prisma.benefitSyncLink.update({ where: { id: link.id }, data: { lastEventAt: now, ...(link.status === 'PENDING_CONSENT' || link.status === 'NEEDS_ATTENTION' ? { status: 'ACTIVE', notice: null, actionUrl: null } : {}) } });
    if (e.type === 'BenefitUsed') return { userId, outcome: await this.benefitUsed(userId, e, now) };
    if (OFFER_EVENTS.has(e.type)) return { userId, outcome: await this.offerEvent(userId, link, e, now) };
    return { userId, outcome: 'IGNORED' };
  }

  /** The wallet card a BenefitSync card is: a card PointWise pushed, else the member's card with the same last digits. */
  private async walletCardFor(userId: string, e: SyncEvent) {
    const s = e.subject;
    if (!s) return null;
    const known = await this.prisma.benefitSyncCard.findFirst({ where: { userId, remoteCardId: s.id } });
    if (known) return known.walletCardId;
    if (!s.last4) return null;
    const hits = await this.prisma.walletCard.findMany({ where: { wallet: { userId }, lastFour: { endsWith: s.last4.slice(-4) } }, select: { id: true } });
    if (hits.length !== 1) return null;
    await this.prisma.benefitSyncCard.upsert({ where: { walletCardId: hits[0].id }, create: { userId, walletCardId: hits[0].id, remoteCardId: s.id, remoteMemberId: e.member.id }, update: { remoteCardId: s.id } });
    return hits[0].id;
  }

  private async benefitUsed(userId: string, e: SyncEvent, now: Date): Promise<string> {
    const d = e.detail as unknown as BenefitUseDetail;
    const walletCardId = await this.walletCardFor(userId, e);
    if (!walletCardId) return 'UNKNOWN_CARD';
    const benefits = await this.prisma.userBenefit.findMany({ where: { walletCardId, enabled: true }, include: { category: { select: { slug: true } } } });
    const ub = matchUserBenefit(d, benefits.map((b) => ({ ...b, categorySlug: b.category?.slug ?? null })));
    if (!ub) return 'UNMATCHED';
    // the same credit may already be recorded from the extension, a statement credit or the member: BenefitSync's
    // period total tops up what PointWise has for that period, never adds on top of it (docs/sync-orchestrator.md)
    const start = new Date(d.periodStart);
    const end = d.periodEnd ? new Date(d.periodEnd) : null;
    const recorded = await this.prisma.benefitUsage.aggregate({ where: { userBenefitId: ub.id, status: { not: 'DISMISSED' }, periodStart: { gte: start, ...(end && { lt: end }) } }, _sum: { amountCents: true } });
    const add = topUpCents(d.usedCents, d.amountCents, recorded._sum.amountCents ?? 0);
    if (add <= 0) return 'UP_TO_DATE';
    await this.prisma.benefitUsage.create({
      data: { userBenefitId: ub.id, periodStart: start, amountCents: add, usedOn: new Date(e.occurredAt), source: 'BENEFITSYNC', status: 'CONFIRMED', detectionMethod: 'BSYNC', confidence: d.source === 'USER' ? 60 : (e.reliability ?? 70), verification: d.source === 'API' || d.source === 'AGENT' ? 'VERIFIED' : 'UNVERIFIED', note: `BenefitSync (${d.source.toLowerCase()}): ${d.name}`.slice(0, 200), evidence: { eventId: e.id, definition: d.definitionCode } },
    });
    void now;
    return add < d.amountCents ? 'TOPPED_UP' : 'APPLIED';
  }

  private async offerEvent(userId: string, link: { offerAccountId: string | null } | null, e: SyncEvent, now: Date): Promise<string> {
    const accountId = link?.offerAccountId ?? (await this.prisma.benefitSyncLink.findFirst({ where: { userId, remoteMemberId: e.member.id, offerAccountId: { not: null } } }))?.offerAccountId;
    if (!accountId) return 'NO_OFFER_ACCOUNT';
    const d = e.detail as unknown as OfferDetail;
    const account = await this.offers.loadAccount(userId, accountId);
    const item = offerItem(e, d);
    await this.offers.applyInventory(account, { items: [item], cards: [{ cardKey: item.cardKey, label: e.subject?.label ?? e.subject?.type ?? 'Card', lastFour: e.subject?.last4 ?? null }] }, { source: 'BENEFITSYNC', actor: 'SYSTEM', now, partial: true });
    const stored = await this.prisma.offerSnapshotItem.findFirst({ where: { accountId, externalId: d.offerId } });
    if (!stored) return 'APPLIED';
    if (d.state === 'USED' && stored.status !== 'REDEEMED') await this.prisma.offerSnapshotItem.update({ where: { id: stored.id }, data: { status: 'REDEEMED' } });
    if (e.type === 'OfferEnrollmentResult') {
      if (d.status === 'DONE') {
        await this.prisma.offerSnapshotItem.update({ where: { id: stored.id }, data: { status: 'ENROLLED', enrolledAt: now, decision: 'ENROLLED', decisionReason: 'Added by BenefitSync after your approval, and confirmed.' } });
        await this.enrollment.ensureUserOffer(stored.id, { by: 'USER', source: 'BENEFITSYNC' });
      } else if (d.status === 'FAILED' || d.status === 'EXPIRED') await this.prisma.offerSnapshotItem.update({ where: { id: stored.id }, data: { decision: 'FAILED', decisionReason: `BenefitSync: ${d.result ?? d.status}`.slice(0, 200) } });
    } else if (item.enrolled && stored.status === 'AVAILABLE') {
      await this.prisma.offerSnapshotItem.update({ where: { id: stored.id }, data: { status: 'ENROLLED', enrolledAt: now, decision: 'ENROLLED', decisionReason: 'Shown as added by the issuer (via BenefitSync).' } });
      await this.enrollment.ensureUserOffer(stored.id, { by: 'USER', source: 'BENEFITSYNC' });
    }
    return 'APPLIED';
  }
}
