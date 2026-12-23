import { WarehouseService } from '../../src/warehouse/warehouse.service';

describe('LoyaltySync WarehouseService updates', () => {
  it('records StatusSnapshot when progress changes at the same tier level and updates existing Certificates', async () => {
    const now = new Date('2026-12-08T12:00:00Z');
    const acct = { id: 'a1', tenantId: 't1', memberId: 'm1', provider: 'AA_AADVANTAGE', programType: 'AIRLINE', balance: 50000, pendingBalance: null, statusLevel: 'Gold', expiresAt: null, accountLast4: null };
    const existingCert = { id: 'cert-1', accountId: 'a1', externalKey: 'swu-2026', name: 'Systemwide Upgrade', quantity: 1, valueCents: null, pointCap: null, expiresAt: new Date('2027-01-31T00:00:00Z') };

    const tx = {
      loyaltyAccount: {
        upsert: jest.fn().mockResolvedValue(acct),
        findUnique: jest.fn().mockResolvedValue(acct),
        update: jest.fn().mockResolvedValue(acct),
      },
      statusSnapshot: {
        findFirst: jest.fn().mockResolvedValue({ id: 's1', level: 'Gold', validThrough: null, progress: 40000, required: 75000 }),
        create: jest.fn().mockResolvedValue({}),
      },
      certificate: {
        findUnique: jest.fn().mockResolvedValue(existingCert),
        update: jest.fn().mockResolvedValue({ ...existingCert, quantity: 2 }),
        create: jest.fn(),
      },
    };
    const prisma = { $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
    const outbox = { enqueue: jest.fn().mockResolvedValue(true) };

    const svc = new WarehouseService(prisma as never, outbox as never);
    const res = await svc.apply(
      { tenantId: 't1', memberId: 'm1', linkId: 'l1', tier: 'AGENT', reliability: 90, now },
      [
        { provider: 'AA_AADVANTAGE', entity: 'STATUS', field: 'status', value: { level: 'Gold', expiresAt: null, progress: 55000, required: 75000 }, rule: 'r1', ruleConfidence: 95, observedAt: now },
        { provider: 'AA_AADVANTAGE', entity: 'CERTIFICATE', field: 'certificate', value: { externalKey: 'swu-2026', category: 'UPGRADE', name: 'Systemwide Upgrade', quantity: 2, expiresAt: new Date('2027-01-31T00:00:00Z') }, rule: 'r2', ruleConfidence: 95, observedAt: now },
      ],
    );

    expect(res.changes).toBe(2);
    expect(tx.statusSnapshot.create).toHaveBeenCalledWith({
      data: { accountId: 'a1', level: 'Gold', validThrough: null, progress: 55000, required: 75000, observedAt: now },
    });
    expect(tx.certificate.update).toHaveBeenCalledWith({
      where: { id: 'cert-1' },
      data: expect.objectContaining({ quantity: 2 }),
    });
    expect(tx.certificate.create).not.toHaveBeenCalled();
  });

  it('stores valid SubAccountSnapshot card balances, skips negatives, and emits subAccounts in PointsUpdated', async () => {
    const now = new Date('2026-12-09T12:00:00Z');
    const acct = { id: 'a2', tenantId: 't1', memberId: 'm1', provider: 'CHASE_UR', programType: 'BANK', balance: 0, pendingBalance: null, statusLevel: null, expiresAt: null, accountLast4: null };

    const tx = {
      loyaltyAccount: {
        upsert: jest.fn().mockResolvedValue(acct),
        findUnique: jest.fn().mockResolvedValue(acct),
        update: jest.fn().mockResolvedValue(acct),
      },
      subAccountSnapshot: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
      balanceSnapshot: {
        create: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = { $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
    const outbox = { enqueue: jest.fn().mockResolvedValue(true) };

    const svc = new WarehouseService(prisma as never, outbox as never);
    const res = await svc.apply(
      { tenantId: 't1', memberId: 'm1', linkId: 'l2', tier: 'AGENT', reliability: 70, now },
      [
        { provider: 'CHASE_UR', entity: 'SUB_ACCOUNT', field: 'cardBalance', value: { externalKey: 'card:1369', subType: 'CARD', label: 'Sapphire Reserve', last4: '1369', balance: 120540 }, rule: 'r1', ruleConfidence: 95, observedAt: now },
        { provider: 'CHASE_UR', entity: 'SUB_ACCOUNT', field: 'cardBalance', value: { externalKey: 'card:5923', subType: 'CARD', label: 'Freedom', last4: '5923', balance: 18102 }, rule: 'r1', ruleConfidence: 95, observedAt: now },
        { provider: 'CHASE_UR', entity: 'SUB_ACCOUNT', field: 'cardBalance', value: { externalKey: 'card:bad', subType: 'CARD', label: 'Bad Card', last4: '9999', balance: -220014 }, rule: 'r1', ruleConfidence: 95, observedAt: now },
      ],
    );

    expect(res.changes).toBe(1);
    expect(tx.subAccountSnapshot.upsert).toHaveBeenCalledTimes(2);
    expect(tx.loyaltyAccount.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ balance: 138642 }) }));
    expect(outbox.enqueue).toHaveBeenCalledWith(tx, expect.objectContaining({
      type: 'PointsUpdated',
      detail: expect.objectContaining({
        subAccounts: expect.arrayContaining([
          expect.objectContaining({ last4: '1369', balance: 120540 }),
          expect.objectContaining({ last4: '5923', balance: 18102 }),
        ]),
      }),
    }));

    // the same cards with the same balances, read again: no new snapshot and no event
    tx.loyaltyAccount.upsert.mockResolvedValue({ ...acct, balance: 120540 });
    tx.loyaltyAccount.findUnique.mockResolvedValue({ ...acct, balance: 120540 });
    tx.subAccountSnapshot.findUnique.mockResolvedValue({ label: 'Sapphire Reserve', balance: 120540, pendingBalance: null, status: 'ACTIVE' } as never);
    const again = await svc.apply({ tenantId: 't1', memberId: 'm1', linkId: 'l2', tier: 'AGENT', reliability: 70, now }, [
      { provider: 'CHASE_UR', entity: 'SUB_ACCOUNT', field: 'cardBalance', value: { externalKey: 'card:1369', subType: 'CARD', label: 'Sapphire Reserve', last4: '1369', balance: 120540 }, rule: 'r1', ruleConfidence: 95, observedAt: now },
    ]);
    expect(again.changes).toBe(0);
    expect(tx.balanceSnapshot.create).toHaveBeenCalledTimes(1);
    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
  });
});
