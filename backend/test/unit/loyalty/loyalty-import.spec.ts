import { expiryRuleOf, updatingOf,
  accountLast4,
  alreadyTracked,
  CatalogProgram,
  certCategoryOf,
  certKey,
  certStatusOf,
  certSubtypeOf,
  classifyAccount,
  duplicatesWithin,
  findLoyaltyHeader,
  creditKey,
  googleSheetCsvUrl,
  HELPER_SHEETS,
  matchProgram,
  membershipKindOf,
  ownerResolver,
  parseBool,
  parseCpp,
  parseLoyaltyWorkbook,
  parsePoints,
  parseProgress,
  pointCapOf,
  programRowKey,
  programTypeOf,
  relationshipOf,
  sheetKind,
  sheetKindByName,
  sheetsFromCsv,
  statusKindOf,
} from '../../../src/domain/loyalty-import';
import { Sheet } from '../../../src/domain/import';
import { buildTemplateWorkbook, buildTrackerWorkbook, COLUMNS, programTypeLabel, TrackerData, trackerCsv } from '../../../src/loyalty/loyalty-workbook';
import { readUpload } from '../../../src/portfolio/imports';

const d = (s: string) => new Date(`${s}T00:00:00Z`);

/** Synthetic tracker data only (no real people, accounts or numbers). */
const PROGRAMS: Sheet = {
  name: 'Loyalty_Programs',
  rows: [
    ['Loyalty Membership Tracker'],
    [],
    ['Program Type', 'Program Name', 'Account Owner', 'Household Member', 'Account Number', 'Status Tier', 'Points Balance', 'Point Value (CPP)', 'Estimated Value', 'Last Updated', 'Expiration Date', 'Status Expiration', 'Active'],
    ['Hotel', 'Hilton Honors', 'Alex', 'Me', 'HH000123456789', 'Diamond', '250,000', '0.5', '$1,250.00', '2026-11-01', '', '2027-03-31', 'Yes'],
    ['Airline', 'AAdvantage', 'Sam', 'Spouse', 12345678, 'Gold', 84000, 1.5, null, '11/02/2026', '2027-05-01', '', 'Y'],
    ['Credit Card Rewards', 'Amex Membership Rewards', 'Alex', 'Me', null, null, '310k', '2¢', null, null, null, null, null],
    ['Merchant Rewards', 'Walmart Cash', 'Alex', 'Me', null, null, '$12.34', null, null, null, null, null, 'no'],
    ['Cashback', 'Rakuten', 'Sam', 'Spouse', null, null, '42.50', null, null, null, null, null, null],
    ['Other', 'Corner Bakery Club', 'Jo', 'Child', null, null, 120, null, null, null, 'not a date', null, null],
    ['Hotel', '', 'Alex', 'Me', null, null, 10, null, null, null, null, null, null],
    ['Hotel', 'Marriott Bonvoy', 'Alex', 'Me', null, null, -5, null, null, null, null, null, null],
    ['Hotel', 'Marriott Bonvoy', 'Alex', 'Me', null, null, 'lots', null, null, null, null, null, null],
    [],
  ],
};
const CERTS: Sheet = {
  name: 'Certificates',
  rows: [
    ['Owner', 'Program', 'Certificate Type', 'Quantity', 'Issue Date', 'Expiration Date', 'Estimated Value', 'Restrictions', 'Status', 'Notes'],
    ['Alex', 'Marriott Bonvoy', 'Marriott Free Night Award 35K', 2, '2026-01-15', '2027-01-15', '$500', 'Up to 35,000 points', 'Available', ''],
    ['Sam', 'Alaska', 'Alaska Companion Fare', 1, '2026-02-01', '2027-02-01', 250, '', 'Reserved', 'Hawaii in March'],
    ['Alex', 'World of Hyatt', 'Hyatt Cat 1-4 Certificate', 1, null, '2027-04-30', 300, null, 'held', null],
    ['Sam', 'United', 'United TravelBank', 1, null, '2027-08-01', 125, null, 'Unused', null],
    ['Alex', 'World of Hyatt', 'Hyatt Club Access Award', 1, null, '2027-04-30', 50, null, 'whatever', null],
    ['Alex', 'IHG', 'IHG Anniversary Night', 120, null, '2027-04-30', 50, null, null, null],
    ['Alex', 'IHG', 'IHG Anniversary Night', 1, '2027-05-01', '2027-04-30', 50, null, null, null],
    ['Alex', 'Marriott Bonvoy', 'Marriott Free Night Award 35K', 2, '2026-01-15', '2027-01-15', '$500', null, 'Available', null],
  ],
};
const STATUS: Sheet = {
  name: 'Elite Status',
  rows: [
    ['Owner', 'Program', 'Status Level', 'Earned Date', 'Expiration Date', 'Lifetime Status', 'Progress to Next Level', 'Estimated Value', 'Benefits'],
    ['Alex', 'World of Hyatt', 'Globalist', '2026-03-01', '2028-02-28', 'No', '45/60 nights', '$1,500', 'Suite upgrades; Club access, Waived resort fees'],
    ['Sam', 'Delta SkyMiles', 'Diamond', '2026-01-01', '2027-01-31', 'Yes', '75%', null, null],
    ['Alex', 'Hertz', 'Presidents Circle', null, null, null, 'halfway', null, null],
    ['Alex', '', 'Gold', null, null, null, null, null, null],
  ],
};
const CASH: Sheet = {
  name: 'Cashback',
  rows: [
    ['Owner', 'Merchant', 'Balance', 'Pending', 'Lifetime Earned', 'Expiration Date'],
    ['Alex', 'TopCashback', '$18.20', '$4.00', '$310.00', ''],
    ['Alex', 'Some Unknown Portal', 5, null, null, null],
    ['Alex', 'Rakuten', '-3', null, null, null],
  ],
};

const CATALOG: CatalogProgram[] = [
  { id: 'p1', code: 'HH_HONORS', name: 'Hilton Honors', kind: 'HOTEL' },
  { id: 'p2', code: 'AA_AADVANTAGE', name: 'American Airlines AAdvantage', kind: 'AIRLINE' },
  { id: 'p3', code: 'MAR_BONVOY', name: 'Marriott Bonvoy', kind: 'HOTEL' },
  { id: 'p4', code: 'WALMART_REWARDS', name: 'Walmart Rewards', kind: 'MERCHANT' },
  { id: 'p5', code: 'WOH_HYATT', name: 'World of Hyatt', kind: 'HOTEL' },
  { id: 'c1', code: 'AMEX_MR', name: 'Amex Membership Rewards', kind: 'CURRENCY' },
  { id: 'c2', code: 'CHASE_UR', name: 'Chase Ultimate Rewards', kind: 'CURRENCY' },
  { id: 's1', code: 'rakuten', name: 'Rakuten', kind: 'CASHBACK_SITE' },
  { id: 's2', code: 'topcashback', name: 'TopCashback', kind: 'CASHBACK_SITE' },
];

describe('loyalty import: cells', () => {
  it('reads points, money and cents per point', () => {
    expect(parsePoints('250,000')).toBe(250_000);
    expect(parsePoints('310k')).toBe(310_000);
    expect(parsePoints('1.2m')).toBe(1_200_000);
    expect(parsePoints(84000.4)).toBe(84_000);
    expect(parsePoints('lots')).toBeNull();
    expect(parsePoints('')).toBeNull();
    expect(parseCpp('1.5')).toBe(1.5);
    expect(parseCpp('2¢')).toBe(2);
    expect(parseCpp('$0.015')).toBeCloseTo(1.5);
    expect(parseCpp(0.015)).toBeCloseTo(1.5);
    expect(parseCpp('0.05 cpp')).toBe(0.05);
    expect(parseCpp('x')).toBeNull();
    expect(parseCpp(null)).toBeNull();
  });

  it('reads yes/no, relationships, types and categories', () => {
    expect(parseBool('Yes', false)).toBe(true);
    expect(parseBool('closed', true)).toBe(false);
    expect(parseBool('maybe', true)).toBe(true);
    expect(parseBool(false, true)).toBe(false);
    expect(relationshipOf('Me')).toBe('SELF');
    expect(relationshipOf('Wife')).toBe('SPOUSE');
    expect(relationshipOf('Business Partner')).toBe('BUSINESS_PARTNER');
    expect(relationshipOf('partner')).toBe('PARTNER');
    expect(relationshipOf('Daughter')).toBe('CHILD');
    expect(relationshipOf('Mom')).toBe('PARENT');
    expect(relationshipOf('Alex')).toBeNull();
    expect(relationshipOf(null)).toBeNull();
    for (const [t, want] of [['Airline', 'AIRLINE'], ['Credit Card Rewards', 'CARD_REWARDS'], ['bank points', 'CARD_REWARDS'], ['Cash back', 'CASHBACK'], ['Coffee shop', 'MERCHANT'], ['Restaurant club', 'DINING'], ['Cruise Line', 'CRUISE'], ['Car rental', 'RENTAL_CAR'], ['Shopping Portal', 'SHOPPING'], ['Fuel', 'GAS'], ['Movies', 'ENTERTAINMENT'], ['Hotels', 'HOTEL'], ['something', 'OTHER']] as const)
      expect(programTypeOf(t)).toBe(want);
    expect(programTypeOf(null)).toBeNull();
    expect(certCategoryOf('Hilton Free Night Reward')).toBe('FREE_NIGHT');
    expect(certCategoryOf('Hyatt Cat 1-4 Certificate')).toBe('FREE_NIGHT');
    expect(certCategoryOf('Southwest Companion Pass')).toBe('COMPANION');
    expect(certCategoryOf('Hyatt Suite Upgrade Award')).toBe('UPGRADE');
    expect(certCategoryOf('United TravelBank')).toBe('TRAVEL_CREDIT');
    expect(certCategoryOf('Hyatt Club Access Award')).toBe('OTHER');
    expect(pointCapOf('Marriott Free Night Award 50K')).toBe(50_000);
    expect(pointCapOf('Hilton Free Night')).toBeNull();
    expect(certSubtypeOf('Hyatt Cat 1-4 Certificate')).toBe('Category 1-4');
    expect(certSubtypeOf('Hilton')).toBeNull();
    expect(certStatusOf('Reserved')).toEqual({ status: 'RESERVED', known: true });
    expect(certStatusOf('booked').status).toBe('RESERVED');
    expect(certStatusOf('redeemed').status).toBe('USED');
    expect(certStatusOf('valid').status).toBe('AVAILABLE');
    expect(certStatusOf(null)).toEqual({ status: 'AVAILABLE', known: true });
    expect(certStatusOf('purple')).toEqual({ status: 'AVAILABLE', known: false });
    expect(statusKindOf('Hertz', 'Presidents Circle')).toBe('RENTAL_CAR');
    expect(statusKindOf('Royal Caribbean', 'Diamond')).toBe('CRUISE');
    expect(statusKindOf('Marriott', 'Titanium')).toBe('HOTEL');
    expect(statusKindOf('United', 'Premier 1K')).toBe('AIRLINE');
    expect(statusKindOf('Amex', 'Platinum')).toBe('CARD');
  });

  it('reads progress and keeps only the last 4 of an account number', () => {
    expect(parseProgress('45/60 nights')).toEqual({ progress: 45, required: 60, metric: 'nights' });
    expect(parseProgress('30,000 of 50,000 PQP')).toEqual({ progress: 30_000, required: 50_000, metric: 'pqp' });
    expect(parseProgress('75%')).toEqual({ progress: 75, required: 100, metric: 'percent' });
    expect(parseProgress(0.4)).toEqual({ progress: 40, required: 100, metric: 'percent' });
    expect(parseProgress('halfway')).toBeNull();
    expect(parseProgress(null)).toBeNull();
    expect(accountLast4('HH000123456789')).toBe('6789');
    expect(accountLast4(12345678)).toBe('5678');
    // kept as written: the UI shows exactly what the member typed
    expect(accountLast4('…ab12')).toBe('ab12');
    expect(accountLast4('XY012345')).toBe('2345');
    expect(accountLast4('987654321z')).toBe('321z');
    expect(accountLast4(' 123456789 ')).toBe('6789');
    expect(accountLast4(null)).toBeNull();
    // a sign-in e-mail where the account number goes is not an account number: nothing is kept
    expect(accountLast4('someone@example.com')).toBeNull();
    expect(accountLast4(' a.b+c@mail.example.org ')).toBeNull();
    expect(accountLast4('---')).toBeNull();
  });

  it('finds sheets by name and header rows below a title', () => {
    expect(sheetKindByName('Loyalty_Programs')).toBe('PROGRAMS');
    expect(sheetKindByName('Free night certs')).toBe('CERTIFICATES');
    expect(sheetKindByName('Elite Status')).toBe('STATUS');
    expect(sheetKindByName('Cash back')).toBe('CASHBACK');
    expect(sheetKindByName('Credits')).toBe('CREDITS');
    expect(sheetKindByName('Travel credits')).toBe('CREDITS');
    expect(sheetKindByName('Notes')).toBeNull();
    expect(findLoyaltyHeader(PROGRAMS.rows, 'PROGRAMS')?.row).toBe(2);
    expect(findLoyaltyHeader(PROGRAMS.rows, 'CASHBACK')).not.toBeNull();
    expect(findLoyaltyHeader([['nothing here']], 'STATUS')).toBeNull();
  });
});

describe('loyalty import: workbook', () => {
  const parsed = parseLoyaltyWorkbook([PROGRAMS, CERTS, STATUS, CASH, { name: 'Expiration Dashboard', rows: [['x']] }, { name: 'Notes', rows: [['free text']] }], 'Alex');

  it('reads the sheets and lists owners in order', () => {
    expect(parsed.sheetsRead.map((s) => s.kind)).toEqual(['PROGRAMS', 'CERTIFICATES', 'STATUS', 'CASHBACK']);
    expect(parsed.owners).toEqual(['Alex', 'Sam', 'Jo']);
    // the dashboard is expected and quietly skipped; an unknown sheet is reported
    expect(parsed.issues.some((i) => i.sheet === 'Notes' && i.severity === 'WARNING')).toBe(true);
    expect(parsed.issues.some((i) => i.sheet === 'Expiration Dashboard')).toBe(false);
  });

  it('parses programs, and reports bad rows', () => {
    const [hilton, aa, mr, walmart, rakuten, bakery] = parsed.programs;
    expect(hilton).toMatchObject({ owner: 'Alex', relationship: 'SELF', type: 'HOTEL', programName: 'Hilton Honors', accountLast4: '6789', statusLevel: 'Diamond', balance: 250_000, centsPerPoint: 0.5, estimatedValueCents: 125_000, active: true });
    expect(hilton.statusExpiresAt).toEqual(d('2027-03-31'));
    expect(aa).toMatchObject({ owner: 'Sam', relationship: 'SPOUSE', accountLast4: '5678', balance: 84_000 });
    expect(aa.expiresAt).toEqual(d('2027-05-01'));
    expect(mr).toMatchObject({ type: 'CARD_REWARDS', balance: 310_000, centsPerPoint: 2 });
    expect(walmart).toMatchObject({ balance: 1234, cashCents: 1234, centsPerPoint: 1, active: false });
    expect(rakuten).toMatchObject({ type: 'CASHBACK', cashCents: 4250 });
    expect(bakery).toMatchObject({ owner: 'Jo', relationship: 'CHILD', expiresAt: null });
    const msgs = parsed.issues.filter((i) => i.sheet === 'Loyalty_Programs').map((i) => i.message);
    expect(msgs).toEqual(expect.arrayContaining(['A balance without a program name was skipped', 'Points balance cannot be negative', 'Points balance "lots" is not a number', expect.stringContaining('"not a date" is not a date')]));
    expect(parsed.programs).toHaveLength(6);
  });

  it('parses certificates with category, cap, status and value', () => {
    const [marriott, alaska, hyatt, travelBank, club] = parsed.certificates;
    expect(marriott).toMatchObject({ category: 'FREE_NIGHT', pointCap: 35_000, quantity: 2, valueCents: 50_000, status: 'AVAILABLE' });
    expect(alaska).toMatchObject({ category: 'COMPANION', status: 'RESERVED', notes: 'Hawaii in March' });
    expect(hyatt).toMatchObject({ subtype: 'Category 1-4', status: 'RESERVED' });
    expect(travelBank).toMatchObject({ category: 'TRAVEL_CREDIT', valueCents: 12_500 });
    expect(club).toMatchObject({ category: 'OTHER', status: 'AVAILABLE' });
    const msgs = parsed.issues.filter((i) => i.sheet === 'Certificates').map((i) => i.message);
    expect(msgs).toEqual(expect.arrayContaining([expect.stringContaining('Quantity'), 'Expiration date is before the issue date', expect.stringContaining('"whatever"')]));
    // the repeated Marriott row is still parsed; the import marks it a duplicate
    expect(parsed.certificates).toHaveLength(6);
  });

  it('parses statuses and cash back', () => {
    const [hyatt, delta, hertz] = parsed.statuses;
    expect(hyatt).toMatchObject({ kind: 'HOTEL', level: 'Globalist', lifetime: false, progress: 45, required: 60, metric: 'nights', valueCents: 150_000, benefits: ['Suite upgrades', 'Club access', 'Waived resort fees'] });
    expect(delta).toMatchObject({ kind: 'AIRLINE', lifetime: true, expiresAt: null, progress: 75, required: 100 });
    expect(hertz).toMatchObject({ kind: 'RENTAL_CAR', progress: 0, required: 0 });
    expect(parsed.issues.some((i) => i.sheet === 'Elite Status' && i.message === 'Program is missing')).toBe(true);
    expect(parsed.cashback[0]).toMatchObject({ merchant: 'TopCashback', balanceCents: 1820, pendingCents: 400, lifetimeCents: 31_000 });
    expect(parsed.issues.some((i) => i.sheet === 'Cashback' && /not negative/.test(i.message))).toBe(true);
  });

  it('splits a combined CSV by its Sheet column, keeping row numbers', () => {
    const csv = [
      'Sheet,Program Name,Points Balance,Owner,Certificate Type,Expiration Date,Status Level',
      'Loyalty_Programs,Hilton Honors,1000,Alex,,,',
      'Certificates,,,Sam,Hilton Free Night Reward,2027-06-30,',
      'Elite Status,Hilton Honors,,Alex,,,Gold',
      ',,,,,,',
    ].join('\n');
    const p = parseLoyaltyWorkbook(sheetsFromCsv('combined', csv), 'Alex');
    expect(p.programs).toEqual([expect.objectContaining({ programName: 'Hilton Honors', balance: 1000, rowNumber: 2 })]);
    expect(p.certificates).toEqual([expect.objectContaining({ name: 'Hilton Free Night Reward', owner: 'Sam', rowNumber: 3 })]);
    expect(p.statuses).toEqual([expect.objectContaining({ level: 'Gold', rowNumber: 4 })]);
  });
});

describe('loyalty import: matching and duplicates', () => {
  it('matches programs by code, alias, name and similarity, within the stated type', () => {
    expect(matchProgram('HH_HONORS', null, CATALOG)?.entry.code).toBe('HH_HONORS');
    expect(matchProgram('AAdvantage', 'AIRLINE', CATALOG)?.entry.code).toBe('AA_AADVANTAGE');
    expect(matchProgram('Amex Membership Rewards', 'CARD_REWARDS', CATALOG)?.entry.code).toBe('AMEX_MR');
    expect(matchProgram('Chase Ultimate Rewards points', 'CARD_REWARDS', CATALOG)?.entry.code).toBe('CHASE_UR');
    expect(matchProgram('Walmart Cash', 'MERCHANT', CATALOG)?.entry.code).toBe('WALMART_REWARDS');
    expect(matchProgram('Rakuten', 'CASHBACK', CATALOG)?.entry.kind).toBe('CASHBACK_SITE');
    expect(matchProgram('Marriott', null, CATALOG)?.entry.code).toBe('MAR_BONVOY');
    expect(matchProgram('World of Hyatt', 'AIRLINE', CATALOG)?.entry.code).toBe('WOH_HYATT'); // an exact name wins over the type
    expect(matchProgram('Corner Bakery Club', 'OTHER', CATALOG)).toBeNull();
    expect(matchProgram('Hilton Garden Club', 'AIRLINE', CATALOG)).toBeNull(); // similar name, wrong type
  });

  it('classifies an account as new, an update or a duplicate', () => {
    const existing = [
      { id: 'a1', owner: 'Alex', programKey: 'HH_HONORS', accountLast4: '6789', balance: 250_000, statusLevel: 'Diamond', expiresAt: null },
      { id: 'a2', owner: 'Sam', programKey: 'AA_AADVANTAGE', accountLast4: null, balance: 50_000, statusLevel: null, expiresAt: null },
      { id: 'a3', owner: 'Alex', programKey: 'MAR_BONVOY', accountLast4: '1111', balance: 1, statusLevel: null, expiresAt: null },
      { id: 'a4', owner: 'Alex', programKey: 'MAR_BONVOY', accountLast4: '2222', balance: 2, statusLevel: null, expiresAt: null },
    ];
    expect(classifyAccount({ owner: 'alex', accountLast4: '6789', balance: 250_000, statusLevel: 'diamond', expiresAt: null }, 'HH_HONORS', existing)).toMatchObject({ result: 'DUPLICATE', match: { id: 'a1' } });
    expect(classifyAccount({ owner: 'Sam', accountLast4: '5678', balance: 84_000, statusLevel: null, expiresAt: null }, 'AA_AADVANTAGE', existing)).toMatchObject({ result: 'UPDATE', match: { id: 'a2' } });
    expect(classifyAccount({ owner: 'Alex', accountLast4: '3333', balance: 5, statusLevel: null, expiresAt: null }, 'MAR_BONVOY', existing)).toMatchObject({ result: 'NEW', reason: expect.stringContaining('different digits') });
    expect(classifyAccount({ owner: 'Alex', accountLast4: '2222', balance: 2, statusLevel: null, expiresAt: d('2027-01-01') }, 'MAR_BONVOY', existing).result).toBe('UPDATE');
    expect(classifyAccount({ owner: 'Jo', accountLast4: null, balance: 5, statusLevel: null, expiresAt: null }, 'HH_HONORS', existing)).toMatchObject({ result: 'NEW', reason: 'new account' });
  });

  it('finds rows repeated within one file', () => {
    const rows = [
      { sheet: 's', rowNumber: 2, owner: 'Alex', programName: 'Hilton', accountLast4: null },
      { sheet: 's', rowNumber: 3, owner: 'alex', programName: 'hilton', accountLast4: null },
      { sheet: 's', rowNumber: 4, owner: 'Sam', programName: 'Hilton', accountLast4: null },
    ];
    const dupes = duplicatesWithin(rows, (r) => programRowKey(r.owner, `CUSTOM:${r.programName.toLowerCase()}`, r.accountLast4));
    expect([...dupes.entries()].map(([r, first]) => [r.rowNumber, first.rowNumber])).toEqual([[3, 2]]);
  });

  it("keys accounts on owner, the program's registry code and last 4: two programs on consecutive rows are never duplicates", () => {
    expect(programRowKey('Alex', 'C1_MILES', null)).not.toBe(programRowKey('Alex', 'CITI_TYP', null));
    expect(programRowKey('Alex', 'UA_MILEAGEPLUS', '2345')).not.toBe(programRowKey('Alex', 'UA_MILEAGEPLUS', '5678'));
    expect(programRowKey('Alex', 'UA_MILEAGEPLUS', 'ab12')).toBe(programRowKey('alex', 'UA_MILEAGEPLUS', 'AB12'));
    // two credits of one type from two cards are two credits
    const c = { owner: 'Alex', program: 'United MileagePlus', creditType: 'TravelBank cash' };
    expect(creditKey({ ...c, source: 'United Explorer' })).not.toBe(creditKey({ ...c, source: 'United Quest' }));
  });
});

describe('Google Sheets links', () => {
  it('turns sheet and published links into CSV export URLs', () => {
    const id = 'a'.repeat(44);
    expect(googleSheetCsvUrl(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=123`)).toBe(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=123`);
    expect(googleSheetCsvUrl(`https://docs.google.com/spreadsheets/d/${id}/edit?gid=9`)).toBe(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=9`);
    expect(googleSheetCsvUrl(`https://docs.google.com/spreadsheets/d/${id}`)).toBe(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv`);
    expect(googleSheetCsvUrl(`https://docs.google.com/spreadsheets/d/e/2PACX-${id}/pub?output=csv&gid=4`)).toBe(`https://docs.google.com/spreadsheets/d/e/2PACX-${id}/pub?output=csv&gid=4`);
  });

  it('refuses anything that is not Google Sheets over https', () => {
    const id = 'a'.repeat(44);
    for (const bad of [
      `http://docs.google.com/spreadsheets/d/${id}/edit`,
      `https://evil.example/spreadsheets/d/${id}/edit`,
      `https://docs.google.com.evil.example/spreadsheets/d/${id}`,
      `https://user:pw@docs.google.com/spreadsheets/d/${id}`,
      `https://docs.google.com:8443/spreadsheets/d/${id}`,
      `https://docs.google.com/document/d/${id}/edit`,
      'https://docs.google.com/spreadsheets/d/short/edit',
      'not a url',
    ])
      expect(googleSheetCsvUrl(bad)).toBeNull();
  });
});

describe('Loyalty Membership Tracker workbook (v5)', () => {
  const data: TrackerData = {
    owners: [
      { name: 'Alex', label: 'Me', role: 'Me' },
      { name: 'Sam', label: 'Spouse', role: 'Spouse' },
    ],
    programs: [
      { type: programTypeLabel('HOTEL', false), program: 'Hilton Honors', owner: 'Alex', member: 'Me', accountLast4: '6789', tier: 'Diamond', balance: 250_000, centsPerPoint: 0.5, lastUpdated: d('2026-11-01'), expiresAt: d('2027-12-01'), statusExpiresAt: d('2027-03-31'), active: true, lastActivityAt: d('2026-10-01'), notes: 'Aspire card', expiryMonths: 24, expiryRule: 'Expires after 24 months without activity', archived: false, doNotExpire: false, updating: 'Manual only', goalPoints: 300_000 },
      { type: 'Airline', program: 'United MileagePlus', owner: 'Sam', member: 'Spouse', accountLast4: '321z', tier: null, balance: 700, centsPerPoint: 1.2, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true, archived: true, doNotExpire: true, updating: "Don't update" },
    ],
    certificates: [{ owner: 'Spouse', program: 'Marriott Bonvoy', type: 'Marriott Free Night Award 35K', quantity: 1, issuedAt: d('2026-01-15'), expiresAt: d('2027-01-15'), valueCents: 25_000, restrictions: 'Up to 35,000 points', status: 'Available', notes: null }],
    credits: [{ owner: 'Spouse', program: 'United MileagePlus', type: 'TravelBank cash', balanceCents: 5_000, expiresAt: d('2027-12-31'), status: 'Available', source: 'United Explorer', annualCents: 10_000, resets: 'Calendar year', lastUpdated: null, notes: 'After $10k spend' }],
    statuses: [{ owner: 'Me', program: 'World of Hyatt', level: 'Globalist', earnedAt: d('2026-05-01'), expiresAt: d('2028-02-28'), lifetime: false, progress: '45/60 nights', valueCents: 150_000, benefits: ['Suite upgrades', 'Club access'] }],
    cashback: [{ owner: 'Me', merchant: 'Rakuten', balanceCents: 4250, pendingCents: 1000, lifetimeCents: 50_000, expiresAt: null }],
    trips: [{ owner: 'Spouse', kind: 'Flight', provider: 'United', title: 'Flight SFO → EWR', startAt: d('2027-01-14'), endAt: d('2027-01-21'), origin: 'SFO', destination: 'EWR', confirmationLast4: 'QX2B', pointsUsed: 25_000, cashCents: 8640, notes: 'aisle' }],
  };
  const load = async (buf: Buffer) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ExcelJS = require('exceljs') as typeof import('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as never);
    return wb;
  };
  const formulaOf = (v: unknown) => (typeof v === 'object' && v && 'formula' in v ? String((v as { formula: string }).formula) : null);
  /** building and reading a nine-tab workbook takes a few seconds when the whole suite runs at once */
  const SLOW = 30_000;
  const NINE = ['Summary', 'Loyalty_Programs', 'Certificates', 'Credits', 'Elite Status', 'Cashback', 'Trips', 'Expiration Dashboard', 'Dropdown options', 'Dependent lists'];

  it('exports all nine tabs, and the import reads the five data tabs back unchanged, with nothing to report', async () => {
    const sheets = await readUpload(await buildTrackerWorkbook(data), 'tracker.xlsx');
    expect(sheets.map((s) => s.name)).toEqual(NINE);
    const p = parseLoyaltyWorkbook(sheets, 'Alex');
    expect(p.issues).toEqual([]);
    expect(p.sheetsRead.map((s) => [s.name, s.rows])).toEqual([['Loyalty_Programs', 2], ['Certificates', 1], ['Credits', 1], ['Elite Status', 1], ['Cashback', 1], ['Trips', 1]]);
    // the edit form's settings and the account's own expiry rule come back (AwardWallet parity, Phase 5)
    expect(p.programs[0]).toMatchObject({ archived: false, doNotExpire: false, updating: 'MANUAL', goalPoints: 300_000, expiryRule: { type: 'ACTIVITY', months: 24 } });
    expect(p.programs[1]).toMatchObject({ archived: true, doNotExpire: true, updating: 'OFF', goalPoints: null, expiryRule: null });
    expect(p.trips[0]).toMatchObject({ owner: 'Spouse', relationship: 'SPOUSE', kind: 'FLIGHT', provider: 'United', title: 'Flight SFO → EWR', origin: 'SFO', destination: 'EWR', confirmationLast4: 'QX2B', pointsUsed: 25_000, cashCents: 8640, notes: 'aisle' });
    expect(p.trips[0].endAt).toEqual(d('2027-01-21'));
    expect(p.programs[0]).toMatchObject({ rowNumber: 2, programName: 'Hilton Honors', owner: 'Alex', relationship: 'SELF', accountLast4: '6789', balance: 250_000, centsPerPoint: 0.5, estimatedValueCents: 125_000, notes: 'Aspire card' });
    expect(p.programs[0].lastActivityAt).toEqual(d('2026-10-01'));
    expect(p.programs[1]).toMatchObject({ rowNumber: 3, owner: 'Sam', relationship: 'SPOUSE', accountLast4: '321z' });
    expect(p.certificates[0]).toMatchObject({ owner: 'Spouse', relationship: 'SPOUSE', name: 'Marriott Free Night Award 35K', valueCents: 25_000, pointCap: 35_000 });
    expect(p.credits[0]).toMatchObject({ rowNumber: 2, owner: 'Spouse', program: 'United MileagePlus', creditType: 'TravelBank cash', source: 'United Explorer', balanceCents: 5_000, annualCents: 10_000, resets: 'Calendar year', status: 'AVAILABLE', notes: 'After $10k spend' });
    expect(p.statuses[0]).toMatchObject({ owner: 'Me', relationship: 'SELF', level: 'Globalist', progress: 45, required: 60, benefits: ['Suite upgrades', 'Club access'] });
    expect(p.cashback[0]).toMatchObject({ merchant: 'Rakuten', balanceCents: 4250, pendingCents: 1000, lifetimeCents: 50_000 });
    // and the three people in the file are two: Alex is Me, Sam is the Spouse on the other tabs
    const who = ownerResolver([...p.programs, ...p.certificates, ...p.credits, ...p.statuses, ...p.cashback], [{ nickname: 'Alex', relationship: 'SELF', isPrimary: true }]);
    const owners = new Set([...p.programs, ...p.certificates, ...p.credits, ...p.statuses, ...p.cashback].map((r) => who(r.owner, r.relationship).owner));
    expect([...owners].sort()).toEqual(['Alex', 'Sam']);
  }, SLOW);

  it('the export fills the household into the Summary and the owner drop-downs', async () => {
    const wb = await load(await buildTrackerWorkbook(data));
    const sum = wb.getWorksheet('Summary')!;
    expect([sum.getCell('B4').value, sum.getCell('C4').value, sum.getCell('D4').value, sum.getCell('E4').value]).toEqual(['Alex (Me)', 'Sam (Spouse)', 'Children', 'Household']);
    const dd = wb.getWorksheet('Dropdown options')!;
    expect([dd.getCell('F2').value, dd.getCell('F3').value]).toEqual(['Alex', 'Sam']);
    // with the household's names in it, Account Owner takes only those
    expect(wb.getWorksheet('Loyalty_Programs')!.getCell('C2').dataValidation).toMatchObject({ showErrorMessage: true });
    const dep = wb.getWorksheet('Dependent lists')!;
    expect([dep.getCell('J2').value, dep.getCell('K2').value, dep.getCell('J3').value, dep.getCell('K3').value]).toEqual(['Alex', 'Me', 'Sam', 'Spouse']);
    // a program row with no expiry date keeps the EDATE(last activity, months) formula
    const lp = wb.getWorksheet('Loyalty_Programs')!;
    expect(formulaOf(lp.getCell('K3').value)).toBe('IF(AND(ISNUMBER(N3),ISNUMBER(O3)),EDATE(N3,O3),"")');
    expect(lp.getCell('E3').value).toBe('…321z');
  }, SLOW);

  it('the empty template: nine tabs, the v5 headers, Summary and dashboard formulas, drop-downs, yellow input cells, no data and no names', async () => {
    const wb = await load(await buildTemplateWorkbook());
    expect(wb.worksheets.map((w) => w.name)).toEqual(NINE);
    const header = (name: string) => (wb.getWorksheet(name)!.getRow(1).values as unknown[]).slice(1);
    expect(header('Loyalty_Programs')).toEqual([...COLUMNS.programs]);
    expect(header('Loyalty_Programs')).toHaveLength(23);
    expect(header('Trips')).toEqual([...COLUMNS.trips]);
    expect(header('Certificates')).toEqual([...COLUMNS.certificates]);
    expect(header('Credits')).toEqual([...COLUMNS.credits]);
    expect(header('Elite Status')).toEqual([...COLUMNS.status]);
    expect(header('Cashback')).toEqual([...COLUMNS.cashback]);

    // no data rows: the identifying cells of every data tab are empty
    const lp = wb.getWorksheet('Loyalty_Programs')!;
    for (let r = 2; r <= 512; r++) expect(lp.getCell(`B${r}`).value).toBeNull();
    expect(lp.rowCount).toBe(512);
    // formulas on every row, as in the tracker
    expect(formulaOf(lp.getCell('I2').value)).toBe('IF(AND(ISNUMBER(G2),ISNUMBER(H2)),G2*H2/100,"")');
    expect(formulaOf(lp.getCell('R512').value)).toContain('SUMIFS(Credits!$D$2:$D$501,Credits!$A$2:$A$501,$D512,Credits!$B$2:$B$501,$B512,Credits!$F$2:$F$501,"Available")');
    expect(lp.getCell('E2').numFmt).toBe('0');
    expect(formulaOf(wb.getWorksheet('Credits')!.getCell('K2').value)).toBe('IF(ISNUMBER(E2),E2-TODAY(),"")');
    // drop-downs, including the dependent ones (program → tiers; account owner → household member)
    expect(lp.getCell('A2').dataValidation).toMatchObject({ type: 'list', formulae: ["'Dropdown options'!$A$2:$A$14"] });
    // one validation for the whole column, relative to its first row (Excel moves $B2 down with each row)
    expect(lp.getCell('F300').dataValidation?.formulae?.[0]).toContain("OFFSET('Dependent lists'!$E$1,MATCH($B2,'Dependent lists'!$D$2:$D$2000,0)");
    expect(lp.getCell('D2').dataValidation?.formulae?.[0]).toContain("'Dependent lists'!$J$2:$J$2000");
    // Owner takes only the drop-down's values (Me, Spouse, Child, or a name added to the list)
    expect(wb.getWorksheet('Certificates')!.getCell('A2').dataValidation).toMatchObject({ formulae: ["'Dropdown options'!$G$2:$G$20"], showErrorMessage: true });
    expect(wb.getWorksheet('Credits')!.getCell('C2').dataValidation?.formulae?.[0]).toContain("'Dependent lists'!$M$2:$M$2000");
    // the cells that are the member's to fill are yellow
    expect((lp.getCell('G2').fill as { fgColor?: { argb?: string } }).fgColor?.argb).toBe('FFFFF2CC');
    expect((wb.getWorksheet('Credits')!.getCell('D501').fill as { fgColor?: { argb?: string } }).fgColor?.argb).toBe('FFFFF2CC');

    // Summary: Me / Spouse / Children / Household, by the Household Member and Owner columns
    const sum = wb.getWorksheet('Summary')!;
    expect([sum.getCell('B4').value, sum.getCell('C4').value, sum.getCell('D4').value, sum.getCell('E4').value]).toEqual(['Me', 'Spouse', 'Children', 'Household']);
    expect(formulaOf(sum.getCell('B5').value)).toBe('COUNTIFS(Loyalty_Programs!$D$2:$D$512,"Me",Loyalty_Programs!$M$2:$M$512,"Yes")');
    expect(formulaOf(sum.getCell('D5').value)).toBe('COUNTIFS(Loyalty_Programs!$D$2:$D$512,"Child",Loyalty_Programs!$M$2:$M$512,"Yes")');
    expect(formulaOf(sum.getCell('C10').value)).toBe('SUMIFS(Credits!$D$2:$D$501,Credits!$A$2:$A$501,"Spouse",Credits!$F$2:$F$501,"Available")');
    // Children counts "Child" and each name typed under By child
    expect(formulaOf(sum.getCell('D8').value)).toBe(
      'SUMIFS(Cashback!$C$2:$C$501,Cashback!$A$2:$A$501,"Child")+IF($A$29="",0,SUMIFS(Cashback!$C$2:$C$501,Cashback!$A$2:$A$501,$A$29))+IF($A$30="",0,SUMIFS(Cashback!$C$2:$C$501,Cashback!$A$2:$A$501,$A$30))+IF($A$31="",0,SUMIFS(Cashback!$C$2:$C$501,Cashback!$A$2:$A$501,$A$31))',
    );
    expect(formulaOf(sum.getCell('E11').value)).toBe('SUM(E7:E10)');
    expect([sum.getCell('A17').value, sum.getCell('A18').value, sum.getCell('A25').value, sum.getCell('A26').value]).toEqual(['Cashback', 'Shopping Portal', 'Membership', 'Other']);
    // By child: three blank rows to type names into
    expect(sum.getCell('A28').value).toBe('By child');
    expect([sum.getCell('A29').value, sum.getCell('A30').value, sum.getCell('A31').value]).toEqual([null, null, null]);
    expect(formulaOf(sum.getCell('E29').value)).toBe('IF($A29="","",C29+D29)');

    const dash = wb.getWorksheet('Expiration Dashboard')!;
    const formulas: string[] = [];
    dash.eachRow((row) => row.eachCell((cell) => formulaOf(cell.value) && formulas.push(formulaOf(cell.value) as string)));
    expect(formulas.some((f) => f.startsWith('COUNTIFS(') && f.includes('TODAY()+30'))).toBe(true);
    expect(formulas.some((f) => f.includes('Loyalty_Programs!K2-TODAY()'))).toBe(true);
    // every Loyalty_Programs row, to the last
    expect(formulas.some((f) => f.includes('Loyalty_Programs!K512-TODAY()'))).toBe(true);

    // reference lists are there; household names are not
    const lists = wb.getWorksheet('Dropdown options')!;
    expect(lists.getCell('A2').value).toBe('Airline');
    expect(lists.getCell('C7').value).toBe('Business Partner');
    expect(lists.getCell('H1').value).toBe('ProgramName');
    expect(lists.getCell('F2').value).toBeNull();
    expect([lists.getCell('G2').value, lists.getCell('G3').value, lists.getCell('G4').value, lists.getCell('G5').value]).toEqual(['Me', 'Spouse', 'Child', null]);
    const dep = wb.getWorksheet('Dependent lists')!;
    expect(dep.getCell('J1').value).toBe('Account Owner');
    expect(dep.getCell('J2').value).toBeNull();
    expect(dep.getCell('E2').value).not.toBeNull();
    expect(wb.creator).toBe('PointWise');
    expect(wb.lastModifiedBy).toBe('PointWise');

    // and importing it finds nothing to import and nothing to complain about
    const p = parseLoyaltyWorkbook(await readUpload(await buildTemplateWorkbook(), 'template.xlsx'), 'Me');
    expect(p.issues).toEqual([]);
    expect(p.sheetsRead.map((s) => [s.name, s.rows])).toEqual([['Loyalty_Programs', 0], ['Certificates', 0], ['Credits', 0], ['Elite Status', 0], ['Cashback', 0], ['Trips', 0]]);
  }, SLOW);

  it('v5 with children: Household Member "Child", names as Account Owner, a By child row each, and back again', async () => {
    const kids: TrackerData = {
      ...data,
      owners: [...data.owners!, { name: 'Jo', label: 'Jo', role: 'Child' }, { name: 'Max', label: 'Max', role: 'Child' }, { name: 'Lee', label: 'Lee', role: 'Child' }],
      programs: [
        ...data.programs,
        { type: 'Airline', program: 'Delta SkyMiles', owner: 'Jo', member: 'Child', accountLast4: '1111', tier: null, balance: 5_000, centsPerPoint: 1.2, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true },
        { type: 'Airline', program: 'Delta SkyMiles', owner: 'Max', member: 'Child', accountLast4: '2222', tier: null, balance: 3_000, centsPerPoint: 1.2, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true },
        { type: 'Airline', program: 'Delta SkyMiles', owner: 'Lee', member: 'Child', accountLast4: null, tier: null, balance: 0, centsPerPoint: 1.2, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true },
      ],
      cashback: [...data.cashback, { owner: 'Max', merchant: 'Rakuten', balanceCents: 500, pendingCents: 0, lifetimeCents: 500, expiresAt: null }],
    };
    const buf = await buildTrackerWorkbook(kids);
    const wb = await load(buf);
    const sum = wb.getWorksheet('Summary')!;
    expect([sum.getCell('B4').value, sum.getCell('C4').value, sum.getCell('D4').value, sum.getCell('E4').value]).toEqual(['Alex (Me)', 'Sam (Spouse)', 'Children', 'Household']);
    expect([sum.getCell('A29').value, sum.getCell('A30').value, sum.getCell('A31').value]).toEqual(['Jo', 'Max', 'Lee']);
    expect(formulaOf(sum.getCell('C30').value)).toBe('IF($A30="","",SUMIFS(Loyalty_Programs!$I$2:$I$512,Loyalty_Programs!$C$2:$C$512,$A30,Loyalty_Programs!$M$2:$M$512,"Yes"))');
    const dd = wb.getWorksheet('Dropdown options')!;
    const col = (ws: typeof dd, c: string) => [2, 3, 4, 5, 6, 7].map((r) => ws.getCell(`${c}${r}`).value);
    expect(col(dd, 'F')).toEqual(['Alex', 'Sam', 'Jo', 'Max', 'Lee', null]);
    expect(col(dd, 'G')).toEqual(['Me', 'Spouse', 'Jo', 'Max', 'Lee', 'Child']);
    const dep = wb.getWorksheet('Dependent lists')!;
    expect(col(dep, 'K')).toEqual(['Me', 'Spouse', 'Child', 'Child', 'Child', null]);
    const lp = wb.getWorksheet('Loyalty_Programs')!;
    expect([lp.getCell('C4').value, lp.getCell('D4').value, lp.getCell('E4').value]).toEqual(['Jo', 'Child', '…1111']);

    // read back: five people, the three children apart, nothing to report
    const p = parseLoyaltyWorkbook(await readUpload(buf, 'tracker.xlsx'), 'Alex');
    expect(p.issues).toEqual([]);
    const all = [...p.programs, ...p.certificates, ...p.credits, ...p.statuses, ...p.cashback];
    const who = ownerResolver(all, [{ nickname: 'Alex', relationship: 'SELF', isPrimary: true }]);
    const people = new Map<string, string | null>();
    for (const r of all) {
      const o = who(r.owner, r.relationship);
      expect(o.ambiguous).toBeUndefined();
      if (o.relationship || !people.has(o.owner)) people.set(o.owner, o.relationship);
    }
    expect([...people.entries()].sort()).toEqual([['Alex', 'SELF'], ['Jo', 'CHILD'], ['Lee', 'CHILD'], ['Max', 'CHILD'], ['Sam', 'SPOUSE']]);
    expect(p.cashback.find((c) => c.owner === 'Max')).toMatchObject({ balanceCents: 500 });
    // the same account of two children is two accounts
    expect(new Set(p.programs.filter((r) => r.programName === 'Delta SkyMiles').map((r) => programRowKey(who(r.owner, r.relationship).owner, 'DELTA', r.accountLast4))).size).toBe(3);
  }, SLOW);

  it('writes each data tab as CSV, keeping text that looks like a formula as text', () => {
    const programs = trackerCsv({ ...data, programs: [{ ...data.programs[0], program: '=HYPERLINK("x")' }] }, 'programs').split('\r\n');
    expect(programs[0]).toBe(COLUMNS.programs.join(','));
    expect(programs[1]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(programs[1]).toContain('1250.00');
    expect(trackerCsv(data, 'certificates').split('\r\n')[1]).toBe('Spouse,Marriott Bonvoy,Marriott Free Night Award 35K,1,2026-01-15,2027-01-15,250.00,"Up to 35,000 points",Available,');
    expect(trackerCsv(data, 'credits').split('\r\n')[1]).toBe('Spouse,United MileagePlus,TravelBank cash,50.00,2027-12-31,Available,United Explorer,100.00,Calendar year,,,After $10k spend');
    expect(trackerCsv(data, 'status').split('\r\n')[1]).toContain('45/60 nights');
    expect(trackerCsv(data, 'cashback').split('\r\n')[1]).toBe('Me,Rakuten,42.50,10.00,500.00,');
    expect(programTypeLabel('OTHER', true)).toBe('Credit Card Rewards');
    expect(programTypeLabel('NOPE', false)).toBe('Other');
  });
});

describe('loyalty import: the v2 tracker as a member fills it in', () => {
  // synthetic: the shape of a real v2 workbook (names on Loyalty_Programs, roles elsewhere, blank formatted rows)
  const blank = (n: number, width: number) => Array.from({ length: n }, () => Array.from({ length: width }, () => null));
  const v2: Sheet[] = [
    { name: 'Summary', rows: [['Household Loyalty Summary'], [], [null, 'Alex (Me)', 'Sam (Spouse)', 'Household'], ['Programs tracked', 3, 2, 5]] },
    {
      name: 'Loyalty_Programs',
      rows: [
        [...COLUMNS.programs],
        ['Credit Card Rewards', 'Capital One Miles', 'Alex', 'Me', null, null, 120_000, 1.8, 2160, null, '', null, 'Yes', null, null, 'No expiry while open', 'Venture X', '', 2160],
        ['Credit Card Rewards', 'Citi ThankYou Rewards', 'Alex', 'Me', null, null, 20_000, 1.6, 320, null, '', null, 'Yes', null, null, null, null, '', 320],
        ['Airline', 'United MileagePlus', 'Alex', 'Me', 'XY012345', 'Member', 1_000, 1.2, 12, null, '', null, 'Yes', null, null, null, null, 50, 62],
        ['Airline', 'United MileagePlus', 'Sam', 'Spouse', 'XY015678', 'Member', 700, 1.2, 8.4, null, '', null, null, null, null, null, null, 50, 58.4],
        ['Hotel', 'World of Hyatt', 'Sam', 'Spouse', '987654321z', 'Discoverist', 5_000, 1.5, 75, null, '', null, 'Yes', null, 24, '24 months without activity', null, '', 75],
        // the template's formatted rows: formulas that show "", no program
        ...Array.from({ length: 40 }, () => [null, null, null, null, null, null, null, null, '', null, '', null, null, null, null, null, null, '', '']),
      ],
    },
    { name: 'Certificates', rows: [[...COLUMNS.certificates], ['Me', 'Hilton Honors', 'Free Night Reward', null, null, null, null, 'Aspire', null, null], ['Spouse', 'IHG One Rewards', 'Anniversary free night', null, null, null, null, null, null, null], ...blank(30, 10)] },
    {
      name: 'Credits',
      rows: [
        [...COLUMNS.credits],
        ['Me', 'United MileagePlus', 'TravelBank cash', 50, null, 'Available', 'United Quest', 50, 'Calendar year', null, '', null],
        ['Me', 'United MileagePlus', 'TravelBank cash', null, null, 'Available', 'United Explorer', 100, 'Calendar year', null, '', null],
        ['Spouse', 'Southwest Rapid Rewards', 'Travel Funds', 123.45, null, 'Available', null, null, null, null, '', 'No expiration'],
        ...Array.from({ length: 30 }, () => [null, null, null, null, null, null, null, null, null, null, '', null]),
      ],
    },
    { name: 'Elite Status', rows: [[...COLUMNS.status], ['Me', 'Hilton Honors', 'Diamond', null, null, null, null, null, 'Card benefit'], ['Spouse', 'Marriott Bonvoy', 'Silver', null, null, null, null, null, null]] },
    { name: 'Cashback', rows: [[...COLUMNS.cashback], ['Me', 'Discover it', 12.34], ['Me', 'BofA Unlimited Cash Rewards'], ['Spouse', 'Amex Blue Cash Everyday'], ...blank(20, 6)] },
    { name: 'Expiration Dashboard', rows: [['Expiration Dashboard'], ['2026-12-04']] },
    { name: 'Dropdown options', rows: [['Program Type', 'Certificate Status', 'Household Member', 'Yes/No', null, 'AccountOwner', 'Owner', 'ProgramName'], ['Airline', 'Available', 'Me', 'Yes', null, 'Alex', 'Me', 'Delta SkyMiles']] },
    // has a Program and a Credit Type column, and must not be read as Credits
    { name: 'Dependent lists', rows: [['Program Type', 'Program Name', null, 'Program', 'Status Tier', null, 'Program', 'Certificate Type', null, 'Account Owner', 'Household Member', null, 'Program', 'Credit Type'], ['Airline', 'Delta SkyMiles', null, 'Delta SkyMiles', 'Member', null, 'Hilton Honors', 'Free Night Reward', null, 'Alex', 'Me', null, 'Southwest Rapid Rewards', 'Travel Funds']] },
  ];
  const p = parseLoyaltyWorkbook(v2, 'Alex');

  it('reads the five data tabs, skips the four helper tabs without a word, and ignores the blank formatted rows', () => {
    expect(HELPER_SHEETS).toEqual(['Summary', 'Expiration Dashboard', 'Dropdown options', 'Dependent lists']);
    expect(p.issues).toEqual([]);
    expect(p.sheetsRead.map((s) => [s.name, s.kind, s.rows])).toEqual([
      ['Loyalty_Programs', 'PROGRAMS', 5],
      ['Certificates', 'CERTIFICATES', 2],
      ['Credits', 'CREDITS', 3],
      ['Elite Status', 'STATUS', 2],
      ['Cashback', 'CASHBACK', 3],
    ]);
    // spreadsheet row numbers, 1-based, as Excel shows them
    expect(p.programs.map((r) => r.rowNumber)).toEqual([2, 3, 4, 5, 6]);
    expect(p.credits.map((r) => r.rowNumber)).toEqual([2, 3, 4]);
  });

  it('an unknown tab is reported; a file with none of the five tabs is an error', () => {
    const q = parseLoyaltyWorkbook([...v2, { name: 'My notes', rows: [['anything']] }], 'Alex');
    expect(q.issues).toEqual([expect.objectContaining({ sheet: 'My notes', severity: 'WARNING' })]);
    const none = parseLoyaltyWorkbook([{ name: 'Summary', rows: [['x']] }, { name: 'Sheet1', rows: [['hello']] }], 'Alex');
    expect(none.issues.map((i) => i.severity)).toEqual(['WARNING', 'ERROR']);
  });

  it('reads Credits: program, type, the card it comes from, balance (blank is unknown), annual value and resets', () => {
    expect(p.credits.map((c) => [c.owner, c.program, c.creditType, c.source, c.balanceCents, c.annualCents, c.resets])).toEqual([
      ['Me', 'United MileagePlus', 'TravelBank cash', 'United Quest', 5_000, 5_000, 'Calendar year'],
      ['Me', 'United MileagePlus', 'TravelBank cash', 'United Explorer', null, 10_000, 'Calendar year'],
      ['Spouse', 'Southwest Rapid Rewards', 'Travel Funds', null, 12_345, null, null],
    ]);
    expect(duplicatesWithin(p.credits, creditKey).size).toBe(0);
  });

  it('reads Cashback by its Merchant column, a blank balance being $0', () => {
    expect(p.cashback.map((c) => [c.owner, c.merchant, c.balanceCents])).toEqual([
      ['Me', 'Discover it', 1_234],
      ['Me', 'BofA Unlimited Cash Rewards', 0],
      ['Spouse', 'Amex Blue Cash Everyday', 0],
    ]);
  });

  it('keeps the last 4 characters of each account number, as written', () => {
    expect(p.programs.map((r) => r.accountLast4)).toEqual([null, null, '2345', '5678', '321z']);
    // an Expiry Rule PointWise understands becomes the account's own rule rather than a note
    expect(p.programs[4].notes).toBeNull();
    expect(p.programs[4].expiryRule).toEqual({ type: 'ACTIVITY', months: 24 });
  });

  it('Me and the Account Owner name are one person; Spouse and the name paired with it are one person', () => {
    const all = [...p.programs, ...p.certificates, ...p.credits, ...p.statuses, ...p.cashback];
    // the primary member is called something else in PointWise; no spouse yet
    const who = ownerResolver(all, [{ nickname: 'Alex Kim', relationship: 'SELF', isPrimary: true }]);
    const people = new Map<string, number>();
    for (const r of all) people.set(who(r.owner, r.relationship).owner, (people.get(who(r.owner, r.relationship).owner) ?? 0) + 1);
    // Alex: 3 programs, 1 certificate, 2 credits, 1 status, 2 cash back; Sam: 2, 1, 1, 1, 1
    expect([...people.entries()].sort()).toEqual([['Alex Kim', 9], ['Sam', 6]]);
    expect(who('Spouse', 'SPOUSE')).toEqual({ owner: 'Sam', relationship: 'SPOUSE' });
    expect(who('Alex', 'SELF')).toEqual({ owner: 'Alex Kim', relationship: 'SELF' });
  });

  it('an existing spouse in the household is the Spouse of the file, whatever the file calls them', () => {
    const members = [
      { nickname: 'Alex', relationship: 'SELF', isPrimary: true },
      { nickname: 'Samantha', relationship: 'SPOUSE', isPrimary: false },
    ];
    const who = ownerResolver([{ owner: 'Sam', relationship: 'SPOUSE' }, { owner: 'Spouse', relationship: 'SPOUSE' }], members);
    expect(who('Sam', 'SPOUSE').owner).toBe('Samantha');
    expect(who('Spouse', 'SPOUSE').owner).toBe('Samantha');
    // children are not merged by role: two children are two people
    const kids = ownerResolver([{ owner: 'Jo', relationship: 'CHILD' }, { owner: 'Max', relationship: 'CHILD' }], members);
    expect([kids('Jo', 'CHILD').owner, kids('Max', 'CHILD').owner]).toEqual(['Jo', 'Max']);
    // "Child" could be either: refused with both names, never a new member called "Child"
    expect(kids('Child', 'CHILD')).toEqual({ owner: 'Child', relationship: 'CHILD', ambiguous: ['Jo', 'Max'] });
  });

  it('v5 children: each child is their own member; "Child" alone is that child only when there is one', () => {
    const members = [
      { nickname: 'Alex', relationship: 'SELF', isPrimary: true },
      { nickname: 'Samantha', relationship: 'SPOUSE', isPrimary: false },
      { nickname: 'Jo', relationship: 'CHILD', isPrimary: false },
      { nickname: 'Maxine', relationship: 'CHILD', isPrimary: false },
    ];
    // the file names three children by Account Owner, all with Household Member "Child"
    const rows = [
      { owner: 'Alex', relationship: 'SELF' as const },
      { owner: 'Sam', relationship: 'SPOUSE' as const },
      { owner: 'Jo', relationship: 'CHILD' as const },
      { owner: 'Max', relationship: 'CHILD' as const },
      { owner: 'Lee', relationship: 'CHILD' as const },
      { owner: 'Child', relationship: 'CHILD' as const },
    ];
    const who = ownerResolver(rows, members);
    expect(who('Sam', 'SPOUSE').owner).toBe('Samantha');
    expect(who('Jo', 'CHILD').owner).toBe('Jo');
    // two children in the household and three in the file: names never merge across children
    expect(who('Max', 'CHILD').owner).toBe('Max');
    expect(who('Lee', 'CHILD').owner).toBe('Lee');
    // a name alone on another tab is that child
    expect(who('Jo', null)).toEqual({ owner: 'Jo', relationship: null });
    expect(who('Child', 'CHILD').ambiguous).toEqual(['Jo', 'Max', 'Lee']);
    // the household has one child and the file names one: the same child, whatever the file calls them
    const one = ownerResolver([{ owner: 'Sammy', relationship: 'CHILD' }, { owner: 'Child', relationship: 'CHILD' }], [members[0], members[2]]);
    expect(one('Sammy', 'CHILD').owner).toBe('Jo');
    expect(one('Child', 'CHILD')).toEqual({ owner: 'Jo', relationship: 'CHILD' });
    // two household children and no names in the file: "Child" is ambiguous too
    expect(ownerResolver([], members)('Child', 'CHILD').ambiguous).toEqual(['Jo', 'Maxine']);
    // "Other" is a role, not a name; and two different "other" people are never merged
    expect(relationshipOf('Other')).toBe('OTHER');
    const others = ownerResolver([{ owner: 'Grandma', relationship: 'OTHER' }], [members[0], { nickname: 'Nanny', relationship: 'OTHER', isPrimary: false }]);
    expect(others('Grandma', 'OTHER').owner).toBe('Grandma');
  });

  it('already tracked: one existing record per row, the one with the same detail first', () => {
    const key = (x: { k: string }) => x.k;
    const rows = [
      { k: 'ihg', d: 'premier' },
      { k: 'ihg', d: 'traveler' },
      { k: 'hilton', d: '' },
    ];
    // nothing tracked: all new
    expect(alreadyTracked(rows, [], (r) => [r.k], key, (r) => r.d, (e: { k: string; d: string }) => e.d).size).toBe(0);
    // one IHG night tracked (the Traveler one): that row only
    expect([...alreadyTracked(rows, [{ k: 'ihg', d: 'traveler' }], (r) => [r.k], key, (r) => r.d, (e) => e.d)].map((r) => r.d)).toEqual(['traveler']);
    // both tracked, one with its detail edited since: both rows matched
    expect(alreadyTracked(rows, [{ k: 'ihg', d: 'traveler' }, { k: 'ihg', d: 'premier card (old note)' }], (r) => [r.k], key, (r) => r.d, (e) => e.d).size).toBe(2);
    // a fallback key (no program) still matches
    expect(alreadyTracked(rows, [{ k: '', d: '' }], (r) => [r.k, ''], key, (r) => r.d, (e) => e.d).size).toBe(1);
  });

  it('Quantity 0 is a certificate not held yet (read, then skipped by the preview); over 99 is refused', () => {
    const p = parseLoyaltyWorkbook([{ name: 'Certificates', rows: [['Owner', 'Program', 'Certificate Type', 'Quantity', 'Expiration Date'], ['Me', 'Hilton Honors', 'Free Night Reward', 0, null], ['Me', 'Hilton Honors', 'Free Night Reward', 100, null]] }], 'Me');
    expect(p.certificates.map((c) => [c.rowNumber, c.quantity])).toEqual([[2, 0]]);
    expect(p.issues).toEqual([expect.objectContaining({ row: 3, message: 'Quantity "100" must be a whole number from 0 to 99' })]);
  });

  it('Membership rows are memberships, typed from the name', () => {
    expect(programTypeOf('Membership')).toBe('MEMBERSHIP');
    expect(programTypeOf('Trusted traveler')).toBe('MEMBERSHIP');
    expect(membershipKindOf('Global Entry', 'MEMBERSHIP')).toBe('GLOBAL_ENTRY');
    expect(membershipKindOf('U.S. Passport', 'MEMBERSHIP')).toBe('PASSPORT');
    expect(membershipKindOf('Korean Passport', null)).toBe('PASSPORT');
    expect(membershipKindOf('TSA PreCheck', 'OTHER')).toBe('TSA_PRECHECK');
    expect(membershipKindOf('NEXUS', 'MEMBERSHIP')).toBe('NEXUS');
    expect(membershipKindOf('SENTRI', 'MEMBERSHIP')).toBe('SENTRI');
    expect(membershipKindOf('CLEAR Plus', 'MEMBERSHIP')).toBe('CLEAR');
    expect(membershipKindOf('Priority Pass Select', 'OTHER')).toBe('PRIORITY_PASS');
    expect(membershipKindOf('DragonPass', 'MEMBERSHIP')).toBe('DRAGONPASS');
    expect(membershipKindOf('United Club', 'MEMBERSHIP')).toBe('AIRLINE_CLUB');
    expect(membershipKindOf('Costco Executive', 'MEMBERSHIP')).toBe('OTHER');
    // a points program is not a membership, even under Other
    expect(membershipKindOf('Hilton Honors', 'HOTEL')).toBeNull();
    expect(membershipKindOf('Corner Bakery Club', 'OTHER')).toBeNull();
    expect(membershipKindOf('Clear Rewards', 'DINING')).toBeNull();
  });

  it('a certificate is its person, program, type and expiry', () => {
    const base = { owner: 'Alex', name: 'Free Night Reward', expiresAt: null };
    expect(certKey({ ...base, program: 'Hilton Honors' })).not.toBe(certKey({ ...base, program: 'Marriott Bonvoy' }));
    expect(certKey({ ...base, program: 'Hilton Honors' })).toBe(certKey({ ...base, owner: 'alex', program: 'HILTON HONORS' }));
  });
});

describe('loyalty import: rows it refuses', () => {
  it('reports every refused row with its reason', () => {
    const p = parseLoyaltyWorkbook(
      [
        { name: 'Loyalty_Programs', rows: [['Program Name', 'Points Balance', 'Point Value'], ['Huge', 2_000_000_000, null], ['Odd value', 10, 250], ['Blank balance', null, null]] },
        { name: 'Certificates', rows: [['Certificate Type', 'Expiration Date', 'Estimated Value'], [null, '2027-01-01', null], ['Free night', '2027-01-01', '-$5']] },
        { name: 'Cashback', rows: [['Merchant', 'Balance'], [null, 5]] },
      ],
      'Me',
    );
    const msgs = p.issues.map((i) => i.message);
    expect(msgs).toEqual(expect.arrayContaining(['Points balance is too large', 'Estimated value cannot be negative', 'A balance without a merchant was skipped', expect.stringContaining('over 100¢')]));
    // a row with no certificate type and no program is a blank template row, not a problem
    expect(msgs).not.toContain('Certificate type is missing');
    expect(p.programs.map((x) => [x.programName, x.balance, x.centsPerPoint])).toEqual([['Odd value', 10, null], ['Blank balance', 0, null]]);
  });
});

describe('loyalty import: sheets without a telling name', () => {
  const sheet = (rows: unknown[][]) => ({ name: 'Sheet1', rows: rows as Sheet['rows'] });
  it('picks the kind whose columns match best', () => {
    // a programs tab with a "Status Tier" column is not the Elite Status sheet
    expect(sheetKind(sheet([['Program Type', 'Program Name', 'Account Owner', 'Status Tier', 'Points Balance']]))).toBe('PROGRAMS');
    // program name + balance alone could be either: the programs sheet wins the tie
    expect(sheetKind(sheet([['Program Name', 'Points Balance', 'Owner']]))).toBe('PROGRAMS');
    expect(sheetKind(sheet([['Owner', 'Merchant', 'Balance', 'Pending']]))).toBe('CASHBACK');
    expect(sheetKind(sheet([['Owner', 'Program', 'Status Level', 'Lifetime Status']]))).toBe('STATUS');
    expect(sheetKind(sheet([['Certificate Type', 'Expiration Date']]))).toBe('CERTIFICATES');
    expect(sheetKind(sheet([['nothing']]))).toBeNull();
    // a name that does not fit its columns falls back to the columns
    expect(sheetKind({ name: 'Certificates', rows: [['Program Name', 'Points Balance']] })).toBe('PROGRAMS');
  });
});

describe('workbook phase 5: settings, expiry rules and trips', () => {
  it('reads the Updating column', () => {
    expect(updatingOf("Don't update")).toBe('OFF');
    expect(updatingOf('off')).toBe('OFF');
    expect(updatingOf('Manual only')).toBe('MANUAL');
    expect(updatingOf('Background')).toBe('BACKGROUND');
    expect(updatingOf('Balance Watch')).toBe('BACKGROUND');
    expect(updatingOf('')).toBeNull();
    expect(updatingOf('sometimes')).toBeNull();
  });

  it('reads an expiry rule from the text and the months', () => {
    expect(expiryRuleOf('Never expires', null)).toEqual({ type: 'NEVER', months: null });
    expect(expiryRuleOf("Don't expire", 12)).toEqual({ type: 'NEVER', months: null });
    expect(expiryRuleOf('Kept while the card is open', null)).toEqual({ type: 'WHILE_CARD_OPEN', months: null });
    expect(expiryRuleOf('Expires 36 months after earning', null)).toEqual({ type: 'FIXED', months: 36 });
    expect(expiryRuleOf('Fixed: 3 years', null)).toEqual({ type: 'FIXED', months: 36 });
    expect(expiryRuleOf('fixed', null)).toBeNull();
    expect(expiryRuleOf('18 months of inactivity', null)).toEqual({ type: 'ACTIVITY', months: 18 });
    expect(expiryRuleOf('after activity', null)).toBeNull();
    expect(expiryRuleOf(null, 24)).toEqual({ type: 'ACTIVITY', months: 24 });
    expect(expiryRuleOf(null, 999)).toBeNull();
    expect(expiryRuleOf('something else', 12)).toBeNull();
    expect(expiryRuleOf(null, null)).toBeNull();
  });

  it('reads a Trips sheet and skips a row without a date or a title', () => {
    const p = parseLoyaltyWorkbook([
      {
        name: 'Trips',
        rows: [
          ['Owner', 'Kind', 'Provider', 'Trip', 'From', 'To', 'Confirmation', 'Cash Paid'],
          ['Me', 'Hotel', 'Harbor Inn', 'Stay: Harbor Inn', '2027-03-02', '2027-03-01', 'ab-12 3456', '$612.00'],
          ['Me', 'Train', '', 'Boston to New York', '2027-04-01', '', '', ''],
          ['Me', 'Something', '', 'Mystery', '2027-05-01', '', '', ''],
          ['Me', 'Flight', 'United', 'No date', '', '', '', ''],
        ],
      },
    ]);
    expect(p.trips.map((t) => [t.kind, t.provider, t.title, t.endAt, t.confirmationLast4, t.cashCents])).toEqual([
      ['HOTEL', 'Harbor Inn', 'Stay: Harbor Inn', null, '3456', 61_200],
      ['TRAIN', 'Boston to New York', 'Boston to New York', null, null, null],
      ['OTHER', 'Mystery', 'Mystery', null, null, null],
    ]);
    expect(p.issues).toEqual([expect.objectContaining({ row: 5, severity: 'WARNING', message: expect.stringContaining('start date') })]);
  });
});
