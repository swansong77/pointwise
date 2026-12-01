/**
 * End to end against Postgres and the in-process mock provider: tenancy and isolation, hosted consent and OAuth,
 * governed syncs, backoff to disabled, CAPTCHA and MFA approvals, session reuse, signed webhook delivery, the expiry
 * scan, forwarded email with targeted refresh, the scheduler's staggered batch, and secrets never leaking.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { verifySignature } from '../../src/platform/events/signing';
import { OutboxService } from '../../src/platform/events/outbox.service';
import { ExpiryService } from '../../src/events/expiry.service';
import { PrismaService } from '../../src/platform/prisma.service';
import { SchedulerService } from '../../src/platform/sync/scheduler.service';
import { SyncService } from '../../src/platform/sync/sync.service';
import { startMockSite } from '../support/mock-site';

const ADMIN = { Authorization: `Bearer ${process.env.LS_ADMIN_KEY}` };
let app: INestApplication;
let prisma: PrismaService;
let sync: SyncService;
let site: Awaited<ReturnType<typeof startMockSite>>;
let hook: Server;
const received: Array<{ body: string; sig: string | undefined; id: string | undefined }> = [];
let A: { key: string; secret: string; id: string };
let B: { key: string };
const auth = (k: string) => ({ Authorization: `Bearer ${k}` });
const path = (u: string) => new URL(u).pathname + new URL(u).search;
const hours = (n: number) => new Date(Date.now() + n * 3_600_000);

beforeAll(async () => {
  site = await startMockSite();
  process.env.LS_MOCK_PROVIDER_URL = site.base;
  hook = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      received.push({ body: b, sig: req.headers['x-sync-signature'] as string, id: req.headers['x-sync-event-id'] as string });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => hook.listen(0, '127.0.0.1', () => r()));
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication();
  await app.init();
  prisma = app.get(PrismaService);
  sync = app.get(SyncService);
  const tables = ['OutboxEvent', 'SyncRun', 'LinkCounter', 'ProviderHealthDaily', 'HumanApproval', 'LinkSyncState', 'Certificate', 'BalanceSnapshot', 'StatusSnapshot', 'LoyaltyAccount', 'CashbackAccount', 'ProviderLink', 'Member', 'Household', 'ProviderPolicy', 'VaultSecret', 'AuditLog', 'ApiKey', 'Tenant'];
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} CASCADE`);
  await app.get(require('../../src/platform/tenancy/tenancy.service').TenancyService).onModuleInit();
});

afterAll(async () => {
  await app?.close();
  await site?.stop();
  await new Promise((r) => hook?.close(r));
});

describe('LoyaltySync service', () => {
  let household: string;
  let member: string;
  let member2: string;
  let apiLink: string;
  let webLink: string;

  it('tenancy: keys decide tenant and scopes', async () => {
    await request(app.getHttpServer()).get('/v1/providers').expect(401);
    await request(app.getHttpServer()).get('/health').expect(200);
    const a = await request(app.getHttpServer()).post('/v1/admin/tenants').set(ADMIN).send({ name: 'PointWise', webhookUrl: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/hook` }).expect(201);
    A = { key: a.body.apiKey, secret: a.body.webhookSecret, id: a.body.tenant.id };
    const b = await request(app.getHttpServer()).post('/v1/admin/tenants').set(ADMIN).send({ name: 'Other' }).expect(201);
    B = { key: b.body.apiKey };
    await request(app.getHttpServer()).get('/v1/providers').set(ADMIN).expect(403);
    await request(app.getHttpServer()).get('/v1/admin/tenants').set(auth(A.key)).expect(403);
    const prov = await request(app.getHttpServer()).get('/v1/providers').set(auth(A.key)).expect(200);
    // the two mock connectors are on; the starter recipes are registered but off until the owner turns them on
    const on = prov.body.connectors.filter((c: { enabled: boolean }) => c.enabled).map((c: { provider: string }) => c.provider).sort();
    expect(on).toEqual(['MOCK_AIRLINE_WEB', 'MOCK_HOTEL_API']);
    expect(prov.body.connectors.map((c: { provider: string }) => c.provider)).toEqual(expect.arrayContaining(['HH_HONORS', 'DL_SKYMILES', 'RAKUTEN']));
    // keys are stored hashed
    expect(JSON.stringify(await prisma.apiKey.findMany())).not.toContain(A.key);
  });

  it('households and members; another tenant sees nothing', async () => {
    const h = await request(app.getHttpServer()).put('/v1/households/user-1').set(auth(A.key)).send({ name: 'Park household' }).expect(200);
    household = h.body.id;
    member = (await request(app.getHttpServer()).post(`/v1/households/${household}/members`).set(auth(A.key)).send({ displayName: 'Alex', relationship: 'SELF', externalRef: 'p-1' }).expect(201)).body.id;
    member2 = (await request(app.getHttpServer()).post(`/v1/households/${household}/members`).set(auth(A.key)).send({ displayName: 'Sam', relationship: 'BUSINESS_PARTNER', externalRef: 'p-2' }).expect(201)).body.id;
    await request(app.getHttpServer()).post(`/v1/households/${household}/members`).set(auth(A.key)).send({ displayName: 'Alex', relationship: 'SELF', externalRef: 'p-1' }).expect(201);
    expect(await prisma.member.count({ where: { householdId: household } })).toBe(2);
    await request(app.getHttpServer()).get(`/v1/households/${household}`).set(auth(B.key)).expect(404);
    await request(app.getHttpServer()).post(`/v1/households/${household}/members`).set(auth(B.key)).send({ displayName: 'X' }).expect(404);
    await request(app.getHttpServer()).post('/v1/links').set(auth(B.key)).send({ memberId: member, provider: 'MOCK_HOTEL_API', tier: 'API' }).expect(404);
    await request(app.getHttpServer()).post(`/v1/households/${household}/members`).set(auth(A.key)).send({ displayName: '' }).expect(400);
  });

  it('API tier: consent and OAuth on hosted pages, then terms review, then a governed sync', async () => {
    const r = await request(app.getHttpServer()).post('/v1/links').set(auth(A.key)).send({ memberId: member, provider: 'mock_hotel_api', tier: 'API' }).expect(201);
    apiLink = r.body.link.id;
    expect(r.body.link.status).toBe('PENDING_CONSENT');
    await request(app.getHttpServer()).get(`/v1/links/${apiLink}`).set(auth(B.key)).expect(404);
    expect((await request(app.getHttpServer()).post(`/v1/links/${apiLink}/sync`).set(auth(A.key)).expect(200)).body).toMatchObject({ status: 'SKIPPED', decision: 'no member consent' });

    const page = await request(app.getHttpServer()).get(path(r.body.connectUrl)).expect(200);
    expect(page.text).toContain('Connect');
    const go = await request(app.getHttpServer()).post(path(r.body.connectUrl)).type('form').send({ consent: 'yes' }).expect(302);
    const authUrl = new URL(go.headers.location);
    expect(authUrl.origin).toBe(site.base);
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    const allow = await fetch(`${site.base}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ redirect_uri: authUrl.searchParams.get('redirect_uri')!, state: authUrl.searchParams.get('state')!, code_challenge: authUrl.searchParams.get('code_challenge')! }).toString() });
    const cb = await request(app.getHttpServer()).get(path(allow.headers.get('location')!)).expect(200);
    expect(cb.text).toContain('Connected');
    const link = await prisma.providerLink.findUniqueOrThrow({ where: { id: apiLink } });
    expect(link.status).toBe('ACTIVE');
    expect(Object.keys(link.vaultRefs as object).sort()).toEqual(['oauth', 'session', 'sessionExpiresAt']);

    // the fictional provider is marked reviewed at start-up; take that back to see the refusal
    await request(app.getHttpServer()).put('/v1/admin/providers/MOCK_HOTEL_API/API').set(ADMIN).send({ termsReviewed: false }).expect(200);
    expect((await request(app.getHttpServer()).post(`/v1/links/${apiLink}/sync`).set(auth(A.key)).expect(200)).body.decision).toMatch(/terms not reviewed/);
    await request(app.getHttpServer()).put('/v1/admin/providers/MOCK_HOTEL_API/API').set(ADMIN).send({ termsReviewed: true, termsNote: 'fixture provider' }).expect(200);
    await prisma.providerLink.update({ where: { id: apiLink }, data: { lastSyncAt: null } });
    const run = await request(app.getHttpServer()).post(`/v1/links/${apiLink}/sync`).set(auth(A.key)).expect(200);
    expect(run.body).toMatchObject({ status: 'OK', decision: 'reusing session' });
    expect(run.body.changes).toBeGreaterThanOrEqual(3);

    const hh = await request(app.getHttpServer()).get(`/v1/households/${household}`).set(auth(A.key)).expect(200);
    const acct = hh.body.members.find((m: { id: string }) => m.id === member).accounts[0];
    expect(acct).toMatchObject({ provider: 'MOCK_HOTEL_API', balance: 125000, statusLevel: 'Gold', last4: '5678', stale: false });
    expect(acct.certificates).toHaveLength(1);
    expect(JSON.stringify(hh.body)).not.toContain('MH00012345678');
    const types = (await prisma.outboxEvent.findMany({ where: { tenantId: A.id } })).map((e) => e.type).sort();
    expect(types).toEqual(['CertificateAdded', 'PointsUpdated', 'StatusChanged', 'SyncResult']);

    // right away again: the governor refuses (minimum gap); later with nothing changed: no new events
    expect((await request(app.getHttpServer()).post(`/v1/links/${apiLink}/sync`).set(auth(A.key)).expect(200)).body.decision).toMatch(/minimum 1 h/);
    expect((await sync.run(apiLink, 'MANUAL', { now: hours(2) })).status).toBe('OK');
    // the same three, plus one SyncResult; the second run changed nothing, so nothing new
    expect(await prisma.outboxEvent.count({ where: { tenantId: A.id } })).toBe(4);
    expect(await prisma.balanceSnapshot.count()).toBe(1);
  });

  it('throttling backs off 6 h, 24 h, 72 h, then disables and tells the member; resume brings it back', async () => {
    site.state.mode = 'throttle';
    const r1 = await sync.run(apiLink, 'MANUAL', { now: hours(4) });
    expect(r1).toMatchObject({ status: 'THROTTLED', signal: 'THROTTLED' });
    let st = await prisma.linkSyncState.findUniqueOrThrow({ where: { linkId: apiLink } });
    expect(Math.round((st.backoffUntil!.getTime() - hours(4).getTime()) / 3_600_000)).toBe(6);
    expect((await sync.run(apiLink, 'MANUAL', { now: hours(6) })).decision).toMatch(/backing off/);
    await sync.run(apiLink, 'SCHEDULED', { now: hours(11) });
    st = await prisma.linkSyncState.findUniqueOrThrow({ where: { linkId: apiLink } });
    expect(Math.round((st.backoffUntil!.getTime() - hours(11).getTime()) / 3_600_000)).toBe(24);
    await sync.run(apiLink, 'SCHEDULED', { now: hours(36) });
    st = await prisma.linkSyncState.findUniqueOrThrow({ where: { linkId: apiLink } });
    expect(Math.round((st.backoffUntil!.getTime() - hours(36).getTime()) / 3_600_000)).toBe(72);
    await sync.run(apiLink, 'SCHEDULED', { now: hours(110) });
    const link = await prisma.providerLink.findUniqueOrThrow({ where: { id: apiLink } });
    expect(link.status).toBe('DISABLED');
    expect(await prisma.outboxEvent.count({ where: { type: 'SyncDisabled' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { linkId: apiLink, action: 'BACKOFF' } })).toBe(3);
    // disabled: the last known balance is still served, marked stale
    const hh = await request(app.getHttpServer()).get(`/v1/households/${household}`).set(auth(A.key)).expect(200);
    expect(hh.body.members.find((m: { id: string }) => m.id === member).accounts[0]).toMatchObject({ balance: 125000, stale: true });
    // health shows it
    const health = await request(app.getHttpServer()).get('/v1/admin/providers/health').set(ADMIN).expect(200);
    expect(health.body.find((h: { provider: string }) => h.provider === 'MOCK_HOTEL_API').rates.throttleRate).toBeGreaterThan(0);
    await request(app.getHttpServer()).get('/v1/admin/providers/health.html').set(ADMIN).expect(200).expect(/Provider health/);

    site.state.mode = 'normal';
    site.state.account.balance = 130000;
    await prisma.providerLink.update({ where: { id: apiLink }, data: { lastSyncAt: hours(-3) } });
    const resumed = await request(app.getHttpServer()).post(`/v1/links/${apiLink}/resume`).set(auth(A.key)).expect(200);
    expect(resumed.body.status).toBe('OK');
    expect((await prisma.linkSyncState.findUniqueOrThrow({ where: { linkId: apiLink } })).failureCount).toBe(0);
    expect((await prisma.loyaltyAccount.findFirstOrThrow({ where: { memberId: member } })).balance).toBe(130000);
  });

  it('agent tier: a CAPTCHA stops the run, is audited and asks the member; nothing is retried', async () => {
    const r = await request(app.getHttpServer()).post('/v1/links').set(auth(A.key)).send({ memberId: member, provider: 'MOCK_AIRLINE_WEB', tier: 'AGENT' }).expect(201);
    webLink = r.body.link.id;
    const form = await request(app.getHttpServer()).get(path(r.body.connectUrl)).expect(200);
    expect(form.text).toContain('type="password"');
    await request(app.getHttpServer()).post(path(r.body.connectUrl)).type('form').send({ consent: 'yes', username: 'captcha', password: 'hunter2-secret' }).expect(201).expect(/Connected/);
    await request(app.getHttpServer()).put('/v1/admin/providers/MOCK_AIRLINE_WEB/AGENT').set(ADMIN).send({ termsReviewed: false }).expect(200);
    expect((await sync.run(webLink, 'MANUAL')).decision).toMatch(/terms not reviewed/);
    await request(app.getHttpServer()).put('/v1/admin/providers/MOCK_AIRLINE_WEB/AGENT').set(ADMIN).send({ termsReviewed: true }).expect(200);
    await prisma.providerLink.update({ where: { id: webLink }, data: { lastSyncAt: null } });
    const logins = site.state.stats.logins;
    const run = await sync.run(webLink, 'MANUAL');
    expect(run).toMatchObject({ status: 'NEEDS_APPROVAL', signal: 'CAPTCHA' });
    expect(site.state.stats.logins).toBe(logins + 1);
    const link = await prisma.providerLink.findUniqueOrThrow({ where: { id: webLink } });
    expect(link.status).toBe('NEEDS_ATTENTION');
    expect(await prisma.auditLog.count({ where: { linkId: webLink, action: 'CAPTCHA' } })).toBe(1);
    const ap = await request(app.getHttpServer()).get('/v1/approvals?status=OPEN').set(auth(A.key)).expect(200);
    expect(ap.body).toEqual([expect.objectContaining({ kind: 'CAPTCHA', provider: 'MOCK_AIRLINE_WEB', approveUrl: expect.stringMatching(/^http:\/\/ls\.test\/approve\//) })]);
    expect((await request(app.getHttpServer()).get('/v1/approvals').set(auth(B.key)).expect(200)).body).toEqual([]);
    // while the approval is open, nothing runs on its own
    await prisma.providerLink.update({ where: { id: webLink }, data: { status: 'ACTIVE' } });
    expect((await sync.run(webLink, 'SCHEDULED', { now: hours(30) })).decision).toMatch(/approval/);
    expect(site.state.stats.logins).toBe(logins + 1);
    await request(app.getHttpServer()).post(`/v1/approvals/${ap.body[0].id}/cancel`).set(auth(A.key)).expect(200);
    expect((await prisma.providerLink.findUniqueOrThrow({ where: { id: webLink } })).status).toBe('PAUSED');
  });

  it('agent tier: MFA is answered by the member on the hosted page; later runs reuse the session', async () => {
    const r = await request(app.getHttpServer()).post('/v1/links').set(auth(A.key)).send({ memberId: member2, provider: 'MOCK_AIRLINE_WEB', tier: 'AGENT' }).expect(201);
    const link2 = r.body.link.id;
    await request(app.getHttpServer()).post(path(r.body.connectUrl)).type('form').send({ consent: 'yes', username: 'mfa', password: 'mfa-pass' }).expect(201);
    expect(await sync.run(link2, 'MANUAL')).toMatchObject({ status: 'NEEDS_APPROVAL', signal: 'MFA_REQUIRED' });
    const ap = (await request(app.getHttpServer()).get('/v1/approvals?status=OPEN').set(auth(A.key)).expect(200)).body.find((a: { kind: string }) => a.kind === 'MFA');
    const pg = await request(app.getHttpServer()).get(path(ap.approveUrl)).expect(200);
    expect(pg.text).toContain('one-time-code');
    await request(app.getHttpServer()).post(path(ap.approveUrl)).type('form').send({ code: '12' }).expect(201).expect(/Enter the code/);
    await prisma.providerLink.update({ where: { id: link2 }, data: { lastSyncAt: null } });
    const done = await request(app.getHttpServer()).post(path(ap.approveUrl)).type('form').send({ code: '123456' }).expect(201);
    expect(done.text).toContain('Done');
    expect((await prisma.loyaltyAccount.findFirstOrThrow({ where: { memberId: member2, provider: 'MOCK_AIRLINE_WEB' } })).balance).toBe(48200);
    expect(await prisma.certificate.count({ where: { account: { memberId: member2 } } })).toBe(2);
    // the next scheduled run reuses the stored session: no sign-in
    const logins = site.state.stats.logins;
    expect((await sync.run(link2, 'SCHEDULED', { now: hours(26) })).status).toBe('OK');
    expect(site.state.stats.logins).toBe(logins);
    // the answered approval cannot be replayed
    await request(app.getHttpServer()).post(path(ap.approveUrl)).type('form').send({ code: '123456' }).expect(201).expect(/Nothing to do/);
  });

  it('signed webhook delivery, at least once, verifiable by the tenant', async () => {
    // a live MFA wait delivers at once (the tenant must ask the member now); the rest goes out here
    const early = received.length;
    const n = await app.get(OutboxService).deliver(new Date());
    expect(n).toBeGreaterThan(0);
    expect(received.length - early).toBe(n);
    for (const r of received) {
      expect(verifySignature(A.secret, r.body, r.sig)).toBe(true);
      expect(JSON.parse(r.body)).toMatchObject({ id: r.id, schema: 'sync-platform/event@1', service: 'loyaltysync' });
    }
    const pts = received.map((r) => JSON.parse(r.body)).find((e) => e.type === 'PointsUpdated' && e.subject.provider === 'MOCK_HOTEL_API');
    expect(pts).toMatchObject({ household: { externalRef: 'user-1' }, member: { externalRef: 'p-1' }, link: { tier: 'API' }, reliability: 100, subject: { kind: 'LOYALTY_ACCOUNT', provider: 'MOCK_HOTEL_API' } });
    expect(pts.observations.find((o: { field: string }) => o.field === 'balance').value).toBe(125000);
    expect(await app.get(OutboxService).deliver(new Date())).toBe(0);
    const pulled = await request(app.getHttpServer()).get('/v1/events').set(auth(A.key)).expect(200);
    expect(pulled.body.length).toBeGreaterThanOrEqual(received.length);
    expect((await request(app.getHttpServer()).get('/v1/events').set(auth(B.key)).expect(200)).body).toEqual([]);
  });

  it('daily expiry scan: one event per item and threshold', async () => {
    const expiry = app.get(ExpiryService);
    const first = await expiry.scan(new Date(), A.id);
    expect(first).toBeGreaterThanOrEqual(3);
    const types = (await prisma.outboxEvent.findMany({ where: { tenantId: A.id, type: { in: ['PointsExpiring', 'CertificateExpiring', 'TravelCreditExpiring'] } } })).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['PointsExpiring', 'CertificateExpiring', 'TravelCreditExpiring']));
    expect(await expiry.scan(new Date(), A.id)).toBe(0);
  });

  it('forwarded email updates the warehouse; a certificate notice hints a targeted refresh', async () => {
    const r = await request(app.getHttpServer())
      .post(`/v1/members/${member}/email`)
      .set(auth(A.key))
      .send({ fromDomain: 'hilton.com', subject: 'Statement', text: 'Your current points balance is 52,340.' })
      .expect(200);
    expect(r.body).toMatchObject({ recognized: true, provider: 'HH_HONORS', hinted: [] });
    expect((await prisma.loyaltyAccount.findFirstOrThrow({ where: { memberId: member, provider: 'HH_HONORS' } })).balance).toBe(52340);
    expect((await request(app.getHttpServer()).post(`/v1/members/${member}/email`).set(auth(A.key)).send({ fromDomain: 'example.com', text: 'hello' }).expect(200)).body.recognized).toBe(false);
    // a hint for the API link: brought forward, never sooner than the tier's minimum gap
    const h = await request(app.getHttpServer()).post('/v1/sync/hint').set(auth(A.key)).send({ linkId: apiLink, fields: ['certificates'] }).expect(200);
    const st = await prisma.linkSyncState.findUniqueOrThrow({ where: { linkId: apiLink } });
    expect(st.hintFields).toEqual(['certificates']);
    expect(new Date(h.body.nextRunAt).getTime()).toBeLessThanOrEqual(st.nextRunAt.getTime());
    await request(app.getHttpServer()).post('/v1/sync/hint').set(auth(B.key)).send({ linkId: apiLink, fields: ['balance'] }).expect(404);
  });

  it('the scheduler leases a staggered batch of due links', async () => {
    await prisma.linkSyncState.updateMany({ data: { nextRunAt: hours(-1) } });
    const scheduler = app.get(SchedulerService);
    const planned = await scheduler.tick(new Date());
    expect(planned).toBeGreaterThan(0);
    const leased = await prisma.linkSyncState.findMany({ where: { link: { status: 'ACTIVE' } } });
    for (const s of leased) expect(s.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    await scheduler.onModuleDestroy();
  });

  it('recommendations, recorded runs, and no secret anywhere it should not be', async () => {
    const rec = await request(app.getHttpServer()).get(`/v1/households/${household}/recommendations`).set(auth(A.key)).expect(200);
    expect(rec.body.map((r: { kind: string }) => r.kind)).toEqual(expect.arrayContaining(['USE_CERTIFICATE']));
    const l = await request(app.getHttpServer()).get(`/v1/links/${apiLink}`).set(auth(A.key)).expect(200);
    expect(l.body.runs.length).toBeGreaterThan(0);
    const dump = JSON.stringify([await prisma.auditLog.findMany(), await prisma.providerLink.findMany(), await prisma.vaultSecret.findMany(), await prisma.outboxEvent.findMany(), await prisma.syncRun.findMany()]);
    for (const secret of ['hunter2-secret', 'mfa-pass', '123456"', 'MA9876543', 'MH00012345678']) expect(dump).not.toContain(secret);
  });

  it('disconnect deletes the vault entries', async () => {
    const before = await prisma.vaultSecret.count();
    await request(app.getHttpServer()).delete(`/v1/links/${apiLink}`).set(auth(B.key)).expect(404);
    await request(app.getHttpServer()).delete(`/v1/links/${apiLink}`).set(auth(A.key)).expect(200);
    expect(await prisma.vaultSecret.count()).toBe(before - 2);
    const link = await prisma.providerLink.findUniqueOrThrow({ where: { id: apiLink } });
    expect(link).toMatchObject({ status: 'REVOKED', vaultRefs: {} });
    expect((await sync.run(apiLink, 'MANUAL', { now: hours(300) })).decision).toBe('link revoked');
  });

  it('connecting again after a disconnect reuses the link and answers with its new state, not REVOKED', async () => {
    const r = await request(app.getHttpServer()).post('/v1/links').set(auth(A.key)).send({ memberId: member, provider: 'mock_hotel_api', tier: 'API' }).expect(201);
    expect(r.body.link).toMatchObject({ id: apiLink, status: 'PENDING_CONSENT' });
    expect((await prisma.providerLink.findUniqueOrThrow({ where: { id: apiLink } })).status).toBe('PENDING_CONSENT');
  });
});
