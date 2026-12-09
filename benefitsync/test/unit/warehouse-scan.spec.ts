import { ScanService } from '../../src/events/scan.service';
import { BenefitWarehouse } from '../../src/warehouse/benefit-warehouse.service';
import { normalizeProductCode } from '../../src/core/catalog';

describe('BenefitSync rollover & tracker/credit reconciliation', () => {
  it('ScanService marks prior-period instances EXPIRED and emits BenefitReset even when ensureInstances returned empty created', async () => {
    const now = new Date('2026-12-02T00:00:00Z');
    const card = { id: 'c1', tenantId: 't1', memberId: 'm1', issuer: 'AMEX', product: 'AMEX_PLATINUM', last4: '1001' };
    const def = { id: 'd1', code: 'AMEX_PLAT_UBER', name: 'Uber Cash', category: 'RIDESHARE' };
    const prevInst = { id: 'prev-1', cardId: 'c1', definitionId: 'd1', periodStart: new Date('2026-11-01T00:00:00Z'), periodEnd: new Date('2026-12-01T00:00:00Z'), valueCents: 1500, usedCents: 500, status: 'PARTIAL', enrollment: 'ENROLLED', definition: def };
    const curInst = { id: 'cur-1', cardId: 'c1', definitionId: 'd1', periodStart: new Date('2026-12-01T00:00:00Z'), periodEnd: new Date('2027-01-01T00:00:00Z'), valueCents: 3500, usedCents: 0, status: 'AVAILABLE', enrollment: 'ENROLLED', definition: def };

    const tx = {
      benefitInstance: {
        findMany: jest.fn().mockResolvedValue([prevInst]),
        update: jest.fn().mockResolvedValue({ ...prevInst, status: 'EXPIRED' }),
      },
    };
    const prisma = {
      cardAccount: { findMany: jest.fn().mockResolvedValue([card]) },
      benefitInstance: { findMany: jest.fn().mockResolvedValue([]) },
      merchantOffer: { findMany: jest.fn().mockResolvedValue([]) },
      offerEnrollmentRequest: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(true) };
    const warehouse = { ensureInstances: jest.fn().mockResolvedValue({ instances: [curInst], created: [] }) };

    const scan = new ScanService(prisma as never, outbox as never, warehouse as never);
    const n = await scan.scan(now);

    expect(n).toBe(1);
    expect(tx.benefitInstance.update).toHaveBeenCalledWith({ where: { id: 'prev-1' }, data: { status: 'EXPIRED' } });
    expect(outbox.enqueue).toHaveBeenCalledWith(tx, expect.objectContaining({ type: 'BenefitReset', dedupeKey: 'BenefitReset:cur-1' }));
  });

  it('BenefitWarehouse does not double-count CREDIT after cumulative TRACKER already recorded usage', async () => {
    const now = new Date('2026-12-05T12:00:00Z');
    const card = { id: 'c1', tenantId: 't1', memberId: 'm1', issuer: 'AMEX', product: 'AMEX_PLATINUM', externalKey: '1001', last4: '1001', anniversary: null };
    const def = { id: 'd1', code: 'AMEX_PLAT_UBER', name: 'Uber Cash', category: 'RIDESHARE', schedule: 'MONTHLY', valueCents: 3500, overrides: null, enrollmentRequired: false, merchants: ['uber'] };
    const inst = { id: 'i1', tenantId: 't1', cardId: 'c1', definitionId: 'd1', periodStart: new Date('2026-12-01T00:00:00Z'), periodEnd: new Date('2027-01-01T00:00:00Z'), valueCents: 3500, usedCents: 1500, status: 'PARTIAL', enrollment: 'NOT_REQUIRED', definition: def };

    const tx = {
      cardAccount: { findUnique: jest.fn().mockResolvedValue(card) },
      benefitDefinition: { findMany: jest.fn().mockResolvedValue([def]) },
      benefitInstance: {
        findUnique: jest.fn().mockResolvedValue(inst),
        update: jest.fn(async ({ data }: { data: { usedCents: number; status: string } }) => ({ ...inst, ...data })),
      },
      benefitUsageEvent: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 1500, note: 'issuer tracker' },
          { amountCents: 1500, note: 'statement credit: Uber' },
        ]),
      },
    };
    const prisma = { $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
    const outbox = { enqueue: jest.fn().mockResolvedValue(true) };

    const warehouse = new BenefitWarehouse(prisma as never, outbox as never);
    await warehouse.apply(
      { tenantId: 't1', memberId: 'm1', linkId: null, tier: 'EMAIL', reliability: 80, now },
      [{ provider: 'AMEX', entity: 'CREDIT', field: 'credit', value: { cardKey: '1001', merchant: 'Uber', amountCents: 1500, postedAt: now }, rule: 'test', ruleConfidence: 100, observedAt: now }],
    );

    expect(tx.benefitInstance.update).toHaveBeenCalledWith(expect.objectContaining({ data: { usedCents: 1500, status: 'PARTIAL' } }));
  });

  it('normalizes scraped display card names to canonical product codes and resolves cardKey "primary" via last4 or single same-issuer card', async () => {
    expect(normalizeProductCode('AMEX', 'The Platinum Card®')).toBe('AMEX_PLATINUM');
    expect(normalizeProductCode('AMEX', 'Marriott Bonvoy Brilliant')).toBe('MARRIOTT_BRILLIANT');
    expect(normalizeProductCode('AMEX', 'Hilton Honors Aspire')).toBe('HILTON_ASPIRE');
    expect(normalizeProductCode('CHASE', 'Sapphire Reserve')).toBe('CHASE_SAPPHIRE_RESERVE');

    const now = new Date('2026-12-05T12:00:00Z');
    const card = { id: 'c1', tenantId: 't1', memberId: 'm1', issuer: 'AMEX', product: 'AMEX_PLATINUM', externalKey: 'manual:AMEX_PLATINUM:1001', last4: '1001', anniversary: null };
    const tx = {
      cardAccount: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([card]),
        upsert: jest.fn().mockResolvedValue(card),
      },
      benefitDefinition: { findMany: jest.fn().mockResolvedValue([]) },
      benefitInstance: { findMany: jest.fn().mockResolvedValue([]) },
      merchantOffer: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({ id: 'o1', externalKey: 'off-1', program: 'AMEX_OFFERS', merchant: 'Delta', title: '$50 back', spendCents: 20000, rewardCents: 5000, percentBp: null, capCents: null, expiresAt: null, state: 'AVAILABLE' }),
      },
      offerEnrollmentRequest: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };
    const prisma = { $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
    const outbox = { enqueue: jest.fn().mockResolvedValue(true) };

    const warehouse = new BenefitWarehouse(prisma as never, outbox as never);
    await warehouse.apply(
      { tenantId: 't1', memberId: 'm1', linkId: null, tier: 'AGENT', reliability: 85, now },
      [
        { provider: 'AMEX', entity: 'CARD', field: 'card', value: { key: '1001', product: 'The Platinum Card®', last4: '1001' }, rule: 'test', ruleConfidence: 95, observedAt: now },
        { provider: 'AMEX', entity: 'OFFER', field: 'offer', value: { cardKey: 'primary', program: 'AMEX_OFFERS', externalKey: 'off-1', merchant: 'Delta', title: '$50 back', spendCents: 20000, rewardCents: 5000, state: 'AVAILABLE' }, rule: 'test', ruleConfidence: 95, observedAt: now },
      ],
    );

    expect(tx.cardAccount.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ product: 'AMEX_PLATINUM' }),
    }));
    expect(tx.merchantOffer.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ cardId: 'c1', externalKey: 'off-1' }),
    }));
  });
});
