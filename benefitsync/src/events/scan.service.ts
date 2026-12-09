/**
 * Daily scan: new benefit periods (BenefitReset), last days of a period with credit left (BenefitExpiring at 14 / 7 / 1
 * days), offers about to end (OfferExpiring at 7 / 1 days), offers past their end (EXPIRED) and offers that reads
 * stopped showing (REMOVED after 7 days). One event per item and threshold; re-running emits nothing new.
 */
import { Injectable } from '@nestjs/common';
import { OfferState } from '@prisma/client';
import { vanished } from '../engine/offers';
import { expiryThreshold } from '../platform/events/contract';
import { OutboxService } from '../platform/events/outbox.service';
import { PrismaService } from '../platform/prisma.service';
import { BenefitWarehouse, cardSubject, instanceDetail, offerDetail } from '../warehouse/benefit-warehouse.service';

export const BENEFIT_THRESHOLDS = [14, 7, 1];
export const OFFER_THRESHOLDS = [7, 1];

@Injectable()
export class ScanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly warehouse: BenefitWarehouse,
  ) {}

  async scan(now = new Date(), tenantId?: string): Promise<number> {
    let n = 0;
    const cards = await this.prisma.cardAccount.findMany({ where: tenantId ? { tenantId } : {} });
    for (const card of cards) {
      n += await this.prisma.$transaction(async (tx) => {
        let k = 0;
        const { instances } = await this.warehouse.ensureInstances(tx, card, now);
        const expired = await tx.benefitInstance.findMany({
          where: { cardId: card.id, periodEnd: { lte: now }, status: { in: ['AVAILABLE', 'PARTIAL'] } },
          orderBy: { periodStart: 'desc' },
        });
        for (const prev of expired) {
          await tx.benefitInstance.update({ where: { id: prev.id }, data: { status: 'EXPIRED' } });
          const cur = instances.find((i) => i.definitionId === prev.definitionId);
          if (!cur) continue;
          if (await this.outbox.enqueue(tx, { tenantId: card.tenantId, memberId: card.memberId, subject: cardSubject(card), linkId: null, tier: null, reliability: null, type: 'BenefitReset', dedupeKey: `BenefitReset:${cur.id}`, observations: [], detail: { ...instanceDetail(cur), previous: { instanceId: prev.id, usedCents: prev.usedCents, valueCents: prev.valueCents, lostCents: Math.max(0, prev.valueCents - prev.usedCents) } }, now })) k++;
        }
        return k;
      });
      const live = await this.prisma.benefitInstance.findMany({ where: { cardId: card.id, periodStart: { lte: now }, periodEnd: { gt: now }, status: { in: ['AVAILABLE', 'PARTIAL'] } }, include: { definition: true } });
      for (const inst of live) {
        const t = expiryThreshold(new Date(inst.periodEnd.getTime() - 1), now, BENEFIT_THRESHOLDS);
        if (t === null || inst.valueCents - inst.usedCents <= 0) continue;
        if (await this.prisma.$transaction((tx) => this.outbox.enqueue(tx, { tenantId: card.tenantId, memberId: card.memberId, subject: cardSubject(card), linkId: null, tier: null, reliability: null, type: 'BenefitExpiring', dedupeKey: `BenefitExpiring:${inst.id}:${t}`, observations: [], detail: { ...instanceDetail(inst), thresholdDays: t }, now }))) n++;
      }
      const offers = await this.prisma.merchantOffer.findMany({ where: { cardId: card.id, state: { in: ['AVAILABLE', 'ADDED'] } } });
      for (const o of offers) {
        let state: OfferState | null = o.expiresAt && o.expiresAt <= now ? 'EXPIRED' : null;
        state ??= vanished(o.state, o.lastSeenAt, now) as OfferState | null;
        if (state) {
          await this.prisma.merchantOffer.update({ where: { id: o.id }, data: { state } });
          continue;
        }
        const t = o.expiresAt ? expiryThreshold(o.expiresAt, now, OFFER_THRESHOLDS) : null;
        if (t === null) continue;
        if (await this.prisma.$transaction((tx) => this.outbox.enqueue(tx, { tenantId: card.tenantId, memberId: card.memberId, subject: cardSubject(card), linkId: null, tier: null, reliability: null, type: 'OfferExpiring', dedupeKey: `OfferExpiring:${o.id}:${t}`, observations: [], detail: { ...offerDetail(o), thresholdDays: t }, now }))) n++;
      }
    }
    await this.prisma.offerEnrollmentRequest.updateMany({ where: { status: 'PENDING', approvedAt: { lt: new Date(now.getTime() - 72 * 3_600_000) } }, data: { status: 'EXPIRED', result: 'approval older than 72 hours', doneAt: now } });
    return n;
  }
}
