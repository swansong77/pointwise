/**
 * Daily expiry scan: PointsExpiring, CertificateExpiring and TravelCreditExpiring at 90 / 60 / 30 / 7 days.
 * One event per item and threshold (the dedupe key holds both), so re-running the scan emits nothing new.
 */
import { Injectable } from '@nestjs/common';
import { estimateValueCents } from '../core/providers';
import { NormalizedObservation } from '../core/types';
import { expiryThreshold } from '../platform/events/contract';
import { OutboxService } from '../platform/events/outbox.service';
import { PrismaService } from '../platform/prisma.service';
import { accountSubject, EXPIRY_THRESHOLDS_DAYS } from './types';

const CREDIT = new Set(['TRAVEL_CREDIT', 'ECREDIT', 'TRAVEL_BANK']);

@Injectable()
export class ExpiryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
  ) {}

  async scan(now = new Date(), tenantId?: string): Promise<number> {
    const horizon = new Date(now.getTime() + 91 * 86_400_000);
    let n = 0;
    const accounts = await this.prisma.loyaltyAccount.findMany({ where: { ...(tenantId ? { tenantId } : {}), balance: { gt: 0 }, expiresAt: { gte: now, lte: horizon } } });
    for (const a of accounts) {
      const t = expiryThreshold(a.expiresAt!, now, EXPIRY_THRESHOLDS_DAYS);
      if (t === null) continue;
      const obs: NormalizedObservation[] = [{ provider: a.provider, entity: 'ACCOUNT', field: 'expiresAt', value: a.expiresAt!, rule: 'scan:expiry', ruleConfidence: 100, observedAt: now }];
      if (await this.prisma.$transaction((tx) => this.outbox.enqueue(tx, { tenantId: a.tenantId, memberId: a.memberId, subject: accountSubject(a), linkId: null, tier: null, reliability: null, type: 'PointsExpiring', dedupeKey: `PointsExpiring:${a.id}:${a.expiresAt!.toISOString()}:${t}`, observations: obs, detail: { thresholdDays: t, points: a.balance, valueCents: a.estimatedValueCents ?? estimateValueCents(a.provider, a.balance) }, now }))) n++;
    }
    const certs = await this.prisma.certificate.findMany({ where: { ...(tenantId ? { tenantId } : {}), used: false, expiresAt: { gte: now, lte: horizon } }, include: { account: { select: { memberId: true, provider: true, programType: true, accountLast4: true } } } });
    for (const c of certs) {
      const t = expiryThreshold(c.expiresAt!, now, EXPIRY_THRESHOLDS_DAYS);
      if (t === null) continue;
      const type = CREDIT.has(c.category) ? 'TravelCreditExpiring' : 'CertificateExpiring';
      const obs: NormalizedObservation[] = [{ provider: c.account.provider, entity: 'CERTIFICATE', field: 'certificate', value: { category: c.category, name: c.name, expiresAt: c.expiresAt, quantity: c.quantity, valueCents: c.valueCents, pointCap: c.pointCap, externalKey: c.externalKey }, rule: 'scan:expiry', ruleConfidence: 100, observedAt: now }];
      if (await this.prisma.$transaction((tx) => this.outbox.enqueue(tx, { tenantId: c.tenantId, memberId: c.account.memberId, subject: { id: c.accountId, kind: 'LOYALTY_ACCOUNT', provider: c.account.provider, type: c.account.programType, last4: c.account.accountLast4, label: null }, linkId: null, tier: null, reliability: null, type, dedupeKey: `${type}:${c.id}:${t}`, observations: obs, detail: { thresholdDays: t, valueCents: c.valueCents } , now }))) n++;
    }
    return n;
  }
}
