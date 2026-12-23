import { join } from 'path';
import { reconcileAccountBalance } from '../../../src/domain/balance-reconciliation';
import { parseCardBalancesFromText, parseLoyaltyEmail } from '../../../src/domain/loyalty-email';
import { memberMismatch } from '../../../src/domain/loyalty-member';
import { decideUpdate } from '../../../src/domain/loyalty-provenance';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const domMod: any = require(join(__dirname, '../../../../extension-common/src/loyalty-dom'));

const CARDS: Record<string, string[]> = {
  CHASE_UR: ['Chase Sapphire Reserve', 'Ink Business Cash'],
  CITI_TYP: ['Citi Strata Premier', 'Citi Double Cash Card'],
  C1_MILES: ['Capital One Venture X', 'Capital One Spark Miles'],
  WF_REWARDS: ['Wells Fargo Autograph', 'Wells Fargo Active Cash'],
  AMEX_MR: ['American Express Gold Card', 'Amex Business Platinum'],
  BOA_POINTS: ['Bank of America Travel Rewards Visa', 'Bank of America Premium Rewards'],
  USB_REWARDS: ['US Bank Altitude Reserve', 'US Bank Altitude Go Visa'],
  BILT_POINTS: ['Bilt Mastercard', 'Bilt Palladium Card'],
  AA_AADVANTAGE: ['Citi / AAdvantage Platinum Select', 'AAdvantage Aviator Red Mastercard'],
  DL_SKYMILES: ['Delta SkyMiles Gold Card', 'Delta SkyMiles Reserve Card'],
  UA_MILEAGEPLUS: ['United Explorer Card', 'United Quest Card'],
  MAR_BONVOY: ['Marriott Bonvoy Boundless Card', 'Marriott Bonvoy Brilliant Amex'],
  HH_HONORS: ['Hilton Honors Surpass Card', 'Hilton Honors Aspire Card'],
};
const SHOPS = ['WAL-MART', 'SAMS CLUB', 'KEY FOOD', 'DELTA AIR LINES', 'UNITED AIRLINES', 'HYATT REGENCY', 'SOUTHWEST AIR', 'MARRIOTT HOTELS', 'WORLD MARKET', 'ALASKA AIR', 'Show more transaction detailsH MART', 'Recent activityTRADER JOES'];

describe('every card program: only cards are contributors', () => {
  it.each(Object.entries(CARDS))('%s', (_code, names) => {
    const good = names.map((n, i) => `${n} (...${1000 + i}) ${i + 1},500 points`);
    const bad = SHOPS.flatMap((s, i) => [`${s} (...${2000 + i}) 37 points`, `${s} ••${3000 + i} +120 pts`]);
    const text = [...good, ...bad].join('\n');
    expect(parseCardBalancesFromText(text).map((c) => c.cardName)).toEqual(names);
    for (const raw of [{ text }, { text: '', tileSnippets: [...good, ...bad] }, { text, switcherLabels: good }]) expect(domMod.parseRewardsExtraction(raw).cards.map((c: any) => c.cardName)).toEqual(names);
  });
});

describe('values other programs got wrong', () => {
  const now = new Date('2026-12-16T12:00:00Z');
  const at = (d: string) => new Date(`${d}T00:00:00Z`);

  it('a newer sync is taken although the first one was stored with more trust (Hilton)', () => {
    const cur = { value: 140000, sourceType: 'AGGREGATOR' as const, reliability: 90, observedAt: at('2026-12-01') };
    expect(decideUpdate('balance', cur, { value: 150000, sourceType: 'AGGREGATOR', reliability: 70, observedAt: at('2026-12-16') }, now)).toMatchObject({ action: 'ACCEPT', next: { value: 150000, reliability: 70 } });
    expect(decideUpdate('balance', cur, { value: 150000, sourceType: 'MANUAL', observedAt: at('2026-12-16') }, now).action).toBe('KEEP');
    expect(decideUpdate('balance', cur, { value: 1, sourceType: 'AGGREGATOR', reliability: 70, observedAt: at('2026-11-01') }, now).action).toBe('KEEP'); // older
  });

  it('a difference under 1% still sets the exact balance (Amex), unless the source is weaker', () => {
    const cur = { value: 500000, sourceType: 'MANUAL' as const, reliability: 25, observedAt: at('2026-12-04') };
    expect(decideUpdate('balance', cur, { value: 504000, sourceType: 'EXTENSION', observedAt: at('2026-12-05') }, now)).toMatchObject({ action: 'ACCEPT', next: { value: 504000 } });
    expect(decideUpdate('balance', { ...cur, sourceType: 'EMAIL', reliability: 80 }, { value: 499000, sourceType: 'MANUAL', observedAt: at('2026-12-05') }, now)).toMatchObject({ action: 'CONFIRM', next: { value: 500000 } });
  });

  it("another member's page is not saved under the chosen member (AAdvantage)", () => {
    const members = [{ id: 'a', nickname: 'Alex', relationship: 'SELF', isPrimary: true }, { id: 's', nickname: 'Sam', relationship: 'SPOUSE', isPrimary: false }] as any;
    const accounts = [{ profileId: 'a', accountLast4: null, balance: 90000 }, { profileId: 's', accountLast4: null, balance: 42000 }];
    const ask = (pageBalance: number, over = {}) => memberMismatch({ selected: members[0], members, accounts, programName: 'AAdvantage', pageBalance, ...over });
    expect(ask(42000)).toMatchObject({ memberId: 's', reason: expect.stringContaining('42,000') });
    expect(ask(90000)).toBeNull();
    expect(ask(80000)).toBeNull();
    expect(ask(42000, { detectedName: 'Alex' })).toBeNull(); // the page greets the chosen member
    expect(ask(42000, { accounts: [{ ...accounts[0], balance: 0 }, accounts[1]] })).toBeNull(); // nothing known yet
  });

  it('a "portal total" smaller than one of the cards is not a total', () => {
    const card = (balance: number) => ({ externalKey: `${balance}`, subType: 'CARD' as const, status: 'ACTIVE' as const, active: true, balance, capturedAt: now });
    const run = (reportedBalance: number) => reconcileAccountBalance({ strategy: 'ADDITIVE_CARDS', currentBalance: 0, reportedBalance, subAccounts: [card(9000), card(500)], now });
    expect(run(1200)).toMatchObject({ reportedBalance: null, reconciliationDelta: null, effectiveBalance: 9500 });
    expect(run(9400)).toMatchObject({ reportedBalance: 9400, verificationStatus: 'MISMATCH' });
  });

  it('fine print is not a certificate (Southwest), a real one is', () => {
    const cert = (d: string, t: string) => parseLoyaltyEmail(d, 'x', t, now).observations.find((o) => o.field === 'certificate');
    expect(cert('southwest.com', 'Points do not include Rapid Rewards reward flights; Rapid Rewards Companion Pass® travel; partner points except for TQPs earned on the eligible credit card; bonus points, unless specifically designated as such.')).toBeUndefined();
    expect(cert('marriott.com', 'Earn a free night award when you spend $3,000. Offer available to new cardmembers.')).toBeUndefined();
    expect(cert('southwest.com', "Congratulations, you've earned the Companion Pass! Valid through 12/31/2027.")).toBeTruthy();
    expect(cert('marriott.com', 'A free night award has been added to your account. Expires 08/10/2027. Terms and conditions apply.')).toBeTruthy();
  });
});
