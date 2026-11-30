/**
 * Member-approved offer adding. A tenant records the member's approval for one offer (approvedBy + approvedAt);
 * after a clean read, inside the same governed run, the service adds approved offers one at a time: at most 5 per run
 * and 10 a day per link, 20–60 s apart, each confirmed by reading the offers page again. Any push-back (throttling,
 * CAPTCHA, MFA, denial) stops the batch: the error goes back to the run (backoff / approval as usual) and the rest
 * stay pending for a later run. An add that is not confirmed is FAILED and not retried in that run.
 */
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomInt } from 'crypto';
import { ADD_OFFER, ADD_OFFERS_PERMISSION } from '../connectors/agent/issuer-scripts';
import { ConnectorContext, IConnector } from '../platform/connectors/sdk/connector';
import { OutboxService } from '../platform/events/outbox.service';
import { PrismaService } from '../platform/prisma.service';
import { DEFAULT_ACTION_CAPS, planActions } from '../platform/safety/actions';
import { LinkRef } from '../platform/sync/domain';
import { cardSubject, offerDetail } from '../warehouse/benefit-warehouse.service';

const rng = () => randomInt(0, 1_000_000) / 1_000_000;
export const sleep = { ms: (n: number) => new Promise<void>((r) => setTimeout(r, n)) };

@Injectable()
export class EnrollmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
  ) {}

  /** The tenant passes the member's approval of specific offers. Nothing is done here; the next run acts on it. */
  async request(tenantId: string, offerIds: string[], approvedBy: string, approvedAt: Date, approvalText: string) {
    const offers = await this.prisma.merchantOffer.findMany({ where: { id: { in: offerIds }, tenantId }, include: { card: { select: { linkId: true } } } });
    if (offers.length !== offerIds.length) throw new NotFoundException('Offer not found');
    const out = [];
    for (const o of offers) {
      if (o.state !== 'AVAILABLE') {
        out.push({ offerId: o.id, status: 'SKIPPED', reason: `offer is ${o.state.toLowerCase()}` });
        continue;
      }
      const link = o.card.linkId ? await this.prisma.providerLink.findFirst({ where: { id: o.card.linkId, tenantId } }) : null;
      if (!link || !link.permissions.includes(ADD_OFFERS_PERMISSION)) throw new BadRequestException('The member has not allowed adding offers on this connection');
      const open = await this.prisma.offerEnrollmentRequest.findFirst({ where: { offerId: o.id, status: 'PENDING' } });
      const r = open ?? (await this.prisma.offerEnrollmentRequest.create({ data: { tenantId, offerId: o.id, approvedBy: approvedBy.slice(0, 120), approvedAt, approvalText: approvalText.slice(0, 300) } }));
      out.push({ offerId: o.id, requestId: r.id, status: r.status });
    }
    return out;
  }

  /** After a clean read: perform this link's approved adds under the action caps. */
  async afterRead(link: LinkRef, connector: IConnector, ctx: ConnectorContext, now: Date): Promise<{ actions: number }> {
    if (!connector.act || !connector.meta.actions.includes(ADD_OFFER)) return { actions: 0 };
    const pending = await this.prisma.offerEnrollmentRequest.findMany({ where: { tenantId: link.tenantId, status: 'PENDING', offer: { card: { linkId: link.id } } }, include: { offer: { include: { card: true } } } });
    if (!pending.length) return { actions: 0 };
    const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const doneToday = await this.prisma.offerEnrollmentRequest.count({ where: { tenantId: link.tenantId, offer: { card: { linkId: link.id } }, attempts: { gt: 0 }, doneAt: { gte: since } } });
    const plan = planActions(pending.map((p) => ({ id: p.id, approvedAt: p.approvedAt, priority: p.offer.rewardCents ?? p.offer.capCents ?? 0 })), doneToday, DEFAULT_ACTION_CAPS, now, rng, link.permissions.includes(ADD_OFFERS_PERMISSION));
    if (plan.expired.length) await this.prisma.offerEnrollmentRequest.updateMany({ where: { id: { in: plan.expired } }, data: { status: 'EXPIRED', result: 'approval older than 72 hours', doneAt: now } });
    let actions = 0;
    for (const step of plan.now) {
      const req = pending.find((p) => p.id === step.id)!;
      if (step.delayMs) await sleep.ms(step.delayMs);
      // re-read the offer: it may have been added by the member meanwhile
      const offer = await this.prisma.merchantOffer.findUniqueOrThrow({ where: { id: req.offerId } });
      if (offer.state !== 'AVAILABLE') {
        await this.finish(req.id, offer.state === 'ADDED' ? 'DONE' : 'SKIPPED', `offer was ${offer.state.toLowerCase()}`, now);
        continue;
      }
      await this.prisma.offerEnrollmentRequest.update({ where: { id: req.id }, data: { attempts: { increment: 1 } } });
      // a push-back throws out of here: the run's normal backoff / approval handling takes over, the rest stay PENDING
      const r = await connector.act(ctx, { type: ADD_OFFER, key: offer.externalKey });
      actions++;
      if (r.confirmed) {
        const updated = await this.prisma.merchantOffer.update({ where: { id: offer.id }, data: { state: 'ADDED', lastSeenAt: now } });
        await this.finish(req.id, 'DONE', 'added and confirmed', now, updated, req.offer.card);
      } else await this.finish(req.id, 'FAILED', 'the issuer did not show the offer as added', now, offer, req.offer.card);
    }
    return { actions };
  }

  private async finish(id: string, status: 'DONE' | 'FAILED' | 'SKIPPED', result: string, now: Date, offer?: Parameters<typeof offerDetail>[0], card?: Parameters<typeof cardSubject>[0] & { memberId: string; tenantId: string }) {
    await this.prisma.offerEnrollmentRequest.update({ where: { id }, data: { status, result, doneAt: now } });
    if (!offer || !card) return;
    await this.prisma.$transaction((tx) =>
      this.outbox.enqueue(tx, { tenantId: card.tenantId, memberId: card.memberId, subject: cardSubject(card), linkId: null, tier: 'AGENT', reliability: 70, type: 'OfferEnrollmentResult', dedupeKey: `OfferEnrollmentResult:${id}:${status}`, observations: [], detail: { requestId: id, status, result, ...offerDetail(offer) }, now }),
    );
    if (status === 'DONE') await this.prisma.$transaction((tx) => this.outbox.enqueue(tx, { tenantId: card.tenantId, memberId: card.memberId, subject: cardSubject(card), linkId: null, tier: 'AGENT', reliability: 70, type: 'OfferAdded', dedupeKey: `OfferAdded:${offer.id}:ADDED`, observations: [], detail: offerDetail(offer), now }));
  }
}
