/**
 * End to end against Postgres and the in-process mock issuer: a tenant's card gets its benefit periods; an issuer
 * link (agent tier) reads credits and offers; a statement credit becomes BenefitUsed; the member's confirmation
 * counts; a member-approved add happens only with the permission, is confirmed, and a CAPTCHA mid-batch stops the
 * rest; the optimizer picks the household's best card; resets and expiries come from the daily scan; signed events;
 * tenant isolation; no secret anywhere.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { sleep } from '../../src/enroll/enrollment.service';
import { ScanService } from '../../src/events/scan.service';
import { OutboxService } from '../../src/platform/events/outbox.service';
import { verifySignature } from '../../src/platform/events/signing';
import { PrismaService } from '../../src/platform/prisma.service';
import { SyncService } from '../../src/platform/sync/sync.service';
import { TenancyService } from '../../src/platform/tenancy/tenancy.service';
import { startMockIssuer } from '../support/mock-issuer';

const ADMIN = { Authorization: `Bearer ${process.env.BS_ADMIN_KEY}` };
const auth = (k: string) => ({ Authorization: `Bearer ${k}` });
const path = (u: string) => new URL(u).pathname + new URL(u).search;
const hours = (n: number) => new Date(Date.now() + n * 3_600_000);
let app: INestApplication;
let prisma: PrismaService;
let sync: SyncService;
let site: Awaited<ReturnType<typeof startMockIssuer>>;
let hook: Server;
const received: Array<{ body: string; sig: string | undefined }> = [];
let A: { key: string; secret: string; id: string };
let B: { key: string };

beforeAll(async () => {
  site = await startMockIssuer();
  process.env.BS_MOCK_ISSUER_URL = site.base;
  hook = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      received.push({ body: b, sig: req.headers['x-sync-signature'] as string });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => hook.listen(0, '127.0.0.1', () => r()));
  jest.spyOn(sleep, 'ms').mockResolvedValue(undefined); // the 20–60 s spacing between adds, not waited in tests
  app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  await app.init();
  prisma = app.get(PrismaService);
  sync = app.get(SyncService);
  const tables = ['OfferEnrollmentRequest', 'MerchantOffer', 'BenefitUsageEvent', 'BenefitInstance', 'CardAccount', 'OutboxEvent', 'SyncRun', 'LinkCounter', 'ProviderHealthDaily', 'HumanApproval', 'LinkSyncState', 'ProviderLink', 'Member', 'Household', 'ProviderPolicy', 'VaultSecret', 'AuditLog', 'ApiKey', 'Tenant'];
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} CASCADE`);
  await app.get(TenancyService).onModuleInit();
});

afterAll(async () => {
  await app?.close();
  await site?.stop();
  await new Promise((r) => hook?.close(r));
});

describe('BenefitSync service', () => {
  let household: string;
  let alex: string;
  let sam: string;
  let link: string;
  const http = () => request(app.getHttpServer());

  it('tenants, households and a card PointWise already knows', async () => {
    const a = await http().post('/v1/admin/tenants').set(ADMIN).send({ name: 'PointWise', webhookUrl: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/hook` }).expect(201);
    A = { key: a.body.apiKey, secret: a.body.webhookSecret, id: a.body.tenant.id };
    B = { key: (await http().post('/v1/admin/tenants').set(ADMIN).send({ name: 'Other' }).expect(201)).body.apiKey };
    household = (await http().put('/v1/households/h-1').set(auth(A.key)).send({ name: 'Park household' }).expect(200)).body.id;
    alex = (await http().post(`/v1/households/${household}/members`).set(auth(A.key)).send({ displayName: 'Alex', relationship: 'SELF', externalRef: 'p-1' }).expect(201)).body.id;
    sam = (await http().post(`/v1/households/${household}/members`).set(auth(A.key)).send({ displayName: 'Sam', relationship: 'SPOUSE', externalRef: 'p-2' }).expect(201)).body.id;
    const card = await http().post(`/v1/members/${sam}/cards`).set(auth(A.key)).send({ issuer: 'AMEX', product: 'AMEX_PLATINUM', last4: '1001', externalKey: 'wallet-1' }).expect(201);
    expect(card.body.benefits.map((b: { name: string }) => b.name)).toEqual(expect.arrayContaining(['Uber Cash', 'Resy dining credit', 'Airline fee credit']));
    const uber = card.body.benefits.find((b: { name: string }) => b.name === 'Uber Cash');
    expect(uber).toMatchObject({ enrollment: 'REQUIRED', usedCents: 0 });
    expect(uber.valueCents).toBe(new Date().getUTCMonth() === 11 ? 3500 : 1500);
    await http().post(`/v1/members/${sam}/cards`).set(auth(B.key)).send({ issuer: 'AMEX', product: 'AMEX_GOLD' }).expect(404);
    expect((await http().get('/v1/catalog/benefits').set(auth(A.key)).expect(200)).body.length).toBeGreaterThan(15);
  });

  it('forwarded issuer mail: a statement credit is used once; the member can confirm a use', async () => {
    const mail = { fromDomain: 'welcome.americanexpress.com', subject: 'Statement credit', text: 'A statement credit of $5.00 has been applied for Uber on your Card ending in 1001.' };
    expect((await http().post(`/v1/members/${sam}/email`).set(auth(A.key)).send(mail).expect(200)).body).toMatchObject({ recognized: true, changes: 1 });
    expect((await http().post(`/v1/members/${sam}/email`).set(auth(A.key)).send(mail).expect(200)).body.changes).toBe(0);
    const inst = await prisma.benefitInstance.findFirstOrThrow({ where: { definition: { code: 'AMEX_PLAT_UBER' }, card: { memberId: sam } } });
    expect(inst).toMatchObject({ usedCents: 500, status: 'PARTIAL' });
    const r = await http().post(`/v1/benefits/${inst.id}/usage`).set(auth(A.key)).send({ amountCents: 300, confirmedBy: 'member-p2' }).expect(200);
    expect(r.body.usedCents).toBe(800);
    await http().post(`/v1/benefits/${inst.id}/usage`).set(auth(B.key)).send({ amountCents: 300, confirmedBy: 'x' }).expect(404);
    expect(await prisma.benefitUsageEvent.count({ where: { instanceId: inst.id } })).toBe(2);
    expect((await prisma.outboxEvent.findMany({ where: { type: 'BenefitUsed' } })).length).toBe(2);
  });

  it('agent link to the mock issuer: consent with the optional add permission, read credits and offers', async () => {
    const r = await http().post('/v1/links').set(auth(A.key)).send({ memberId: alex, provider: 'MOCK_ISSUER_WEB', tier: 'AGENT' }).expect(201);
    link = r.body.link.id;
    const page = await http().get(path(r.body.connectUrl)).expect(200);
    expect(page.text).toContain('name="perm_ADD_OFFERS"');
    expect(page.text).toContain('I allow BenefitSync to read this account');
    await http().post(path(r.body.connectUrl)).type('form').send({ consent: 'yes', username: 'demo', password: 'demo-pass' }).expect(201).expect(/Connected/);
    expect((await prisma.providerLink.findUniqueOrThrow({ where: { id: link } })).permissions).toEqual([]);
    const run = await sync.run(link, 'MANUAL');
    expect(run).toMatchObject({ status: 'OK' });
    const card = await prisma.cardAccount.findFirstOrThrow({ where: { memberId: alex } });
    expect(card).toMatchObject({ product: 'MOCK_GOLD', last4: '4321', linkId: link });
    const ride = await prisma.benefitInstance.findFirstOrThrow({ where: { cardId: card.id, definition: { code: 'MOCK_GOLD_RIDES' } } });
    expect(ride).toMatchObject({ usedCents: 500, enrollment: 'ENROLLED', status: 'PARTIAL' });
    expect((await prisma.merchantOffer.findMany({ where: { cardId: card.id } })).map((o) => o.state).sort()).toEqual(['ADDED', 'AVAILABLE', 'AVAILABLE']);
    const offers = await http().get(`/v1/households/${household}/offers`).set(auth(A.key)).expect(200);
    expect(offers.body).toHaveLength(3);
    await http().get(`/v1/households/${household}/offers`).set(auth(B.key)).expect(404);
  });

  it('adding an offer needs the permission and the member’s approval for that offer', async () => {
    const coffee = await prisma.merchantOffer.findFirstOrThrow({ where: { externalKey: 'off-coffee' } });
    const approval = { offerIds: [coffee.id], approvedBy: 'member-p1', approvedAt: new Date().toISOString() };
    await http().post('/v1/offers/enroll').set(auth(A.key)).send(approval).expect(400).expect(/not allowed adding offers/);
    // the member reconnects and ticks "also add offers I approve"
    const r = await http().post('/v1/links').set(auth(A.key)).send({ memberId: alex, provider: 'MOCK_ISSUER_WEB', tier: 'AGENT' }).expect(201);
    await http().post(path(r.body.connectUrl)).type('form').send({ consent: 'yes', perm_ADD_OFFERS: 'yes', username: 'demo', password: 'demo-pass' }).expect(201);
    expect((await prisma.providerLink.findUniqueOrThrow({ where: { id: link } })).permissions).toEqual(['ADD_OFFERS']);
    await http().post('/v1/offers/enroll').set(auth(A.key)).send({ ...approval, approvedAt: new Date(Date.now() - 80 * 3_600_000).toISOString() }).expect(400);
    await http().post('/v1/offers/enroll').set(auth(B.key)).send(approval).expect(404);
    const req = await http().post('/v1/offers/enroll').set(auth(A.key)).send(approval).expect(200);
    expect(req.body).toEqual([expect.objectContaining({ offerId: coffee.id, status: 'PENDING' })]);
    expect(site.state.stats.adds).toBe(0); // nothing happens until a governed run
    const added = await prisma.merchantOffer.findFirstOrThrow({ where: { externalKey: 'off-shoes' } });
    expect((await http().post('/v1/offers/enroll').set(auth(A.key)).send({ ...approval, offerIds: [added.id] }).expect(200)).body[0]).toMatchObject({ status: 'SKIPPED' });

    const run = await sync.run(link, 'MANUAL', { now: hours(13) });
    expect(run.status).toBe('OK');
    expect(site.state.stats.adds).toBe(1);
    expect(await prisma.merchantOffer.findUniqueOrThrow({ where: { id: coffee.id } })).toMatchObject({ state: 'ADDED' });
    expect(await prisma.offerEnrollmentRequest.findFirstOrThrow({ where: { offerId: coffee.id } })).toMatchObject({ status: 'DONE', result: 'added and confirmed', approvedBy: 'member-p1' });
    expect(await prisma.outboxEvent.count({ where: { type: 'OfferEnrollmentResult' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { linkId: link, action: 'ACTION', outcome: 'CONFIRMED' } })).toBe(1);
  });

  it('a CAPTCHA during an add stops the batch; the rest wait; the member is asked', async () => {
    const books = await prisma.merchantOffer.findFirstOrThrow({ where: { externalKey: 'off-books' } });
    await http().post('/v1/offers/enroll').set(auth(A.key)).send({ offerIds: [books.id], approvedBy: 'member-p1', approvedAt: new Date().toISOString() }).expect(200);
    site.state.mode = 'captcha-on-add';
    const run = await sync.run(link, 'MANUAL', { now: hours(26) });
    expect(run).toMatchObject({ status: 'NEEDS_APPROVAL', signal: 'CAPTCHA' });
    expect(await prisma.offerEnrollmentRequest.findFirstOrThrow({ where: { offerId: books.id } })).toMatchObject({ status: 'PENDING', attempts: 1 });
    expect(await prisma.humanApproval.count({ where: { linkId: link, kind: 'CAPTCHA', status: 'OPEN' } })).toBe(1);
    expect((await prisma.providerLink.findUniqueOrThrow({ where: { id: link } })).status).toBe('NEEDS_ATTENTION');
    site.state.mode = 'normal';
  });

  it('the household’s best card for a purchase, and what to do this week', async () => {
    const r = await http().post(`/v1/households/${household}/optimize`).set(auth(A.key)).send({ merchant: 'Uber', category: 'rideshare', amountCents: 2000 }).expect(200);
    // Alex's ride credit has $10 left; Sam's Uber Cash is partly used and still needs enrolling. In December Uber Cash is
    // $35 instead of $15, so Sam's $20 left is the better use (this test used to fail every December 1)
    if (new Date().getUTCMonth() === 11) expect(r.body.best).toMatchObject({ memberName: 'Sam', benefit: { name: 'Uber Cash', cents: 2000, needsEnrollment: true } });
    else expect(r.body.best).toMatchObject({ memberName: 'Alex', benefit: { name: 'Ride credit', cents: 1000, needsEnrollment: false } });
    const samOpt = r.body.options.find((o: { memberName: string }) => o.memberName === 'Sam');
    expect(samOpt).toMatchObject({ benefit: { name: 'Uber Cash', needsEnrollment: true } });
    expect(samOpt.reason).toMatch(/^Use Sam's Amex Platinum ··1001: .*\(enroll first\)/);
    const coffee = await http().post(`/v1/households/${household}/optimize`).set(auth(A.key)).send({ merchant: 'Mock Coffee', amountCents: 2500 }).expect(200);
    expect(coffee.body.best).toMatchObject({ memberName: 'Alex', offer: { cents: 500, needsAdding: false } });
    const rec = await http().get(`/v1/households/${household}/recommendations`).set(auth(A.key)).expect(200);
    expect(rec.body.map((x: { kind: string }) => x.kind)).toEqual(expect.arrayContaining(['ENROLL']));
    const ben = await http().get(`/v1/households/${household}/benefits`).set(auth(A.key)).expect(200);
    expect(ben.body).toHaveLength(2);
  });

  it('daily scan: resets with the value lost, expiring credits and offers; once per threshold', async () => {
    const scan = app.get(ScanService);
    // move the clock to the next month: monthly credits start a new period
    const next = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 2));
    const n = await scan.scan(next, A.id);
    expect(n).toBeGreaterThan(0);
    const reset = await prisma.outboxEvent.findFirstOrThrow({ where: { type: 'BenefitReset', dedupeKey: { contains: 'BenefitReset' } }, orderBy: { createdAt: 'asc' } });
    expect((reset.payload as { detail: { previous: { lostCents: number } } }).detail.previous.lostCents).toBeGreaterThanOrEqual(0);
    expect(await scan.scan(next, A.id)).toBe(0);
    const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0, 12));
    expect(await scan.scan(lastDay, A.id)).toBeGreaterThan(0);
    expect(await prisma.outboxEvent.count({ where: { type: 'BenefitExpiring' } })).toBeGreaterThan(0);
  });

  it('signed delivery on the shared contract; no secrets stored or sent', async () => {
    // some events were written under the tests' moved clock (next month); deliver as of then
    const n = await app.get(OutboxService).deliver(hours(24 * 70), 500);
    expect(n).toBeGreaterThan(0);
    for (const r of received) {
      expect(verifySignature(A.secret, r.body, r.sig, hours(24 * 70))).toBe(true);
      expect(JSON.parse(r.body)).toMatchObject({ schema: 'sync-platform/event@1', service: 'benefitsync' });
    }
    const types = new Set(received.map((r) => JSON.parse(r.body).type));
    for (const t of ['BenefitUsed', 'OfferAvailable', 'OfferAdded', 'OfferEnrollmentResult', 'ApprovalRequested', 'BenefitReset']) expect(types).toContain(t);
    const dump = JSON.stringify([await prisma.auditLog.findMany(), await prisma.providerLink.findMany(), await prisma.vaultSecret.findMany(), await prisma.outboxEvent.findMany(), received]);
    expect(dump).not.toContain('demo-pass');
  });
});
