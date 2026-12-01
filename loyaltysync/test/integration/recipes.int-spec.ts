/**
 * Recipes and the local runner, end to end against Postgres and the in-process mock site:
 *   - starter recipes are registered but stay off until the owner turns a provider on (who and when are recorded);
 *   - HEADLESS: the mock site's recipe runs in real headless Chromium: sign-in, balance, status, certificates, then
 *     session reuse with no second sign-in; a CAPTCHA stops the run and asks the member;
 *   - LOCAL: pairing, consent without a password, a job for the member's own browser (a scripted runner here),
 *     the result applied through the governor, signals turned into approvals, an offline runner, unpairing;
 *   - a taught recipe replaces its starter and survives a restart; fixtures and bad recipes are refused.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { startMockSite } from '../support/mock-site';

const ADMIN = { Authorization: `Bearer ${process.env.LS_ADMIN_KEY}` };
const auth = (k: string) => ({ Authorization: `Bearer ${k}` });
const path = (u: string) => new URL(u).pathname + new URL(u).search;
const hours = (n: number) => new Date(Date.now() + n * 3_600_000);

/* eslint-disable @typescript-eslint/no-explicit-any */
let app: INestApplication;
let prisma: any;
let sync: any;
let site: Awaited<ReturnType<typeof startMockSite>>;
let key: string;
let household: string;
const http = () => request(app.getHttpServer());

beforeAll(async () => {
  site = await startMockSite();
  const port = new URL(site.base).port;
  process.env.LS_MOCK_PROVIDER_URL = site.base;
  // the address the member's own computer would use for the same site
  process.env.LS_MOCK_PROVIDER_PUBLIC_URL = `http://localhost:${port}`;
  process.env.LS_AGENT_DRIVER = 'playwright';
  // the live MFA wait, shortened: the browser waits 8 s for a code; "sync now" would wait up to 20 s, but answers as soon as a code is asked for
  process.env.LS_LIVE_MFA_SECONDS = '8';
  process.env.LS_FOREGROUND_WAIT_MS = '20000';
  // modules read the configuration when they load: load them after the environment is set
  const { AppModule } = await import('../../src/app.module');
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication();
  await app.init();
  prisma = app.get((await import('../../src/platform/prisma.service')).PrismaService);
  sync = app.get((await import('../../src/platform/sync/sync.service')).SyncService);
  app.get((await import('../../src/platform/runner/runner.service')).RunnerService).pollMs = 50;
  sync.pollMs = 50;
  const tables = ['RunnerJob', 'Runner', 'RunnerPairCode', 'OutboxEvent', 'SyncRun', 'LinkCounter', 'ProviderHealthDaily', 'HumanApproval', 'LinkSyncState', 'Certificate', 'BalanceSnapshot', 'StatusSnapshot', 'LoyaltyAccount', 'CashbackAccount', 'ProviderLink', 'Member', 'Household', 'ProviderPolicy', 'VaultSecret', 'AuditLog', 'ApiKey', 'Tenant'];
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} CASCADE`);
  // taught recipes survive restarts by design: start this file from the starters again
  await prisma.$executeRawUnsafe('TRUNCATE "Recipe"');
  await app.get((await import('../../src/platform/recipes/recipe.service')).RecipeService).onModuleInit();
  await app.get((await import('../../src/platform/tenancy/tenancy.service')).TenancyService).onModuleInit();
  key = (await http().post('/v1/admin/tenants').set(ADMIN).send({ name: 'PointWise' }).expect(201)).body.apiKey;
  household = (await http().put('/v1/households/user-r').set(auth(key)).send({ name: 'Recipe household' }).expect(200)).body.id;
}, 60_000);

afterAll(async () => {
  await app?.close();
  await site?.stop();
  delete process.env.LS_AGENT_DRIVER;
  delete process.env.LS_MOCK_PROVIDER_PUBLIC_URL;
});

async function newMember(name: string) {
  return (await http().post(`/v1/households/${household}/members`).set(auth(key)).send({ displayName: name, relationship: 'SELF', externalRef: `r-${name}` }).expect(201)).body.id as string;
}

async function newLink(member: string) {
  const r = await http().post('/v1/links').set(auth(key)).send({ memberId: member, provider: 'MOCK_AIRLINE_WEB', tier: 'AGENT' }).expect(201);
  return { id: r.body.link.id as string, connectUrl: r.body.connectUrl as string };
}

describe('recipes and the local runner', () => {
  let runnerToken: string;
  let runnerId: string;
  let headless: { member: string; link: string };

  it('starter recipes are registered but off; turning one on records who and when', async () => {
    const prov = (await http().get('/v1/providers').set(auth(key)).expect(200)).body.connectors as Array<{ provider: string; enabled: boolean; engine: string | null; recipe: { verified: boolean } | null }>;
    const hilton = prov.find((c) => c.provider === 'HH_HONORS')!;
    expect(hilton).toMatchObject({ enabled: false, engine: 'LOCAL', recipe: { verified: false, source: 'starter' } });
    expect(prov.find((c) => c.provider === 'MOCK_AIRLINE_WEB')).toMatchObject({ enabled: true, engine: 'HEADLESS', recipe: { verified: true } });
    expect(prov.filter((c) => c.recipe && c.recipe.verified === false).length).toBeGreaterThanOrEqual(12);
    const list = (await http().get('/v1/admin/recipes').set(ADMIN).expect(200)).body;
    expect(list.find((r: { provider: string }) => r.provider === 'RAKUTEN')).toMatchObject({ defaultEngine: 'HEADLESS', enabled: false });
    const p = (await http().put('/v1/admin/providers/HH_HONORS/AGENT').set(ADMIN).send({ termsReviewed: true, acceptedBy: 'owner (test)' }).expect(200)).body;
    expect(p).toMatchObject({ termsReviewed: true, acceptedBy: 'owner (test)', acceptedAt: expect.any(String) });
    expect(await prisma.auditLog.count({ where: { action: 'POLICY', provider: 'HH_HONORS', outcome: 'ENABLED' } })).toBe(1);
    const off = (await http().put('/v1/admin/providers/HH_HONORS/AGENT').set(ADMIN).send({ termsReviewed: false }).expect(200)).body;
    expect(off).toMatchObject({ termsReviewed: false, acceptedBy: null, acceptedAt: null });
    await http().put('/v1/admin/providers/MOCK_HOTEL_API/API').set(ADMIN).send({ engine: 'LOCAL' }).expect(400);
  });

  it('HEADLESS: the mock site recipe signs in with real Chromium, reads everything, then reuses the session', async () => {
    const member = await newMember('Headless');
    const l = await newLink(member);
    headless = { member, link: l.id };
    expect((await http().get(path(l.connectUrl)).expect(200)).text).toContain('type="password"');
    await http().post(path(l.connectUrl)).type('form').send({ consent: 'yes', username: 'demo', password: 'demo-pass' }).expect(201).expect(/Connected/);
    const logins = site.state.stats.logins;
    const run = await sync.run(l.id, 'MANUAL');
    expect(run).toMatchObject({ status: 'OK' });
    expect(site.state.stats.logins).toBe(logins + 1);
    const acct = await prisma.loyaltyAccount.findFirstOrThrow({ where: { memberId: member, provider: 'MOCK_AIRLINE_WEB' } });
    expect(acct.balance).toBe(48200);
    expect(await prisma.certificate.count({ where: { accountId: acct.id } })).toBe(2);
    expect(await prisma.statusSnapshot.count({ where: { accountId: acct.id } })).toBeGreaterThan(0);
    expect(acct.statusLevel).toBe('Silver');
    // the next run reuses the saved cookies: no second sign-in
    expect((await sync.run(l.id, 'SCHEDULED', { now: hours(26) })).status).toBe('OK');
    expect(site.state.stats.logins).toBe(logins + 1);
    expect(await prisma.auditLog.count({ where: { linkId: l.id, action: 'SESSION_REFRESH', outcome: 'REUSED' } })).toBe(1);
  }, 120_000);

  it('HEADLESS: a CAPTCHA stops the run and asks the member; nothing is worked around', async () => {
    const member = await newMember('Captcha');
    const l = await newLink(member);
    await http().post(path(l.connectUrl)).type('form').send({ consent: 'yes', username: 'captcha', password: 'x' }).expect(201);
    expect(await sync.run(l.id, 'MANUAL')).toMatchObject({ status: 'NEEDS_APPROVAL', signal: 'CAPTCHA' });
    expect(await prisma.humanApproval.count({ where: { linkId: l.id, kind: 'CAPTCHA', status: 'OPEN' } })).toBe(1);
  }, 60_000);

  it('SyncResult: one summary per run, hashed; an unchanged run emits nothing, a change emits a new hash', async () => {
    const results = () => prisma.outboxEvent.findMany({ where: { type: 'SyncResult', payload: { path: ['link', 'id'], equals: headless.link } }, orderBy: { createdAt: 'asc' } });
    // the two runs in the HEADLESS test read the same pages: one SyncResult
    const first = await results();
    expect(first).toHaveLength(1);
    const r = (await http().get(`/v1/links/${headless.link}/result`).set(auth(key)).expect(200)).body;
    expect(r).toMatchObject({ linkId: headless.link, providerCode: 'MOCK_AIRLINE_WEB', syncMethod: 'SCRAPE', balances: { primary: 48200, unit: 'POINTS' }, eliteStatus: { tier: 'Silver' }, rawSnapshotHash: expect.stringMatching(/^[a-f0-9]{64}$/), lastCheckedAt: expect.any(String) });
    expect(r.benefits.map((b: { kind: string }) => b.kind).sort()).toEqual(['COMPANION', 'TRAVEL_CREDIT']);
    expect(first[0].payload).toMatchObject({ detail: { rawSnapshotHash: r.rawSnapshotHash } });
    // the program shows a new balance: a new hash, a second event
    (site.state.web as { balance: number }).balance = 50100;
    expect((await sync.run(headless.link, 'SCHEDULED', { now: hours(52) })).changed).toBe(true);
    const after = await results();
    expect(after).toHaveLength(2);
    expect((after[1].payload as { detail: { rawSnapshotHash: string; balances: { primary: number } } }).detail).toMatchObject({ balances: { primary: 50100 } });
    expect((after[1].payload as { detail: { rawSnapshotHash: string } }).detail.rawSnapshotHash).not.toBe(r.rawSnapshotHash);
    (site.state.web as { balance: number }).balance = 48200;
  }, 120_000);

  it('the live MFA wait: the browser stays open, the code comes through the tenant, the same run finishes', async () => {
    const member = await newMember('LiveMfa');
    const l = await newLink(member);
    await http().post(path(l.connectUrl)).type('form').send({ consent: 'yes', username: 'mfa', password: 'mfa-pass' }).expect(201);
    const logins = site.state.stats.logins;
    const t0 = Date.now();
    // "sync now": the program asks for a code, so the answer comes back before the run ends
    // it answers once the browser asks for the code (or after the foreground wait), not when the run ends
    expect((await http().post(`/v1/links/${l.id}/sync`).set(auth(key)).expect(200)).body).toMatchObject({ status: 'QUEUED' });
    expect(Date.now() - t0).toBeLessThan(5000);
    let ap: { id: string; live: boolean; liveUntil: string } | undefined;
    for (let i = 0; i < 100 && !ap; i++) {
      ap = (await http().get('/v1/approvals?status=OPEN').set(auth(key)).expect(200)).body.find((a: { memberId: string; kind: string; live: boolean }) => a.memberId === member && a.kind === 'MFA' && a.live);
      if (!ap) await new Promise((r) => setTimeout(r, 100));
    }
    expect(ap).toBeDefined();
    // the tenant heard about it at once, as a live request (the event is written just after the approval: wait a moment)
    const evWhere = { type: 'ApprovalRequested', payload: { path: ['detail', 'approvalId'], equals: ap!.id } };
    for (let i = 0; i < 30 && !(await prisma.outboxEvent.count({ where: evWhere })); i++) await new Promise((r) => setTimeout(r, 100));
    const ev = await prisma.outboxEvent.findFirstOrThrow({ where: evWhere });
    expect(ev.payload).toMatchObject({ detail: { live: true, kind: 'MFA', liveUntil: expect.any(String) } });
    await http().post(`/v1/approvals/${ap!.id}/code`).set(auth(key)).send({ code: 'x!' }).expect(400);
    await http().post(`/v1/approvals/${ap!.id}/code`).set(auth(key)).send({ code: '123456' }).expect(202);
    await http().post(`/v1/approvals/${ap!.id}/code`).set(auth(key)).send({ code: '123456' }).expect(409);
    for (let i = 0; i < 150 && !(await prisma.providerLink.findUniqueOrThrow({ where: { id: l.id } })).lastSuccessAt; i++) await new Promise((r) => setTimeout(r, 100));
    expect((await prisma.loyaltyAccount.findFirstOrThrow({ where: { memberId: member, provider: 'MOCK_AIRLINE_WEB' } })).balance).toBe(48200);
    // one sign-in, in one browser session
    expect(site.state.stats.logins).toBe(logins + 1);
    expect(await prisma.humanApproval.findUniqueOrThrow({ where: { id: ap!.id } })).toMatchObject({ status: 'COMPLETED', live: false, codeRef: null });
    expect(await prisma.auditLog.count({ where: { linkId: l.id, action: 'MFA', outcome: { in: ['LIVE_WAIT', 'CODE_SUBMITTED', 'CODE_RECEIVED'] } } })).toBe(3);
    // the code is nowhere: not in the audit, the vault, the events or the approvals
    for (const rows of [await prisma.auditLog.findMany({ where: { linkId: l.id } }), await prisma.outboxEvent.findMany(), await prisma.humanApproval.findMany({ where: { linkId: l.id } })]) expect(JSON.stringify(rows)).not.toContain('123456');
    expect(await prisma.vaultSecret.count({ where: { id: { startsWith: 'mfacode-' } } })).toBe(0);
  }, 60_000);

  it('the live MFA wait ends after its time: the run stops on MFA and the approval stays for later', async () => {
    const member = await newMember('LiveTimeout');
    const l = await newLink(member);
    await http().post(path(l.connectUrl)).type('form').send({ consent: 'yes', username: 'mfa', password: 'mfa-pass' }).expect(201);
    const run = await sync.run(l.id, 'MANUAL');
    expect(run).toMatchObject({ status: 'NEEDS_APPROVAL', signal: 'MFA_REQUIRED' });
    const ap = await prisma.humanApproval.findFirstOrThrow({ where: { linkId: l.id, kind: 'MFA' } });
    expect(ap).toMatchObject({ status: 'OPEN', live: false });
    await http().post(`/v1/approvals/${ap.id}/code`).set(auth(key)).send({ code: '123456' }).expect(409);
    expect(await prisma.auditLog.count({ where: { linkId: l.id, action: 'MFA', outcome: 'LIVE_TIMEOUT' } })).toBe(1);
    // counted once as an MFA prompt for the safety limits
    expect((await prisma.linkCounter.findMany({ where: { linkId: l.id } })).reduce((n: number, c: { mfas: number }) => n + c.mfas, 0)).toBe(2);
    // a scheduled run never waits: nobody is there to type a code
    await prisma.humanApproval.updateMany({ where: { linkId: l.id }, data: { status: 'CANCELLED' } });
    await prisma.providerLink.update({ where: { id: l.id }, data: { status: 'ACTIVE' } });
    await prisma.linkSyncState.update({ where: { linkId: l.id }, data: { backoffUntil: null } });
    // these MFA prompts raised the provider's risk class (HIGH risk providers sync only when a member asks): the
    // safety system working; start its health afresh to see the scheduled run itself
    await prisma.providerHealthDaily.deleteMany({ where: { provider: 'MOCK_AIRLINE_WEB' } });
    const t0 = Date.now();
    expect(await sync.run(l.id, 'SCHEDULED', { now: hours(30) })).toMatchObject({ signal: 'MFA_REQUIRED' });
    expect(Date.now() - t0).toBeLessThan(7000);
    expect(await prisma.auditLog.count({ where: { linkId: l.id, action: 'MFA', outcome: 'LIVE_WAIT' } })).toBe(1);
    await prisma.providerHealthDaily.deleteMany({ where: { provider: 'MOCK_AIRLINE_WEB' } });
  }, 60_000);

  it('LOCAL: pairing gives a runner key that can only do runner work', async () => {
    await http().put('/v1/admin/providers/MOCK_AIRLINE_WEB/AGENT').set(ADMIN).send({ engine: 'LOCAL' }).expect(200);
    const { code } = (await http().post('/v1/admin/runners/pair-code').set(ADMIN).send({}).expect(201)).body;
    expect(code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    await http().post('/v1/runner/pair').send({ code: 'WRONG-CODE1', name: 'x' }).expect(403);
    const r = (await http().post('/v1/runner/pair').send({ code: code.toLowerCase(), name: 'Test Mac', version: '0.1.0' }).expect(201)).body;
    runnerToken = r.token;
    runnerId = r.runnerId;
    await http().post('/v1/runner/pair').send({ code, name: 'again' }).expect(403);
    await http().get('/v1/providers').set(auth(runnerToken)).expect(403);
    await http().get('/v1/admin/recipes').set(auth(runnerToken)).expect(403);
    await http().get('/v1/runner/jobs').set(auth(key)).expect(403);
    const recipe = (await http().get('/v1/runner/recipes/MOCK_AIRLINE_WEB').set(auth(runnerToken)).expect(200)).body;
    // the runner gets the site on the address its own computer uses
    expect(recipe.login.url).toMatch(/^http:\/\/localhost:\d+\/web\/login$/);
    expect((await http().get('/v1/runner/jobs').set(auth(runnerToken)).expect(200)).body).toEqual({ job: null });
  });

  it('LOCAL: consent without a password, and a run done in the member\'s own browser goes through the governor', async () => {
    const member = await newMember('Local');
    const l = await newLink(member);
    const pg = (await http().get(path(l.connectUrl)).expect(200)).text;
    // the password is optional: only for a member who asks PointWise Sync to fill in their sign-in
    expect(pg).toContain('name="fill"');
    expect(pg).not.toMatch(/type="password"[^>]*required/);
    expect(pg).toContain('PointWise Sync');
    const secrets = await prisma.vaultSecret.count();
    await http().post(path(l.connectUrl)).type('form').send({ consent: 'yes' }).expect(201).expect(/PointWise Sync on your computer/);
    const link = await prisma.providerLink.findUniqueOrThrow({ where: { id: l.id } });
    expect(link.vaultRefs).toEqual({ runner: 'local' });
    // nothing was put in the vault for this link: no password, no session
    expect(await prisma.vaultSecret.count()).toBe(secrets);

    const runP = sync.run(l.id, 'MANUAL');
    // the runner on the member's computer: claims the job, reads the pages (scripted here), reports
    const job = (await http().get('/v1/runner/jobs?wait=5').set(auth(runnerToken)).expect(200)).body.job;
    expect(job).toMatchObject({ kind: 'READ', provider: 'MOCK_AIRLINE_WEB', linkId: l.id, member: 'Local', hintFields: [] });
    expect(job.recipe.pages[0].url).toMatch(/^http:\/\/localhost:/);
    expect(JSON.stringify(job)).not.toMatch(/password"\s*:\s*"[^i]/);
    await http().post(`/v1/runner/jobs/${job.id}/result`).set(auth(runnerToken)).send({ records: [{ kind: 'BALANCE', data: { balance: 777, expiresAt: null } }, { kind: 'STATUS', data: { level: 'Gold' } }], signedIn: true }).expect(201);
    await http().post(`/v1/runner/jobs/${job.id}/result`).set(auth(runnerToken)).send({ records: [] }).expect(404);
    expect(await runP).toMatchObject({ status: 'OK' });
    expect((await prisma.loyaltyAccount.findFirstOrThrow({ where: { memberId: member, provider: 'MOCK_AIRLINE_WEB' } })).balance).toBe(777);
    expect(await prisma.auditLog.count({ where: { linkId: l.id, action: 'RUNNER_JOB', outcome: 'DONE' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { linkId: l.id, action: 'LOGIN_ATTEMPT', outcome: 'OK' } })).toBe(1);

    // a signal from the member's window becomes an approval that sends them back to the window
    const run2 = sync.run(l.id, 'SCHEDULED', { now: hours(30) });
    const j2 = (await http().get('/v1/runner/jobs?wait=5').set(auth(runnerToken)).expect(200)).body.job;
    await http().post(`/v1/runner/jobs/${j2.id}/result`).set(auth(runnerToken)).send({ signal: 'CAPTCHA', message: 'captcha not completed in the window' }).expect(201);
    expect(await run2).toMatchObject({ status: 'NEEDS_APPROVAL', signal: 'CAPTCHA' });
    const ap = (await http().get('/v1/approvals?status=OPEN').set(auth(key)).expect(200)).body.find((a: { memberId: string; kind: string }) => a.memberId === member && a.kind === 'CAPTCHA');
    expect(ap.prompt).toMatch(/PointWise Sync window/);
    const approve = (await http().get(path(ap.approveUrl)).expect(200)).text;
    expect(approve).not.toContain('one-time-code');
    expect(approve).toContain('Resume');

    // nothing malformed is accepted from a runner
    await prisma.humanApproval.updateMany({ where: { linkId: l.id }, data: { status: 'CANCELLED' } });
    await prisma.linkSyncState.update({ where: { linkId: l.id }, data: { backoffUntil: null } });
    await prisma.providerLink.update({ where: { id: l.id }, data: { status: 'ACTIVE', lastSyncAt: null } });
    await prisma.linkCounter.deleteMany({ where: { linkId: l.id } });
    const run3 = sync.run(l.id, 'MANUAL');
    const j3 = (await http().get('/v1/runner/jobs?wait=5').set(auth(runnerToken)).expect(200)).body.job;
    await http().post(`/v1/runner/jobs/${j3.id}/result`).set(auth(runnerToken)).send({ records: [{ kind: 'BALANCE', data: { balance: { $gt: 1 } } }] }).expect(400);
    await http().post(`/v1/runner/jobs/${j3.id}/result`).set(auth(runnerToken)).send({ records: [{ kind: 'BALANCE', data: { balance: -5 } }] }).expect(201);
    expect(await run3).toMatchObject({ status: 'PARTIAL', rejected: 1 });
  }, 60_000);

  it('LOCAL: a link that ran headless keeps no password or session once it is reconnected for the member\'s browser', async () => {
    const before = await prisma.providerLink.findUniqueOrThrow({ where: { id: headless.link } });
    expect(Object.keys(before.vaultRefs).sort()).toEqual(expect.arrayContaining(['credential', 'session']));
    const refs = before.vaultRefs as Record<string, string>;
    // an earlier run asked the member to reconnect; connecting again answers it
    await sync.openApproval(before, 'CONSENT', 'Sign in again to reconnect this account', new Date(), 'NEEDS_ATTENTION');
    const r = await http().post('/v1/links').set(auth(key)).send({ memberId: headless.member, provider: 'MOCK_AIRLINE_WEB', tier: 'AGENT' }).expect(201);
    await http().post(path(r.body.connectUrl)).type('form').send({ consent: 'yes' }).expect(201).expect(/PointWise Sync on your computer/);
    expect((await prisma.providerLink.findUniqueOrThrow({ where: { id: headless.link } })).vaultRefs).toEqual({ runner: 'local' });
    expect(await prisma.humanApproval.count({ where: { linkId: headless.link, status: 'OPEN' } })).toBe(0);
    expect((await prisma.providerLink.findUniqueOrThrow({ where: { id: headless.link } })).status).toBe('ACTIVE');
    expect(await prisma.vaultSecret.count({ where: { id: { in: [refs.credential, refs.session].map((x) => x.replace(/^local:/, '')) } } })).toBe(0);
  });

  it('LOCAL: "sync now" starts the run in the member\'s browser and answers at once', async () => {
    const member = await newMember('Queued');
    const l = await newLink(member);
    await http().post(path(l.connectUrl)).type('form').send({ consent: 'yes' }).expect(201);
    const t0 = Date.now();
    expect((await http().post(`/v1/links/${l.id}/sync`).set(auth(key)).expect(200)).body).toMatchObject({ status: 'QUEUED', decision: expect.stringMatching(/your own browser/) });
    expect(Date.now() - t0).toBeLessThan(3000);
    const job = (await http().get('/v1/runner/jobs?wait=5').set(auth(runnerToken)).expect(200)).body.job;
    await http().post(`/v1/runner/jobs/${job.id}/result`).set(auth(runnerToken)).send({ records: [{ kind: 'BALANCE', data: { balance: 4242 } }] }).expect(201);
    for (let i = 0; i < 50 && !(await prisma.providerLink.findUniqueOrThrow({ where: { id: l.id } })).lastSuccessAt; i++) await new Promise((r) => setTimeout(r, 100));
    expect((await prisma.loyaltyAccount.findFirstOrThrow({ where: { memberId: member, provider: 'MOCK_AIRLINE_WEB' } })).balance).toBe(4242);
  });

  it('the member may override the 12-hour gap for a sync they start; it is audited, and 15 minutes still apply', async () => {
    const member = await newMember('Impatient');
    const l = await newLink(member);
    await http().post(path(l.connectUrl)).type('form').send({ consent: 'yes' }).expect(201);
    // yesterday's sync (the daily cap of one sync is not what this is about), last done two hours ago
    const run1 = sync.run(l.id, 'MANUAL', { now: hours(-26) });
    const j1 = (await http().get('/v1/runner/jobs?wait=5').set(auth(runnerToken)).expect(200)).body.job;
    await http().post(`/v1/runner/jobs/${j1.id}/result`).set(auth(runnerToken)).send({ records: [{ kind: 'BALANCE', data: { balance: 1 } }] }).expect(201);
    await run1;
    await prisma.providerLink.update({ where: { id: l.id }, data: { lastSyncAt: hours(-2) } });
    // a plain "sync now": refused by the gap, and said so (not "started")
    expect((await http().post(`/v1/links/${l.id}/sync`).set(auth(key)).expect(200)).body).toMatchObject({ status: 'SKIPPED', decision: expect.stringMatching(/minimum 12 h/) });
    // 20 minutes later the member confirms "sync anyway": it runs, and the override is in the audit log
    await prisma.providerLink.update({ where: { id: l.id }, data: { lastSyncAt: new Date(Date.now() - 20 * 60_000) } });
    expect((await http().post(`/v1/links/${l.id}/sync`).set(auth(key)).send({ override: true }).expect(200)).body).toMatchObject({ status: 'QUEUED' });
    const j2 = (await http().get('/v1/runner/jobs?wait=5').set(auth(runnerToken)).expect(200)).body.job;
    expect(j2.linkId).toBe(l.id);
    await http().post(`/v1/runner/jobs/${j2.id}/result`).set(auth(runnerToken)).send({ records: [{ kind: 'BALANCE', data: { balance: 2 } }] }).expect(201);
    for (let i = 0; i < 50 && (await prisma.syncRun.count({ where: { linkId: l.id, trigger: 'OVERRIDE', finishedAt: { not: null } } })) === 0; i++) await new Promise((r) => setTimeout(r, 100));
    expect(await prisma.syncRun.count({ where: { linkId: l.id, trigger: 'OVERRIDE', status: 'OK' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { linkId: l.id, outcome: 'GAP_OVERRIDE' } })).toBe(1);
    // right after that one, even an override waits 15 minutes
    expect((await http().post(`/v1/links/${l.id}/sync`).set(auth(key)).send({ override: true }).expect(200)).body).toMatchObject({ status: 'SKIPPED', decision: expect.stringMatching(/minimum 15 min/) });
    await http().post(`/v1/links/${l.id}/sync`).set(auth(key)).send({ override: 'yes' }).expect(400);
  });

  it('LOCAL: the member can ask PointWise Sync to fill in their sign-in; the runner gets it only inside its job, only over HTTPS or locally', async () => {
    const member = await newMember('Filler');
    const l = await newLink(member);
    // ticked without a password and none saved: asked for one
    await http().post(path(l.connectUrl)).type('form').send({ consent: 'yes', fill: 'yes' }).expect(201).expect(/Enter your username and password/);
    await http().post(path(l.connectUrl)).type('form').send({ consent: 'yes', fill: 'yes', username: 'demo', password: 'fill-secret-1' }).expect(201).expect(/fills in your sign-in/);
    const link = await prisma.providerLink.findUniqueOrThrow({ where: { id: l.id } });
    expect(link).toMatchObject({ username: 'demo', permissions: expect.arrayContaining(['FILL_SIGN_IN']) });
    expect(Object.keys(link.vaultRefs as object).sort()).toEqual(['credential', 'runner']);
    // the vault holds it encrypted, never in the clear
    expect(JSON.stringify(await prisma.vaultSecret.findMany())).not.toContain('fill-secret-1');

    // the runner on this computer (supertest connects to 127.0.0.1) gets it with the job
    const run1 = sync.run(l.id, 'MANUAL');
    const job = (await http().get('/v1/runner/jobs?wait=5').set(auth(runnerToken)).expect(200)).body.job;
    expect(job).toMatchObject({ linkId: l.id, signIn: { username: 'demo', password: 'fill-secret-1' } });
    await http().post(`/v1/runner/jobs/${job.id}/result`).set(auth(runnerToken)).send({ records: [{ kind: 'BALANCE', data: { balance: 100 } }], signedIn: true }).expect(201);
    await run1;
    expect(await prisma.auditLog.count({ where: { linkId: l.id, action: 'SECRET_READ', outcome: 'RELEASED_TO_RUNNER' } })).toBe(1);

    // over plain HTTP across a network: the job comes, the password does not, and that is audited
    const run2 = sync.run(l.id, 'MANUAL', { now: hours(30) });
    const j2 = (await http().get('/v1/runner/jobs?wait=5').set(auth(runnerToken)).set('Host', '192.168.1.20:4100').expect(200)).body.job;
    expect(j2.linkId).toBe(l.id);
    expect(j2.signIn).toBeUndefined();
    await http().post(`/v1/runner/jobs/${j2.id}/result`).set(auth(runnerToken)).send({ records: [{ kind: 'BALANCE', data: { balance: 100 } }] }).expect(201);
    await run2;
    expect(await prisma.auditLog.count({ where: { linkId: l.id, action: 'SECRET_READ', outcome: 'REFUSED_PLAIN_HTTP' } })).toBe(1);

    // nothing in the audit trail or the stored results carries the password
    expect(JSON.stringify([await prisma.auditLog.findMany({ where: { linkId: l.id } }), await prisma.runnerJob.findMany({ where: { linkId: l.id } }), await prisma.syncRun.findMany({ where: { linkId: l.id } })])).not.toContain('fill-secret-1');

    // connecting again with the box ticked and the password empty keeps the saved one; unticked deletes it
    const again = (await http().post('/v1/links').set(auth(key)).send({ memberId: member, provider: 'MOCK_AIRLINE_WEB', tier: 'AGENT' }).expect(201)).body;
    const credRef = (link.vaultRefs as Record<string, string>).credential;
    expect((await http().get(path(again.connectUrl)).expect(200)).text).toContain('leave empty to keep the saved one');
    await http().post(path(again.connectUrl)).type('form').send({ consent: 'yes', fill: 'yes' }).expect(201);
    expect(((await prisma.providerLink.findUniqueOrThrow({ where: { id: l.id } })).vaultRefs as Record<string, string>).credential).toBe(credRef);
    const third = (await http().post('/v1/links').set(auth(key)).send({ memberId: member, provider: 'MOCK_AIRLINE_WEB', tier: 'AGENT' }).expect(201)).body;
    await http().post(path(third.connectUrl)).type('form').send({ consent: 'yes' }).expect(201).expect(/sign in there/);
    const off = await prisma.providerLink.findUniqueOrThrow({ where: { id: l.id } });
    expect(off).toMatchObject({ vaultRefs: { runner: 'local' }, username: null });
    expect(off.permissions).not.toContain('FILL_SIGN_IN');
  });

  it('LOCAL: with no runner online the run fails fast and backs off; an unpaired runner is shut out', async () => {
    const member = await newMember('Offline');
    const l = await newLink(member);
    await http().post(path(l.connectUrl)).type('form').send({ consent: 'yes' }).expect(201);
    await prisma.runner.update({ where: { id: runnerId }, data: { lastSeenAt: hours(-1) } });
    expect(await sync.run(l.id, 'MANUAL')).toMatchObject({ status: 'FAILED', signal: 'UNAVAILABLE' });
    expect(await prisma.runnerJob.count({ where: { linkId: l.id } })).toBe(0);
    expect((await prisma.linkSyncState.findUniqueOrThrow({ where: { linkId: l.id } })).backoffUntil).not.toBeNull();
    // a poll that was already waiting when the runner is unpaired never gets a job
    const waiting = http().get('/v1/runner/jobs?wait=4').set(auth(runnerToken));
    const pending = waiting.then((r) => r.status);
    await new Promise((r) => setTimeout(r, 300));
    await http().delete(`/v1/admin/runners/${runnerId}`).set(ADMIN).expect(200);
    expect(await pending).toBe(403);
    await http().get('/v1/runner/jobs').set(auth(runnerToken)).expect(401);
  });

  it('a taught recipe replaces its starter and survives a restart; fixtures and bad recipes are refused', async () => {
    const starter = (await http().get('/v1/admin/recipes/HH_HONORS').set(ADMIN).expect(200)).body;
    const taught = { ...starter, pages: [{ ...starter.pages[0], fields: { balance: { selector: '#my-points', parse: 'number', optional: false } } }] };
    expect((await http().put('/v1/admin/recipes/HH_HONORS').set(ADMIN).send(taught).expect(200)).body).toEqual({ provider: 'HH_HONORS', source: 'recorded', pages: ['balance'] });
    expect((await http().get('/v1/admin/recipes/HH_HONORS').set(ADMIN).expect(200)).body).toMatchObject({ source: 'recorded', pages: [{ fields: { balance: { selector: '#my-points' } } }] });
    // a restart seeds starters again but never over a taught recipe
    await app.get((await import('../../src/platform/recipes/recipe.service')).RecipeService).onModuleInit();
    expect((await prisma.recipe.findUniqueOrThrow({ where: { provider: 'HH_HONORS' } })).source).toBe('recorded');
    expect((await http().get('/v1/admin/recipes/HH_HONORS').set(ADMIN).expect(200)).body.source).toBe('recorded');
    const mock = (await http().get('/v1/admin/recipes/MOCK_AIRLINE_WEB').set(ADMIN).expect(200)).body;
    await http().put('/v1/admin/recipes/MOCK_AIRLINE_WEB').set(ADMIN).send(mock).expect(400);
    await http().put('/v1/admin/recipes/HH_HONORS').set(ADMIN).send({ ...taught, hosts: ['other.example'] }).expect(400);
    await http().put('/v1/admin/recipes/HH_HONORS').set(ADMIN).send({ ...taught, provider: 'MAR_BONVOY' }).expect(400);
    await http().put('/v1/admin/recipes/HH_HONORS').set(ADMIN).send({ ...taught, service: 'benefitsync' }).expect(400);
    await http().put('/v1/admin/recipes/HH_HONORS').set(auth(key)).send(taught).expect(403);
  });
});
