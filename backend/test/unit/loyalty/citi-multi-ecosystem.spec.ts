import { canonicalProgramCode, resolveCardEcosystem } from '../../../src/domain/balance-reconciliation';
import { parseCardBalancesFromText } from '../../../src/domain/loyalty-email';
import { ALIASES } from '../../../src/domain/program-catalog';
import { LoyaltyIngestController } from '../../../src/loyalty/loyalty-automation.module';
import { LoyaltyIngestService } from '../../../src/loyalty/loyalty-ingest.service';

describe('OPP-CITI-TYP-001: Citi mixed-ecosystem card routing, balance reconciliation & override', () => {
  it('routes ThankYou cards to CITI_TYP and AAdvantage cards to AA_AADVANTAGE generically', () => {
    expect(canonicalProgramCode('AA_MILES', ALIASES)).toBe('AA_AADVANTAGE');

    const strata = resolveCardEcosystem({
      inferredProgramCode: 'CITI_TYP',
      walletCurrencyCode: 'CITI_TYP',
      fallbackProgramCode: 'CITI_TYP',
      aliases: ALIASES,
    });
    const diamondUpgraded = resolveCardEcosystem({
      inferredProgramCode: 'CITI_TYP',
      walletCurrencyCode: null,
      fallbackProgramCode: 'CITI_TYP',
      aliases: ALIASES,
    });
    const aaFromLabel = resolveCardEcosystem({
      inferredProgramCode: 'AA_AADVANTAGE',
      walletCurrencyCode: null,
      fallbackProgramCode: 'CITI_TYP',
      aliases: ALIASES,
    });
    const aaFromWalletAlias = resolveCardEcosystem({
      inferredProgramCode: null,
      walletCurrencyCode: 'AA_MILES',
      fallbackProgramCode: 'CITI_TYP',
      aliases: ALIASES,
    });

    expect(strata).toBe('CITI_TYP');
    expect(diamondUpgraded).toBe('CITI_TYP');
    expect(aaFromLabel).toBe('AA_AADVANTAGE');
    expect(aaFromWalletAlias).toBe('AA_AADVANTAGE');
  });

  it('extracts Citi ThankYou & AAdvantage cards from text with inferredProgramCode', () => {
    const parsed = parseCardBalancesFromText([
      'Citi Strata Premier Card ••6607 25,136 ThankYou Points',
      'Citi / AAdvantage Platinum Select ••7004 123,575 AAdvantage Miles',
      'Citi Diamond Preferred ••8976 1,947 ThankYou Points',
    ].join('\n'));
    expect(parsed).toEqual([
      { cardName: 'Citi Strata Premier Card', last4: '6607', balance: 25136, rewardUnit: 'points', inferredProgramCode: 'CITI_TYP' },
      { cardName: 'Citi / AAdvantage Platinum Select', last4: '7004', balance: 123575, rewardUnit: 'miles', inferredProgramCode: 'AA_AADVANTAGE' },
      { cardName: 'Citi Diamond Preferred', last4: '8976', balance: 1947, rewardUnit: 'points', inferredProgramCode: 'CITI_TYP' },
    ]);
  });

  it('partitions Citi portal snapshot across CITI_TYP (27,083) and AA_AADVANTAGE (123,575) without mixing', async () => {
    const userId = '11111111-1111-4111-8111-111111111111';
    const memberId = '33333333-3333-4333-8333-333333333333';
    const typAcctId = '44444444-4444-4444-8444-444444444444';
    const aaAcctId = '55555555-5555-4555-8555-555555555555';

    const subsStore = new Map<string, any>();
    const accountsStore: Record<string, any> = {
      [typAcctId]: {
        id: typAcctId,
        userId,
        profileId: memberId,
        programCode: 'CITI_TYP',
        programId: null,
        currencyId: 'cur-typ',
        balance: 0,
        reportedBalance: null,
        calculatedBalance: null,
        reconciliationDelta: null,
        verificationStatus: 'UNVERIFIED',
        provenance: {},
        updatedAt: new Date(),
        createdAt: new Date(),
        balanceObservedAt: null,
        lastActivityAt: null,
        emailUpdates: true,
        program: null,
        currency: { name: 'Citi ThankYou Rewards' },
      },
      [aaAcctId]: {
        id: aaAcctId,
        userId,
        profileId: memberId,
        programCode: 'AA_AADVANTAGE',
        programId: 'prog-aa',
        currencyId: null,
        balance: 0,
        reportedBalance: null,
        calculatedBalance: null,
        reconciliationDelta: null,
        verificationStatus: 'UNVERIFIED',
        provenance: {},
        updatedAt: new Date(),
        createdAt: new Date(),
        balanceObservedAt: null,
        lastActivityAt: null,
        emailUpdates: true,
        program: { name: 'American Airlines AAdvantage', kind: 'AIRLINE' },
        currency: null,
      },
    };

    const walletRows = [
      { id: 'wc-strata', profileId: memberId, lastFour: '6607', nickname: null, cardholder: 'PRIMARY', card: { name: 'Citi Strata Premier Card', currency: { code: 'CITI_TYP' } } },
      { id: 'wc-aa', profileId: memberId, lastFour: '7004', nickname: null, cardholder: 'PRIMARY', card: { name: 'Citi / AAdvantage Platinum Select Card', currency: { code: 'AA_MILES' } } },
      { id: 'wc-diamond', profileId: memberId, lastFour: '8976', nickname: null, cardholder: 'PRIMARY', card: { name: 'Citi Diamond Preferred Card', currency: null } },
    ];

    const prisma: any = {
      walletCard: {
        findMany: jest.fn(async () => walletRows),
      },
      loyaltyAccount: {
        findMany: jest.fn(async ({ where }: any) => {
          const codes: string[] = where.OR.flatMap((x: any) => x.program?.code?.in ?? x.currency?.code?.in ?? []);
          return Object.values(accountsStore).filter((a: any) => codes.includes(a.programCode) || (codes.includes('AA_AADVANTAGE') && a.programCode === 'AA_AADVANTAGE'));
        }),
        findFirst: jest.fn(async ({ where }: any) => accountsStore[where.id] ?? null),
        update: jest.fn(async ({ where, data }: any) => {
          accountsStore[where.id] = { ...accountsStore[where.id], ...data };
          return accountsStore[where.id];
        }),
      },
      subAccountBalance: {
        count: jest.fn(async ({ where }: any) => [...subsStore.values()].filter((s) => s.loyaltyAccountId === where.loyaltyAccountId && s.active).length),
        upsert: jest.fn(async ({ where, create, update }: any) => {
          const k = `${where.loyaltyAccountId_externalKey.loyaltyAccountId}|${where.loyaltyAccountId_externalKey.externalKey}`;
          const next = subsStore.has(k) ? { ...subsStore.get(k), ...update } : { id: `sub-${k}`, ...create };
          subsStore.set(k, next);
          return next;
        }),
        findMany: jest.fn(async ({ where }: any) => [...subsStore.values()].filter((s) => s.loyaltyAccountId === where.loyaltyAccountId)),
        updateMany: jest.fn(async ({ where, data }: any) => {
          for (const [k, v] of subsStore.entries()) {
            if (v.loyaltyAccountId === where.loyaltyAccountId) subsStore.set(k, { ...v, ...data });
          }
          return { count: 1 };
        }),
      },
      loyaltySyncRun: { create: jest.fn(async () => ({ id: 'run-1' })), update: jest.fn(async () => ({})) },
      loyaltyObservation: { create: jest.fn(async () => ({})), updateMany: jest.fn(async () => ({ count: 0 })) },
      loyaltyEvent: { create: jest.fn(async () => ({})), aggregate: jest.fn(async () => ({ _sum: { points: 0 } })) },
    };

    const ingest = new LoyaltyIngestService(prisma);
    const auto: any = {
      accountInHousehold: jest.fn(async () => null),
      memberAndAccounts: jest.fn(async () => ({
        member: { id: memberId, nickname: 'Alex', isPrimary: true },
        members: [{ id: memberId, nickname: 'Alex', isPrimary: true }],
        accounts: [],
      })),
    };
    const tokens: any = { verify: jest.fn(async () => userId) };
    const ctrl = new LoyaltyIngestController(ingest, auto, tokens, {} as never);

    const res: any = await ctrl.snapshot('Bearer pw_pat_ok', {
      program: 'CITI_TYP',
      householdMemberId: memberId,
      text: 'Citi Strata Premier ••6607 25,136 ThankYou Points\nCiti / AAdvantage Platinum Select ••7004 123,575 AAdvantage Miles\nCiti Diamond Preferred ••8976 1,947 ThankYou Points',
      cards: [
        { cardName: 'Citi Strata Premier Card', last4: '6607', balance: 25136, rewardUnit: 'points', inferredProgramCode: 'CITI_TYP' },
        { cardName: 'Citi / AAdvantage Platinum Select', last4: '7004', balance: 123575, rewardUnit: 'miles', inferredProgramCode: 'AA_AADVANTAGE' },
        { cardName: 'Citi Diamond Preferred', last4: '8976', balance: 1947, rewardUnit: 'points', inferredProgramCode: 'CITI_TYP' },
      ],
    });

    expect(res.accepted).toBe(true);
    expect(res.conflicts).toBe(0);
    expect(res.unmatched).toBeNull();
    // CITI_TYP gets only Strata Premier (25,136) + Diamond Preferred (1,947) = 27,083
    expect(accountsStore[typAcctId].balance).toBe(27083);
    expect(accountsStore[typAcctId].calculatedBalance).toBe(27083);
    // AA_AADVANTAGE gets only AAdvantage Platinum Select = 123,575
    expect(accountsStore[aaAcctId].balance).toBe(123575);
    expect(accountsStore[aaAcctId].calculatedBalance).toBe(123575);
    expect(res.ecosystemBreakdown).toEqual([
      { programCode: 'CITI_TYP', accountId: typAcctId, cardsUpdated: 2, calculatedBalance: 27083, verificationStatus: 'MATCHED', unmatched: null },
      { programCode: 'AA_AADVANTAGE', accountId: aaAcctId, cardsUpdated: 1, calculatedBalance: 123575, verificationStatus: 'MATCHED', unmatched: null },
    ]);
  });

  it('resolves email-vs-extension conflict cleanly when confirmOverride is passed', async () => {
    const userId = '11111111-1111-4111-8111-111111111111';
    const acctId = '44444444-4444-4444-8444-444444444444';
    const acct: any = {
      id: acctId,
      userId,
      profileId: 'prof-1',
      programCode: 'AA_AADVANTAGE',
      programId: 'prog-aa',
      currencyId: null,
      balance: 100000,
      reportedBalance: null,
      provenance: { balance: { sourceType: 'EMAIL', reliability: 80, observedAt: new Date('2026-12-08T12:00:00Z').toISOString(), verification: 'UNVERIFIED' } },
      updatedAt: new Date(),
      createdAt: new Date(),
      balanceObservedAt: new Date('2026-12-08T12:00:00Z'),
      lastActivityAt: null,
      emailUpdates: true,
      program: { name: 'American Airlines AAdvantage', kind: 'AIRLINE' },
      currency: null,
    };
    const obsUpdateMany = jest.fn(async () => ({ count: 1 }));
    const prisma: any = {
      walletCard: { findMany: jest.fn(async () => []) },
      loyaltyAccount: {
        findMany: jest.fn(async () => [acct]),
        update: jest.fn(async ({ data }: any) => Object.assign(acct, data)),
      },
      subAccountBalance: { count: jest.fn(async () => 0) },
      loyaltySyncRun: { create: jest.fn(async () => ({ id: 'run-1' })), update: jest.fn(async () => ({})) },
      loyaltyObservation: { create: jest.fn(async () => ({})), updateMany: obsUpdateMany },
      loyaltyEvent: { create: jest.fn(async () => ({})), aggregate: jest.fn(async () => ({ _sum: { points: 0 } })) },
    };
    const ingest = new LoyaltyIngestService(prisma);
    const ctrl = new LoyaltyIngestController(ingest, { accountInHousehold: jest.fn(async () => null) } as never, { verify: jest.fn(async () => userId) } as never, {} as never);

    // Without confirmOverride: triggers provenance CONFLICT + detailed pendingConflicts
    const first: any = await ctrl.snapshot('Bearer pw_pat_ok', {
      program: 'AA_AADVANTAGE',
      text: 'American Airlines AAdvantage balance: 123,575 miles',
    });
    expect(first.conflicts).toBe(1);
    expect(first.pendingConflicts).toHaveLength(1);

    // With confirmOverride: applies live reading cleanly and clears open conflict observations
    const second: any = await ctrl.snapshot('Bearer pw_pat_ok', {
      program: 'AA_AADVANTAGE',
      text: 'American Airlines AAdvantage balance: 123,575 miles',
      confirmOverride: true,
    });
    expect(second.conflicts).toBe(0);
    expect(second.applied).toBeGreaterThanOrEqual(1);
    expect(acct.balance).toBe(123575);
    expect(obsUpdateMany).toHaveBeenCalled();
  });
});
