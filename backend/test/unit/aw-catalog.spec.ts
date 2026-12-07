import { AwProgram, catalogFields, categoryOfKind, decodeEntities, effectiveCentsPerPoint, kindFor, maskLogin, matchFeedProvider, normalizeName, parseKeywords, planCatalog, programCodeFor, readCatalog, readValuesFeed, searchCatalog, syncModesOf } from '../../src/domain/aw-catalog';

/** The AwardWallet catalog import (ADR-035). Synthetic entries shaped like the catalog; no personal data. */
const aw = (over: Partial<AwProgram>): AwProgram => ({ awId: 1, code: 'x', name: 'X', displayName: 'X', category: 'Other', keywords: '', popularity: 0, ...over });

describe('aw-catalog: parsing', () => {
  it('decodes the catalog HTML entities', () => {
    expect(decodeEntities('IHG Hotels &amp; Resorts &quot;One&quot; &#039;s&#39; &apos;&lt;&gt;&nbsp;')).toBe('IHG Hotels & Resorts "One" \'s\' \'<> ');
  });

  it('splits keywords into other names and sites', () => {
    const k = parseKeywords('marriott, ritz-carlton, marriott.com, https://www.MarriottRewards.com/path, Marriott, bonvoy\r\nSPG, marriott.com, BONVOY, ' + 'x'.repeat(61), 'Marriott');
    expect(k.domains).toEqual(['marriott.com', 'marriottrewards.com']);
    expect(k.aliases).toEqual(['ritz-carlton', 'bonvoy', 'SPG']);
    expect(parseKeywords(null)).toEqual({ aliases: [], domains: [] });
    expect(parseKeywords(undefined).aliases).toEqual([]);
  });

  it('caps the other names and sites', () => {
    const many = Array.from({ length: 40 }, (_, i) => `name${i}, site${i}.com`).join(', ');
    const k = parseKeywords(many);
    expect(k.aliases).toHaveLength(30);
    expect(k.domains).toHaveLength(10);
  });

  it('lists update modes', () => {
    expect(syncModesOf({ server: true, extension: true, checkInBrowser: 2 })).toEqual(['server', 'extension', 'browser']);
    expect(syncModesOf({ checkInMobileBrowser: 1 })).toEqual(['browser']);
    expect(syncModesOf(null)).toEqual([]);
  });

  it('maps categories to kinds and back', () => {
    expect(kindFor('Trains')).toBe('TRAIN');
    expect(kindFor('Credit Cards')).toBe('CARD_REWARDS');
    expect(kindFor('Nope')).toBe('OTHER');
    expect(categoryOfKind('RETAIL')).toBe('Shopping');
    expect(categoryOfKind('CASINO')).toBe('Activities');
    expect(categoryOfKind(null)).toBe('Other');
    expect(categoryOfKind('UNKNOWN_KIND')).toBe('Other');
  });

  it('makes program codes', () => {
    expect(programCodeFor('ichotelsgroup')).toBe('AW_ICHOTELSGROUP');
    expect(programCodeFor('a-b.c')).toBe('AW_A_B_C');
    expect(programCodeFor('y'.repeat(60))).toHaveLength(40);
  });

  it('normalizes names for matching', () => {
    expect(normalizeName('Marriott Bonvoy')).toBe(normalizeName('The Marriott (Bonvoy) Rewards'));
    expect(normalizeName('Delta Airlines SkyMiles')).toBe('deltaskymiles');
  });

  it('reads a catalog capture and drops anything else', () => {
    const rows = readCatalog({ programs: [{ awId: 1, code: 'a', displayName: 'A', category: 'Hotels', Has: 2 }, { code: 'bad' }, { awId: 3, code: 'c', name: 'C', shortName: 'C', programName: 'CP', displayName: 'C (CP)', category: 'Airlines', keywords: 'c.com', corporate: 1, popularity: '5', updates: { server: true } }] });
    expect(rows).toHaveLength(2);
    expect(rows[0]).not.toHaveProperty('Has');
    expect(rows[0].name).toBe('A');
    expect(rows[1].popularity).toBe(5);
    expect(readCatalog([{ awId: 2, code: 'b', displayName: 'B', category: 'Other' }])).toHaveLength(1);
    expect(() => readCatalog({ nope: 1 })).toThrow(/Not a catalog/);
  });

  it('builds program fields from an entry', () => {
    const f = catalogFields(aw({ awId: 17, code: 'marriott', name: 'Marriott', shortName: 'Marriott', programName: 'Marriott Bonvoy', displayName: 'Marriott (Bonvoy)', keywords: 'marriott.com, bonvoy, Marriott Bonvoy', popularity: 120, corporate: 1, updates: { extension: true } }));
    expect(f).toMatchObject({ awId: 17, awCode: 'marriott', displayName: 'Marriott (Bonvoy)', shortName: 'Marriott', domains: ['marriott.com'], popularity: 100, syncModes: ['extension'], corporate: true });
    expect(f.aliases).toEqual(['Marriott', 'bonvoy', 'Marriott Bonvoy']);
    const g = catalogFields(aw({ shortName: null, popularity: null }));
    expect(g.shortName).toBeNull();
    expect(g.popularity).toBe(0);
  });
});

describe('aw-catalog: planning the import', () => {
  const programs = [
    { code: 'MAR_BONVOY', name: 'Marriott Bonvoy' },
    { code: 'TEST_TRAIN', name: 'Rail Guest Rewards' },
    { code: 'AW_OLD', name: 'Old', awCode: 'old' },
  ];
  const currencies = [
    { code: 'AMEX_MR', name: 'American Express Membership Rewards' },
    { code: 'BANKX', name: 'Bankwise Points' },
    { code: 'LINKED', name: 'Linked', awCode: 'linkedbank' },
  ];

  it('links known codes, earlier links and names, and adds the rest', () => {
    const plan = planCatalog(
      [
        aw({ awId: 1, code: 'marriott', displayName: 'Marriott (Bonvoy)', category: 'Hotels', popularity: 99 }),
        aw({ awId: 2, code: 'amex', displayName: 'Amex (Membership Rewards)', category: 'Credit Cards', popularity: 98 }),
        aw({ awId: 3, code: 'rail', displayName: 'Rail (Guest Rewards)', programName: 'Guest Rewards', shortName: 'Rail', category: 'Trains', popularity: 50 }),
        aw({ awId: 4, code: 'bankx', displayName: 'Bankwise', programName: 'Points', shortName: 'Bankwise', category: 'Credit Cards', popularity: 40 }),
        aw({ awId: 5, code: 'old', displayName: 'Old', category: 'Other' }),
        aw({ awId: 6, code: 'linkedbank', displayName: 'Linked', category: 'Credit Cards' }),
        aw({ awId: 7, code: 'newthing', displayName: 'New Thing (Club)', category: 'Shopping' }),
        aw({ awId: 8, code: 'starbucks', displayName: 'Starbucks (Rewards)', category: 'Dining' }),
      ],
      programs,
      currencies,
    );
    const by = Object.fromEntries(plan.map((p) => [p.aw.code, p]));
    expect(by.marriott).toMatchObject({ action: 'link-program', code: 'MAR_BONVOY', by: 'known' });
    expect(by.amex).toMatchObject({ action: 'link-currency', code: 'AMEX_MR', by: 'known' });
    expect(by.rail).toMatchObject({ action: 'link-program', code: 'TEST_TRAIN', by: 'name' });
    expect(by.bankx).toMatchObject({ action: 'link-currency', code: 'BANKX', by: 'name' });
    expect(by.old).toMatchObject({ action: 'link-program', code: 'AW_OLD', by: 'code' });
    expect(by.linkedbank).toMatchObject({ action: 'link-currency', code: 'LINKED', by: 'code' });
    expect(by.newthing).toMatchObject({ action: 'create', code: 'AW_NEWTHING' });
    // a known code whose PointWise program is not in this database is added
    expect(by.starbucks).toMatchObject({ action: 'create', code: 'AW_STARBUCKS' });
  });

  it('links a PointWise row once, to the most popular entry', () => {
    const plan = planCatalog(
      [aw({ awId: 1, code: 'a', displayName: 'Rail (Guest Rewards)', category: 'Trains', popularity: 1 }), aw({ awId: 2, code: 'b', displayName: 'Rail Guest Rewards', category: 'Trains', popularity: 9 })],
      programs,
      [],
    );
    expect(plan.find((p) => p.aw.code === 'b')).toMatchObject({ action: 'link-program', code: 'TEST_TRAIN' });
    expect(plan.find((p) => p.aw.code === 'a')).toMatchObject({ action: 'create' });
  });

  it('prefers a program for a non-card entry and a currency for a card entry of the same name', () => {
    const plan = planCatalog([aw({ awId: 1, code: 'p', displayName: 'Same Name', category: 'Hotels' })], [{ code: 'P', name: 'Same Name' }], [{ code: 'C', name: 'Same Name' }]);
    expect(plan[0]).toMatchObject({ action: 'link-program', code: 'P' });
    const plan2 = planCatalog([aw({ awId: 1, code: 'p', displayName: 'Same Name', category: 'Credit Cards' })], [{ code: 'P', name: 'Same Name' }], [{ code: 'C', name: 'Same Name' }]);
    expect(plan2[0]).toMatchObject({ action: 'link-currency', code: 'C' });
  });

  it('does not match names that are too generic once normalized', () => {
    const plan = planCatalog([aw({ awId: 1, code: 'more', displayName: 'More Rewards', category: 'Shopping' })], [], [{ code: 'MILES_AND_MORE', name: 'Miles & More' }]);
    expect(plan[0].action).toBe('create');
  });

  it('does not match by name against earlier imported programs', () => {
    const plan = planCatalog([aw({ awId: 1, code: 'z', displayName: 'Zed Rewards', category: 'Other' })], [{ code: 'AW_Y', name: 'Zed Rewards' }], []);
    expect(plan[0].action).toBe('create');
  });
});

describe('aw-catalog: values', () => {
  const feed = {
    meta: { generated_at: '2026-12-06T10:44:46Z', data_hash: 'abc' },
    providers: [
      { provider: 'Amex (Membership Rewards)', average_value: '2.06' },
      { provider: 'IHG Hotels &amp; Resorts (One Rewards)', average_value: 0.6 },
      { provider: 'Broken', average_value: 'n/a' },
      { provider: '', average_value: '1' },
    ],
  };

  it('reads the feed and keeps usable values', () => {
    const r = readValuesFeed(feed);
    expect(r.values).toEqual([{ provider: 'Amex (Membership Rewards)', cents: 2.06 }, { provider: 'IHG Hotels & Resorts (One Rewards)', cents: 0.6 }]);
    expect(r.generatedAt).toBe('2026-12-06T10:44:46Z');
    expect(r.hash).toBe('abc');
    expect(readValuesFeed({ providers: [] })).toEqual({ values: [], generatedAt: null, hash: null });
    expect(() => readValuesFeed({})).toThrow(/Not a values feed/);
  });

  it('matches a feed provider to a catalog entry by display name, then other names', () => {
    const rows = [
      { awCode: 'amex', displayName: 'Amex (Membership Rewards)' },
      { awCode: 'ihg', displayName: 'IHG Hotels & Resorts (One Rewards)', aliases: ['IHG One Rewards'] },
    ];
    expect(matchFeedProvider('Amex (Membership Rewards)', rows)).toBe('amex');
    expect(matchFeedProvider('IHG One Rewards', rows)).toBe('ihg');
    expect(matchFeedProvider('Nobody', rows)).toBeNull();
    expect(matchFeedProvider('()', rows)).toBeNull();
  });

  it('values an account: account, member, AwardWallet, then the program', () => {
    expect(effectiveCentsPerPoint({ account: 2, member: 1.8, awardWallet: 1.5, program: 1 })).toEqual({ cents: 2, source: 'ACCOUNT' });
    expect(effectiveCentsPerPoint({ member: 1.8, awardWallet: 1.5, program: 1 })).toEqual({ cents: 1.8, source: 'MEMBER' });
    expect(effectiveCentsPerPoint({ awardWallet: 1.5, program: 1 })).toEqual({ cents: 1.5, source: 'AWARDWALLET' });
    expect(effectiveCentsPerPoint({ program: 0.7 })).toEqual({ cents: 0.7, source: 'PROGRAM' });
    expect(effectiveCentsPerPoint({})).toEqual({ cents: 1, source: 'PROGRAM' });
  });
});

describe('aw-catalog: search and masking', () => {
  const rows = [
    { code: 'A', name: 'Marriott (Bonvoy)', category: 'Hotels' as const, aliases: ['bonvoy'], domains: ['marriott.com'], popularity: 99 },
    { code: 'B', name: 'Delta Air Lines (SkyMiles)', category: 'Airlines' as const, aliases: [], domains: ['delta.com'], popularity: 98 },
    { code: 'C', name: 'Hotel Del Sol', category: 'Hotels' as const, aliases: [], domains: [], popularity: 1 },
    { code: 'D', name: 'Ritz Points', category: 'Hotels' as const, aliases: ['ritz-carlton club'], domains: ['ritzrewards.example'], popularity: 5 },
  ];

  it('ranks name start, word start, anywhere, other names, then sites', () => {
    expect(searchCatalog(rows, 'del').map((r) => r.code)).toEqual(['B', 'C']);
    expect(searchCatalog(rows, 'sky').map((r) => r.code)).toEqual(['B']);
    expect(searchCatalog(rows, 'arriott').map((r) => r.code)).toEqual(['A']);
    expect(searchCatalog(rows, 'carlton').map((r) => r.code)).toEqual(['D']);
    expect(searchCatalog(rows, 'ritzrewards').map((r) => r.code)).toEqual(['D']);
    expect(searchCatalog(rows, 'zzz')).toEqual([]);
  });

  it('lists by popularity without a query', () => {
    expect(searchCatalog(rows, '  ', 2).map((r) => r.code)).toEqual(['A', 'B']);
  });

  it('masks a sign-in', () => {
    expect(maskLogin('123456789')).toBe('•••••6789');
    expect(maskLogin('abc')).toBe('•••');
    expect(maskLogin('someone@example.com')).toBe('••••••e@e…');
    expect(maskLogin('ab@x.io')).toBe('••b@x…');
    expect(maskLogin('x'.repeat(30))).toBe('••••••••xxxx');
  });
});
