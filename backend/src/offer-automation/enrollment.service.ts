import { BadRequestException, Inject, Injectable, NotFoundException, forwardRef } from '@nestjs/common';
import { EnrollResult, EnrollmentMode, OfferSource, Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { createHmac } from 'crypto';
import { Handle, OfferSyncService } from './offer-sync.service';
import { redact } from './redact';
import { OFFER_REMOTE, RemoteOffers } from './remote';

export interface EnrollItemResult {
  itemId: string;
  result: EnrollResult | 'QUEUED';
  message?: string;
}

/**
 * Enrolls offers and verifies the outcome. The mock issuer adds the offer in-process and the result is checked by
 * reading the inventory back; a BenefitSync account forwards the member's approval (who and when) to BenefitSync,
 * which adds it on its next governed run and reports back; accounts fed by the extension, email or hand queue the
 * offer for the member's own browser. PointWise never signs in to an issuer. Every attempt is recorded (EnrollmentAttempt) and audited (OfferEvent). Enrollments are always
 * tied to the item's own card: an offer on two cards is two enrollments.
 */
@Injectable()
export class EnrollmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    @Inject(forwardRef(() => OfferSyncService)) private readonly sync: OfferSyncService,
    @Inject(OFFER_REMOTE) private readonly remote: RemoteOffers,
  ) {}

  /** Creates the Offer and UserOffer rows for an enrolled item so the rest of PointWise (missed offers, activation checks) sees it. */
  async ensureUserOffer(itemId: string, opts: { by: 'SYSTEM' | 'USER'; source: OfferSource }): Promise<string | null> {
    const item = await this.prisma.offerSnapshotItem.findUnique({ where: { id: itemId }, include: { account: { select: { id: true, issuerId: true } } } });
    if (!item || !item.walletCardId) return null;
    if (item.userOfferId) return item.userOfferId;
    const wc = await this.prisma.walletCard.findUnique({ where: { id: item.walletCardId }, select: { cardId: true } });
    const ref = `${item.accountId}|${item.cardKey}|${item.externalId}`;
    let offer = await this.prisma.offer.findFirst({ where: { sourceRef: ref, source: opts.source } });
    if (!offer) {
      offer = await this.prisma.offer.create({
        data: { title: `${item.merchantText}: ${item.title}`.slice(0, 140), description: item.title.slice(0, 500), kind: item.percent ? 'PERCENT' : item.points ? 'POINTS' : 'CASH', valueCents: item.valueCents, percent: item.percent, points: item.points, minSpendCents: item.minSpendCents, endsAt: item.endsAt, merchantId: item.merchantId, issuerId: item.account.issuerId, cardId: wc?.cardId ?? null, isCustom: true, createdById: item.userId, source: opts.source, sourceRef: ref, reliability: opts.source === 'CONNECTOR' ? 90 : 70, offerType: item.offerType, verification: 'UNVERIFIED', enrollmentRequired: true },
      });
    }
    const verifier = opts.source === 'EXTENSION' ? 'EXTENSION' : opts.source === 'CONNECTOR' ? 'CONNECTOR' : 'MANUAL';
    const uo = await this.prisma.userOffer.upsert({
      where: { walletCardId_offerId: { walletCardId: item.walletCardId, offerId: offer.id } },
      update: { activationStatus: 'ACTIVATED', activatedAt: new Date(), activationVerifiedBy: verifier },
      create: { walletCardId: item.walletCardId, offerId: offer.id, activationStatus: 'ACTIVATED', activatedAt: new Date(), activationVerifiedBy: verifier },
    });
    await this.prisma.offerSnapshotItem.update({ where: { id: itemId }, data: { userOfferId: uo.id } });
    return uo.id;
  }

  private async record(userId: string, item: { id: string; accountId: string; merchantText: string }, mode: EnrollmentMode, actor: 'USER' | 'SYSTEM' | 'AGENT', result: EnrollResult, detail: Record<string, unknown>) {
    await this.prisma.enrollmentAttempt.create({ data: { userId, itemId: item.id, accountId: item.accountId, mode, actor, result, detail: redact(detail) as Prisma.InputJsonValue } });
    const type = result === 'SUCCESS' || result === 'ALREADY_ADDED' ? (actor === 'SYSTEM' ? 'AUTO_ENROLLED' : 'ACTIVATED') : 'ENROLL_ATTEMPT';
    await this.sync.event(userId, type, actor === 'AGENT' ? 'AGENT' : actor, { itemId: item.id, accountId: item.accountId, merchant: item.merchantText, result, mode, ...detail });
  }

  /**
   * Tries to enroll the given items. `handle` lets a sync reuse the session it just opened. Items the user does not own
   * are rejected. Returns one result per item.
   */
  async enroll(userId: string, itemIds: string[], opts: { actor: 'USER' | 'SYSTEM' | 'AGENT'; mode: EnrollmentMode; handle?: Handle; now?: Date }): Promise<EnrollItemResult[]> {
    const now = opts.now ?? new Date();
    const items = await this.prisma.offerSnapshotItem.findMany({ where: { id: { in: itemIds }, userId } });
    if (items.length !== new Set(itemIds).size) throw new NotFoundException('One or more offers were not found');
    const out: EnrollItemResult[] = [];
    const byAccount = new Map<string, typeof items>();
    for (const i of items) byAccount.set(i.accountId, [...(byAccount.get(i.accountId) ?? []), i]);

    for (const [accountId, group] of byAccount) {
      const account = await this.sync.loadAccount(userId, accountId);
      const live = group.filter((i) => i.status === 'AVAILABLE');
      for (const i of group.filter((x) => x.status !== 'AVAILABLE')) out.push({ itemId: i.id, result: i.status === 'ENROLLED' ? 'ALREADY_ADDED' : 'FAILURE', message: i.status === 'ENROLLED' ? 'Already added.' : `The offer is ${i.status.toLowerCase()}.` });
      if (!live.length) continue;

      if (account.connectorKind === 'BENEFITSYNC') {
        // automatic mode never adds through BenefitSync: only offers the member approved, one by one
        if (opts.actor !== 'USER') {
          for (const i of live) out.push({ itemId: i.id, result: 'QUEUED', message: 'Recommended: approve it to have BenefitSync add it.' });
          continue;
        }
        const approvedBy = createHmac('sha256', process.env.BENEFITSYNC_WEBHOOK_SECRET ?? '').update(`approver:${userId}`).digest('hex').slice(0, 32);
        let results: Array<{ offerId: string; status: string; reason?: string }> = [];
        try {
          results = await this.remote.enroll(account.id, live, approvedBy, now);
        } catch (e) {
          const message = e instanceof Error ? e.message : 'BenefitSync could not be reached';
          for (const i of live) out.push({ itemId: i.id, result: 'FAILURE', message });
          continue;
        }
        for (const i of live) {
          const r = results.find((x) => x.offerId === i.externalId);
          const queued = !r || r.status === 'PENDING';
          await this.prisma.offerSnapshotItem.update({ where: { id: i.id }, data: { decision: 'APPROVED', decisionReason: queued ? 'Approved: BenefitSync adds it on its next careful sync and confirms it.' : `BenefitSync: ${r!.reason ?? r!.status}`.slice(0, 200) } });
          await this.sync.event(userId, 'DECISION', 'USER', { itemId: i.id, action: 'approved', via: 'benefitsync', status: r?.status ?? 'PENDING', mode: opts.mode });
          out.push({ itemId: i.id, result: 'QUEUED', message: queued ? 'Sent to BenefitSync.' : (r!.reason ?? r!.status) });
        }
        continue;
      }

      const handle = opts.handle && opts.handle.ctx.accountId === account.id ? opts.handle : this.sync.connectorFor(account) && this.sync.canSync(account).ok ? { connector: this.sync.connectorFor(account)!, ctx: this.sync.ctxFor(account) } : undefined;
      if (!handle) {
        // extension, email and manual accounts: queue for the member's own browser
        await this.prisma.offerSnapshotItem.updateMany({ where: { id: { in: live.map((i) => i.id) } }, data: { decision: 'APPROVED', decisionReason: 'Approved: your browser extension adds it when you click Enroll selected, or add it on the issuer\'s page and mark it done.' } });
        for (const i of live) {
          await this.sync.event(userId, 'DECISION', opts.actor === 'AGENT' ? 'AGENT' : opts.actor, { itemId: i.id, action: 'approved', queued: true, mode: opts.mode });
          out.push({ itemId: i.id, result: 'QUEUED', message: 'Waiting for your browser.' });
        }
        continue;
      }

      const outcomes = new Map<string, { outcome: EnrollResult; message?: string }>();
      for (const i of live) {
        try {
          const r = await handle.connector.enroll({ externalId: i.externalId, cardKey: i.cardKey }, handle.ctx);
          outcomes.set(i.id, { outcome: r.outcome, message: r.message });
        } catch (e) {
          outcomes.set(i.id, { outcome: 'FAILURE', message: e instanceof Error ? e.message : 'The request failed' });
        }
      }
      // verification: read the enrollments back; a click that is not shown as added is only a partial success
      let verified: Set<string> | null = null;
      try {
        verified = new Set((await handle.connector.fetchInventory(handle.ctx)).items.filter((e) => e.enrolled).map((e) => `${e.cardKey}|${e.externalId}`));
      } catch {
        verified = null;
      }
      const failures: string[] = [];
      for (const i of live) {
        const o = outcomes.get(i.id)!;
        let result: EnrollResult = o.outcome;
        let message = o.message;
        if ((o.outcome === 'SUCCESS' || o.outcome === 'ALREADY_ADDED') && verified && !verified.has(`${i.cardKey}|${i.externalId}`)) {
          result = 'PARTIAL';
          message = 'The issuer accepted the request but the offer is not shown as added yet.';
        }
        const ok = result === 'SUCCESS' || result === 'ALREADY_ADDED';
        await this.prisma.offerSnapshotItem.update({
          where: { id: i.id },
          data: ok ? { status: 'ENROLLED', enrolledAt: now, decision: opts.actor === 'SYSTEM' ? 'AUTO_ENROLLED' : 'ENROLLED', autoEnrolled: opts.actor === 'SYSTEM', decisionReason: result === 'ALREADY_ADDED' ? 'It was already added.' : opts.actor === 'SYSTEM' ? 'Added automatically.' : 'Added.' } : { decision: result === 'PARTIAL' ? 'APPROVED' : 'FAILED', decisionReason: (message ?? 'Not added').slice(0, 200) },
        });
        if (ok) await this.ensureUserOffer(i.id, { by: opts.actor === 'SYSTEM' ? 'SYSTEM' : 'USER', source: 'CONNECTOR' });
        else failures.push(`${i.merchantText}: ${message ?? result}`);
        await this.record(userId, i, opts.mode, opts.actor, result, { message, verified: verified ? verified.has(`${i.cardKey}|${i.externalId}`) : null });
        if (ok) await this.prisma.enrollmentAttempt.updateMany({ where: { itemId: i.id, result }, data: { verifiedBy: 'CONNECTOR' } });
        out.push({ itemId: i.id, result, message });
      }
      if (failures.length) await this.notifyFailure(userId, account.holderLabel, failures.length, failures[0], now);
    }
    return out;
  }

  /** Approves offers for enrollment (bulk approval) and enrolls them. */
  async approve(userId: string, itemIds: string[]) {
    if (!itemIds.length) throw new BadRequestException('Choose at least one offer');
    return this.enroll(userId, itemIds, { actor: 'USER', mode: 'BULK_APPROVAL' });
  }

  /** The member added the offer on the issuer's own site and tells PointWise; recorded like any other enrollment. */
  async markEnrolled(userId: string, itemId: string, via: 'MANUAL' | 'EXTENSION' = 'MANUAL', opts?: { mode?: EnrollmentMode; result?: 'SUCCESS' | 'ALREADY_ADDED' }) {
    const item = await this.prisma.offerSnapshotItem.findFirst({ where: { id: itemId, userId } });
    if (!item) throw new NotFoundException('Offer not found');
    if (item.status === 'ENROLLED') return { itemId, result: 'ALREADY_ADDED' as const };
    const result = opts?.result ?? 'SUCCESS';
    await this.prisma.offerSnapshotItem.update({ where: { id: itemId }, data: { status: 'ENROLLED', enrolledAt: new Date(), decision: 'ENROLLED', decisionReason: result === 'ALREADY_ADDED' ? 'Already added on the issuer\'s site.' : via === 'EXTENSION' ? 'Added from your browser.' : 'You marked it added.' } });
    await this.ensureUserOffer(itemId, { by: 'USER', source: via === 'EXTENSION' ? 'EXTENSION' : 'USER_ENTERED' });
    await this.record(userId, item, opts?.mode ?? 'RECOMMEND', 'USER', result, { via });
    return { itemId, result };
  }

  async ignore(userId: string, itemIds: string[], reason?: string) {
    const r = await this.prisma.offerSnapshotItem.updateMany({ where: { id: { in: itemIds }, userId, status: 'AVAILABLE' }, data: { decision: 'IGNORED', decisionReason: (reason ?? 'You chose to ignore it.').slice(0, 200) } });
    for (const id of itemIds) await this.sync.event(userId, 'DECISION', 'USER', { itemId: id, action: 'ignored', reason: reason?.slice(0, 200) ?? null });
    return { updated: r.count };
  }

  private async notifyFailure(userId: string, holder: string, count: number, message: string, now: Date) {
    const p = await this.prisma.notificationPreference.findUnique({ where: { userId } });
    if (p && !p.offerAutomation) return;
    await this.notifications.notify(userId, 'OFFER_ENROLL_FAILED', `${count} offer(s) could not be added on ${holder}`, message.slice(0, 200), '/offers/automation', `offer-enroll-fail:${holder}:${now.toISOString().slice(0, 13)}`);
  }
}
