import { join } from 'path';
import { looksLikeCardProduct, validateCardIdentityCandidate } from '../../../src/domain/balance-reconciliation';
import { LoyaltyIngestService } from '../../../src/loyalty/loyalty-ingest.service';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const domMod: any = require(join(__dirname, '../../../../extension-common/src/loyalty-dom'));

/** Chase glues its screen-reader text to the merchant: these were saved as cards and added to the total. */
const PURCHASES = ['Show more transaction detailsWAL-MART', 'Show more transaction detailsSAMS CLUB', 'Recent points activitySAMS CLUB', 'Show more transaction detailsKEY FOOD', 'SAMS CLUB', 'WAL-MART'];

describe('a purchase in the activity list is not a card', () => {
  it.each(PURCHASES)('%s is refused by the server and by the extension', (name) => {
    expect(validateCardIdentityCandidate(name)).toEqual({ ok: false, reason: 'MERCHANT_OR_TRANSACTION' });
    const ext = domMod.parseRewardsExtraction({ text: '', tileSnippets: [`${name} (...2222) 37 pts`, 'Chase Freedom (...4444) 3,300 pts'] });
    expect(ext.cards.map((c: any) => c.cardName)).toEqual(['Chase Freedom']);
  });

  it('a card picker label is taken off, and real cards that carry a shop name stay', () => {
    const ext = domMod.parseRewardsExtraction({ text: '', switcherLabels: ['Choose accountChase Sapphire Reserve (...1111) 90,500 pts', 'Choose account (...5555) 100 pts'] });
    expect(ext.cards.map((c: any) => c.last4)).toEqual(['1111']);
    expect(ext.cards[0].cardName).toMatch(/Chase Sapphire Reserve$/);
    for (const ok of ['Costco Anywhere Visa', 'Amazon Prime Visa', 'United Club Infinite Card', 'Chase Sapphire Preferred']) expect(validateCardIdentityCandidate(ok)).toEqual({ ok: true });
    expect(looksLikeCardProduct('KEY FOOD')).toBe(false);
    expect(looksLikeCardProduct('Card ••1234')).toBe(true);
  });

  it('the next capture drops purchases saved earlier, refuses unknown shops, and names a closed card', async () => {
    const at = new Date('2026-12-09T18:00:00Z');
    const row = (id: string, last4: string, cardName: string, balance: number, walletCardId: string | null = null) => ({ id, externalKey: `card:${last4}`, last4, cardName, balance, walletCardId, subType: 'CARD', status: 'ACTIVE', active: true, capturedAt: at });
    const rows: any[] = [row('s1', '1111', 'Chase Sapphire Reserve', 1000, 'w1'), row('s2', '2222', 'Show more transaction detailsSAMS CLUB', 37)];
    const wallet = (id: string, lastFour: string, name: string, status = 'APPROVED') => ({ id, status, profileId: 'p1', lastFour, nickname: null, sourceRef: null, cardholder: 'PRIMARY', profile: { nickname: 'Alex', firstName: null, lastName: null }, card: { name, currency: { code: 'CHASE_UR' } } });
    const prisma: any = {
      walletCard: { findMany: async () => [wallet('w1', '1111', 'Chase Sapphire Reserve'), wallet('w2', '3333', 'Chase Sapphire Preferred Card', 'CLOSED')] },
      profile: { findMany: async () => [{ nickname: 'Alex', firstName: null, lastName: null }] },
      loyaltyEvent: { create: jest.fn() },
      subAccountBalance: {
        findMany: async () => rows,
        updateMany: async ({ where, data }: any) => rows.filter((r) => (where.id ? where.id.in.includes(r.id) : r.active)).forEach((r) => Object.assign(r, data)),
        upsert: async ({ where, create, update }: any) => {
          const key = where.loyaltyAccountId_externalKey.externalKey;
          const have = rows.find((r) => r.externalKey === key);
          if (have) return Object.assign(have, update);
          rows.push({ id: key, ...create });
          return rows[rows.length - 1];
        },
      },
    };
    const svc: any = new LoyaltyIngestService(prisma);
    svc.pointsOut = async () => 0;
    const data: any = {};
    const cards = [
      { cardName: 'Chase Sapphire Reserve', last4: '1111', balance: 1000 },
      { cardName: 'Sapphire Preferred', last4: '3333', balance: 0 },
      { cardName: 'BLUE HERON', last4: '1111', balance: 40 }, // the digits are those of the card that paid
    ];
    const log = jest.fn().mockResolvedValue(true);
    await svc.applySubAccounts({ userId: 'u', programCode: 'CHASE_UR', sourceType: 'EXTENSION', evidenceHash: 'h', cards, now: at }, { id: 'a', profileId: 'p1', balance: 1037, reportedBalance: null }, 80, undefined, log, jest.fn(), { changes: [] }, data, {});
    expect(rows.find((r) => r.last4 === '2222')).toMatchObject({ active: false, status: 'ARCHIVED' });
    expect(rows.find((r) => r.last4 === '1111')).toMatchObject({ balance: 1000, active: true });
    expect(rows.find((r) => r.last4 === '3333')).toMatchObject({ walletCardId: 'w2', cardProductName: 'Chase Sapphire Preferred Card', accountHolderName: 'Alex' });
    expect(log.mock.calls.some((c) => c[4] === 'REJECTED' && /may be a purchase/.test(c[5]))).toBe(true);
    expect(data).toMatchObject({ balance: 1000, calculatedBalance: 1000 });
  });
});
