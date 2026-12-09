import {
  cardExternalKey,
  matchWalletCard,
  programSubAccountStrategy,
  reconcileAccountBalance,
  sanitizePoints,
} from '../../../src/domain/balance-reconciliation';
import { parseCardBalancesFromText, parseLoyaltyText, programByCode } from '../../../src/domain/loyalty-email';

describe('balance reconciliation and negative guards', () => {
  const now = new Date('2026-12-09T12:00:00Z');

  it('calculates SUM(active cards) and marks MATCHED when all Chase cards match reported total', () => {
    const cards = [
      { externalKey: 'card:1369', subType: 'CARD' as const, status: 'ACTIVE' as const, active: true, balance: 120540, capturedAt: now },
      { externalKey: 'card:5923', subType: 'CARD' as const, status: 'ACTIVE' as const, active: true, balance: 18102, capturedAt: now },
      { externalKey: 'card:3812', subType: 'CARD' as const, status: 'ACTIVE' as const, active: true, balance: 12338, capturedAt: now },
      { externalKey: 'card:0573', subType: 'CARD' as const, status: 'ACTIVE' as const, active: true, balance: 50214, capturedAt: now },
      { externalKey: 'card:0748', subType: 'CARD' as const, status: 'ACTIVE' as const, active: true, balance: 19820, capturedAt: now },
    ];
    const rec = reconcileAccountBalance({
      strategy: programSubAccountStrategy('CHASE_UR'),
      currentBalance: 0,
      reportedBalance: 221014,
      subAccounts: cards,
      expectedCardCount: 5,
      now,
    });
    expect(rec.calculatedBalance).toBe(221014);
    expect(rec.reportedBalance).toBe(221014);
    expect(rec.reconciliationDelta).toBe(0);
    expect(rec.verificationStatus).toBe('MATCHED');
    expect(rec.effectiveBalance).toBe(221014);
  });

  it('uses calculated total as primary balance on MISMATCH while surfacing reconciliationDelta', () => {
    const cards = [
      { externalKey: 'card:1369', subType: 'CARD' as const, status: 'ACTIVE' as const, active: true, balance: 120540, capturedAt: now },
      { externalKey: 'card:5923', subType: 'CARD' as const, status: 'ACTIVE' as const, active: true, balance: 18102, capturedAt: now },
    ];
    const rec = reconcileAccountBalance({
      strategy: 'ADDITIVE_CARDS',
      currentBalance: 140000,
      reportedBalance: 140000,
      subAccounts: cards,
      expectedCardCount: 2,
      now,
    });
    expect(rec.calculatedBalance).toBe(138642);
    expect(rec.reportedBalance).toBe(140000);
    expect(rec.reconciliationDelta).toBe(-1358);
    expect(rec.verificationStatus).toBe('MISMATCH');
    expect(rec.effectiveBalance).toBe(138642);
  });

  it('marks PARTIAL and preserves higher reported total when some cards are missing or uncaptured', () => {
    const rec = reconcileAccountBalance({
      strategy: 'ADDITIVE_CARDS',
      currentBalance: 221014,
      reportedBalance: 221014,
      subAccounts: [{ externalKey: 'card:5923', subType: 'CARD', status: 'ACTIVE', active: true, balance: 18102, capturedAt: now }],
      expectedCardCount: 5,
      now,
    });
    expect(rec.verificationStatus).toBe('PARTIAL');
    expect(rec.calculatedBalance).toBe(18102);
    expect(rec.effectiveBalance).toBe(221014);
  });

  it('keeps shared-pool ecosystems (Amex MR, Bilt) on parent balance without double-summing cards', () => {
    expect(programSubAccountStrategy('AMEX_MR')).toBe('SHARED_POOL_ASSOCIATED');
    expect(programSubAccountStrategy('BILT_POINTS')).toBe('SHARED_POOL_ASSOCIATED');
    const rec = reconcileAccountBalance({
      strategy: programSubAccountStrategy('AMEX_MR'),
      currentBalance: 185000,
      reportedBalance: 185000,
      subAccounts: [{ externalKey: 'card:1008', subType: 'CARD', status: 'ACTIVE', active: true, balance: 0, capturedAt: now }],
      expectedCardCount: 2,
      now,
    });
    expect(rec.verificationStatus).toBe('MATCHED');
    expect(rec.effectiveBalance).toBe(185000);
    expect(rec.calculatedBalance).toBeNull();
  });

  it('rejects negative balances and isolates household / AU / business wallet cards', () => {
    expect(sanitizePoints(-220014)).toBeNull();
    expect(sanitizePoints(NaN)).toBeNull();
    expect(sanitizePoints(221014)).toBe(221014);
    expect(cardExternalKey('Chase Freedom', '•••• 5923')).toBe('card:5923');

    const wallet = [
      { id: 'w1', profileId: 'alex', lastFour: '5923', nickname: 'Chase Freedom (Alex)', cardholder: 'PRIMARY', cardName: 'Chase Freedom' },
      { id: 'w2', profileId: 'sam', lastFour: '3812', nickname: 'Chase Freedom (AU)', cardholder: 'AUTHORIZED_USER', cardName: 'Chase Freedom' },
      { id: 'w3', profileId: 'alex', lastFour: '0573', nickname: 'Ink Business Unlimited', cardholder: 'PRIMARY', cardName: 'Ink Business Unlimited' },
    ];
    expect(matchWalletCard(wallet, 'Chase Freedom', '3812', 'alex')?.id).toBe('w1');
    expect(matchWalletCard(wallet, 'Ink Business Unlimited', '0573', 'alex')?.id).toBe('w3');
    expect(matchWalletCard(wallet, 'Chase Freedom', '3812', 'sam')?.id).toBe('w2');
  });

  it('rejects negative numbers and dollar balances in loyalty-email parsing while reading WF/Bilt and multi-card lines', () => {
    const chase = programByCode('CHASE_UR')!;
    const badText = 'Current balance: $1,234.56\nUltimate Rewards points -220,014';
    const parsedBad = parseLoyaltyText(chase, '', badText, now);
    expect(parsedBad.observations.find((o) => o.field === 'balance')).toBeUndefined();

    const cardsText = [
      'Total available points: 221,014',
      'Chase Sapphire Reserve (...1369) 120,540 pts',
      'Chase Freedom (...5923) 18,102 pts',
      'Ink Business Preferred ••0748 19,820 points',
    ].join('\n');
    const cards = parseCardBalancesFromText(cardsText);
    expect(cards).toEqual([
      { cardName: 'Chase Sapphire Reserve', last4: '1369', balance: 120540 },
      { cardName: 'Chase Freedom', last4: '5923', balance: 18102 },
      { cardName: 'Ink Business Preferred', last4: '0748', balance: 19820 },
    ]);

    const wf = parseLoyaltyText(programByCode('WF_REWARDS')!, '', 'Wells Fargo Rewards: 45,200 points', now);
    expect(wf.observations.find((o) => o.field === 'balance')?.value).toBe(45200);
    const bilt = parseLoyaltyText(programByCode('BILT_POINTS')!, '', 'Bilt Points 88,400', now);
    expect(bilt.observations.find((o) => o.field === 'balance')?.value).toBe(88400);
  });
});
