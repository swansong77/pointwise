import { estimateValueCents, providerInfo } from '../../src/core/providers';
import { recommend } from '../../src/recommend/recommend';

const NOW = new Date('2026-11-29T12:00:00Z');
const d = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

describe('provider catalog', () => {
  it('knows the frequency tiers from the safety framework', () => {
    for (const c of ['HH_HONORS', 'MAR_BONVOY', 'WOH_HYATT', 'IHG_ONE', 'AA_AADVANTAGE', 'DL_SKYMILES', 'UA_MILEAGEPLUS', 'WN_RAPIDREWARDS', 'CHASE_UR', 'AMEX_MR']) expect(providerInfo(c).frequency).toBe('HIGH');
    for (const c of ['RAKUTEN', 'TOPCASHBACK', 'RETAILMENOT', 'FUEL_REWARDS']) expect(providerInfo(c).frequency).toBe('MEDIUM');
    expect(providerInfo('STARBUCKS').frequency).toBe('LOW');
    expect(providerInfo('UNKNOWN_X')).toMatchObject({ frequency: 'LOW', kind: 'OTHER', centsPerPoint: 0 });
    expect(estimateValueCents('WOH_HYATT', 10_000)).toBe(17_000);
  });
});

describe('recommendations', () => {
  const acct = (o: Partial<Parameters<typeof recommend>[0][number]>) => ({ memberId: 'm1', memberName: 'Alex', provider: 'HH_HONORS', balance: 0, expiresAt: null, statusLevel: null, statusThrough: null, ...o });
  it('flags expiring points, status, certificates, transfers and family pooling, most urgent first', () => {
    const r = recommend(
      [
        acct({ provider: 'HH_HONORS', balance: 80_000, expiresAt: d(12) }),
        acct({ provider: 'AMEX_MR', balance: 50_000 }),
        acct({ provider: 'MAR_BONVOY', balance: 3_000, statusLevel: 'Gold Elite', statusThrough: d(40) }),
        acct({ memberId: 'm2', memberName: 'Sam', provider: 'MAR_BONVOY', balance: 4_000 }),
        acct({ provider: 'WOH_HYATT', balance: 5_000, expiresAt: d(200) }),
      ],
      [
        { memberId: 'm2', memberName: 'Sam', provider: 'HH_HONORS', category: 'FREE_NIGHT', name: 'Free Night', expiresAt: d(5), valueCents: 60_000, used: false },
        { memberId: 'm2', memberName: 'Sam', provider: 'HH_HONORS', category: 'FREE_NIGHT', name: 'Used one', expiresAt: d(5), valueCents: 60_000, used: true },
        { memberId: 'm2', memberName: 'Sam', provider: 'HH_HONORS', category: 'FREE_NIGHT', name: 'Far', expiresAt: d(300), valueCents: 60_000, used: false },
      ],
      NOW,
    );
    const kinds = r.map((x) => x.kind);
    expect(kinds).toEqual(expect.arrayContaining(['PREVENT_EXPIRY', 'STATUS_REQUAL', 'USE_CERTIFICATE', 'TRANSFER', 'FAMILY_POOL']));
    expect(r[0].kind).toBe('USE_CERTIFICATE');
    expect(r.filter((x) => x.kind === 'USE_CERTIFICATE')).toHaveLength(1);
    expect(r.find((x) => x.kind === 'TRANSFER')!.title).toMatch(/American Express Membership Rewards points to Hilton Honors/);
    expect(r.find((x) => x.kind === 'FAMILY_POOL')!.title).toMatch(/2 members hold 7,000 Marriott Bonvoy/);
    expect(r.some((x) => x.provider === 'WOH_HYATT')).toBe(false);
    for (let i = 1; i < r.length; i++) expect(r[i - 1].priority).toBeGreaterThanOrEqual(r[i].priority);
  });
  it('names the other member when the bank points are theirs', () => {
    const r = recommend([acct({ memberId: 'm2', memberName: 'Sam', provider: 'CHASE_UR', balance: 9_000 }), acct({ provider: 'UA_MILEAGEPLUS', balance: 2_000, expiresAt: d(50) })], [], NOW);
    expect(r.find((x) => x.kind === 'TRANSFER')!.title).toMatch(/\(Sam\)/);
  });
  it('nothing to say when nothing is near', () => {
    expect(recommend([acct({ balance: 100, expiresAt: d(400) })], [], NOW)).toEqual([]);
  });
});
