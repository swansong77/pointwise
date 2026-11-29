import {
  accountLast4,
  CatalogProgram,
  certCategoryOf,
  certStatusOf,
  certSubtypeOf,
  classifyAccount,
  duplicatesWithin,
  findLoyaltyHeader,
  googleSheetCsvUrl,
  matchProgram,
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
import { buildTemplateWorkbook, buildTrackerWorkbook, trackerCsv, programTypeLabel } from '../../../src/loyalty/loyalty-workbook';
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
    ['Alex', 'IHG', 'IHG Anniversary Night', 0, null, '2027-04-30', 50, null, null, null],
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
    expect(accountLast4('…ab12')).toBe('AB12');
    expect(accountLast4(null)).toBeNull();
    expect(accountLast4('---')).toBeNull();
  });

  it('finds sheets by name and header rows below a title', () => {
    expect(sheetKindByName('Loyalty_Programs')).toBe('PROGRAMS');
    expect(sheetKindByName('Free night certs')).toBe('CERTIFICATES');
    expect(sheetKindByName('Elite Status')).toBe('STATUS');
    expect(sheetKindByName('Cash back')).toBe('CASHBACK');
    expect(sheetKindByName('Notes')).toBeNull();
    expect(findLoyaltyHeader(PROGRAMS.rows, 'PROGRAMS')?.row).toBe(2);
    expect(findLoyaltyHeader(PROGRAMS.rows, 'CASHBACK')).not.toBeNull();
    expect(findLoyaltyHeader([['nothing here']], 'STATUS')).toBeNull();
  });
});

describe('loyalty import: workbook', () => {
  const parsed = parseLoyaltyWorkbook([PROGRAMS, CERTS, STATUS, CASH, { name: 'Expiration Dashboard', rows: [['x']] }, { name: 'Notes', rows: [['free text']] }], 'Alex');

  it('reads the four sheets and lists owners in order', () => {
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
    expect(msgs).toEqual(expect.arrayContaining(['Program name is missing', 'Points balance cannot be negative', 'Points balance "lots" is not a number', expect.stringContaining('"not a date" is not a date')]));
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
    const dupes = duplicatesWithin(rows, programRowKey);
    expect([...dupes.entries()].map(([r, first]) => [r.rowNumber, first.rowNumber])).toEqual([[3, 2]]);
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

describe('Loyalty Membership Tracker workbook', () => {
  const data = {
    programs: [{ type: programTypeLabel('HOTEL', false), program: 'Hilton Honors', owner: 'Alex', member: 'Me', accountLast4: '6789', tier: 'Diamond', balance: 250_000, centsPerPoint: 0.5, lastUpdated: d('2026-11-01'), expiresAt: d('2027-12-01'), statusExpiresAt: d('2027-03-31'), active: true }],
    certificates: [{ owner: 'Sam', program: 'Marriott Bonvoy', type: 'Marriott Free Night Award 35K', quantity: 1, issuedAt: d('2026-01-15'), expiresAt: d('2027-01-15'), valueCents: 25_000, restrictions: 'Up to 35,000 points', status: 'Available', notes: null }],
    statuses: [{ owner: 'Alex', program: 'World of Hyatt', level: 'Globalist', earnedAt: d('2026-05-01'), expiresAt: d('2028-02-28'), lifetime: false, progress: '45/60 nights', valueCents: 150_000, benefits: ['Suite upgrades', 'Club access'] }],
    cashback: [{ owner: 'Alex', merchant: 'Rakuten', balanceCents: 4250, pendingCents: 1000, lifetimeCents: 50_000, expiresAt: null }],
  };

  it('exports a workbook the import reads back unchanged', async () => {
    const sheets = await readUpload(await buildTrackerWorkbook(data), 'tracker.xlsx');
    expect(sheets.map((s) => s.name)).toEqual(['Loyalty_Programs', 'Certificates', 'Elite Status', 'Cashback', 'Expiration Dashboard', 'Dropdown options']);
    const p = parseLoyaltyWorkbook(sheets, 'Alex');
    expect(p.issues).toEqual([]);
    expect(p.programs[0]).toMatchObject({ programName: 'Hilton Honors', owner: 'Alex', relationship: 'SELF', accountLast4: '6789', balance: 250_000, centsPerPoint: 0.5, estimatedValueCents: 125_000 });
    expect(p.certificates[0]).toMatchObject({ name: 'Marriott Free Night Award 35K', valueCents: 25_000, pointCap: 35_000 });
    expect(p.statuses[0]).toMatchObject({ level: 'Globalist', progress: 45, required: 60, benefits: ['Suite upgrades', 'Club access'] });
    expect(p.cashback[0]).toMatchObject({ merchant: 'Rakuten', balanceCents: 4250, pendingCents: 1000, lifetimeCents: 50_000 });
  });

  it('the template has headers, drop-downs and the dashboard formulas, and no data', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ExcelJS = require('exceljs') as typeof import('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildTemplateWorkbook()) as never);
    const programs = wb.getWorksheet('Loyalty_Programs')!;
    expect(programs.getRow(1).getCell(1).value).toBe('Program Type');
    expect(programs.getCell('A2').dataValidation).toMatchObject({ type: 'list' });
    expect(programs.getCell('B2').value).toBeNull();
    const dash = wb.getWorksheet('Expiration Dashboard')!;
    const formulas: string[] = [];
    dash.eachRow((row) => row.eachCell((cell) => typeof cell.value === 'object' && cell.value && 'formula' in cell.value && formulas.push(String((cell.value as { formula: string }).formula))));
    expect(formulas.some((f) => f.startsWith('COUNTIFS(') && f.includes('TODAY()+30'))).toBe(true);
    expect(formulas.some((f) => f.includes('TODAY()+180'))).toBe(true);
    expect(formulas.some((f) => f.includes("'Loyalty_Programs'!K2-TODAY()"))).toBe(true);
    const lists = wb.getWorksheet('Dropdown options')!;
    expect(lists.getCell('A2').value).toBe('Airline');
    expect(lists.getCell('C7').value).toBe('Business Partner');
  });

  it('writes each sheet as CSV, keeping text that looks like a formula as text', () => {
    const programs = trackerCsv({ ...data, programs: [{ ...data.programs[0], program: '=HYPERLINK("x")' }] }, 'programs').split('\r\n');
    expect(programs[0]).toBe('Program Type,Program Name,Account Owner,Household Member,Account Number,Status Tier,Points Balance,Point Value (CPP),Estimated Value,Last Updated,Expiration Date,Status Expiration,Active');
    expect(programs[1]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(programs[1]).toContain('1250.00');
    expect(trackerCsv(data, 'certificates').split('\r\n')[1]).toBe('Sam,Marriott Bonvoy,Marriott Free Night Award 35K,1,2026-01-15,2027-01-15,250.00,"Up to 35,000 points",Available,');
    expect(trackerCsv(data, 'status').split('\r\n')[1]).toContain('45/60 nights');
    expect(trackerCsv(data, 'cashback').split('\r\n')[1]).toBe('Alex,Rakuten,42.50,10.00,500.00,');
    expect(programTypeLabel('OTHER', true)).toBe('Credit Card Rewards');
    expect(programTypeLabel('NOPE', false)).toBe('Other');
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
    expect(msgs).toEqual(expect.arrayContaining(['Points balance is too large', 'Certificate type is missing', 'Estimated value cannot be negative', 'Site or merchant is missing', expect.stringContaining('over 100¢')]));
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
