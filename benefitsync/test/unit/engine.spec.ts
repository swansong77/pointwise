import { DEFINITIONS } from '../../src/core/catalog';
import { appliesTo, matchDefinition } from '../../src/engine/matching';
import { nextOfferState, offerMax, offerValue, rankToAdd, vanished } from '../../src/engine/offers';
import { CardView, optimize } from '../../src/engine/optimize';
import { daysLeft, nextPeriod, periodFor, valueFor } from '../../src/engine/periods';
import { recommend } from '../../src/engine/recommend';

const D = (s: string) => new Date(`${s}T00:00:00Z`);
const iso = (p: { start: Date; end: Date }) => [p.start.toISOString().slice(0, 10), p.end.toISOString().slice(0, 10)];

describe('periods', () => {
  it('calendar schedules', () => {
    expect(iso(periodFor('MONTHLY', D('2026-01-31')))).toEqual(['2026-01-01', '2026-02-01']);
    expect(iso(periodFor('MONTHLY', D('2026-12-15')))).toEqual(['2026-12-01', '2027-01-01']);
    expect(iso(periodFor('QUARTERLY', D('2026-05-20')))).toEqual(['2026-04-01', '2026-07-01']);
    expect(iso(periodFor('QUARTERLY', D('2026-12-31')))).toEqual(['2026-10-01', '2027-01-01']);
    expect(iso(periodFor('SEMIANNUAL', D('2026-06-30')))).toEqual(['2026-01-01', '2026-07-01']);
    expect(iso(periodFor('SEMIANNUAL', D('2026-07-01')))).toEqual(['2026-07-01', '2027-01-01']);
    expect(iso(periodFor('ANNUAL', D('2026-03-03')))).toEqual(['2026-01-01', '2027-01-01']);
  });
  it('cardmember years from the anniversary, Feb 29 included', () => {
    expect(iso(periodFor('CARDMEMBER_YEAR', D('2026-05-01'), D('2023-03-15')))).toEqual(['2026-03-15', '2027-03-15']);
    expect(iso(periodFor('CARDMEMBER_YEAR', D('2026-02-01'), D('2023-03-15')))).toEqual(['2025-03-15', '2026-03-15']);
    expect(iso(periodFor('CARDMEMBER_YEAR', D('2026-03-15'), D('2023-03-15')))).toEqual(['2026-03-15', '2027-03-15']);
    expect(iso(periodFor('CARDMEMBER_YEAR', D('2027-03-01'), D('2024-02-29')))).toEqual(['2027-02-28', '2028-02-29']);
    expect(iso(periodFor('CARDMEMBER_YEAR', D('2026-05-01')))).toEqual(['2026-01-01', '2027-01-01']);
  });
  it('one-time benefits, the next period, overrides and days left', () => {
    const one = periodFor('ONE_TIME', D('2026-05-01'), D('2025-01-10'));
    expect(one.start).toEqual(D('2025-01-10'));
    expect(one.end.getUTCFullYear()).toBe(9999);
    expect(periodFor('ONE_TIME', D('2026-05-01')).start.getUTCFullYear()).toBe(1970);
    expect(nextPeriod('ONE_TIME', one)).toBeNull();
    expect(iso(nextPeriod('MONTHLY', periodFor('MONTHLY', D('2026-12-10')))!)).toEqual(['2027-01-01', '2027-02-01']);
    expect(valueFor(1500, { '12': 3500 }, periodFor('MONTHLY', D('2026-12-03')))).toBe(3500);
    expect(valueFor(1500, { '12': 3500 }, periodFor('MONTHLY', D('2026-11-03')))).toBe(1500);
    expect(valueFor(1500, null, periodFor('MONTHLY', D('2026-12-03')))).toBe(1500);
    expect(daysLeft(periodFor('MONTHLY', D('2026-11-30')), new Date('2026-11-30T10:00:00Z'))).toBe(0);
    expect(daysLeft(periodFor('MONTHLY', D('2026-11-20')), D('2026-11-20'))).toBe(10);
  });
});

describe('matching', () => {
  const defs = DEFINITIONS.filter((d) => d.product === 'AMEX_PLATINUM').map((d, i) => ({ ...d, id: String(i) }));
  it('statement credit text to the right benefit', () => {
    expect(matchDefinition('UBER EATS statement credit', defs)?.code).toBe('AMEX_PLAT_UBER');
    expect(matchDefinition('Disney+ monthly', defs)?.code).toBe('AMEX_PLAT_DIGITAL');
    expect(matchDefinition('Resy dining credit', defs)?.code).toBe('AMEX_PLAT_RESY');
    expect(matchDefinition('Walmart+', defs)?.code).toBe('AMEX_PLAT_WALMART');
    expect(matchDefinition('Corner deli', defs)).toBeNull();
    expect(matchDefinition('Uber', defs, 999_00)).toBeNull();
  });
  it('applies to a merchant or a category', () => {
    expect(appliesTo(defs[0], 'Uber', null)).toBe(true);
    expect(appliesTo(defs[0], 'Taxi', 'rideshare')).toBe(true);
    expect(appliesTo(defs[0], 'Taxi', 'groceries')).toBe(false);
  });
});

describe('offers', () => {
  const now = D('2026-11-30');
  it('value for a purchase', () => {
    expect(offerValue({ spendCents: 2000, rewardCents: 500 }, 1999)).toBe(0);
    expect(offerValue({ spendCents: 2000, rewardCents: 500 }, 2500)).toBe(500);
    expect(offerValue({ percentBp: 1000, capCents: 1500 }, 10000)).toBe(1000);
    expect(offerValue({ percentBp: 1000, capCents: 1500 }, 50000)).toBe(1500);
    expect(offerValue({ percentBp: 1000 }, 50000)).toBe(5000);
    expect(offerValue({}, 50000)).toBe(0);
    expect([offerMax({ rewardCents: 500 }), offerMax({ percentBp: 1000, capCents: 1500 }), offerMax({ percentBp: 500 }), offerMax({})]).toEqual([500, 1500, 500, 0]);
  });
  it('states only move forward; expiry and removal are final', () => {
    expect(nextOfferState(null, 'AVAILABLE', null, now)).toBe('AVAILABLE');
    expect(nextOfferState('AVAILABLE', 'ADDED', null, now)).toBe('ADDED');
    expect(nextOfferState('ADDED', 'AVAILABLE', null, now)).toBe('ADDED');
    expect(nextOfferState('USED', 'ADDED', null, now)).toBe('USED');
    expect(nextOfferState('ADDED', 'USED', D('2026-01-01'), now)).toBe('USED');
    expect(nextOfferState('ADDED', 'ADDED', D('2026-11-01'), now)).toBe('EXPIRED');
    expect(nextOfferState('EXPIRED', 'ADDED', null, now)).toBe('EXPIRED');
    expect(nextOfferState('AVAILABLE', 'REMOVED', null, now)).toBe('REMOVED');
    expect(vanished('ADDED', D('2026-11-01'), now)).toBe('REMOVED');
    expect(vanished('ADDED', D('2026-11-28'), now)).toBeNull();
    expect(vanished('USED', D('2026-01-01'), now)).toBeNull();
  });
  it('ranks what to add by value, then by expiry', () => {
    const r = rankToAdd(
      [
        { id: 'a', state: 'AVAILABLE' as const, rewardCents: 500, expiresAt: D('2026-12-20') },
        { id: 'b', state: 'AVAILABLE' as const, rewardCents: 500, expiresAt: D('2026-12-05') },
        { id: 'c', state: 'ADDED' as const, rewardCents: 900, expiresAt: null },
        { id: 'd', state: 'AVAILABLE' as const, rewardCents: 2500, expiresAt: D('2026-11-01') },
        { id: 'e', state: 'AVAILABLE' as const, capCents: 1500, percentBp: 1000, expiresAt: null },
      ],
      now,
    );
    expect(r.map((x) => x.id)).toEqual(['e', 'b', 'a']);
  });
});

const def = (code: string) => {
  const d = DEFINITIONS.find((x) => x.code === code)!;
  return { ...d, id: code };
};
const now = D('2026-11-25');
const cards: CardView[] = [
  {
    id: 'plat',
    memberId: 'm1',
    memberName: 'Alex',
    product: 'AMEX_PLATINUM',
    label: 'Amex Platinum ··1001',
    benefits: [{ instanceId: 'i-uber', definition: def('AMEX_PLAT_UBER'), remainingCents: 1500, enrolled: true, enrollmentRequired: true, periodEnd: D('2026-12-01') }],
    offers: [{ id: 'o1', merchant: 'Uber', title: 'Spend $30, get $5 back', state: 'AVAILABLE', expiresAt: D('2026-12-20'), spendCents: 3000, rewardCents: 500 }],
  },
  {
    id: 'gold',
    memberId: 'm2',
    memberName: 'Sam',
    product: 'AMEX_GOLD',
    label: 'Amex Gold ··2002',
    benefits: [
      { instanceId: 'i-gold-uber', definition: def('AMEX_GOLD_UBER'), remainingCents: 1000, enrolled: true, enrollmentRequired: true, periodEnd: D('2026-12-01') },
      { instanceId: 'i-resy', definition: def('AMEX_GOLD_RESY'), remainingCents: 5000, enrolled: false, enrollmentRequired: true, periodEnd: D('2027-01-01') },
    ],
    offers: [{ id: 'o2', merchant: 'Uber', title: 'Spend $30, get $5 back', state: 'ADDED', expiresAt: D('2026-11-28'), spendCents: 3000, rewardCents: 500 }],
  },
  { id: 'csr', memberId: 'm1', memberName: 'Alex', product: 'CHASE_SAPPHIRE_RESERVE', label: 'Sapphire Reserve', benefits: [], offers: [] },
];

describe('household optimization', () => {
  it('benefit left + added offer + points, with the reason written out', () => {
    const r = optimize({ merchant: 'Uber', category: 'rideshare', amountCents: 4000 }, cards, now);
    expect(r[0]).toMatchObject({ cardId: 'plat', benefit: { name: 'Uber Cash', cents: 1500, needsEnrollment: false }, offer: { id: 'o1', needsAdding: true } });
    expect(r[0].reason).toMatch(/^Use Alex's Amex Platinum ··1001: \$15 Uber Cash left \+ \$5 offer "Spend \$30, get \$5 back" \(add it first\) \+ 1x points/);
    expect(r[1]).toMatchObject({ cardId: 'gold', offer: { needsAdding: false } });
    expect(r.map((x) => x.cardId)).toEqual(['plat', 'gold', 'csr']);
  });
  it('earn rates decide when no benefit or offer applies; ties prefer fewer steps', () => {
    const dine = optimize({ merchant: 'Corner Bistro', category: 'dining', amountCents: 10000 }, cards, now);
    expect(dine[0].cardId).toBe('gold');
    expect(dine[0].benefit).toMatchObject({ name: 'Resy dining credit', needsEnrollment: true });
    expect(dine[0].reason).toContain('(enroll first)');
    const travel = optimize({ merchant: 'Some Airline', kind: 'TRAVEL', amountCents: 50000 }, [cards[2]], now);
    expect(travel[0].earnCents).toBe(Math.round(500 * 3 * 1.5));
    const unknown = optimize({ merchant: 'x', amountCents: 1000 }, [{ ...cards[2], product: 'UNKNOWN' }], now);
    expect(unknown[0].earnCents).toBe(10);
    const tie = optimize({ merchant: 'Uber', amountCents: 3000 }, [
      { ...cards[0], id: 'a', benefits: [], offers: [{ ...cards[0].offers[0], state: 'AVAILABLE' }] },
      { ...cards[0], id: 'b', benefits: [], offers: [{ ...cards[0].offers[0], state: 'ADDED' }] },
    ], now);
    expect(tie[0].cardId).toBe('b');
    // on one card: the bigger offer wins; at equal value the added one
    const two = optimize({ merchant: 'Uber', amountCents: 5000 }, [
      { ...cards[0], benefits: [], offers: [{ ...cards[0].offers[0], id: 'small', rewardCents: 300 }, { ...cards[0].offers[0], id: 'big-available', rewardCents: 900 }, { ...cards[0].offers[0], id: 'big-added', state: 'ADDED', rewardCents: 900 }, { ...cards[0].offers[0], id: 'too-much', spendCents: 9000 }] },
    ], now);
    expect(two[0].offer).toMatchObject({ id: 'big-added', needsAdding: false });
    // expired offers are excluded even before the daily scan transitions their state
    const expiredOnly = optimize({ merchant: 'Uber', amountCents: 5000 }, [
      { ...cards[0], benefits: [], offers: [{ ...cards[0].offers[0], state: 'ADDED', expiresAt: D('2026-11-20') }] },
    ], now);
    expect(expiredOnly[0].offer).toBeNull();
  });
});

describe('recommendations', () => {
  it('reset soon, enroll, added offer ending, offers to add', () => {
    const r = recommend(cards, now);
    expect(r.map((x) => x.kind)).toEqual(expect.arrayContaining(['USE_BEFORE_RESET', 'ENROLL', 'USE_ADDED_OFFER', 'ADD_OFFER']));
    expect(r[0].kind).toBe('USE_BEFORE_RESET');
    expect(r.find((x) => x.kind === 'USE_BEFORE_RESET')!.title).toBe("Alex: $15 Uber Cash on the Amex Platinum ··1001 resets in 5 days");
    expect(r.find((x) => x.kind === 'USE_ADDED_OFFER')!.title).toMatch(/ends in 2 days/);
    expect(recommend([cards[2]], now)).toEqual([]);
    const lastDay = recommend([{ ...cards[0], offers: [], benefits: [{ ...cards[0].benefits[0], periodEnd: new Date(now.getTime() + 86_400_000) }] }], now);
    expect(lastDay[0].title).toMatch(/resets in 0 days/);
    const used = recommend([{ ...cards[0], offers: [], benefits: [{ ...cards[0].benefits[0], remainingCents: 0 }] }], now);
    expect(used).toEqual([]);
  });
});
