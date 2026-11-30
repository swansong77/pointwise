/**
 * The mock issuer's recipe in real headless Chromium: cards, credit trackers, enrollments and offers are read, and a
 * member-approved offer is added with the offer's own button, confirmed, and recorded. Starter issuer recipes are
 * registered but off; Chase is flagged as forbidding automation.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { startMockIssuer } from '../support/mock-issuer';

const ADMIN = { Authorization: `Bearer ${process.env.BS_ADMIN_KEY}` };
const auth = (k: string) => ({ Authorization: `Bearer ${k}` });
const path = (u: string) => new URL(u).pathname + new URL(u).search;
const hours = (n: number) => new Date(Date.now() + n * 3_600_000);

/* eslint-disable @typescript-eslint/no-explicit-any */
let app: INestApplication;
let prisma: any;
let sync: any;
let site: Awaited<ReturnType<typeof startMockIssuer>>;
let key: string;
const http = () => request(app.getHttpServer());

beforeAll(async () => {
  site = await startMockIssuer();
  process.env.BS_MOCK_ISSUER_URL = site.base;
  process.env.BS_AGENT_DRIVER = 'playwright';
  const { AppModule } = await import('../../src/app.module');
  const { sleep } = await import('../../src/enroll/enrollment.service');
  jest.spyOn(sleep, 'ms').mockResolvedValue(undefined); // the 20–60 s spacing between adds, not waited in tests
  app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  await app.init();
  prisma = app.get((await import('../../src/platform/prisma.service')).PrismaService);
  sync = app.get((await import('../../src/platform/sync/sync.service')).SyncService);
  const tables = ['RunnerJob', 'Runner', 'RunnerPairCode', 'OfferEnrollmentRequest', 'MerchantOffer', 'BenefitUsageEvent', 'BenefitInstance', 'CardAccount', 'OutboxEvent', 'SyncRun', 'LinkCounter', 'ProviderHealthDaily', 'HumanApproval', 'LinkSyncState', 'ProviderLink', 'Member', 'Household', 'ProviderPolicy', 'VaultSecret', 'AuditLog', 'ApiKey', 'Tenant'];
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} CASCADE`);
  await app.get((await import('../../src/platform/tenancy/tenancy.service')).TenancyService).onModuleInit();
  key = (await http().post('/v1/admin/tenants').set(ADMIN).send({ name: 'PointWise' }).expect(201)).body.apiKey;
}, 60_000);

afterAll(async () => {
  await app?.close();
  await site?.stop();
  delete process.env.BS_AGENT_DRIVER;
});

describe('BenefitSync recipes', () => {
  it('starter issuer recipes are registered but off; Chase is flagged', async () => {
    const prov = (await http().get('/v1/providers').set(auth(key)).expect(200)).body.connectors as Array<{ provider: string; enabled: boolean; engine: string | null; actions: string[] }>;
    for (const p of ['AMEX', 'CHASE', 'CITI', 'CAPITAL_ONE', 'BOA', 'WELLS_FARGO']) expect(prov.find((c) => c.provider === p)).toMatchObject({ enabled: false, engine: 'LOCAL', actions: ['ADD_OFFER'] });
    const list = (await http().get('/v1/admin/recipes').set(ADMIN).expect(200)).body;
    expect(list.filter((r: { prohibited: boolean }) => r.prohibited).map((r: { provider: string }) => r.provider)).toEqual(['CHASE']);
  });

  it('HEADLESS: reads cards, credits and offers, then adds an approved offer with its own button', async () => {
    const household = (await http().put('/v1/households/h-r').set(auth(key)).send({ name: 'Recipe household' }).expect(200)).body.id;
    const alex = (await http().post(`/v1/households/${household}/members`).set(auth(key)).send({ displayName: 'Alex', relationship: 'SELF', externalRef: 'r-1' }).expect(201)).body.id;
    const r = await http().post('/v1/links').set(auth(key)).send({ memberId: alex, provider: 'MOCK_ISSUER_WEB', tier: 'AGENT' }).expect(201);
    const link = r.body.link.id;
    const pg = (await http().get(path(r.body.connectUrl)).expect(200)).text;
    expect(pg).toContain('name="perm_ADD_OFFERS"');
    await http().post(path(r.body.connectUrl)).type('form').send({ consent: 'yes', perm_ADD_OFFERS: 'yes', username: 'demo', password: 'demo-pass' }).expect(201).expect(/Connected/);
    expect(await sync.run(link, 'MANUAL')).toMatchObject({ status: 'OK' });
    const card = await prisma.cardAccount.findFirstOrThrow({ where: { memberId: alex } });
    expect(card).toMatchObject({ product: 'MOCK_GOLD', last4: '4321', linkId: link });
    const ride = await prisma.benefitInstance.findFirstOrThrow({ where: { cardId: card.id, definition: { code: 'MOCK_GOLD_RIDES' } } });
    expect(ride).toMatchObject({ usedCents: 500, enrollment: 'ENROLLED' });
    expect((await prisma.merchantOffer.findMany({ where: { cardId: card.id } })).map((o: { state: string }) => o.state).sort()).toEqual(['ADDED', 'AVAILABLE', 'AVAILABLE']);

    const coffee = await prisma.merchantOffer.findFirstOrThrow({ where: { externalKey: 'off-coffee' } });
    await http().post('/v1/offers/enroll').set(auth(key)).send({ offerIds: [coffee.id], approvedBy: 'member-r1', approvedAt: new Date().toISOString() }).expect(200);
    const adds = site.state.stats.adds;
    expect((await sync.run(link, 'MANUAL', { now: hours(13) })).status).toBe('OK');
    expect(site.state.stats.adds).toBe(adds + 1);
    expect(await prisma.merchantOffer.findUniqueOrThrow({ where: { id: coffee.id } })).toMatchObject({ state: 'ADDED' });
    expect(await prisma.offerEnrollmentRequest.findFirstOrThrow({ where: { offerId: coffee.id } })).toMatchObject({ status: 'DONE', result: 'added and confirmed' });
    expect(await prisma.auditLog.count({ where: { linkId: link, action: 'ACTION', outcome: 'CONFIRMED' } })).toBe(1);

    // the run's SyncResult: no points balance here, the card's credits and offers as benefits
    const res = (await http().get(`/v1/links/${link}/result`).set(auth(key)).expect(200)).body;
    expect(res).toMatchObject({ providerCode: 'MOCK_ISSUER_WEB', syncMethod: 'SCRAPE', balances: null, eliteStatus: null, rawSnapshotHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const kinds = new Set(res.benefits.map((b: { kind: string }) => b.kind));
    expect([...kinds].sort()).toEqual(['OFFER', 'STATEMENT_CREDIT']);
    expect(res.benefits.find((b: { name: string }) => /Mock Coffee/.test(b.name))).toMatchObject({ kind: 'OFFER', state: 'ADDED' });
    // the add changed the snapshot: two results for this link, each with its own hash
    const evs = await prisma.outboxEvent.findMany({ where: { type: 'SyncResult', payload: { path: ['link', 'id'], equals: link } } });
    expect(evs).toHaveLength(2);
  }, 120_000);
});
