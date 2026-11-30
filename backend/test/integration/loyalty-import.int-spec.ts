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
  it('household summary groups bank, hotel and other programs, certificates and cash back', async () => {
    const s = (await get('/loyalty/summary').expect(200)).body;
    expect(s.bank.map((b: { code: string }) => b.code)).toEqual(['AMEX_MR']);
    expect(s.hotels[0]).toMatchObject({ code: 'HH_HONORS', points: 260_000 });
    expect(s.other[0]).toMatchObject({ program: 'Corner Bakery Club' });
    expect(s.certificates).toMatchObject({ count: 2, valueCents: 72_500 });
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
