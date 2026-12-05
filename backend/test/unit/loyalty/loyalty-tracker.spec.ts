import { bandFor, bucketFor, buildExpiryDashboard, expiryPriority, expirySuggestion } from '../../../src/domain/loyalty-expiry-dashboard';
import { buildLoyaltySummary } from '../../../src/domain/loyalty-summary';
import { planRedemption, regionFor, PlanAccount } from '../../../src/domain/redemption-plan';
import { feeSavedEvents, preservedEvents, valueCreated } from '../../../src/domain/value-created';
import { cashbackItems, certificateUseItems, transferItems, travelCreditItems } from '../../../src/domain/cos-extra';
import { certState, certValueCents, isLive } from '../../../src/domain/loyalty-assets';

const NOW = new Date('2026-11-29T12:00:00Z');
const inDays = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const d = (s: string) => new Date(`${s}T00:00:00Z`);

describe('expiration dashboard', () => {
  it('bands and buckets by days left', () => {
    expect([bandFor(-1), bandFor(0), bandFor(29), bandFor(30), bandFor(90), bandFor(91), bandFor(180), bandFor(181), bandFor(null)]).toEqual(['EXPIRED', 'RED', 'RED', 'ORANGE', 'ORANGE', 'YELLOW', 'YELLOW', 'GREEN', 'GREEN']);
    expect([bucketFor(-3), bucketFor(0), bucketFor(30), bucketFor(31), bucketFor(60), bucketFor(90), bucketFor(180), bucketFor(181)]).toEqual(['PAST', 'D30', 'D30', 'D60', 'D60', 'D90', 'D180', 'LATER']);
  });

  it('scores urgency by time first, value second', () => {
    expect(expiryPriority(-1, 100_000)).toEqual({ score: 0, level: 'LOW' });
    expect(expiryPriority(3, 50_000).level).toBe('HIGH');
    expect(expiryPriority(45, 2_000).level).toBe('MEDIUM');
    expect(expiryPriority(300, 100).level).toBe('LOW');
    expect(expiryPriority(10, 100_000).score).toBeGreaterThan(expiryPriority(10, 1_000).score);
    expect(expirySuggestion('POINTS', null)).toMatch(/reset/);
    expect(expirySuggestion('CERTIFICATE', 'COMPANION')).toMatch(/companion/);
    expect(expirySuggestion('CERTIFICATE', 'UPGRADE')).toMatch(/upcoming/);
    expect(expirySuggestion('CERTIFICATE', 'FREE_NIGHT')).toMatch(/stay/);
    expect(expirySuggestion('TRAVEL_CREDIT', 'TRAVEL_CREDIT')).toMatch(/flight/);
    expect(expirySuggestion('STATUS', null)).toMatch(/requalify/);
    expect(expirySuggestion('CASHBACK', null)).toMatch(/payout/);
  });

  it('collects points, certificates, travel credits, status and cash back', () => {
    const live = { effectiveStatus: 'AVAILABLE' };
    const dash = buildExpiryDashboard(
      {
        accounts: [
          { id: 'a1', programName: 'AAdvantage', member: 'Alex', unit: 'miles', balance: 40_000, centsPerPoint: 1.5, prediction: { expiresAt: inDays(20), atRiskPoints: 40_000 } },
          { id: 'a2', programName: 'Starbucks', member: 'Sam', unit: 'points', balance: 300, centsPerPoint: 3, prediction: { expiresAt: null, atRiskPoints: 0, tranches: [{ date: inDays(10), points: 100 }, { date: inDays(70), points: 200 }] } },
          { id: 'a3', programName: 'Closed', member: 'Sam', unit: 'points', balance: 999, centsPerPoint: 1, active: false, prediction: { expiresAt: inDays(5), atRiskPoints: 999 } },
          { id: 'a4', programName: 'Empty', member: 'Sam', unit: 'points', balance: 0, centsPerPoint: 1, prediction: { expiresAt: inDays(5), atRiskPoints: 0 } },
        ],
        certificates: [
          { id: 'c1', category: 'FREE_NIGHT', name: 'Hilton Free Night', program: 'Hilton', member: 'Alex', quantity: 2, potentialValueCents: 30_000, expiresAt: inDays(45), view: live },
          { id: 'c2', category: 'TRAVEL_CREDIT', name: 'TravelBank', program: null, member: 'Sam', quantity: 1, potentialValueCents: 0, valueCents: 12_500, expiresAt: inDays(100), view: { effectiveStatus: 'RESERVED' } },
          { id: 'c3', category: 'COMPANION', name: 'Companion', program: 'Alaska', member: 'Sam', quantity: 1, potentialValueCents: 20_000, expiresAt: inDays(-3), view: { effectiveStatus: 'EXPIRED' } },
          { id: 'c4', category: 'UPGRADE', name: 'Used one', program: null, member: 'Sam', quantity: 1, potentialValueCents: 1, expiresAt: inDays(3), view: { effectiveStatus: 'USED' } },
          { id: 'c5', category: 'FREE_NIGHT', name: 'No date', program: null, member: 'Sam', quantity: 1, potentialValueCents: 1, expiresAt: null, view: live },
          { id: 'c6', category: 'FREE_NIGHT', name: 'Later', program: null, member: 'Sam', quantity: 1, potentialValueCents: 1, expiresAt: inDays(400), view: live },
        ],
        statuses: [
          { id: 's1', program: 'Hyatt', level: 'Globalist', member: 'Alex', expiresAt: inDays(150), valueCents: 150_000, current: true },
          { id: 's2', program: 'Delta', level: 'Diamond', member: 'Sam', expiresAt: inDays(10), valueCents: 1, current: true, lifetime: true },
          { id: 's3', program: 'Old', level: 'Gold', member: 'Sam', expiresAt: inDays(10), valueCents: 1, current: false },
        ],
        cashback: [
          { id: 'k1', site: 'Rakuten', member: 'Alex', balanceCents: 4_000, pendingCents: 0, expiresAt: inDays(25) },
          { id: 'k2', site: 'Empty', member: 'Alex', balanceCents: 0, pendingCents: 0, expiresAt: inDays(25) },
        ],
      },
      NOW,
    );
    expect(dash.points.map((p) => [p.refId, p.balance, p.daysLeft, p.band])).toEqual([['a2', 100, 10, 'RED'], ['a1', 40_000, 20, 'RED'], ['a2', 200, 70, 'ORANGE']]);
    expect(dash.certificates.D60.map((c) => [c.label, c.valueCents])).toEqual([['Hilton Free Night ×2', 60_000]]);
    expect(dash.certificates.D180.map((c) => [c.type, c.valueCents])).toEqual([['TRAVEL_CREDIT', 12_500]]);
    expect(dash.certificates.D30).toEqual([]);
    expect(dash.statuses.map((s) => s.refId)).toEqual(['s1']);
    expect(dash.cashback.map((s) => s.refId)).toEqual(['k1']);
    expect(dash.all[dash.all.length - 1]).toMatchObject({ refId: 'c3', band: 'EXPIRED', bucket: 'PAST' });
    expect(dash.totals.D30).toEqual({ count: 3, valueCents: 300 + 60_000 + 4_000 });
    expect(dash.totals.LATER.count).toBe(1);
    expect(dash.atRiskCents).toBe(300 + 60_000 + 4_000 + 600 + 60_000 + 12_500 + 150_000);
    expect(dash.all[0].priority.level).toBe('MEDIUM');
  });
});

describe('certificates with a cash value and a reservation', () => {
  it('values travel credits by cash value and treats reserved as live', () => {
    expect(certValueCents({ potentialValueCents: 100, valueCents: 2_500, quantity: 2 })).toBe(5_000);
    expect(certValueCents({ potentialValueCents: 100, valueCents: null, quantity: 0 })).toBe(100);
    const reserved = certState({ status: 'RESERVED', expiresAt: inDays(20) }, NOW);
    expect(reserved).toMatchObject({ state: 'EXPIRING', effectiveStatus: 'RESERVED' });
    expect(isLive(reserved)).toBe(true);
    expect(isLive(certState({ status: 'RESERVED', expiresAt: inDays(-1) }, NOW))).toBe(false);
  });
});

describe('household loyalty summary', () => {
  it('totals bank, airline, hotel and other programs, certificates, program credits and cash back, by member', () => {
    const s = buildLoyaltySummary(
      [
        { program: 'Amex Membership Rewards', code: 'AMEX_MR', kind: 'OTHER', isBank: true, member: 'Alex', balance: 100_000, unit: 'points', valueCents: 200_000 },
        { program: 'Amex Membership Rewards', code: 'AMEX_MR', kind: 'OTHER', isBank: true, member: 'Sam', balance: 50_000, unit: 'points', valueCents: 100_000 },
        { program: 'Chase Ultimate Rewards', code: 'CHASE_UR', kind: 'OTHER', isBank: true, member: 'Alex', balance: 10_000, unit: 'points', valueCents: 20_000 },
        { program: 'Hilton Honors', code: 'HH_HONORS', kind: 'HOTEL', isBank: false, member: 'Alex', balance: 300_000, unit: 'points', valueCents: 150_000 },
        { program: 'AAdvantage', code: 'AA_AADVANTAGE', kind: 'AIRLINE', isBank: false, member: 'Sam', balance: 80_000, unit: 'miles', valueCents: 120_000 },
        { program: 'Corner Bakery', code: null, kind: 'DINING', isBank: false, member: 'Jo', balance: 10, unit: 'points', valueCents: 10 },
        { program: 'Corner Bakery', code: null, kind: 'DINING', isBank: false, member: 'Jo', balance: 5, unit: 'points', valueCents: 5 },
      ],
      [
        { category: 'FREE_NIGHT', member: 'Alex', quantity: 2, valueCents: 60_000 },
        { category: 'TRAVEL_CREDIT', member: 'Sam', quantity: 1, valueCents: 12_500, program: 'United MileagePlus' },
        { category: 'TRAVEL_CREDIT', member: 'Sam', quantity: 1, valueCents: 5_000, program: 'United MileagePlus' },
        { category: 'TRAVEL_CREDIT', member: 'Alex', quantity: 1, valueCents: 16_298, program: 'Southwest Rapid Rewards' },
      ],
      [{ site: 'Rakuten', member: 'Sam', balanceCents: 4_000, pendingCents: 1_000 }],
    );
    expect(s.bank.map((b) => [b.code, b.points, b.members.map((m) => m.member)])).toEqual([['AMEX_MR', 150_000, ['Alex', 'Sam']], ['CHASE_UR', 10_000, ['Alex']]]);
    expect(s.hotels.map((h) => h.code)).toEqual(['HH_HONORS']);
    expect(s.airlines.map((a) => a.code)).toEqual(['AA_AADVANTAGE']);
    expect(s.other).toEqual([expect.objectContaining({ program: 'Corner Bakery', points: 15, members: [{ member: 'Jo', points: 15, valueCents: 15 }] })]);
    // program credits are their own line, never certificates
    expect(s.certificates).toMatchObject({ count: 2, valueCents: 60_000, estimatedCents: 0, unvaluedCount: 0, byCategory: [{ category: 'FREE_NIGHT', count: 2, valueCents: 60_000, estimatedCents: 0, unvaluedCount: 0 }] });
    expect(s.credits).toEqual({ count: 3, valueCents: 33_798, byProgram: [{ program: 'United MileagePlus', count: 2, valueCents: 17_500 }, { program: 'Southwest Rapid Rewards', count: 1, valueCents: 16_298 }] });
    expect(s.cashback).toMatchObject({ balanceCents: 4_000, pendingCents: 1_000 });
    expect(s.totals).toEqual({ bankCents: 320_000, airlinesCents: 120_000, hotelsCents: 150_000, otherCents: 15, certificatesCents: 60_000, creditsCents: 33_798, cashbackCents: 5_000, totalCents: 688_813 });
    expect(s.byMember[0]).toMatchObject({ member: 'Alex', pointsValueCents: 370_000, creditsCents: 16_298, totalCents: 200_000 + 20_000 + 150_000 + 60_000 + 16_298 });
    expect(s.byMember.find((m) => m.member === 'Sam')).toMatchObject({ cashbackCents: 5_000, certificatesValueCents: 0, creditsCents: 17_500 });
  });
});

describe('household loyalty summary: certificates with and without a value', () => {
  // the tracker as members often fill it: no Estimated Value, Status left blank (read as Available)
  const s = buildLoyaltySummary(
    [
      { program: 'Hilton Honors', code: 'HH_HONORS', kind: 'HOTEL', isBank: false, member: 'Alex', balance: 100_000, unit: 'points', valueCents: 50_000 },
      { program: 'Corner Bakery', code: null, kind: 'DINING', isBank: false, member: 'Sam', balance: 5_392, unit: 'points', valueCents: 5_392 },
    ],
    [
      { category: 'FREE_NIGHT', member: 'Alex', quantity: 1, valueCents: 24_000, basis: 'ESTIMATED', program: 'IHG One Rewards' },
      { category: 'FREE_NIGHT', member: 'Alex', quantity: 1, valueCents: 0, basis: 'NONE', program: 'Hilton Honors' },
      { category: 'FREE_NIGHT', member: 'Sam', quantity: 1, valueCents: 30_000, basis: 'ENTERED', program: 'Marriott Bonvoy' },
      { category: 'OTHER', member: 'Sam', quantity: 4, valueCents: 0, basis: 'NONE', program: 'American Airlines AAdvantage' },
      { category: 'TRAVEL_CREDIT', member: 'Sam', quantity: 1, valueCents: 2_500, basis: 'ENTERED', program: 'Southwest Rapid Rewards' },
    ],
    [{ site: 'Rakuten', member: 'Sam', balanceCents: 1_000, pendingCents: 500 }],
  );

  it('counts every live certificate, valued or not, and says which have no value yet', () => {
    expect(s.certificates).toMatchObject({ count: 7, valueCents: 54_000, estimatedCents: 24_000, unvaluedCount: 5 });
    expect(s.byMember.find((m) => m.member === 'Alex')).toMatchObject({ certificatesCount: 2, certificatesUnvalued: 1, certificatesValueCents: 24_000 });
    expect(s.byMember.find((m) => m.member === 'Sam')).toMatchObject({ certificatesCount: 5, certificatesUnvalued: 4, certificatesValueCents: 30_000 });
  });

  it('Everything is every line, including other programs, and equals the members added up', () => {
    const t = s.totals;
    expect(t.totalCents).toBe(t.bankCents + t.airlinesCents + t.hotelsCents + t.otherCents + t.certificatesCents + t.creditsCents + t.cashbackCents);
    expect(t.otherCents).toBe(5_392);
    expect(s.byMember.reduce((n, m) => n + m.totalCents, 0)).toBe(t.totalCents);
  });
});

describe('redemption plan', () => {
  const acct = (o: Partial<PlanAccount>): PlanAccount => ({ id: 'x', member: 'Alex', program: 'P', code: null, kind: 'OTHER', isBank: false, balance: 0, centsPerPoint: 1, daysLeft: null, ...o });

  it('guesses the region from the destination', () => {
    expect(regionFor('Maui, Hawaii')).toBe('SHORT_INTERNATIONAL');
    expect(regionFor('Cancun')).toBe('SHORT_INTERNATIONAL');
    expect(regionFor('Tokyo')).toBe('LONG_HAUL');
    expect(regionFor('Denver')).toBe('DOMESTIC');
  });

  it('uses expiring certificates first, then hotel points, then a transfer for the flights, then credits and cash back', () => {
    const p = planRedemption(
      { destination: 'Hawaii', nights: 7, travelers: 4 },
      {
        accounts: [
          acct({ id: 'hh', program: 'Hilton Honors', code: 'HH_HONORS', kind: 'HOTEL', balance: 410_000, daysLeft: 400 }),
          acct({ id: 'mr', member: 'Sam', program: 'Amex Membership Rewards', code: 'AMEX_MR', isBank: true, balance: 500_000 }),
          acct({ id: 'aa', program: 'AAdvantage', code: 'AA_AADVANTAGE', kind: 'AIRLINE', balance: 10_000 }),
        ],
        certificates: [
          { id: 'fn2', member: 'Alex', name: 'Marriott 35K Free Night', program: 'Marriott', category: 'FREE_NIGHT', daysLeft: 200, valueCents: 25_000, quantity: 1 },
          { id: 'fn1', member: 'Sam', name: 'Aspire Free Night', program: 'Hilton', category: 'FREE_NIGHT', daysLeft: 40, valueCents: 50_000, quantity: 1 },
          { id: 'tb', member: 'Sam', name: 'Venture X travel credit', program: null, category: 'TRAVEL_CREDIT', daysLeft: 60, valueCents: 30_000, quantity: 1 },
        ],
        transfers: [
          { currencyCode: 'AMEX_MR', currencyName: 'Membership Rewards', programCode: 'HA_HAWAIIANMILES', programName: 'HawaiianMiles', programKind: 'AIRLINE', ratioFrom: 1, ratioTo: 1, bonusPercent: 20 },
          { currencyCode: 'AMEX_MR', currencyName: 'Membership Rewards', programCode: 'MAR_BONVOY', programName: 'Marriott Bonvoy', programKind: 'HOTEL', ratioFrom: 1, ratioTo: 1, bonusPercent: null },
          { currencyCode: 'CHASE_UR', currencyName: 'Ultimate Rewards', programCode: 'UA_MILEAGEPLUS', programName: 'United', programKind: 'AIRLINE', ratioFrom: 1, ratioTo: 1, bonusPercent: null },
        ],
        cashback: [{ site: 'Rakuten', member: 'Sam', balanceCents: 8_000 }, { site: 'Tiny', member: 'Sam', balanceCents: 100 }],
      },
    );
    expect(p.region).toBe('SHORT_INTERNATIONAL');
    expect(p.steps.map((s) => s.kind)).toEqual(['CERTIFICATE', 'CERTIFICATE', 'HOTEL_POINTS', 'TRANSFER']);
    expect(p.steps[0]).toMatchObject({ refId: 'fn1', urgent: true, nights: 1 });
    expect(p.steps[0].text).toMatch(/expires in 40 days/);
    expect(p.steps[2]).toMatchObject({ refId: 'hh', nights: 5, points: 400_000 });
    // 4 travellers × 2 × 25,000 = 200,000 miles; 20% bonus → 166,667 MR, rounded up to the thousand
    expect(p.steps[3]).toMatchObject({ refId: 'mr', points: 167_000, urgent: true });
    expect(p.steps[3].text).toMatch(/HawaiianMiles \(20% bonus now\)/);
    expect(p.uncovered).toEqual({ nights: 0, flights: false });
    expect(p.totalValueCents).toBeGreaterThan(0);
    expect(p.assumptions[0]).toMatch(/estimates/);
  });

  it('falls back to credits, cash back and cash when points do not cover it', () => {
    const p = planRedemption(
      { destination: 'Denver', nights: 2, travelers: 1, cashRateCents: 20_000, include: 'HOTEL' },
      { accounts: [], certificates: [{ id: 'tb', member: 'Sam', name: 'Hotel credit', program: null, category: 'TRAVEL_CREDIT', daysLeft: null, valueCents: 5_000, quantity: 1 }], transfers: [], cashback: [{ site: 'Rakuten', member: 'Sam', balanceCents: 8_000 }] },
    );
    expect(p.steps.map((s) => [s.kind, s.valueCents])).toEqual([['TRAVEL_CREDIT', 5_000], ['CASHBACK', 8_000], ['CASH', 0]]);
    expect(p.uncovered).toEqual({ nights: 2, flights: false });
  });

  it('books flights with miles already held, preferring the program that expires first', () => {
    const p = planRedemption(
      { destination: 'Denver', nights: 1, travelers: 1, include: 'FLIGHT' },
      {
        accounts: [acct({ id: 'ua', member: 'Sam', program: 'United', code: 'UA', kind: 'AIRLINE', balance: 90_000 }), acct({ id: 'aa', program: 'AAdvantage', code: 'AA', kind: 'AIRLINE', balance: 30_000, daysLeft: 20 })],
        certificates: [],
        transfers: [],
        cashback: [],
      },
    );
    expect(p.steps).toEqual([expect.objectContaining({ kind: 'AIRLINE_MILES', refId: 'aa', points: 25_000, urgent: true })]);
  });

  it('says to pay cash for flights when nothing covers them', () => {
    const p = planRedemption({ destination: 'Tokyo', nights: 1, travelers: 2, cabin: 'BUSINESS', include: 'FLIGHT' }, { accounts: [], certificates: [], transfers: [], cashback: [] });
    expect(p.steps.map((s) => s.kind)).toEqual(['CASH']);
    expect(p.uncovered.flights).toBe(true);
  });
});

describe('value created', () => {
  it('sums lifetime, this year, this month, household and members, with half weight for earned points', () => {
    const v = valueCreated(
      [
        { component: 'OFFERS', date: d('2026-11-10'), member: null, cents: 2_000 },
        { component: 'CREDITS', date: d('2026-03-01'), member: 'Alex', cents: 30_000 },
        { component: 'CERTIFICATES_REDEEMED', date: d('2025-06-01'), member: 'Sam', cents: 50_000 },
        { component: 'POINTS_EARNED', date: d('2026-11-02'), member: 'Alex', cents: 1_000 },
        { component: 'CASHBACK', date: d('2026-11-20'), member: 'Sam', cents: 0 },
        { component: 'FEES_SAVED', date: d('2027-01-01'), member: 'Alex', cents: 9_500 },
      ],
      NOW,
    );
    expect(v.lifetime.totalCents).toBe(2_000 + 30_000 + 50_000 + 500);
    expect(v.annual.totalCents).toBe(2_000 + 30_000 + 500);
    expect(v.monthly.totalCents).toBe(2_500);
    expect(v.household).toEqual(v.lifetime);
    expect(v.perMember.map((m) => [m.member, m.totalCents])).toEqual([['Sam', 50_000], ['Alex', 30_500], ['Household (shared)', 2_000]]);
    expect(v.byMonth).toHaveLength(12);
    expect(v.byMonth[11]).toEqual({ month: '2026-11', cents: 2_500 });
    expect(v.top[0]).toMatchObject({ component: 'CERTIFICATES_REDEEMED', cents: 50_000 });
    expect(v.lifetime.byComponent[0].label).toBe('Certificates redeemed');
  });

  it('counts points kept alive by activity just before they would have expired', () => {
    const acct = { member: 'Alex', program: 'Hilton Honors', centsPerPoint: 0.5, policyType: 'ACTIVITY', policyMonths: 15 };
    const events = [
      { kind: 'EARN', points: 10_000, balanceAfter: 50_000, occurredAt: d('2024-01-10') },
      { kind: 'EARN', points: 1_000, balanceAfter: 51_000, occurredAt: d('2025-03-20') }, // 15 months less ~21 days: kept
      { kind: 'SNAPSHOT', points: 0, balanceAfter: 51_000, occurredAt: d('2025-05-01') },
      { kind: 'EARN', points: 500, balanceAfter: 51_500, occurredAt: d('2025-06-01') }, // long before expiry: nothing
    ];
    expect(preservedEvents(acct, events)).toEqual([expect.objectContaining({ component: 'POINTS_PRESERVED', cents: 25_000, date: d('2025-03-20') })]);
    expect(preservedEvents({ ...acct, policyType: 'NEVER' }, events)).toEqual([]);
  });

  it('counts a lower fee every year since a product change', () => {
    const ev = feeSavedEvents({ member: 'Alex', from: 'Fancy Card', to: 'No-fee Card', fromFeeCents: 55_000, toFeeCents: 0, changedOn: d('2024-12-15') }, NOW);
    expect(ev.map((e) => e.date)).toEqual([d('2024-12-15'), d('2025-12-15')]);
    expect(feeSavedEvents({ member: null, from: 'a', to: 'b', fromFeeCents: 0, toFeeCents: 9_500, changedOn: d('2025-01-01') }, NOW)).toEqual([]);
  });
});

describe('Chief of Staff tracker items', () => {
  it('turns travel credits, cash back, certificate opportunities and trip transfers into actions', () => {
    const tc = travelCreditItems([
      { type: 'TRAVEL_CREDIT', label: 'TravelBank', owner: 'Sam', daysLeft: 5, valueCents: 12_500, refId: 't1' },
      { type: 'TRAVEL_CREDIT', label: 'Voucher', owner: 'Sam', daysLeft: 25, valueCents: 1, refId: 't2' },
      { type: 'TRAVEL_CREDIT', label: 'Later', owner: 'Sam', daysLeft: 200, valueCents: 1, refId: 't3' },
      { type: 'CERTIFICATE', label: 'Not a credit', owner: 'Sam', daysLeft: 5, valueCents: 1, refId: 'c' },
    ]);
    expect(tc.map((i) => [i.id, i.horizon, i.facts.kind])).toEqual([['travel-credit:t1', 'WEEK', 'TRAVEL_CREDIT_EXPIRING'], ['travel-credit:t2', 'MONTH', 'TRAVEL_CREDIT_EXPIRING']]);
    const cb = cashbackItems(
      [
        { id: 'k1', site: 'Rakuten', member: 'Sam', balanceCents: 1_500, pendingCents: 0, expiresAt: inDays(30) },
        { id: 'k2', site: 'TopCashback', member: 'Alex', balanceCents: 9_000, pendingCents: 500, expiresAt: null },
        { id: 'k3', site: 'Tiny', member: 'Alex', balanceCents: 100, pendingCents: 0, expiresAt: null },
      ],
      NOW,
    );
    expect(cb.map((i) => [i.id, i.priority, i.title])).toEqual([['cashback:k1', 6, "Sam's Rakuten cash back expires in 30 days"], ['cashback:k2', 3, 'Alex has $90 of TopCashback cash back']]);
    const cu = certificateUseItems([
      { certId: 'c1', name: 'Hilton Free Night', member: 'Alex', daysLeft: 200, valueCents: 60_000, hotel: 'Hilton Hawaiian Village', message: 'Best at Hilton Hawaiian Village.' },
      { certId: 'c2', name: 'Urgent one', member: 'Alex', daysLeft: 30, valueCents: 1, hotel: 'X', message: '' },
      { certId: 'c3', name: 'No hotel', member: 'Alex', daysLeft: null, valueCents: 1, hotel: null, message: '' },
    ]);
    expect(cu.map((i) => i.id)).toEqual(['cert-use:c1']);
    const tr = transferItems([
      { id: 'trip1', destination: 'Maui', daysToTrip: 60, step: { text: 'Transfer 100,000 MR to HawaiianMiles.', member: 'Sam', points: 100_000, valueCents: 140_000 } },
      { id: 'trip2', destination: 'Far', daysToTrip: 300, step: { text: 'x', member: null, points: null, valueCents: 0 } },
      { id: 'trip3', destination: 'None', daysToTrip: 10, step: null },
    ]);
    expect(tr).toEqual([expect.objectContaining({ id: 'transfer:trip1', recommendation: 'Transfer 100,000 MR to HawaiianMiles.', facts: expect.objectContaining({ kind: 'TRANSFER_RECOMMENDED', points: 100_000, member: 'Sam' }) })]);
  });
});

describe('redemption plan: preferences and edges', () => {
  const acct = (o: Partial<PlanAccount>): PlanAccount => ({ id: 'x', member: 'Alex', program: 'P', code: null, kind: 'OTHER', isBank: false, balance: 0, centsPerPoint: 1, daysLeft: null, ...o });

  it('follows hotel and airline preferences, uses several certificates of one row, and pools hotel points across members', () => {
    const p = planRedemption(
      { destination: 'Paris', nights: 6, travelers: 1, region: 'LONG_HAUL', cashRateCents: 40_000, cabin: 'BUSINESS', hotelPrefs: ['Hyatt'], airlinePrefs: ['Flying Blue'] },
      {
        accounts: [
          acct({ id: 'h1', program: 'World of Hyatt', code: 'WOH_HYATT', kind: 'HOTEL', balance: 30_000, daysLeft: 50 }),
          acct({ id: 'h2', member: 'Sam', program: 'World of Hyatt', code: 'WOH_HYATT', kind: 'HOTEL', balance: 60_000 }),
          acct({ id: 'hh', program: 'Hilton Honors', code: 'HH_HONORS', kind: 'HOTEL', balance: 1_000_000 }),
          acct({ id: 'fb', program: 'Flying Blue', code: 'AF_FLYINGBLUE', kind: 'AIRLINE', balance: 50_000 }),
          acct({ id: 'ur', program: 'Chase Ultimate Rewards', code: 'CHASE_UR', isBank: true, balance: 200_000 }),
        ],
        certificates: [
          { id: 'c1', member: 'Alex', name: 'Hyatt Cat 1-4', program: 'World of Hyatt', category: 'FREE_NIGHT', daysLeft: null, valueCents: 30_000, quantity: 2 },
          { id: 'c2', member: 'Alex', name: 'Hilton Free Night', program: 'Hilton', category: 'FREE_NIGHT', daysLeft: 10, valueCents: 30_000, quantity: 1 },
        ],
        transfers: [
          { currencyCode: 'CHASE_UR', currencyName: 'Ultimate Rewards', programCode: 'AF_FLYINGBLUE', programName: 'Flying Blue', programKind: 'AIRLINE', ratioFrom: 1, ratioTo: 1, bonusPercent: null },
          { currencyCode: 'CHASE_UR', currencyName: 'Ultimate Rewards', programCode: 'UA_MILEAGEPLUS', programName: 'United', programKind: 'AIRLINE', ratioFrom: 1, ratioTo: 1, bonusPercent: null },
        ],
        cashback: [],
      },
    );
    expect(p.steps.map((s) => [s.kind, s.refId, s.nights ?? s.points])).toEqual([
      ['CERTIFICATE', 'c1', 2],
      ['HOTEL_POINTS', 'h1', 1],
      ['HOTEL_POINTS', 'h2', 2],
      ['TRANSFER', 'ur', 120_000],
      ['CASH', null, 1],
    ]);
    // the Flying Blue miles already there count toward the award (2 × 85,000 = 170,000 needed)
    expect(p.steps[3].text).toMatch(/add to the 50,000 miles already there/);
    expect(p.steps[0].text).toMatch(/×2 for 2 nights/);
    expect(p.uncovered.nights).toBe(1);
    expect(p.assumptions[1]).toBe('A night is valued at about $400 in cash.');
  });

  it('clamps nights and travellers and skips cash back too small to cash out', () => {
    const p = planRedemption({ destination: 'Denver', nights: 0, travelers: 99, include: 'HOTEL' }, { accounts: [], certificates: [], transfers: [], cashback: [{ site: 'Tiny', member: 'Sam', balanceCents: 300 }] });
    expect([p.nights, p.travelers]).toEqual([1, 10]);
    expect(p.steps.map((s) => s.kind)).toEqual(['CASH']);
  });
});
