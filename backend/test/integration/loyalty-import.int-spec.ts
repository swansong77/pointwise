import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { LoyaltyImportService } from '../../src/loyalty/loyalty-import.service';
import { buildTrackerWorkbook, TrackerData } from '../../src/loyalty/loyalty-workbook';
import { readUpload } from '../../src/portfolio/imports';
import { parseLoyaltyWorkbook } from '../../src/domain/loyalty-import';
import { api, bearer, createApp, register } from './helpers';

/**
 * Loyalty Membership Tracker: import (xlsx, CSV, Google Sheets link), duplicate detection on re-import, the household
 * summary, the expiration dashboard, cash-back balances, export, the redemption plan and the Value Created score.
 * All data is synthetic.
 */
const V = '/api/v1';
const prisma = new PrismaClient();
const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY);

let app: INestApplication;
let token: string;
let userId: string;
/** the account's own member is named after the account; "Me" in a file means them */
let me: string;
const get = (p: string, t = token) => api(app).get(`${V}${p}`).set(bearer(t));
const post = (p: string, b: object, t = token) => api(app).post(`${V}${p}`).set(bearer(t)).send(b);

function tracker(): TrackerData {
  return {
    programs: [
      { type: 'Hotel', program: 'Hilton Honors', owner: 'Me', member: 'Me', accountLast4: '6789', tier: 'Diamond', balance: 250_000, centsPerPoint: 0.5, lastUpdated: inDays(-3), expiresAt: inDays(20), statusExpiresAt: inDays(120), active: true },
      { type: 'Credit Card Rewards', program: 'Amex Membership Rewards', owner: 'Sam', member: 'Spouse', accountLast4: null, tier: null, balance: 310_000, centsPerPoint: 2, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true },
      { type: 'Cashback', program: 'Rakuten', owner: 'Me', member: 'Me', accountLast4: null, tier: null, balance: 42, centsPerPoint: 100, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true },
      { type: 'Other', program: 'Corner Bakery Club', owner: 'Me', member: 'Me', accountLast4: null, tier: null, balance: 120, centsPerPoint: 1, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true },
    ],
    certificates: [
      { owner: 'Me', program: 'Hilton Honors', type: 'Hilton Free Night Reward', quantity: 1, issuedAt: inDays(-200), expiresAt: inDays(45), valueCents: 60_000, restrictions: null, status: 'Available', notes: null },
      { owner: 'Sam', program: 'United', type: 'United TravelBank', quantity: 1, issuedAt: null, expiresAt: inDays(100), valueCents: 12_500, restrictions: null, status: 'Reserved', notes: null },
    ],
    statuses: [{ owner: 'Me', program: 'Hilton Honors', level: 'Diamond', earnedAt: inDays(-300), expiresAt: inDays(120), lifetime: false, progress: '30/60 nights', valueCents: 80_000, benefits: ['Executive lounge', 'Breakfast'] }],
    cashback: [{ owner: 'Sam', merchant: 'TopCashback', balanceCents: 1_820, pendingCents: 400, lifetimeCents: 31_000, expiresAt: inDays(25) }],
  };
}

beforeAll(async () => {
  app = await createApp();
  const a = await register(app);
  token = a.token;
  userId = (await prisma.user.findFirstOrThrow({ where: { email: a.email } })).id;
  me = (await get('/household/members').expect(200)).body.find((m: { isPrimary: boolean }) => m.isPrimary).nickname;
  // new household members need Pro
  await post('/subscription/checkout', { interval: 'month' }).expect(201);
  // the registry is not seeded in test mode
  const policy = { policySource: 'test', policyVerified: true };
  await prisma.loyaltyProgram.upsert({ where: { code: 'HH_HONORS' }, update: {}, create: { code: 'HH_HONORS', name: 'Hilton Honors', kind: 'HOTEL', centsPerPoint: 0.5, policyType: 'ACTIVITY', policyMonths: 15, ...policy } });
  await prisma.rewardCurrency.upsert({ where: { code: 'AMEX_MR' }, update: {}, create: { code: 'AMEX_MR', name: 'Amex Membership Rewards', centsPerPoint: 1.8, policyType: 'WHILE_CARD_OPEN', ...policy } });
  for (const [code, name] of [['rakuten', 'Rakuten'], ['topcashback', 'TopCashback']]) await prisma.cashbackSite.upsert({ where: { code }, update: {}, create: { code, name, kind: 'CASHBACK', homeUrl: `https://www.${code}.example` } });
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('TC-LTI: Loyalty Membership Tracker import', () => {
  let jobId: string;

  it('the template downloads without signing in', async () => {
    const res = await api(app).get(`${V}/imports/loyalty/template.xlsx`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    const sheets = await readUpload(res.body as Buffer, 't.xlsx');
    expect(sheets.map((s) => s.name)).toContain('Expiration Dashboard');
  });

  it('previews an xlsx: new rows, a custom program, a cash-back site on the programs sheet, a new member', async () => {
    const res = await api(app).post(`${V}/imports/loyalty`).set(bearer(token)).attach('file', await buildTrackerWorkbook(tracker()), 'tracker.xlsx').expect(201);
    jobId = res.body.id;
    expect(res.body.status).toBe('PREVIEW');
    expect(res.body.summary).toMatchObject({
      kind: 'LOYALTY',
      newMembers: ['Sam'],
      programs: { NEW: 3, UPDATE: 0, DUPLICATE: 0, ERROR: 0 },
      certificates: { NEW: 2 },
      statuses: { NEW: 1 },
      cashback: { NEW: 2 },
    });
    const rows = res.body.rows as Array<{ kind: string; result: string; message: string }>;
    expect(rows.find((r) => r.message.includes('custom program'))).toBeDefined();
    expect(rows.filter((r) => r.kind === 'CASHBACK').map((r) => r.message)).toEqual(expect.arrayContaining(['Rakuten balance', 'TopCashback balance']));
  });

  it('a card import refuses to commit a loyalty job', async () => {
    await post(`/imports/${jobId}/commit`, {}).expect(409);
  });

  it('commits: accounts, certificates, status and cash back, with the member created', async () => {
    const res = await post(`/imports/loyalty/${jobId}/commit`, {}).expect(201);
    expect(res.body).toMatchObject({ accountsCreated: 3, certificatesCreated: 2, statusesCreated: 1, cashbackUpdated: 2, membersCreated: 1, failed: [] });
    await post(`/imports/loyalty/${jobId}/commit`, {}).expect(409);
    const accts = (await get('/loyalty/accounts').expect(200)).body as Array<{ programName: string; member: string; balance: number; accountLast4: string | null; centsPerPoint: number; source: string }>;
    expect(accts.map((a) => [a.programName, a.member, a.balance]).sort()).toEqual([['Amex Membership Rewards', 'Sam', 310_000], ['Corner Bakery Club', me, 120], ['Hilton Honors', me, 250_000]].sort());
    const hilton = accts.find((a) => a.programName === 'Hilton Honors')!;
    expect(hilton).toMatchObject({ accountLast4: '6789', centsPerPoint: 0.5, source: 'IMPORT' });
    const certs = (await get('/loyalty/certificates').expect(200)).body as Array<{ category: string; status: string; valueCents: number | null }>;
    expect(certs.map((c) => [c.category, c.status]).sort()).toEqual([['FREE_NIGHT', 'AVAILABLE'], ['TRAVEL_CREDIT', 'RESERVED']]);
    expect(certs.find((c) => c.category === 'TRAVEL_CREDIT')!.valueCents).toBe(12_500);
    const cash = (await get('/loyalty/cashback').expect(200)).body as Array<{ site: string; balanceCents: number; lifetimeCents: number; source: string }>;
    expect(cash.map((c) => [c.site, c.balanceCents, c.source]).sort()).toEqual([['Rakuten', 4_200, 'IMPORT'], ['TopCashback', 1_820, 'IMPORT']]);
    const sam = await prisma.profile.findFirstOrThrow({ where: { userId, nickname: 'Sam' } });
    expect(sam.relationship).toBe('SPOUSE');
  });

  it('importing the same file again finds only duplicates', async () => {
    const res = await api(app).post(`${V}/imports/loyalty`).set(bearer(token)).attach('file', await buildTrackerWorkbook(tracker()), 'tracker.xlsx').expect(201);
    expect(res.body.summary).toMatchObject({ newMembers: [], programs: { NEW: 0, DUPLICATE: 3 }, certificates: { NEW: 0, DUPLICATE: 2 }, statuses: { DUPLICATE: 1 }, cashback: { DUPLICATE: 2 } });
  });

  it('a changed balance is an update and goes through the loyalty funnel', async () => {
    const t = tracker();
    t.programs[0].balance = 260_000;
    t.statuses[0].level = 'Gold';
    const prev = await api(app).post(`${V}/imports/loyalty`).set(bearer(token)).attach('file', await buildTrackerWorkbook(t), 'tracker.xlsx').expect(201);
    expect(prev.body.summary.programs.UPDATE).toBe(1);
    expect(prev.body.summary.statuses.UPDATE).toBe(1);
    const res = await post(`/imports/loyalty/${prev.body.id}/commit`, {}).expect(201);
    expect(res.body).toMatchObject({ accountsUpdated: 1, statusesUpdated: 1, failed: [] });
    const accts = (await get('/loyalty/accounts').expect(200)).body as Array<{ programName: string; balance: number }>;
    expect(accts.find((a) => a.programName === 'Hilton Honors')!.balance).toBe(260_000);
    expect(await prisma.loyaltyObservation.count({ where: { userId, field: 'balance' } })).toBeGreaterThan(0);
  });

  it('a CSV with a Sheet column imports too, and reports bad rows', async () => {
    const csv = ['Sheet,Program Name,Points Balance,Owner,Certificate Type,Expiration Date', 'Loyalty_Programs,Mystery Club,-5,Me,,', 'Certificates,,,Me,IHG Anniversary Night,not a date'].join('\n');
    const res = await api(app).post(`${V}/imports/loyalty`).set(bearer(token)).attach('file', Buffer.from(csv), 'combined.csv').expect(201);
    expect(res.body.source).toBe('CSV');
    expect(res.body.summary.programs.ERROR).toBe(0); // the negative row is refused while parsing, so it is listed as an issue
    expect((res.body.errors as Array<{ message: string }>).map((e) => e.message)).toEqual(expect.arrayContaining(['Points balance cannot be negative', expect.stringContaining('is not a date')]));
  });
});

describe('TC-LTI: Google Sheets', () => {
  const ID = 'x'.repeat(44);
  const svc = () => app.get(LoyaltyImportService);
  const csv = 'Program Name,Points Balance,Owner\nHilton Honors,1,Me\n';
  const res = (status: number, body: string, headers: Record<string, string> = {}) => new Response(body, { status, headers });

  it('refuses links that are not Google Sheets before fetching anything', async () => {
    await post('/imports/loyalty/sheet-url', { url: 'https://example.com/sheet.csv' }).expect(400);
    await post('/imports/loyalty/sheet-url', { url: 'http://docs.google.com/spreadsheets/d/x' }).expect(400);
  });

  it('follows Google redirects, refuses others, and explains private sheets', async () => {
    const calls: string[] = [];
    const ok = async (url: string | URL | Request) => {
      calls.push(String(url));
      return calls.length === 1 ? res(307, '', { location: 'https://doc-0s-sheets.googleusercontent.com/export/abc' }) : res(200, csv, { 'content-type': 'text/csv' });
    };
    const job = await svc().previewSheetUrl(userId, `https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`, ok as typeof fetch);
    expect(calls[0]).toBe(`https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=0`);
    expect(job.fileName).toBe('Google Sheet');
    expect((job.summary as { programs: { DUPLICATE: number; UPDATE: number } }).programs.UPDATE).toBe(1);

    const offsite = async () => res(302, '', { location: 'https://evil.example/x.csv' });
    await expect(svc().previewSheetUrl(userId, `https://docs.google.com/spreadsheets/d/${ID}`, offsite as typeof fetch)).rejects.toThrow(/somewhere else/);
    const signIn = async () => res(200, '<html>Sign in</html>', { 'content-type': 'text/html' });
    await expect(svc().previewSheetUrl(userId, `https://docs.google.com/spreadsheets/d/${ID}`, signIn as typeof fetch)).rejects.toThrow(/private/);
    const forbidden = async () => res(403, '');
    await expect(svc().previewSheetUrl(userId, `https://docs.google.com/spreadsheets/d/${ID}`, forbidden as typeof fetch)).rejects.toThrow(/not shared/);
    const down = async () => {
      throw new Error('network');
    };
    await expect(svc().previewSheetUrl(userId, `https://docs.google.com/spreadsheets/d/${ID}`, down as typeof fetch)).rejects.toThrow(/Could not reach/);
    const big = async () => res(200, 'x', { 'content-type': 'text/csv', 'content-length': String(6 * 1024 * 1024) });
    await expect(svc().previewSheetUrl(userId, `https://docs.google.com/spreadsheets/d/${ID}`, big as typeof fetch)).rejects.toThrow(/5 MB/);
  });
});

describe('TC-LTI: tracker views', () => {
  it('household summary groups bank, hotel and other programs, certificates, program credits and cash back', async () => {
    const s = (await get('/loyalty/summary').expect(200)).body;
    expect(s.bank.map((b: { code: string }) => b.code)).toEqual(['AMEX_MR']);
    expect(s.hotels[0]).toMatchObject({ code: 'HH_HONORS', points: 260_000 });
    expect(s.other[0]).toMatchObject({ program: 'Corner Bakery Club' });
    // the TravelBank credit is a program credit, not a certificate
    expect(s.certificates).toMatchObject({ count: 1, valueCents: 60_000 });
    expect(s.credits).toMatchObject({ count: 1, valueCents: 12_500, byProgram: [{ program: 'United', count: 1, valueCents: 12_500 }] });
    expect(s.cashback).toMatchObject({ balanceCents: 6_020 });
    expect(s.byMember.map((m: { member: string }) => m.member).sort()).toEqual([me, 'Sam'].sort());
  });

  it('expiration dashboard buckets and colours what can be lost', async () => {
    const d = (await get('/loyalty/expiration-dashboard').expect(200)).body;
    expect(d.points[0]).toMatchObject({ program: 'Hilton Honors', band: 'RED', bucket: 'D30' });
    expect(d.certificates.D60[0]).toMatchObject({ label: 'Hilton Free Night Reward', band: 'ORANGE' });
    expect(d.certificates.D180[0]).toMatchObject({ type: 'TRAVEL_CREDIT', valueCents: 12_500, band: 'YELLOW' });
    expect(d.statuses[0]).toMatchObject({ label: 'Hilton Honors Gold', band: 'YELLOW' });
    expect(d.cashback[0]).toMatchObject({ program: 'TopCashback', band: 'RED' });
    expect(d.all[0].priority.level).toMatch(/HIGH|MEDIUM/);
  });

  it('cash back can be set by hand; lifetime earnings only go up', async () => {
    const sam = await prisma.profile.findFirstOrThrow({ where: { userId, nickname: 'Sam' } });
    const r = await api(app).put(`${V}/loyalty/cashback`).set(bearer(token)).send({ profileId: sam.id, siteCode: 'topcashback', balanceCents: 5_000 }).expect(200);
    expect(r.body).toMatchObject({ balanceCents: 5_000, lifetimeCents: 31_000 + 5_000 - 1_820 });
    await api(app).put(`${V}/loyalty/cashback`).set(bearer(token)).send({ profileId: sam.id, siteCode: 'nope', balanceCents: 1 }).expect(400);
  });

  it('exports the tracker workbook and each sheet as CSV', async () => {
    const res = await get('/loyalty/export.xlsx').buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    const p = parseLoyaltyWorkbook(await readUpload(res.body as Buffer, 'x.xlsx'), 'Me');
    expect(p.programs.map((x) => x.programName).sort()).toEqual(['Amex Membership Rewards', 'Corner Bakery Club', 'Hilton Honors']);
    expect(p.programs.find((x) => x.programName === 'Hilton Honors')).toMatchObject({ accountLast4: '6789', balance: 260_000 });
    const csv = await get('/loyalty/export.csv?sheet=certificates').expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text.split('\r\n')[0]).toBe('Owner,Program,Certificate Type,Quantity,Issue Date,Expiration Date,Estimated Value,Restrictions,Status,Notes');
    await get('/loyalty/export.csv?sheet=secrets').expect(400);
  });

  it('plans a family trip from the household rewards', async () => {
    const r = await post('/loyalty/redemption-plan', { destination: 'Maui, Hawaii', nights: 5, travelers: 4 }).expect(200);
    expect(r.body.region).toBe('SHORT_INTERNATIONAL');
    expect(r.body.steps[0]).toMatchObject({ kind: 'CERTIFICATE', refId: expect.any(String) });
    expect(r.body.assumptions[0]).toMatch(/estimates/);
  });

  it('value created counts cash back and stays private to the member', async () => {
    const v = (await get('/analytics/value-created').expect(200)).body;
    expect(v.lifetime.byComponent.map((c: { component: string }) => c.component)).toContain('CASHBACK');
    expect(v.perMember.map((m: { member: string }) => m.member)).toContain('Sam');
    const other = (await register(app)).token;
    const theirs = (await get('/analytics/value-created', other).expect(200)).body;
    expect(theirs.lifetime.totalCents).toBe(0);
    await get('/loyalty/summary', 'bad-token').expect(401);
  });
});

/**
 * The v2 tracker as a household fills it in: names on Loyalty_Programs ("Alex" / Me, "Sam" / Spouse), roles on the other
 * tabs, a Credits tab, cards' cash back, and the template's blank formatted rows. Synthetic data only.
 */
describe('TC-LTI: v2 tracker (nine tabs, Me / Spouse, Credits)', () => {
  let t: string;
  let primary: string;
  const v2 = (): TrackerData => ({
    owners: [
      { name: 'Alex', label: 'Me', role: 'Me' },
      { name: 'Sam', label: 'Spouse', role: 'Spouse' },
    ],
    programs: [
      { type: 'Credit Card Rewards', program: 'Capital One Miles', owner: 'Alex', member: 'Me', accountLast4: null, tier: null, balance: 120_000, centsPerPoint: 1.8, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true, notes: 'Venture X' },
      { type: 'Credit Card Rewards', program: 'Citi ThankYou Rewards', owner: 'Alex', member: 'Me', accountLast4: null, tier: null, balance: 20_000, centsPerPoint: 1.6, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true },
      { type: 'Airline', program: 'Frontier Miles', owner: 'Alex', member: 'Me', accountLast4: '2345', tier: 'Member', balance: 1_000, centsPerPoint: 1, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true },
      { type: 'Airline', program: 'Frontier Miles', owner: 'Sam', member: 'Spouse', accountLast4: '5678', tier: 'Member', balance: 700, centsPerPoint: 1, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true },
      { type: 'Hotel', program: 'Hilton Honors', owner: 'Sam', member: 'Spouse', accountLast4: '321z', tier: 'Diamond', balance: 150_000, centsPerPoint: 0.5, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true },
    ],
    certificates: [{ owner: 'Spouse', program: 'Hilton Honors', type: 'Free Night Reward', quantity: 1, issuedAt: null, expiresAt: inDays(200), valueCents: 0, restrictions: null, status: 'Available', notes: null }],
    credits: [
      { owner: 'Me', program: 'Frontier Miles', type: 'Flight credit', balanceCents: 5_000, expiresAt: inDays(300), status: 'Available', source: 'Frontier card', annualCents: 10_000, resets: 'Calendar year', lastUpdated: null, notes: null },
      { owner: 'Me', program: 'Frontier Miles', type: 'Flight credit', balanceCents: null, expiresAt: null, status: 'Available', source: 'Another card', annualCents: null, resets: null, lastUpdated: null, notes: null },
      { owner: 'Spouse', program: 'Southwest Rapid Rewards', type: 'Travel Funds', balanceCents: 12_345, expiresAt: null, status: 'Available', source: null, annualCents: null, resets: null, lastUpdated: null, notes: 'No expiration' },
    ],
    statuses: [{ owner: 'Spouse', program: 'Hilton Honors', level: 'Diamond', earnedAt: null, expiresAt: null, lifetime: false, progress: null, valueCents: 0, benefits: [] }],
    cashback: [
      { owner: 'Me', merchant: 'Discover it', balanceCents: 1_234, pendingCents: 0, lifetimeCents: 0, expiresAt: null },
      { owner: 'Spouse', merchant: 'Amex Blue Cash Everyday', balanceCents: 0, pendingCents: 0, lifetimeCents: 0, expiresAt: null },
    ],
  });
  const upload = async (file: Buffer, tok = t) => (await api(app).post(`${V}/imports/loyalty`).set(bearer(tok)).attach('file', file, 'Loyalty_Membership_Tracker_v2.xlsx').expect(201)).body;

  beforeAll(async () => {
    t = (await register(app)).token;
    primary = (await get('/household/members', t).expect(200)).body.find((m: { isPrimary: boolean }) => m.isPrimary).nickname;
    await post('/subscription/checkout', { interval: 'month' }, t).expect(201);
  });

  it('the empty template has the nine v2 tabs and imports as nothing, with no problems', async () => {
    const res = await api(app).get(`${V}/imports/loyalty/template.xlsx`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    const sheets = await readUpload(res.body as Buffer, 'template.xlsx');
    expect(sheets.map((s) => s.name)).toEqual(['Summary', 'Loyalty_Programs', 'Certificates', 'Credits', 'Elite Status', 'Cashback', 'Trips', 'Expiration Dashboard', 'Dropdown options', 'Dependent lists']);
    const job = await upload(res.body as Buffer);
    expect(job.errors).toEqual([]);
    expect(job.rows).toEqual([]);
  });

  it('previews every tab: right counts, spreadsheet row numbers, two people, credits and cards’ cash back', async () => {
    const job = await upload(await buildTrackerWorkbook(v2()));
    expect(job.errors).toEqual([]);
    expect(job.summary).toMatchObject({
      sheetsRead: [
        { name: 'Loyalty_Programs', rows: 5 },
        { name: 'Certificates', rows: 1 },
        { name: 'Credits', rows: 3 },
        { name: 'Elite Status', rows: 1 },
        { name: 'Cashback', rows: 2 },
        { name: 'Trips', rows: 0 },
      ],
      programs: { NEW: 5, UPDATE: 0, DUPLICATE: 0, ERROR: 0 },
      certificates: { NEW: 1, DUPLICATE: 0 },
      credits: { NEW: 3, UPDATE: 0, DUPLICATE: 0 },
      statuses: { NEW: 1 },
      cashback: { NEW: 2, SKIPPED: 0 },
      newMembers: ['Sam'],
    });
    expect([...job.summary.owners].sort()).toEqual([primary, 'Sam'].sort());
    const rows = job.rows as Array<{ kind: string; rowNumber: number; result: string; message: string; data: { parsed: { owner: string; accountLast4?: string } } }>;
    expect(rows.filter((r) => r.kind === 'LOYALTY').map((r) => r.rowNumber)).toEqual([2, 3, 4, 5, 6]);
    expect(rows.filter((r) => r.kind === 'CREDIT').map((r) => r.rowNumber)).toEqual([2, 3, 4]);
    // consecutive different programs are never duplicates
    expect(rows.filter((r) => r.result === 'DUPLICATE')).toEqual([]);
    expect(rows.find((r) => r.kind === 'LOYALTY' && r.rowNumber === 6)!.data.parsed).toMatchObject({ owner: 'Sam', accountLast4: '321z' });
    expect(rows.filter((r) => r.kind === 'CASHBACK').map((r) => r.message)).toEqual(['new cash balance, $12.34', 'new cash balance, $0.00']);
    jobId = job.id;
  });

  let jobId: string;
  it('commits: one spouse member, credits as travel credits, cards’ cash back as cash balances', async () => {
    const res = await post(`/imports/loyalty/${jobId}/commit`, {}, t).expect(201);
    expect(res.body).toMatchObject({ accountsCreated: 5, certificatesCreated: 1, creditsCreated: 3, statusesCreated: 1, cashbackUpdated: 2, membersCreated: 1, failed: [] });
    const members = (await get('/household/members', t).expect(200)).body as Array<{ nickname: string; relationship: string }>;
    expect(members.map((m) => [m.nickname, m.relationship]).sort()).toEqual([[primary, 'SELF'], ['Sam', 'SPOUSE']].sort());
    const certs = (await get('/loyalty/certificates', t).expect(200)).body as Array<{ category: string; name: string; member: string; valueCents: number | null; subtype: string | null; restrictions: string | null }>;
    const credits = certs.filter((c) => c.category === 'TRAVEL_CREDIT');
    expect(credits.map((c) => [c.member, c.name, c.subtype, c.valueCents]).sort()).toEqual([[primary, 'Flight credit', 'Another card', 0], [primary, 'Flight credit', 'Frontier card', 5_000], ['Sam', 'Travel Funds', null, 12_345]].sort());
    expect(credits.find((c) => c.subtype === 'Frontier card')!.restrictions).toBe('Resets: Calendar year. Annual value: $100.00');
    const accts = (await get('/loyalty/accounts', t).expect(200)).body as Array<{ programName: string; member: string; balance: number; accountLast4: string | null; centsPerPoint: number }>;
    expect(accts.find((a) => a.programName === 'Discover it')).toMatchObject({ member: primary, balance: 1_234, centsPerPoint: 1 });
    expect(accts.find((a) => a.programName === 'Hilton Honors')).toMatchObject({ member: 'Sam', accountLast4: '321z' });
  });

  it('the same file again is all duplicates; the export imports back as duplicates too', async () => {
    const again = await upload(await buildTrackerWorkbook(v2()));
    expect(again.summary).toMatchObject({ newMembers: [], programs: { NEW: 0, UPDATE: 0, DUPLICATE: 5 }, certificates: { NEW: 0, DUPLICATE: 1 }, credits: { NEW: 0, UPDATE: 0, DUPLICATE: 3 }, statuses: { DUPLICATE: 1 }, cashback: { NEW: 0, UPDATE: 0, DUPLICATE: 2 } });
    const exported = await api(app).get(`${V}/loyalty/export.xlsx`).set(bearer(t)).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    const sheets = await readUpload(exported.body as Buffer, 'export.xlsx');
    expect(sheets.map((s) => s.name)).toHaveLength(10);
    const back = await upload(exported.body as Buffer);
    expect(back.errors).toEqual([]);
    expect(back.summary.newMembers).toEqual([]);
    for (const k of ['programs', 'certificates', 'credits', 'statuses'] as const) expect(back.summary[k]).toMatchObject({ NEW: 0, UPDATE: 0, ERROR: 0 });
  });

  it('a changed credit balance is an update', async () => {
    const d = v2();
    d.credits![0].balanceCents = 2_500;
    const job = await upload(await buildTrackerWorkbook(d));
    expect(job.summary.credits).toMatchObject({ NEW: 0, UPDATE: 1, DUPLICATE: 2 });
    expect((job.rows as Array<{ kind: string; message: string }>).find((r) => r.kind === 'CREDIT' && r.message.startsWith('updates'))!.message).toBe('updates the balance ($50.00 → $25.00)');
    const res = await post(`/imports/loyalty/${job.id}/commit`, {}, t).expect(201);
    expect(res.body).toMatchObject({ creditsUpdated: 1, failed: [] });
  });

  it('the Loyalty page lists each program\'s credits separately from its points, per member', async () => {
    const accts = (await get('/loyalty/accounts', t).expect(200)).body as Array<{ programName: string; valueCents: number; balance: number }>;
    const frontierPoints = accts.filter((a) => a.programName === 'Frontier Miles').reduce((s, a) => s + a.valueCents, 0);
    const v = (await get('/loyalty/program-credits', t).expect(200)).body;
    const frontier = v.programs.find((p: { program: string }) => p.program === 'Frontier Miles');
    // the program's points value is its accounts' value, untouched by its credits
    expect(frontier).toMatchObject({ accounts: 2, pointsValueCents: frontierPoints, creditsCents: 2_500 });
    // two Flight credits for the same member, from two cards: two lines
    expect(frontier.credits.map((c: { member: string; type: string; source: string; balanceCents: number; annualCents: number | null; resets: string | null }) => [c.member, c.type, c.source, c.balanceCents, c.annualCents, c.resets])).toEqual([
      [primary, 'Flight credit', 'Frontier card', 2_500, 10_000, 'Calendar year'],
      [primary, 'Flight credit', 'Another card', 0, null, null],
    ]);
    const sw = v.programs.find((p: { program: string }) => p.program === 'Southwest Rapid Rewards');
    expect(sw).toMatchObject({ accounts: 0, pointsValueCents: 0, creditsCents: 12_345, credits: [expect.objectContaining({ member: 'Sam', type: 'Travel Funds', notes: 'No expiration' })] });
    expect(v.totals).toMatchObject({ creditsCents: 2_500 + 12_345 });
    // Sam only
    const sam = (await get('/household/members', t).expect(200)).body.find((m: { nickname: string }) => m.nickname === 'Sam').id;
    const mine = (await get(`/loyalty/program-credits?memberId=${sam}`, t).expect(200)).body;
    expect(mine.programs.flatMap((p: { credits: Array<{ member: string }> }) => p.credits.map((c) => c.member))).toEqual(['Sam']);
    expect(mine.totals.creditsCents).toBe(12_345);
    // the summary and the valuation keep credits apart from certificates
    const summary = (await get('/loyalty/summary', t).expect(200)).body;
    expect(summary.credits).toMatchObject({ count: 3, valueCents: 14_845 });
    expect(summary.certificates.byCategory.map((c: { category: string }) => c.category)).not.toContain('TRAVEL_CREDIT');
    expect((await get('/loyalty/valuation', t).expect(200)).body.byCategory.programCredits).toBe(14_845);
  });

  it('a credit can be added, edited, marked used and deleted from the Loyalty page; points never change', async () => {
    const before = ((await get('/loyalty/accounts', t).expect(200)).body as Array<{ id: string; balance: number }>).map((a) => [a.id, a.balance]);
    const sam = (await get('/household/members', t).expect(200)).body.find((m: { nickname: string }) => m.nickname === 'Sam').id;
    const created = (await post('/loyalty/program-credits', { profileId: sam, programName: 'Frontier Miles', type: 'Flight credit', balanceCents: 4_000, annualCents: 5_000, resets: 'Card anniversary', source: 'Frontier card', expiresAt: inDays(20).toISOString() }, t).expect(201)).body;
    let frontier = (await get('/loyalty/program-credits', t).expect(200)).body.programs.find((p: { program: string }) => p.program === 'Frontier Miles');
    expect(frontier.credits.find((c: { id: string }) => c.id === created.id)).toMatchObject({ member: 'Sam', balanceCents: 4_000, annualCents: 5_000, resets: 'Card anniversary', expiringSoon: true, band: 'RED' });
    expect(frontier).toMatchObject({ creditsCents: 6_500, expiringSoonCents: 4_000 });
    // edit: balance and reset rule; the yearly value and notes are kept
    await api(app).patch(`${V}/loyalty/program-credits/${created.id}`).set(bearer(t)).send({ balanceCents: 1_500, resets: 'Calendar year', expiresAt: null }).expect(200);
    frontier = (await get('/loyalty/program-credits', t).expect(200)).body.programs.find((p: { program: string }) => p.program === 'Frontier Miles');
    expect(frontier.credits.find((c: { id: string }) => c.id === created.id)).toMatchObject({ balanceCents: 1_500, annualCents: 5_000, resets: 'Calendar year', expiresAt: null, expiringSoon: false });
    // used: still listed, no longer counted
    await api(app).patch(`${V}/loyalty/program-credits/${created.id}`).set(bearer(t)).send({ status: 'USED' }).expect(200);
    frontier = (await get('/loyalty/program-credits', t).expect(200)).body.programs.find((p: { program: string }) => p.program === 'Frontier Miles');
    expect(frontier.credits.find((c: { id: string }) => c.id === created.id)).toMatchObject({ status: 'USED', live: false });
    expect(frontier.creditsCents).toBe(2_500);
    await api(app).delete(`${V}/loyalty/program-credits/${created.id}`).set(bearer(t)).expect(204);
    await api(app).delete(`${V}/loyalty/program-credits/${created.id}`).set(bearer(t)).expect(404);
    // someone else's credit, an unknown program, a missing program
    const other = (await register(app)).token;
    const theirs = (await get('/loyalty/program-credits', t).expect(200)).body.programs.find((p: { program: string }) => p.program === 'Southwest Rapid Rewards').credits[0].id;
    await api(app).patch(`${V}/loyalty/program-credits/${theirs}`).set(bearer(other)).send({ balanceCents: 1 }).expect(404);
    await post('/loyalty/program-credits', { profileId: sam, programCode: 'NOPE', type: 'Flight credit' }, t).expect(400);
    await post('/loyalty/program-credits', { profileId: sam, type: 'Flight credit' }, t).expect(400);
    expect(((await get('/loyalty/accounts', t).expect(200)).body as Array<{ id: string; balance: number }>).map((a) => [a.id, a.balance])).toEqual(before);
  });
});

/**
 * The v5 tracker: three children, each with their own Account Owner name and Household Member "Child"; a sign-in e-mail
 * typed where an account number goes; two free nights with no date from two programs; an Owner "Child" that could be
 * any of the three. Synthetic data only.
 */
describe('TC-LTI-V5: v5 tracker (children, e-mail in Account Number, Owner "Child")', () => {
  let t: string;
  let primary: string;
  const kid = (owner: string, last4: string | null, balance: number) => ({ type: 'Airline', program: 'Delta SkyMiles', owner, member: 'Child', accountLast4: last4, tier: null, balance, centsPerPoint: 1.2, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true });
  const v5 = (): TrackerData => ({
    owners: [
      { name: 'Alex', label: 'Me', role: 'Me' },
      { name: 'Sam', label: 'Spouse', role: 'Spouse' },
      { name: 'Jo', label: 'Jo', role: 'Child' },
      { name: 'Max', label: 'Max', role: 'Child' },
      { name: 'Lee', label: 'Lee', role: 'Child' },
    ],
    programs: [
      { type: 'Hotel', program: 'Hilton Honors', owner: 'Alex', member: 'Me', accountLast4: null, tier: 'Gold', balance: 10_000, centsPerPoint: 0.5, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true },
      { type: 'Hotel', program: 'Hilton Honors', owner: 'Sam', member: 'Spouse', accountLast4: '4321', tier: null, balance: 2_000, centsPerPoint: 0.5, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true },
      kid('Jo', '1111', 5_000),
      kid('Max', '2222', 3_000),
      kid('Lee', null, 0),
    ],
    certificates: [
      { owner: 'Me', program: 'Hilton Honors', type: 'Free Night Reward', quantity: 1, issuedAt: null, expiresAt: null, valueCents: 0, restrictions: null, status: 'Available', notes: null },
      { owner: 'Me', program: 'Marriott Bonvoy', type: 'Free Night Reward', quantity: 1, issuedAt: null, expiresAt: null, valueCents: 0, restrictions: null, status: 'Available', notes: null },
      // an anniversary night from each of two cards: told apart only by their restrictions
      { owner: 'Me', program: 'IHG One Rewards', type: 'Anniversary free night', quantity: 1, issuedAt: null, expiresAt: null, valueCents: 0, restrictions: 'IHG Premier card', status: 'Available', notes: null },
      { owner: 'Me', program: 'IHG One Rewards', type: 'Anniversary free night', quantity: 1, issuedAt: null, expiresAt: null, valueCents: 0, restrictions: 'IHG Traveler card', status: 'Available', notes: null },
      // a card's yearly night not issued yet: quantity 0, skipped
      { owner: 'Spouse', program: 'Hilton Honors', type: 'Free Night Reward', quantity: 0, issuedAt: null, expiresAt: null, valueCents: 0, restrictions: null, status: '', notes: null },
    ],
    credits: [
      { owner: 'Jo', program: 'Southwest Rapid Rewards', type: 'Travel Funds', balanceCents: 2_500, expiresAt: null, status: 'Available', source: null, annualCents: null, resets: null, lastUpdated: null, notes: null },
      { owner: 'Child', program: 'Southwest Rapid Rewards', type: 'Travel Funds', balanceCents: 1_000, expiresAt: null, status: 'Available', source: null, annualCents: null, resets: null, lastUpdated: null, notes: null },
    ],
    statuses: [],
    cashback: [{ owner: 'Max', merchant: 'Discover it', balanceCents: 700, pendingCents: 0, lifetimeCents: 0, expiresAt: null }],
  });
  /** the export, then the cells a member types by hand: a sign-in e-mail in Alex's Account Number */
  const file = async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ExcelJS = require('exceljs') as typeof import('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildTrackerWorkbook(v5())) as never);
    wb.getWorksheet('Loyalty_Programs')!.getCell('E2').value = { text: 'alex@example.com', hyperlink: 'mailto:alex@example.com' } as never;
    return Buffer.from(await wb.xlsx.writeBuffer());
  };
  const upload = async (buf: Buffer) => (await api(app).post(`${V}/imports/loyalty`).set(bearer(t)).attach('file', buf, 'Loyalty_Membership_Tracker_v5.xlsx').expect(201)).body;
  type Row = { kind: string; rowNumber: number; result: string; message: string; data: { parsed: { owner: string; accountLast4?: string | null } } };

  beforeAll(async () => {
    t = (await register(app)).token;
    primary = (await get('/household/members', t).expect(200)).body.find((m: { isPrimary: boolean }) => m.isPrimary).nickname;
    await post('/subscription/checkout', { interval: 'month' }, t).expect(201);
  });

  let jobId: string;
  it('previews: five people, each child apart, the e-mail left out, "Child" refused, two free nights', async () => {
    const job = await upload(await file());
    // the e-mail is said on its row, not listed as a problem in the file
    expect(job.errors).toEqual([]);
    expect(job.summary).toMatchObject({
      sheetsRead: [
        { name: 'Loyalty_Programs', rows: 5 },
        { name: 'Certificates', rows: 5 },
        { name: 'Credits', rows: 2 },
        { name: 'Elite Status', rows: 0 },
        { name: 'Cashback', rows: 1 },
        { name: 'Trips', rows: 0 },
      ],
      programs: { NEW: 5, DUPLICATE: 0, ERROR: 0 },
      certificates: { NEW: 4, DUPLICATE: 0, SKIPPED: 1, ERROR: 0 },
      credits: { NEW: 1, ERROR: 1 },
      cashback: { NEW: 1 },
    });
    expect([...job.summary.newMembers].sort()).toEqual(['Jo', 'Lee', 'Max', 'Sam']);
    const rows = job.rows as Row[];
    const lp = rows.filter((r) => r.kind === 'LOYALTY');
    expect(lp.map((r) => [r.rowNumber, r.data.parsed.owner, r.data.parsed.accountLast4])).toEqual([
      [2, primary, null],
      [3, 'Sam', '4321'],
      [4, 'Jo', '1111'],
      [5, 'Max', '2222'],
      [6, 'Lee', null],
    ]);
    expect(lp[0].message).toBe('new account · Hilton Honors · the e-mail in Account Number is not kept');
    expect(rows.find((r) => r.kind === 'CERTIFICATE' && r.rowNumber === 6)).toMatchObject({ result: 'SKIPPED', message: 'quantity 0: none held yet, so nothing to track' });
    expect(rows.find((r) => r.kind === 'CREDIT' && r.rowNumber === 3)).toMatchObject({ result: 'ERROR', message: '"Child" could be Jo, Max or Lee: write the person\'s name as the owner' });
    jobId = job.id;
  });

  it('commits: three child members, one account each; a second import of the same file adds nothing', async () => {
    const res = await post(`/imports/loyalty/${jobId}/commit`, {}, t).expect(201);
    expect(res.body).toMatchObject({ accountsCreated: 5, certificatesCreated: 4, creditsCreated: 1, cashbackUpdated: 1, membersCreated: 4, failed: [] });
    const members = (await get('/household/members', t).expect(200)).body as Array<{ nickname: string; relationship: string }>;
    expect(members.map((m) => [m.nickname, m.relationship]).sort()).toEqual([[primary, 'SELF'], ['Jo', 'CHILD'], ['Lee', 'CHILD'], ['Max', 'CHILD'], ['Sam', 'SPOUSE']].sort());
    const accounts = (await get('/loyalty/accounts', t).expect(200)).body as Array<{ member: string; programName: string; accountLast4: string | null }>;
    expect(accounts.filter((a) => a.programName === 'Delta SkyMiles').map((a) => [a.member, a.accountLast4]).sort()).toEqual([['Jo', '1111'], ['Lee', null], ['Max', '2222']]);
    expect(accounts.every((a) => !a.accountLast4 || a.accountLast4.length === 4)).toBe(true);

    const again = await upload(await file());
    expect(again.summary).toMatchObject({ programs: { NEW: 0 }, certificates: { NEW: 0, DUPLICATE: 4, SKIPPED: 1 }, credits: { NEW: 0, DUPLICATE: 1, ERROR: 1 }, newMembers: [] });
    // the restrictions of one were edited since: still that certificate, not a new one
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ExcelJS = require('exceljs') as typeof import('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await file()) as never);
    const certs = wb.getWorksheet('Certificates')!;
    for (let r = 2; r <= 5; r++) if (certs.getCell(`H${r}`).value === 'IHG Traveler card') certs.getCell(`H${r}`).value = 'IHG Traveler card; up to 40k points';
    const edited = await upload(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(edited.summary.certificates).toMatchObject({ NEW: 0, DUPLICATE: 4 });
  });

  it('exports the household the v5 way: Household Member "Child", names as Account Owner, a By child row each', async () => {
    const res = await api(app).get(`${V}/loyalty/export.xlsx`).set(bearer(t)).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    const sheets = await readUpload(res.body as Buffer, 'export.xlsx');
    const lp = sheets.find((s) => s.name === 'Loyalty_Programs')!.rows.filter((r, i) => i > 0 && r[1]);
    // Delta for each child, and Max's card cash back as a cash balance account
    expect(lp.filter((r) => r[3] === 'Child').map((r) => `${r[2]} ${r[1]}`).sort()).toEqual(['Jo Delta SkyMiles', 'Lee Delta SkyMiles', 'Max Delta SkyMiles', 'Max Discover it']);
    const summary = sheets.find((s) => s.name === 'Summary')!.rows;
    expect(summary[3].slice(1, 6)).toEqual([`${primary} (Me)`, 'Sam (Spouse)', 'Children', 'Household']);
    expect(summary.slice(28, 31).map((r) => r[0]).sort()).toEqual(['Jo', 'Lee', 'Max']);
    // and importing the export changes nothing
    const back = await upload(res.body as Buffer);
    expect(back.errors).toEqual([]);
    expect(back.summary).toMatchObject({ programs: { NEW: 0, ERROR: 0 }, certificates: { NEW: 0, ERROR: 0 }, credits: { NEW: 0, ERROR: 0 }, cashback: { NEW: 0, ERROR: 0 }, newMembers: [] });
  });
});

/**
 * Program Type = Membership on Loyalty_Programs (Global Entry, Passport, TSA PreCheck…) is a membership on Status &
 * Memberships, not a 0-point loyalty account; copies an earlier import left on Loyalty programs are moved. Synthetic.
 */
describe('TC-LTI-MEM: memberships from the tracker', () => {
  let t: string;
  let primary: string;
  const mem = (program: string, owner: string, member: string, last4: string | null, expiresAt: Date | null, type = 'Membership') => ({
    type, program, owner, member, accountLast4: last4, tier: null, balance: null, centsPerPoint: null, lastUpdated: null, expiresAt, statusExpiresAt: null, active: true, notes: 'Valid for 5 years',
  });
  const exp = inDays(900);
  const book = (geExpiry = exp): TrackerData => ({
    owners: [
      { name: 'Alex', label: 'Me', role: 'Me' },
      { name: 'Sam', label: 'Spouse', role: 'Spouse' },
      { name: 'Jo', label: 'Jo', role: 'Child' },
      { name: 'Max', label: 'Max', role: 'Child' },
    ],
    programs: [
      { type: 'Hotel', program: 'Hilton Honors', owner: 'Alex', member: 'Me', accountLast4: null, tier: null, balance: 1_000, centsPerPoint: 0.5, lastUpdated: null, expiresAt: null, statusExpiresAt: null, active: true },
      mem('Global Entry', 'Alex', 'Me', '1234', geExpiry),
      mem('Passport', 'Alex', 'Me', null, inDays(2000)),
      mem('Passport', 'Sam', 'Spouse', null, inDays(1500)),
      mem('Global Entry', 'Jo', 'Child', '5678', inDays(700)),
      mem('Passport', 'Max', 'Child', null, inDays(1200)),
      // a known name under Other is still that membership; an unknown one under Membership is Other
      mem('TSA PreCheck', 'Sam', 'Spouse', null, inDays(400), 'Other'),
      mem('Costco Executive', 'Alex', 'Me', null, inDays(200)),
    ],
    certificates: [],
    credits: [],
    statuses: [],
    cashback: [],
  });
  const upload = async (buf: Buffer) => (await api(app).post(`${V}/imports/loyalty`).set(bearer(t)).attach('file', buf, 'tracker.xlsx').expect(201)).body;
  type Row = { kind: string; rowNumber: number; result: string; message: string };

  beforeAll(async () => {
    t = (await register(app)).token;
    primary = (await get('/household/members', t).expect(200)).body.find((m: { isPrimary: boolean }) => m.isPrimary).nickname;
    await post('/subscription/checkout', { interval: 'month' }, t).expect(201);
    // what the earlier import did: Global Entry and Passport as 0-point custom programs
    const me = (await get('/household/members', t).expect(200)).body.find((m: { isPrimary: boolean }) => m.isPrimary).id;
    for (const customName of ['Global Entry', 'Passport']) await post('/loyalty/accounts', { profileId: me, customName, customKind: 'OTHER', balance: 0 }, t).expect(201);
  });

  it('previews membership rows as memberships, and says which copies move off Loyalty programs', async () => {
    const job = await upload(await buildTrackerWorkbook(book()));
    expect(job.errors).toEqual([]);
    expect(job.summary).toMatchObject({ programs: { NEW: 1 }, memberships: { NEW: 7, UPDATE: 0, DUPLICATE: 0, ERROR: 0 } });
    const rows = (job.rows as Row[]).filter((r) => r.kind === 'MEMBERSHIP');
    expect(rows.map((r) => r.message)).toEqual([
      'new membership · Global Entry · moves it from Loyalty programs to Memberships',
      'new membership · Passport · moves it from Loyalty programs to Memberships',
      'new membership · Passport',
      'new membership · Global Entry',
      'new membership · Passport',
      'new membership · TSA PreCheck',
      'new membership · Other',
    ]);
    const res = await post(`/imports/loyalty/${job.id}/commit`, {}, t).expect(201);
    expect(res.body).toMatchObject({ accountsCreated: 1, membershipsCreated: 7, accountsMovedToMemberships: 2, failed: [] });
  });

  it('they show under Memberships, for the right people; Loyalty programs keeps only the points account', async () => {
    const list = (await get('/loyalty/memberships', t).expect(200)).body as Array<{ kind: string; name: string; member: string; memberLast4: string | null; expiresAt: string | null }>;
    expect(list.map((m) => [m.member, m.kind, m.name]).sort()).toEqual(
      [
        [primary, 'GLOBAL_ENTRY', 'Global Entry'],
        [primary, 'PASSPORT', 'Passport'],
        [primary, 'OTHER', 'Costco Executive'],
        ['Sam', 'PASSPORT', 'Passport'],
        ['Sam', 'TSA_PRECHECK', 'TSA PreCheck'],
        ['Jo', 'GLOBAL_ENTRY', 'Global Entry'],
        ['Max', 'PASSPORT', 'Passport'],
      ].sort(),
    );
    expect(list.find((m) => m.member === 'Jo')).toMatchObject({ memberLast4: '5678' });
    const accounts = (await get('/loyalty/accounts', t).expect(200)).body as Array<{ programName: string }>;
    expect(accounts.map((a) => a.programName)).toEqual(['Hilton Honors']);
  });

  it('re-importing changes nothing; a new expiry is an update; the export imports back as duplicates', async () => {
    expect((await upload(await buildTrackerWorkbook(book()))).summary).toMatchObject({ programs: { NEW: 0 }, memberships: { NEW: 0, UPDATE: 0, DUPLICATE: 7 } });
    const later = await upload(await buildTrackerWorkbook(book(inDays(1800))));
    expect(later.summary.memberships).toMatchObject({ NEW: 0, UPDATE: 1, DUPLICATE: 6 });
    expect((later.rows as Row[]).find((r) => r.kind === 'MEMBERSHIP' && r.result === 'UPDATE')!.message).toMatch(/^updates the expiry \(.+ → .+\) · Global Entry$/);
    await post(`/imports/loyalty/${later.id}/commit`, {}, t).expect(201);
    expect((await get('/loyalty/memberships', t).expect(200)).body.filter((m: { kind: string }) => m.kind === 'GLOBAL_ENTRY')).toHaveLength(2);

    const res = await api(app).get(`${V}/loyalty/export.xlsx`).set(bearer(t)).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    const lp = (await readUpload(res.body as Buffer, 'export.xlsx')).find((s) => s.name === 'Loyalty_Programs')!.rows.filter((r, i) => i > 0 && r[1]);
    expect(lp.filter((r) => r[0] === 'Membership').map((r) => `${r[2]} ${r[1]}`).sort()).toEqual([`${primary} Costco Executive`, `${primary} Global Entry`, `${primary} Passport`, 'Jo Global Entry', 'Max Passport', 'Sam Passport', 'Sam TSA PreCheck'].sort());
    // Points Balance stays blank on a membership
    expect(lp.find((r) => r[1] === 'Passport')![6] ?? null).toBeNull();
    const back = await upload(res.body as Buffer);
    expect(back.errors).toEqual([]);
    expect(back.summary).toMatchObject({ programs: { NEW: 0, ERROR: 0 }, memberships: { NEW: 0, UPDATE: 0, DUPLICATE: 7, ERROR: 0 } });
  });
});

/**
 * The Loyalty Overview's certificate numbers: every live certificate counted (no status given means Available), the
 * value entered or an estimate from its point cap, the rest "no value yet"; per member; and the summary's Everything
 * reconciled with the valuation's Current value. Synthetic data only.
 */
describe('TC-LTI-CERT: certificates on the Loyalty Overview', () => {
  let t: string;
  let alex: { id: string; nickname: string };
  let sam: { id: string };
  beforeAll(async () => {
    t = (await register(app)).token;
    await post('/subscription/checkout', { interval: 'month' }, t).expect(201);
    alex = (await get('/household/members', t).expect(200)).body.find((m: { isPrimary: boolean }) => m.isPrimary);
    sam = (await post('/household/members', { nickname: 'Sam', relationship: 'SPOUSE' }, t).expect(201)).body;
    const cert = (profileId: string, b: object) => post('/loyalty/certificates', { profileId, category: 'FREE_NIGHT', ...b }, t).expect(201);
    // Hilton is in the test registry at 0.5¢; no status given
    await cert(alex.id, { name: 'Hilton Free Night Award 50K', programCode: 'HH_HONORS', expiresAt: inDays(200) });
    await cert(alex.id, { name: 'Free Night Reward', programCode: 'HH_HONORS', restrictions: 'more after $30k spend', expiresAt: inDays(250) });
    await cert(sam.id, { name: 'Anniversary free night', programName: 'Some Hotel', potentialValueCents: 30_000, expiresAt: inDays(150), status: 'AVAILABLE' });
    await post('/loyalty/certificates', { profileId: sam.id, category: 'OTHER', name: 'Lounge Pass', programName: 'Some Airline', quantity: 4, expiresAt: inDays(27) }, t).expect(201);
    await api(app).put(`${V}/loyalty/cashback`).set(bearer(t)).send({ profileId: sam.id, siteCode: 'rakuten', balanceCents: 1_000, pendingCents: 500 }).expect(200);
    // points with an odd balance (rounding), and an "other" program, so every line of Everything is in play
    await post('/loyalty/accounts', { profileId: alex.id, programCode: 'HH_HONORS', balance: 12_345 }, t).expect(201);
    await post('/loyalty/accounts', { profileId: sam.id, customName: 'Corner Bakery', customKind: 'DINING', customCentsPerPoint: 1, balance: 5_392 }, t).expect(201);
  });

  it('counts every certificate, values what it can, and says how many have no value yet, per member', async () => {
    const s = (await get('/loyalty/summary', t).expect(200)).body;
    // 50K × 0.5¢ = $250 estimated; $300 entered; the Hilton reward (no cap) and the 4 lounge passes have no value
    expect(s.certificates).toMatchObject({ count: 7, valueCents: 55_000, estimatedCents: 25_000, unvaluedCount: 5 });
    expect(s.totals.certificatesCents).toBe(55_000);
    expect(s.byMember.find((m: { member: string }) => m.member === alex.nickname)).toMatchObject({ certificatesCount: 2, certificatesUnvalued: 1, certificatesValueCents: 25_000 });
    expect(s.byMember.find((m: { member: string }) => m.member === 'Sam')).toMatchObject({ certificatesCount: 5, certificatesUnvalued: 4, certificatesValueCents: 30_000, cashbackCents: 1_500 });
    expect(s.byMember.reduce((n: number, m: { totalCents: number }) => n + m.totalCents, 0)).toBe(s.totals.totalCents);
  });

  it('Current value = Everything − pending cash back + status + memberships + card credits', async () => {
    const s = (await get('/loyalty/summary', t).expect(200)).body;
    const v = (await get('/loyalty/valuation', t).expect(200)).body;
    expect(v.byCategory).toMatchObject({ certificates: 55_000, cashback: 1_000 });
    expect(v.currentCents).toBe(s.totals.totalCents - s.cashback.pendingCents + v.byCategory.status + v.byCategory.memberships + v.byCategory.credits);
    expect(v.potentialCents).toBe(v.currentCents + 500);
  });

  it('the Certificates hub shows the same counts and value as the Overview, by category, with travel credits beside them', async () => {
    // a companion pair worth $100 each (entered value × quantity), a used night (never counted), and a travel credit
    // with a "potential value" (cash: Program credits, never certificates; the old hub added it as certificate value)
    await post('/loyalty/certificates', { profileId: sam.id, category: 'COMPANION', name: 'Companion Fare', programName: 'Some Airline', quantity: 2, potentialValueCents: 10_000, expiresAt: inDays(300) }, t).expect(201);
    await post('/loyalty/certificates', { profileId: alex.id, category: 'FREE_NIGHT', name: 'Old night', programName: 'Some Hotel', potentialValueCents: 99_999, status: 'USED' }, t).expect(201);
    await post('/loyalty/certificates', { profileId: alex.id, category: 'TRAVEL_CREDIT', name: 'Travel credit', programName: 'Some Airline', potentialValueCents: 30_000, valueCents: 30_000, expiresAt: inDays(90) }, t).expect(201);

    const overview = (await get('/loyalty/summary', t).expect(200)).body.certificates;
    const hub = (await get('/loyalty/certificates/summary', t).expect(200)).body;
    expect(overview).toMatchObject({ count: 9, valueCents: 75_000, estimatedCents: 25_000, unvaluedCount: 5, programs: 3 });
    expect(hub).toMatchObject({ count: overview.count, valueCents: overview.valueCents, estimatedCents: overview.estimatedCents, unvaluedCount: overview.unvaluedCount, programs: overview.programs, byCategory: overview.byCategory });
    expect(hub.travelCredits).toEqual({ count: 1, valueCents: 30_000 });
    const by = (k: string) => hub.byCategory.find((c: { category: string }) => c.category === k);
    expect(by('FREE_NIGHT')).toMatchObject({ count: 3, valueCents: 55_000, estimatedCents: 25_000, unvaluedCount: 1 });
    expect(by('COMPANION')).toMatchObject({ count: 2, valueCents: 20_000, unvaluedCount: 0 });
    expect(by('OTHER')).toMatchObject({ count: 4, valueCents: 0, unvaluedCount: 4 });
    expect(hub.byCategory.reduce((n: number, c: { count: number }) => n + c.count, 0)).toBe(hub.count);
    // every certificate row carries the figure the totals add up
    const rows = (await get('/loyalty/certificates', t).expect(200)).body as Array<{ category: string; view: { effectiveStatus: string }; worth: { cents: number } }>;
    const live = rows.filter((r) => r.category !== 'TRAVEL_CREDIT' && ['AVAILABLE', 'RESERVED'].includes(r.view.effectiveStatus));
    expect(live.reduce((n, r) => n + r.worth.cents, 0)).toBe(hub.valueCents);
  });
});

/**
 * Frontier Miles is in the registry only as a currency (the Frontier card earns it). An account linked to it is an
 * airline account: Airlines on the Overview and in Programs & Balances, in miles, never Bank programs. Synthetic.
 */
describe('TC-LTI-KIND: co-brand currencies group with their airline or hotel', () => {
  let t: string;
  beforeAll(async () => {
    t = (await register(app)).token;
    await post('/subscription/checkout', { interval: 'month' }, t).expect(201);
    await prisma.rewardCurrency.upsert({ where: { code: 'FRONTIER_MILES' }, update: {}, create: { code: 'FRONTIER_MILES', name: 'Frontier Miles', centsPerPoint: 1 } });
    const me = (await get('/household/members', t).expect(200)).body.find((m: { isPrimary: boolean }) => m.isPrimary).id;
    const sam = (await post('/household/members', { nickname: 'Sam', relationship: 'SPOUSE' }, t).expect(201)).body.id;
    await post('/loyalty/accounts', { profileId: me, currencyCode: 'FRONTIER_MILES', balance: 1_200 }, t).expect(201);
    await post('/loyalty/accounts', { profileId: sam, currencyCode: 'FRONTIER_MILES', balance: 0 }, t).expect(201);
    await post('/loyalty/accounts', { profileId: me, currencyCode: 'AMEX_MR', balance: 10_000 }, t).expect(201);
  });

  it('accounts: an airline in miles; Membership Rewards stays bank points', async () => {
    const accounts = (await get('/loyalty/accounts', t).expect(200)).body as Array<{ programName: string; programCode: string; kind: string; unit: string; isBankCurrency: boolean }>;
    for (const a of accounts.filter((x) => x.programName === 'Frontier Miles')) expect(a).toMatchObject({ kind: 'AIRLINE', unit: 'miles', isBankCurrency: false });
    expect(accounts.find((a) => a.programCode === 'AMEX_MR')).toMatchObject({ isBankCurrency: true, unit: 'points' });
  });

  it('Overview: under Airlines with both members, never Bank programs; search and the export agree', async () => {
    const s = (await get('/loyalty/summary', t).expect(200)).body;
    expect(s.bank.map((b: { code: string }) => b.code)).toEqual(['AMEX_MR']);
    expect(s.airlines.find((a: { program: string }) => a.program === 'Frontier Miles')).toMatchObject({ unit: 'miles', points: 1_200, members: expect.arrayContaining([expect.objectContaining({ member: 'Sam' })]) });
    const lp = (await readUpload((await api(app).get(`${V}/loyalty/export.xlsx`).set(bearer(t)).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200)).body as Buffer, 'x.xlsx')).find((x) => x.name === 'Loyalty_Programs')!.rows;
    expect(lp.filter((r) => r[1] === 'Frontier Miles').map((r) => r[0])).toEqual(['Airline', 'Airline']);
  });
});
