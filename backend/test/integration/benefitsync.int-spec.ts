import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { createHmac, randomUUID } from 'crypto';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { api, bearer, createApp, register } from './helpers';

/**
 * PointWise as a BenefitSync tenant, against a stand-in BenefitSync: connecting an issuer (an offer account appears,
 * no credentials pass through PointWise), pushing wallet cards, signed events landing as benefit usage and as offers
 * in the inbox, an approval forwarded with who approved and when, the enrollment result marking the offer added,
 * duplicates and bad signatures refused. Synthetic data.
 */
const V = '/api/v1';
const prisma = new PrismaClient();
const SECRET = 'integration-benefitsync-webhook-secret';
let app: INestApplication;
let token: string;
let userId: string;
let walletCardId: string;
let fake: Server;
const calls: Array<{ method: string; url: string; body: Record<string, unknown> | null }> = [];
/** what the stand-in BenefitSync says about link bl-1 */
let remoteLink: Record<string, unknown> = { id: 'bl-1', status: 'ACTIVE', permissions: ['ADD_OFFERS'] };
/** what the stand-in BenefitSync answers to a sync request */
let syncReply: Record<string, unknown> = { status: 'OK', decision: 'reusing session' };

const sign = (body: string) => {
  const t = Math.floor(Date.now() / 1000);
  return `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`;
};
const hook = (event: object, sig?: string) => {
  const body = JSON.stringify(event);
  return api(app).post(`${V}/integrations/benefitsync/webhook`).set('Content-Type', 'application/json').set('X-Sync-Signature', sig ?? sign(body)).send(body);
};
const event = (o: Record<string, unknown>) => ({ schema: 'sync-platform/event@1', service: 'benefitsync', id: randomUUID(), type: 'OfferAvailable', occurredAt: new Date().toISOString(), household: { id: 'bh', externalRef: 'h_x' }, member: { id: 'bm-1', externalRef: 'm_x', displayName: 'Alex' }, subject: { id: 'bcard-1', kind: 'CARD', provider: 'MOCK_ISSUER_WEB', type: 'MOCK_GOLD', last4: '4321', label: 'Mock Gold ··4321' }, link: { id: 'bl-1', tier: 'AGENT' }, reliability: 70, observations: [], detail: {}, ...o });
const offer = (o: Record<string, unknown> = {}) => ({ offerId: 'boffer-1', externalKey: 'off-coffee', program: 'OTHER', merchant: 'Mock Coffee', title: 'Spend $20, get $5 back', spendCents: 2000, rewardCents: 500, percentBp: null, capCents: null, expiresAt: new Date(Date.now() + 20 * 86_400_000).toISOString(), state: 'AVAILABLE', ...o });

beforeAll(async () => {
  fake = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      calls.push({ method: req.method!, url: req.url!, body: b ? JSON.parse(b) : null });
      const json = (o: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(o));
      if (req.url!.startsWith('/v1/households/') && req.method === 'PUT') return json({ id: 'bh' });
      if (req.url!.endsWith('/members')) return json({ id: 'bm-1' });
      if (req.url!.endsWith('/cards')) return json({ card: { id: 'bcard-1' } });
      if (req.url === '/v1/links') return json({ link: { id: 'bl-1', provider: 'MOCK_ISSUER_WEB', tier: 'AGENT', status: 'PENDING_CONSENT' }, connectUrl: 'http://bs.test/connect/tok' });
      if (req.url === '/v1/providers') return json({ connectors: [{ provider: 'MOCK_ISSUER_WEB', tier: 'AGENT', name: 'Mock Bank (demo)', actions: ['ADD_OFFER'] }] });
      if (req.url === '/v1/links/bl-1' && req.method === 'GET') return json(remoteLink);
      if (req.url === '/v1/links/bl-1/sync') return json(syncReply);
      if (req.url === '/v1/offers/enroll') return json((JSON.parse(b).offerIds as string[]).map((offerId) => ({ offerId, status: 'PENDING' })));
      if (req.url === '/v1/links/bl-1' && req.method === 'DELETE') return json({ revoked: true });
      res.writeHead(404).end('{"message":"nope"}');
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
  process.env.BENEFITSYNC_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  process.env.BENEFITSYNC_API_KEY = 'lsk_testbstenant1_0123456789abcdef0123456789';
  process.env.BENEFITSYNC_WEBHOOK_SECRET = SECRET;
  app = await createApp();
  // the stand-in's ids are fixed: rows an earlier run left behind would take this run's events
  await prisma.benefitSyncLink.deleteMany({ where: { remoteLinkId: 'bl-1' } });
  await prisma.benefitSyncCard.deleteMany({ where: { remoteCardId: 'bcard-1' } });
  const a = await register(app);
  token = a.token;
  userId = (await prisma.user.findFirstOrThrow({ where: { email: a.email } })).id;
  const card = await prisma.creditCard.findUniqueOrThrow({ where: { slug: 'contoso-gold' } });
  walletCardId = (await api(app).post(`${V}/wallet/cards`).set(bearer(token)).send({ cardId: card.id, lastFour: '4321' }).expect(201)).body.id;
  await prisma.userBenefit.create({ data: { walletCardId, name: 'Ride credit', amountPerPeriodCents: 1500, period: 'MONTHLY', periodMonths: 1 } });
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
  await new Promise((r) => fake.close(r));
  for (const k of ['BENEFITSYNC_URL', 'BENEFITSYNC_API_KEY', 'BENEFITSYNC_WEBHOOK_SECRET']) delete process.env[k];
});

describe('BenefitSync integration', () => {
  let accountId: string;

  it('connects an issuer on BenefitSync’s page: an offer account appears, no credentials pass through PointWise', async () => {
    expect((await api(app).get(`${V}/integrations/benefitsync`).set(bearer(token)).expect(200)).body).toMatchObject({ enabled: true, links: [] });
    const r = await api(app).post(`${V}/integrations/benefitsync/links`).set(bearer(token)).send({ provider: 'MOCK_ISSUER_WEB', tier: 'AGENT' }).expect(201);
    expect(r.body.connectUrl).toBe('http://bs.test/connect/tok');
    const link = await prisma.benefitSyncLink.findFirstOrThrow({ where: { userId } });
    accountId = link.offerAccountId!;
    expect(await prisma.offerAccount.findUniqueOrThrow({ where: { id: accountId } })).toMatchObject({ connectorKind: 'BENEFITSYNC' });
    expect(JSON.stringify(calls)).not.toContain(userId);
    // the page refreshes a pending link: it is active, and the member allowed adding offers
    const st = await api(app).get(`${V}/integrations/benefitsync`).set(bearer(token)).expect(200);
    expect(st.body.links).toEqual([expect.objectContaining({ status: 'ACTIVE', permissions: ['ADD_OFFERS'], offerAccountId: accountId })]);
    const pushed = await api(app).post(`${V}/integrations/benefitsync/cards/sync`).set(bearer(token)).expect(200);
    expect(pushed.body.pushed).toBe(1);
    expect(calls.find((c) => c.url.endsWith('/cards'))!.body).toMatchObject({ last4: '4321', externalKey: expect.stringMatching(/^c_[0-9a-f]{32}$/) });
  });

  it('a sync of the account is a request to BenefitSync', async () => {
    const r = await api(app).post(`${V}/offer-automation/sync`).set(bearer(token)).send({ accountId, wait: true }).expect(201);
    const run = await prisma.offerSyncRun.findUniqueOrThrow({ where: { id: r.body.runs[0] } });
    expect(run.status).toBe('SUCCESS');
    expect(calls.some((c) => c.url === '/v1/links/bl-1/sync')).toBe(true);
  });

  it('Offer Automation: a refusal says why, and the member may override the minimum gap', async () => {
    syncReply = { status: 'SKIPPED', decision: 'last sync 7.0 h ago (minimum 12 h)' };
    const r = await api(app).post(`${V}/offer-automation/sync`).set(bearer(token)).send({ accountId, wait: true }).expect(201);
    expect(await prisma.offerSyncRun.findUniqueOrThrow({ where: { id: r.body.runs[0] } })).toMatchObject({ status: 'PARTIAL', error: 'BenefitSync: not now: last sync 7.0 h ago (minimum 12 h)' });
    const dash = (await api(app).get(`${V}/offer-automation/sync`).set(bearer(token)).expect(200)).body;
    expect(dash.runs.find((x: { id: string }) => x.id === r.body.runs[0])).toMatchObject({ accountId, remote: { status: 'SKIPPED', decision: 'last sync 7.0 h ago (minimum 12 h)' } });
    // "sync anyway": the override goes to BenefitSync, which still governs it
    syncReply = { status: 'QUEUED', decision: 'reading in your own browser through PointWise Sync' };
    const o = await api(app).post(`${V}/offer-automation/sync`).set(bearer(token)).send({ accountId, wait: true, override: true }).expect(201);
    expect(calls.filter((c) => c.url === '/v1/links/bl-1/sync').map((c) => c.body).slice(-2)).toEqual([null, { override: true }]);
    // started in the member's browser is not "done with problems"
    expect((await prisma.offerSyncRun.findUniqueOrThrow({ where: { id: o.body.runs[0] } })).status).toBe('SUCCESS');
    await api(app).post(`${V}/offer-automation/sync`).set(bearer(token)).send({ accountId, override: 'yes' }).expect(400);
    syncReply = { status: 'OK', decision: 'reusing session' };
  });

  it('a benefit use lands on the member’s benefit, once; a bad signature is refused', async () => {
    const e = event({ type: 'BenefitUsed', detail: { instanceId: 'i1', definitionCode: 'MOCK_GOLD_RIDES', name: 'Ride credit', category: 'rideshare', periodStart: new Date(Date.UTC(2026, 10, 1)).toISOString(), periodEnd: new Date(Date.UTC(2026, 11, 1)).toISOString(), valueCents: 1500, usedCents: 500, amountCents: 500, source: 'AGENT' } });
    await hook(e, 't=1,v1=00').expect(401);
    expect((await hook(e).expect(200)).body.outcome).toBe('APPLIED');
    expect((await hook(e).expect(200)).body.outcome).toBe('DUPLICATE');
    const use = await prisma.benefitUsage.findFirstOrThrow({ where: { userBenefit: { walletCardId } } });
    expect(use).toMatchObject({ amountCents: 500, source: 'BENEFITSYNC', verification: 'VERIFIED', status: 'CONFIRMED' });
    // a LoyaltySync-shaped event is not accepted here
    const wrong = { ...e, id: randomUUID(), service: 'loyaltysync' };
    await hook(wrong).expect(400);
  });

  it('a later period total tops up what the extension or a statement already recorded, never counts it twice', async () => {
    const detail = (usedCents: number, amountCents: number, instanceId: string) => ({ instanceId, definitionCode: 'MOCK_GOLD_RIDES', name: 'Ride credit', category: 'rideshare', periodStart: new Date(Date.UTC(2026, 10, 1)).toISOString(), periodEnd: new Date(Date.UTC(2026, 11, 1)).toISOString(), valueCents: 1500, usedCents, amountCents, source: 'AGENT' });
    const ub = (await prisma.benefitUsage.findFirstOrThrow({ where: { userBenefit: { walletCardId }, source: 'BENEFITSYNC' } })).userBenefitId;
    // the extension read the tracker: 1000 used in total this period (500 more than BenefitSync's 500)
    await prisma.benefitUsage.create({ data: { userBenefitId: ub, periodStart: new Date(Date.UTC(2026, 10, 1)), amountCents: 500, usedOn: new Date(), source: 'EXTENSION', status: 'CONFIRMED', verification: 'VERIFIED' } });
    // BenefitSync now reports the same 1000: nothing to add
    expect((await hook(event({ type: 'BenefitUsed', detail: detail(1000, 500, 'i2') })).expect(200)).body.outcome).toBe('UP_TO_DATE');
    // then 1200 in total: only the 200 that is new
    expect((await hook(event({ type: 'BenefitUsed', detail: detail(1200, 700, 'i3') })).expect(200)).body.outcome).toBe('TOPPED_UP');
    const sum = await prisma.benefitUsage.aggregate({ where: { userBenefitId: ub }, _sum: { amountCents: true } });
    expect(sum._sum.amountCents).toBe(1200);
  });

  it('offers arrive in the inbox; an approval is forwarded with who and when; the result marks it added', async () => {
    expect((await hook(event({ detail: offer() })).expect(200)).body.outcome).toBe('APPLIED');
    const item = await prisma.offerSnapshotItem.findFirstOrThrow({ where: { accountId, externalId: 'boffer-1' } });
    expect(item).toMatchObject({ status: 'AVAILABLE', merchantText: 'Mock Coffee', valueCents: 500 });
    const r = await api(app).post(`${V}/offer-automation/approve`).set(bearer(token)).send({ itemIds: [item.id] }).expect(201);
    expect(r.body[0]).toMatchObject({ result: 'QUEUED', message: 'Sent to BenefitSync.' });
    const sent = calls.find((c) => c.url === '/v1/offers/enroll')!.body!;
    expect(sent).toMatchObject({ offerIds: ['boffer-1'], approvedBy: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(String(sent.approvedBy)).not.toContain(userId);
    await hook(event({ type: 'OfferEnrollmentResult', link: null, detail: offer({ status: 'DONE', result: 'added and confirmed' }) })).expect(200);
    expect(await prisma.offerSnapshotItem.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({ status: 'ENROLLED', decision: 'ENROLLED' });
    // later the reward is earned
    await hook(event({ type: 'OfferUsed', detail: offer({ state: 'USED' }) })).expect(200);
    expect((await prisma.offerSnapshotItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('REDEEMED');
  });

  it('automatic mode never adds through BenefitSync', async () => {
    await api(app).put(`${V}/offer-automation/policy`).set(bearer(token)).send({ mode: 'AUTO', autoFilter: {} }).expect(200);
    const before = calls.filter((c) => c.url === '/v1/offers/enroll').length;
    await hook(event({ detail: offer({ offerId: 'boffer-2', externalKey: 'off-big', merchant: 'Hilton', title: 'Spend $500, get $250 back', spendCents: 50000, rewardCents: 25000 }) })).expect(200);
    expect(calls.filter((c) => c.url === '/v1/offers/enroll').length).toBe(before);
    expect((await prisma.offerSnapshotItem.findFirstOrThrow({ where: { accountId, externalId: 'boffer-2' } })).status).toBe('AVAILABLE');
    await api(app).put(`${V}/offer-automation/policy`).set(bearer(token)).send({ mode: 'RECOMMEND', autoFilter: {} }).expect(200);
  });

  it('notices; unknown members; disconnect keeps the history', async () => {
    await hook(event({ type: 'ApprovalRequested', detail: { kind: 'CAPTCHA', prompt: 'The site asked for a CAPTCHA.', approveUrl: 'http://bs.test/approve/x' } })).expect(200);
    expect(await prisma.benefitSyncLink.findFirstOrThrow({ where: { userId } })).toMatchObject({ status: 'NEEDS_ATTENTION', actionUrl: 'http://bs.test/approve/x' });
    expect((await hook(event({ member: { id: 'nobody', externalRef: null, displayName: 'x' }, link: { id: 'zz', tier: 'API' } })).expect(200)).body.outcome).toBe('UNKNOWN_MEMBER');
    const id = (await prisma.benefitSyncLink.findFirstOrThrow({ where: { userId } })).id;
    const other = await register(app);
    await api(app).post(`${V}/integrations/benefitsync/links/${id}/sync`).set(bearer(other.token)).expect(404);
    await api(app).delete(`${V}/integrations/benefitsync/links/${id}`).set(bearer(token)).expect(200);
    expect(await prisma.offerAccount.findUniqueOrThrow({ where: { id: accountId } })).toMatchObject({ connectorKind: 'MANUAL' });
    expect(await prisma.offerSnapshotItem.count({ where: { accountId } })).toBe(2);
  });

  it('connecting again reuses the member’s offer account; it follows the link’s state on BenefitSync; a back-off is shown', async () => {
    const before = await prisma.offerAccount.count({ where: { userId } });
    await api(app).post(`${V}/integrations/benefitsync/links`).set(bearer(token)).send({ provider: 'MOCK_ISSUER_WEB', tier: 'AGENT' }).expect(201);
    expect(await prisma.offerAccount.count({ where: { userId } })).toBe(before);
    expect((await prisma.benefitSyncLink.findFirstOrThrow({ where: { userId } })).offerAccountId).toBe(accountId);
    // the page refresh sees it active again: the account is fed by BenefitSync, its history intact
    const st = (await api(app).get(`${V}/integrations/benefitsync`).set(bearer(token)).expect(200)).body;
    expect(st.links).toEqual([expect.objectContaining({ status: 'ACTIVE', offerAccountId: accountId })]);
    expect(await prisma.offerAccount.findUniqueOrThrow({ where: { id: accountId } })).toMatchObject({ connectorKind: 'BENEFITSYNC', syncHealth: 'HEALTHY' });
    expect(await prisma.offerSnapshotItem.count({ where: { accountId } })).toBe(2);
    // the issuer refused the last run: still ACTIVE, but the page learns it is waiting, until when, and why
    const until = new Date(Date.now() + 6 * 3_600_000).toISOString();
    remoteLink = { ...remoteLink, backoffUntil: until, failureCount: 1, runs: [{ trigger: 'SCHEDULED', status: 'FAILED', decision: 'sign-in', error: 'ACCESS_DENIED: HTTP 403', startedAt: new Date().toISOString() }] };
    const h = (await api(app).get(`${V}/integrations/benefitsync`).set(bearer(token)).expect(200)).body.links[0];
    expect(h).toMatchObject({ status: 'ACTIVE', health: { waitingUntil: until, failureCount: 1, lastAttempt: { ok: false, signal: 'ACCESS_DENIED' } } });
    // revoked on BenefitSync's side: the link says so and the account turns manual, as with Disconnect
    remoteLink = { id: 'bl-1', status: 'REVOKED', permissions: [] };
    expect((await api(app).get(`${V}/integrations/benefitsync`).set(bearer(token)).expect(200)).body.links[0].status).toBe('REVOKED');
    expect(await prisma.offerAccount.findUniqueOrThrow({ where: { id: accountId } })).toMatchObject({ connectorKind: 'MANUAL', syncHealth: 'DISABLED' });
    expect(await prisma.offerAccount.count({ where: { userId } })).toBe(before);
    // leave nothing behind for the next run (Disconnect would delete the row too)
    await prisma.benefitSyncLink.deleteMany({ where: { userId } });
  });
});
