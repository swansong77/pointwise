import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { createHmac, randomUUID } from 'crypto';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { api, bearer, createApp, register } from './helpers';
import { LoyaltySyncService } from '../../src/loyaltysync/loyaltysync.service';

/**
 * PointWise as a LoyaltySync tenant: starting a connection (against a stand-in LoyaltySync), and signed events
 * landing in the loyalty ingest funnel — verified, deduplicated, with provenance from the sync tier. Synthetic data.
 */
const V = '/api/v1';
const prisma = new PrismaClient();
const SECRET = 'integration-loyaltysync-webhook-secret';
let app: INestApplication;
let token: string;
let userId: string;
let me: string;
let accountId: string;
let fake: Server;
const calls: Array<{ method: string; url: string; body: unknown; auth: string | undefined }> = [];
/** what the stand-in LoyaltySync says about link rl-1 */
let remoteLink: Record<string, unknown> = { id: 'rl-1', status: 'ACTIVE' };

const sign = (body: string) => {
  const t = Math.floor(Date.now() / 1000);
  return `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`;
};
const hook = (event: object, sig?: string) => {
  const body = JSON.stringify(event);
  return api(app).post(`${V}/integrations/loyaltysync/webhook`).set('Content-Type', 'application/json').set('X-LoyaltySync-Signature', sig ?? sign(body)).send(body);
};
const event = (o: Record<string, unknown>) => ({ id: randomUUID(), type: 'PointsUpdated', occurredAt: new Date().toISOString(), household: { id: 'rh', externalRef: 'h_x' }, member: { id: 'rm-1', externalRef: 'm_x', displayName: 'Alex' }, account: { id: 'ra', provider: 'MOCK_HOTEL_API', programType: 'HOTEL', last4: '5678' }, link: { id: 'rl-1', tier: 'API' }, reliability: 100, observations: [], detail: {}, ...o });

beforeAll(async () => {
  fake = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      calls.push({ method: req.method!, url: req.url!, body: b ? JSON.parse(b) : null, auth: req.headers.authorization });
      const json = (o: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(o));
      if (req.url!.startsWith('/v1/households/') && req.method === 'PUT') return json({ id: 'rh' });
      if (req.url!.endsWith('/members')) return json({ id: 'rm-1' });
      if (req.url === '/v1/links') return json({ link: { id: 'rl-1', provider: 'MOCK_HOTEL_API', tier: 'API', status: 'PENDING_CONSENT' }, connectUrl: 'http://ls.test/connect/tok' });
      if (req.url === '/v1/providers') return json({ connectors: [{ provider: 'MOCK_HOTEL_API', tier: 'API', name: 'Mock', kinds: ['HOTEL'] }], catalog: [{ code: 'MOCK_HOTEL_API', name: 'Mock', kind: 'HOTEL' }, { code: 'MOCK_AIRLINE_WEB', name: 'Mock Airline (demo)', kind: 'AIRLINE' }, { code: 'AC_AEROPLAN', name: 'Air Canada Aeroplan', kind: 'AIRLINE' }] });
      if (req.url === '/v1/links/rl-1' && req.method === 'GET') return json(remoteLink);
      if (/^\/v1\/members\/[^/]+\/activity$/.test(req.url!) && req.method === 'PUT') return json({ id: req.url!.split('/')[3] });
      if (req.url === '/v1/links/rl-1/sync') return json({ status: 'SKIPPED', decision: 'last sync 0.1 h ago (minimum 1 h)' });
      if (req.url === '/v1/links/rl-1' && req.method === 'DELETE') return json({ revoked: true });
      if (req.url === '/v1/approvals/ap-1/code') return res.writeHead(202, { 'Content-Type': 'application/json' }).end('{"accepted":true}');
      if (req.url === '/v1/approvals/ap-gone/code') return res.writeHead(409, { 'Content-Type': 'application/json' }).end('{"message":"This sign-in is no longer waiting for a code"}');
      res.writeHead(404).end('{"message":"nope"}');
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
  process.env.LOYALTYSYNC_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  process.env.LOYALTYSYNC_API_KEY = 'lsk_testtenant1_0123456789abcdef0123456789';
  process.env.LOYALTYSYNC_WEBHOOK_SECRET = SECRET;
  app = await createApp();
  // the stand-in's ids are fixed: a link an earlier run left behind would take this run's events
  await prisma.loyaltySyncLink.deleteMany({ where: { remoteLinkId: 'rl-1' } });
  const a = await register(app);
  token = a.token;
  userId = (await prisma.user.findFirstOrThrow({ where: { email: a.email } })).id;
  me = (await api(app).get(`${V}/household/members`).set(bearer(token)).expect(200)).body.find((m: { isPrimary: boolean }) => m.isPrimary).id;
  await prisma.loyaltyProgram.upsert({ where: { code: 'HH_HONORS' }, update: {}, create: { code: 'HH_HONORS', name: 'Hilton Honors', kind: 'HOTEL', centsPerPoint: 0.5, policyType: 'ACTIVITY', policyMonths: 15, policySource: 'test', policyVerified: true } });
  accountId = (await api(app).post(`${V}/loyalty/accounts`).set(bearer(token)).send({ profileId: me, programCode: 'HH_HONORS', balance: 1000 }).expect(201)).body.id;
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
  await new Promise((r) => fake.close(r));
  for (const k of ['LOYALTYSYNC_URL', 'LOYALTYSYNC_API_KEY', 'LOYALTYSYNC_WEBHOOK_SECRET']) delete process.env[k];
});

describe('LoyaltySync integration', () => {
  it('starts a connection: opaque references, no credentials, LoyaltySync’s own consent page', async () => {
    const st = await api(app).get(`${V}/integrations/loyaltysync`).set(bearer(token)).expect(200);
    expect(st.body).toMatchObject({ enabled: true, links: [] });
    await api(app).post(`${V}/integrations/loyaltysync/links`).set(bearer(token)).send({ provider: 'MOCK_HOTEL_API', tier: 'AGENT' }).expect(400);
    const r = await api(app).post(`${V}/integrations/loyaltysync/links`).set(bearer(token)).send({ provider: 'MOCK_HOTEL_API', tier: 'API', loyaltyAccountId: accountId }).expect(201);
    expect(r.body.connectUrl).toBe('http://ls.test/connect/tok');
    const sent = JSON.stringify(calls);
    expect(sent).not.toContain(userId);
    expect(sent).not.toContain(me);
    expect(calls.every((c) => c.auth === `Bearer ${process.env.LOYALTYSYNC_API_KEY}`)).toBe(true);
    expect(calls.find((c) => c.url.endsWith('/members'))!.body).toMatchObject({ relationship: 'SELF', externalRef: expect.stringMatching(/^m_[0-9a-f]{32}$/) });
    const links = (await api(app).get(`${V}/integrations/loyaltysync`).set(bearer(token)).expect(200)).body.links;
    // a link waiting for consent is refreshed from LoyaltySync when the page loads (the stand-in says it is active now)
    expect(links).toEqual([expect.objectContaining({ provider: 'MOCK_HOTEL_API', tier: 'API', status: 'ACTIVE', loyaltyAccountId: accountId })]);
  });

  it('connect for a household member: their account for the program, or one made for them', async () => {
    // more than one household member is a paid-plan feature (the test checkout is free)
    await api(app).post(`${V}/subscription/checkout`).set(bearer(token)).send({ interval: 'month' }).expect(201);
    const sam = (await api(app).post(`${V}/household/members`).set(bearer(token)).send({ nickname: 'Sam', relationship: 'SPOUSE' }).expect(201)).body.id;
    // a program PointWise knows, a member with no account for it: one is made at 0, for that member
    const before = await prisma.loyaltyAccount.count({ where: { userId } });
    const a = (await api(app).post(`${V}/integrations/loyaltysync/links`).set(bearer(token)).send({ provider: 'HH_HONORS', tier: 'API', profileId: sam }).expect(201)).body;
    const made = await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: a.loyaltyAccountId }, include: { program: true } });
    expect(made).toMatchObject({ profileId: sam, balance: 0, program: { code: 'HH_HONORS' } });
    expect(await prisma.loyaltyAccount.count({ where: { userId } })).toBe(before + 1);
    // the member already has one: that one is used, nothing new is made
    expect((await api(app).post(`${V}/integrations/loyaltysync/links`).set(bearer(token)).send({ provider: 'HH_HONORS', tier: 'API', profileId: me }).expect(201)).body.loyaltyAccountId).toBe(accountId);
    // a program PointWise does not know (the demo site): an account named after the connector
    const c = (await api(app).post(`${V}/integrations/loyaltysync/links`).set(bearer(token)).send({ provider: 'MOCK_HOTEL_API', tier: 'API', profileId: sam }).expect(201)).body;
    expect(await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: c.loyaltyAccountId } })).toMatchObject({ profileId: sam, customName: 'Mock', customKind: 'HOTEL' });
    // an account and a member that do not belong together, and someone else's member
    await api(app).post(`${V}/integrations/loyaltysync/links`).set(bearer(token)).send({ provider: 'HH_HONORS', tier: 'API', profileId: sam, loyaltyAccountId: accountId }).expect(400);
    const other = await register(app);
    await api(app).post(`${V}/integrations/loyaltysync/links`).set(bearer(other.token)).send({ provider: 'HH_HONORS', tier: 'API', profileId: sam }).expect(404);
    // the stand-in LoyaltySync returns one link id for every connect: point it back at the first account for the rest
    await prisma.loyaltySyncLink.updateMany({ where: { userId }, data: { loyaltyAccountId: accountId, profileId: me } });
    await prisma.loyaltyAccount.deleteMany({ where: { userId, profileId: sam } });
  });

  it('applies a signed event to the linked account with the tier’s provenance, once', async () => {
    const e = event({ observations: [{ provider: 'MOCK_HOTEL_API', entity: 'ACCOUNT', field: 'balance', value: 125000, rule: 'api:MOCK_HOTEL_API', ruleConfidence: 95, observedAt: new Date().toISOString() }] });
    await hook(e, 't=1,v1=00').expect(401);
    expect((await hook(e).expect(200)).body.outcome).toMatch(/^APPLIED_/);
    const a = await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: accountId } });
    expect(a.balance).toBe(125000);
    expect((a.provenance as Record<string, { sourceType: string; reliability: number }>).balance).toMatchObject({ sourceType: 'OFFICIAL_API', reliability: 100 });
    expect((await hook(e).expect(200)).body.outcome).toBe('DUPLICATE');
    const link = await prisma.loyaltySyncLink.findFirstOrThrow({ where: { userId } });
    expect(link.status).toBe('ACTIVE');
    expect(await prisma.loyaltySyncRun.count({ where: { userId, method: 'API' } })).toBe(1);
  });

  it('certificates and status arrive; an agent-tier value cannot overrule the official one', async () => {
    const at = new Date().toISOString();
    await hook(event({ type: 'CertificateAdded', observations: [{ provider: 'MOCK_HOTEL_API', entity: 'CERTIFICATE', field: 'certificate', value: { category: 'FREE_NIGHT', name: 'Free Night', expiresAt: new Date(Date.now() + 25 * 86_400_000).toISOString(), quantity: 1 }, rule: 'api', ruleConfidence: 95, observedAt: at }] })).expect(200);
    expect(await prisma.loyaltyCertificate.count({ where: { userId, accountId } })).toBe(1);
    await hook(event({ type: 'StatusChanged', observations: [{ provider: 'MOCK_HOTEL_API', entity: 'STATUS', field: 'status', value: { level: 'Gold', expiresAt: new Date(Date.now() + 50 * 86_400_000).toISOString() }, rule: 'api', ruleConfidence: 95, observedAt: at }] })).expect(200);
    expect((await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: accountId } })).statusLevel).toBe('Gold');
    // the same second, a lower-reliability source disagrees: it is kept as evidence, not applied
    await hook(event({ link: { id: 'rl-1', tier: 'AGENT' }, reliability: 70, observations: [{ provider: 'MOCK_HOTEL_API', entity: 'ACCOUNT', field: 'balance', value: 1, rule: 'agent', ruleConfidence: 95, observedAt: new Date(Date.now() - 60_000).toISOString() }] })).expect(200);
    expect((await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: accountId } })).balance).toBe(125000);
    // the daily expiry scan sends events without a link: they still reach the account the link was made for
    const exp = new Date(Date.now() + 40 * 86_400_000).toISOString();
    const r = await hook(event({ type: 'PointsExpiring', link: null, observations: [{ provider: 'MOCK_HOTEL_API', entity: 'ACCOUNT', field: 'expiresAt', value: exp, rule: 'scan:expiry', ruleConfidence: 100, observedAt: new Date().toISOString() }], detail: { thresholdDays: 60, points: 125000 } })).expect(200);
    expect(r.body.outcome).toMatch(/^APPLIED_/);
    expect((await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: accountId } })).expiresAt?.toISOString()).toBe(exp);
  });

  it('notices update the connection and tell the member', async () => {
    await hook(event({ type: 'ApprovalRequested', account: null, observations: [], detail: { kind: 'MFA', prompt: 'Enter the verification code the program sent you', approveUrl: 'http://ls.test/approve/x' } })).expect(200);
    const link = await prisma.loyaltySyncLink.findFirstOrThrow({ where: { userId } });
    expect(link).toMatchObject({ status: 'NEEDS_ATTENTION', actionUrl: 'http://ls.test/approve/x' });
    expect(await prisma.notification.count({ where: { userId, type: 'LOYALTY_STALE' } })).toBe(1);
    // unknown members and malformed bodies
    expect((await hook(event({ member: { id: 'nobody', externalRef: null, displayName: 'x' }, link: { id: 'zz', tier: 'API' } })).expect(200)).body.outcome).toBe('UNKNOWN_MEMBER');
    const bad = '{"nope":1}';
    await api(app).post(`${V}/integrations/loyaltysync/webhook`).set('Content-Type', 'application/json').set('X-LoyaltySync-Signature', sign(bad)).send(bad).expect(400);
  });

  it('a live verification-code prompt: shown, the code passed straight through once, never kept', async () => {
    const live = (approvalId: string, inMs: number) => event({ type: 'ApprovalRequested', link: { id: 'rl-1', tier: 'AGENT' }, observations: [], detail: { approvalId, kind: 'MFA', prompt: 'Mock Hotel sent you a verification code.', provider: 'MOCK_HOTEL_API', live: true, liveUntil: new Date(Date.now() + inMs).toISOString() } });
    expect((await hook(live('ap-1', 300_000)).expect(200)).body).toMatchObject({ outcome: 'LIVE_PROMPT' });
    const list = (await api(app).get(`${V}/integrations/loyaltysync/prompts`).set(bearer(token)).expect(200)).body;
    expect(list).toEqual([expect.objectContaining({ provider: 'MOCK_HOTEL_API', prompt: 'Mock Hotel sent you a verification code.' })]);
    const id = list[0].id;
    expect(await prisma.notification.count({ where: { userId, title: { contains: 'enter your verification code' } } })).toBe(1);
    // someone else cannot see or answer it
    const other = await register(app);
    expect((await api(app).get(`${V}/integrations/loyaltysync/prompts`).set(bearer(other.token)).expect(200)).body).toEqual([]);
    await api(app).post(`${V}/integrations/loyaltysync/prompts/${id}/code`).set(bearer(other.token)).send({ code: '123456' }).expect(404);
    const before = calls.length;
    expect((await api(app).post(`${V}/integrations/loyaltysync/prompts/${id}/code`).set(bearer(token)).send({ code: '123456' }).expect(202)).body).toEqual({ sent: true });
    expect(calls.slice(before)).toEqual([expect.objectContaining({ method: 'POST', url: '/v1/approvals/ap-1/code', body: { code: '123456' }, auth: 'Bearer lsk_testtenant1_0123456789abcdef0123456789' })]);
    // once only, and nothing about the code is kept
    await api(app).post(`${V}/integrations/loyaltysync/prompts/${id}/code`).set(bearer(token)).send({ code: '123456' }).expect(409);
    expect((await api(app).get(`${V}/integrations/loyaltysync/prompts`).set(bearer(token)).expect(200)).body).toEqual([]);
    expect(JSON.stringify(await prisma.syncPrompt.findMany())).not.toContain('123456');
    expect(JSON.stringify(await prisma.notification.findMany({ where: { userId } }))).not.toContain('123456');
    // a prompt that is past its time, and one the service says stopped waiting
    await hook(live('ap-late', -1000)).expect(200);
    expect((await api(app).get(`${V}/integrations/loyaltysync/prompts`).set(bearer(token)).expect(200)).body).toEqual([]);
    const late = await prisma.syncPrompt.findFirstOrThrow({ where: { remoteApprovalId: 'ap-late' } });
    expect(late.status).toBe('EXPIRED');
    await api(app).post(`${V}/integrations/loyaltysync/prompts/${late.id}/code`).set(bearer(token)).send({ code: '123456' }).expect(409);
    await hook(live('ap-gone', 300_000)).expect(200);
    const gone = await prisma.syncPrompt.findFirstOrThrow({ where: { remoteApprovalId: 'ap-gone' } });
    await api(app).post(`${V}/integrations/loyaltysync/prompts/${gone.id}/code`).set(bearer(token)).send({ code: '654321' }).expect(409);
    expect((await prisma.syncPrompt.findUniqueOrThrow({ where: { id: gone.id } })).status).toBe('EXPIRED');
    // at most five codes a minute
    await api(app).post(`${V}/integrations/loyaltysync/prompts/${gone.id}/code`).set(bearer(token)).send({ code: '111111' }).expect(429);
  });

  it('a SyncResult event records that the link changed', async () => {
    const hash = 'ab'.repeat(32);
    // the whole current state: the linked account is brought up to date even if nothing else was sent
    expect((await hook(event({ type: 'SyncResult', link: { id: 'rl-1', tier: 'API' }, detail: { rawSnapshotHash: hash, providerCode: 'MOCK_HOTEL_API', syncMethod: 'OAUTH', balances: { primary: 4321, pending: null, unit: 'POINTS' }, eliteStatus: null, benefits: [] } })).expect(200)).body.outcome).toMatch(/^APPLIED_/);
    expect((await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: accountId } })).balance).toBe(4321);
    const l = await prisma.loyaltySyncLink.findFirstOrThrow({ where: { remoteLinkId: 'rl-1' } });
    expect(l.lastSnapshotHash).toBe(hash);
    expect(l.lastResultAt).not.toBeNull();
    const st = (await api(app).get(`${V}/integrations/loyaltysync`).set(bearer(token)).expect(200)).body;
    expect(st.links[0]).toMatchObject({ lastResultAt: expect.any(String), lastCheckedAt: expect.any(String) });
  });

  it('the page asks LoyaltySync how each link is doing: active again clears the notice; a back-off is not "syncing"', async () => {
    // the notice from the test above is stale once LoyaltySync says the link is active
    const before = (await api(app).get(`${V}/integrations/loyaltysync`).set(bearer(token)).expect(200)).body.links.find((l: { provider: string }) => l.provider === 'MOCK_HOTEL_API');
    expect(before).toMatchObject({ status: 'ACTIVE', notice: null, actionUrl: null, health: { waitingUntil: null, lastAttempt: null } });
    // programs in LoyaltySync's catalog with no recipe yet are listed (the demo ones are not), so every one can be set up
    expect((await api(app).get(`${V}/integrations/loyaltysync`).set(bearer(token)).expect(200)).body.recordable).toEqual([{ provider: 'AC_AEROPLAN', name: 'Air Canada Aeroplan' }]);
    // the site refused the last run (the Hilton case): still ACTIVE there, but waiting, until when, and why
    const until = new Date(Date.now() + 6 * 3_600_000).toISOString();
    remoteLink = {
      id: 'rl-1',
      status: 'ACTIVE',
      backoffUntil: until,
      nextRunAt: until,
      failureCount: 1,
      runs: [
        { trigger: 'MANUAL', status: 'SKIPPED', decision: `backing off until ${until}`, startedAt: new Date().toISOString() },
        { trigger: 'SCHEDULED', status: 'FAILED', decision: 'member-authorized sign-in', error: 'ACCESS_DENIED: ACCESS_DENIED at /my-account/', startedAt: new Date(Date.now() - 360_000).toISOString() },
      ],
    };
    const l = (await api(app).get(`${V}/integrations/loyaltysync`).set(bearer(token)).expect(200)).body.links.find((x: { provider: string }) => x.provider === 'MOCK_HOTEL_API');
    expect(l).toMatchObject({ status: 'ACTIVE', health: { waitingUntil: until, failureCount: 1, lastAttempt: { ok: false, signal: 'ACCESS_DENIED', detail: 'ACCESS_DENIED: ACCESS_DENIED at /my-account/' } } });
    remoteLink = { id: 'rl-1', status: 'ACTIVE' };
  });

  it('the daily job tells LoyaltySync when each connected household last used PointWise: a date, nothing else', async () => {
    const before = calls.length;
    expect(await app.get(LoyaltySyncService).reportActivity()).toBeGreaterThanOrEqual(1);
    const sent = calls.slice(before).filter((c) => c.method === 'PUT' && c.url.endsWith('/activity'));
    expect(sent.map((c) => c.url)).toContain('/v1/members/rm-1/activity');
    // the member's newest sign-in or token refresh, and only that
    const newest = await prisma.refreshToken.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: 'desc' } });
    const mine = sent.find((c) => c.url === '/v1/members/rm-1/activity')!;
    expect(mine.body).toEqual({ lastActiveAt: newest.createdAt.toISOString() });
  });

  it('manage the connection: refresh, sync (governed remotely), disconnect; nobody else can', async () => {
    const id = (await prisma.loyaltySyncLink.findFirstOrThrow({ where: { userId } })).id;
    const other = await register(app);
    await api(app).post(`${V}/integrations/loyaltysync/links/${id}/sync`).set(bearer(other.token)).expect(404);
    expect((await api(app).get(`${V}/integrations/loyaltysync/links/${id}`).set(bearer(token)).expect(200)).body.status).toBe('ACTIVE');
    expect((await api(app).post(`${V}/integrations/loyaltysync/links/${id}/sync`).set(bearer(token)).expect(200)).body.decision).toMatch(/minimum/);
    // "sync anyway": the member's override goes to LoyaltySync, which still governs it; anything but true is refused here
    await api(app).post(`${V}/integrations/loyaltysync/links/${id}/sync`).set(bearer(token)).send({ override: true }).expect(200);
    expect(calls.filter((c) => c.url === '/v1/links/rl-1/sync').map((c) => c.body)).toEqual([null, { override: true }]);
    await api(app).post(`${V}/integrations/loyaltysync/links/${id}/sync`).set(bearer(token)).send({ override: 'yes' }).expect(400);
    await api(app).delete(`${V}/integrations/loyaltysync/links/${id}`).set(bearer(token)).expect(200);
    expect(await prisma.loyaltySyncLink.count({ where: { userId } })).toBe(0);
    expect(calls.some((c) => c.method === 'DELETE' && c.url === '/v1/links/rl-1')).toBe(true);
  });
});
