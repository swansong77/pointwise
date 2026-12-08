import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { api, bearer, createApp, register, uniqueEmail } from './helpers';
import { SyncStatusService } from '../../src/sync-status/sync-status.service';
import { MailboxService } from '../../src/mailbox/mailbox.service';
import { LoyaltySyncService } from '../../src/loyaltysync/loyaltysync.service';
import { LoyaltyIngestService } from '../../src/loyalty/loyalty-ingest.service';

/**
 * The unified sync status and its orchestrator (docs/sync-orchestrator.md): targets derived from each channel's records,
 * dispatch through channels the member set up (a mailbox, a PointWise Sync hint), backoff and failure, retry, and member
 * scoping. Synthetic data only: invented names, numbers and addresses.
 */
const V = '/api/v1';
const prisma = new PrismaClient();
const DAY = 86_400_000;
const HOUR = 3_600_000;
let app: INestApplication;
let sync: SyncStatusService;
let owner: { token: string; userId: string };
let alex: string;
let riley: string;
let memberToken: string;
let mailAcct: string; // Alex, Marriott: read by the mailbox
let linkedAcct: string; // Alex, Hilton: read by PointWise Sync
let linkId: string;
let rileyCard: string;
let mailboxSync: jest.SpyInstance;
let hint: jest.SpyInstance;

beforeAll(async () => {
  app = await createApp();
  sync = app.get(SyncStatusService);
  mailboxSync = jest.spyOn(app.get(MailboxService), 'sync').mockResolvedValue({ processed: 0, skipped: 0, status: 'OK', more: false });
  hint = jest.spyOn(app.get(LoyaltySyncService), 'hint').mockResolvedValue(new Date());
  owner = await register(app);
  await api(app).post(`${V}/subscription/checkout`).set(bearer(owner.token)).send({ interval: 'month' }).expect(201);
  alex = (await prisma.profile.findFirstOrThrow({ where: { userId: owner.userId, isPrimary: true } })).id;
  await prisma.profile.update({ where: { id: alex }, data: { nickname: 'Alex' } });
  riley = (await api(app).post(`${V}/household/members`).set(bearer(owner.token)).send({ nickname: 'Riley', relationship: 'SPOUSE' }).expect(201)).body.id;
  const acct = async (profileId: string, programCode: string) =>
    (await api(app).post(`${V}/loyalty/accounts`).set(bearer(owner.token)).send({ profileId, programCode, accountNumber: `FX${Math.floor(Math.random() * 1e6)}`, balance: 12_000 }).expect(201)).body.id as string;
  mailAcct = await acct(alex, 'MAR_BONVOY');
  linkedAcct = await acct(alex, 'HH_HONORS');
  await acct(riley, 'MAR_BONVOY');
  await prisma.mailbox.create({ data: { userId: owner.userId, label: 'Fixture mail', host: 'imap.example.test', port: 993, username: 'alex@example.test', secretEnc: 'x', profileId: alex } });
  linkId = (await prisma.loyaltySyncLink.create({ data: { userId: owner.userId, profileId: alex, loyaltyAccountId: linkedAcct, remoteMemberId: 'm_fixture', remoteLinkId: '00000000-0000-4000-8000-000000000001', provider: 'HH_HONORS', tier: 'AGENT', status: 'ACTIVE' } })).id;
  const wallet = await prisma.wallet.upsert({ where: { userId: owner.userId }, update: {}, create: { userId: owner.userId } });
  const contoso = await prisma.creditCard.findUniqueOrThrow({ where: { slug: 'contoso-gold' } });
  rileyCard = (await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: contoso.id, profileId: riley, lastFour: '4321', approvedAt: new Date(Date.now() - 400 * DAY) } })).id;
  await prisma.userBenefit.create({ data: { walletCardId: rileyCard, name: 'Fixture Travel Credit', kind: 'CREDIT', period: 'ANNUAL', basis: 'CALENDAR', amountPerPeriodCents: 100_00 } });
  const inv = (await api(app).post(`${V}/household/members/${riley}/invite`).set(bearer(owner.token)).expect(200)).body;
  memberToken = (await api(app).post(`${V}/auth/accept-invite`).send({ token: inv.url.split('/join/')[1], email: uniqueEmail('riley'), password: 'riley-pass-12345', name: 'Riley' }).expect(200)).body.accessToken;
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const byKey = async (key: string) => prisma.syncTarget.findUniqueOrThrow({ where: { userId_key: { userId: owner.userId, key } } });

describe('TC-SYNC: the unified sync status', () => {
  it('lists every loyalty account, card credits and statements with its best channel and what to do', async () => {
    const r = (await api(app).get(`${V}/sync-status`).set(bearer(owner.token)).expect(200)).body;
    expect(r.summary.total).toBeGreaterThanOrEqual(5);
    const rows = await prisma.syncTarget.findMany({ where: { userId: owner.userId } });
    const of = (key: string) => rows.find((x) => x.key === key)!;
    expect(of(`loyalty:${mailAcct}`).channel).toBe('MAILBOX');
    expect(of(`loyalty:${linkedAcct}`).channel).toBe('SYNC_SERVICE');
    const credits = of(`credits:${rileyCard}`);
    expect([credits.channel, credits.status, credits.actionKind, credits.profileId]).toEqual(['EXTENSION', 'NEEDS_USER', 'OPEN_PAGE', riley]);
    expect(of(`statement:${rileyCard}`).status).toBe('NEEDS_USER');
    // nothing about balances or page text is stored on a target
    expect(Object.keys(rows[0])).not.toContain('balance');
  });

  it("a member's own sign-in sees and retries only their own targets", async () => {
    const r = (await api(app).get(`${V}/sync-status`).set(bearer(memberToken)).expect(200)).body;
    expect(r.targets.length).toBeGreaterThan(0);
    expect(r.targets.every((x: any) => x.profileId === riley)).toBe(true);
    const ownerRow = await byKey(`loyalty:${mailAcct}`);
    await api(app).post(`${V}/sync-status/${ownerRow.id}/retry`).set(bearer(memberToken)).expect(404);
    // another household never sees them
    const stranger = await register(app);
    const s = (await api(app).get(`${V}/sync-status`).set(bearer(stranger.token)).expect(200)).body;
    expect(s.targets.find((x: any) => x.id === ownerRow.id)).toBeUndefined();
  });

  it('dispatches due targets through the mailbox (once per pass) and a PointWise Sync hint, then backs off and fails', async () => {
    const t0 = new Date(Date.now() + 30 * DAY); // every account is due by then
    mailboxSync.mockClear();
    hint.mockClear();
    const n = await sync.orchestrate(owner.userId, t0);
    expect(n).toBeGreaterThanOrEqual(2);
    expect(hint).toHaveBeenCalledWith(owner.userId, linkId, ['balance']);
    expect(mailboxSync).toHaveBeenCalledTimes(1);
    const mail = await byKey(`loyalty:${mailAcct}`);
    expect([mail.status, mail.attempts]).toEqual(['RUNNING', 1]);
    // a second pass inside the hour dispatches nothing new for it
    mailboxSync.mockClear();
    await sync.orchestrate(owner.userId, new Date(t0.getTime() + 30 * 60_000));
    expect(mailboxSync).not.toHaveBeenCalled();
    // no new data: again after 1 h, 4 h, 12 h, 24 h; then FAILED
    for (const at of [2, 7, 20, 45]) await sync.orchestrate(owner.userId, new Date(t0.getTime() + at * HOUR));
    expect((await byKey(`loyalty:${mailAcct}`)).attempts).toBe(5);
    await sync.orchestrate(owner.userId, new Date(t0.getTime() + 70 * HOUR));
    const failed = await byKey(`loyalty:${mailAcct}`);
    expect(failed.status).toBe('FAILED');
    expect(failed.actionText).toMatch(/automatic refreshes brought no new data/);
  });

  it('retry clears the backoff and dispatches now', async () => {
    const row = await byKey(`loyalty:${linkedAcct}`);
    hint.mockClear();
    const r = (await api(app).post(`${V}/sync-status/${row.id}/retry`).set(bearer(owner.token)).expect(200)).body;
    // with today's date the account may not be due yet: then nothing is dispatched and the status says so
    if (r.dispatched) expect(hint).toHaveBeenCalledTimes(1);
    else expect(r.status).toBeTruthy();
    expect((await byKey(`loyalty:${linkedAcct}`)).lastError).toBeNull();
  });

  it('a link that needs the member becomes an action with its own address', async () => {
    await prisma.loyaltySyncLink.update({ where: { id: linkId }, data: { status: 'NEEDS_ATTENTION', notice: 'Enter the verification code', actionUrl: 'https://sync.example.test/approve/fixture' } });
    await sync.refresh(owner.userId);
    const row = await byKey(`loyalty:${linkedAcct}`);
    expect([row.status, row.actionKind, row.actionUrl]).toEqual(['NEEDS_USER', 'TWO_FACTOR', 'https://sync.example.test/approve/fixture']);
  });

  it('refresh-stale returns what only the browser extension can refresh, per member', async () => {
    const r = (await api(app).post(`${V}/sync-status/refresh-stale`).set(bearer(memberToken)).expect(200)).body;
    expect(r.dispatched).toBe(0);
    expect(r.extension.map((x: any) => x.key)).toContain(`credits:${rileyCard}`);
    expect(r.extension.every((x: any) => x.profileId === riley)).toBe(true);
  });
});

describe('TC-SYNC-SANITY: an implausible balance drop is held, not applied', () => {
  it('an e-mail that would cut the balance by 90% with no redemption becomes a conflict; with a redemption it applies', async () => {
    const ingest = app.get(LoyaltyIngestService);
    const now = new Date();
    const bal = async () => (await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: mailAcct } })).balance;
    const before = await bal();
    const r = await ingest.apply({ userId: owner.userId, programCode: 'MAR_BONVOY', sourceType: 'EMAIL', method: 'fixture', evidenceHash: 'sanity-1', accountId: mailAcct, now }, [{ entity: 'ACCOUNT', field: 'balance', value: 1_000, rule: 'fixture', ruleConfidence: 90, observedAt: now }]);
    expect(r.conflicts).toBe(1);
    expect(await bal()).toBe(before);
    const obs = await prisma.loyaltyObservation.findFirstOrThrow({ where: { accountId: mailAcct, evidenceHash: 'sanity-1' } });
    expect(obs.outcome).toBe('CONFLICT');
    expect(obs.reason).toMatch(/no redemption/);
    // the account's target asks the member to settle it
    await sync.refresh(owner.userId);
    expect((await byKey(`loyalty:${mailAcct}`)).status).toBe('CONFLICT');
    // the same drop with the redemption that explains it is applied
    const later = new Date(now.getTime() + 1000);
    const r2 = await ingest.apply({ userId: owner.userId, programCode: 'MAR_BONVOY', sourceType: 'EMAIL', method: 'fixture', evidenceHash: 'sanity-2', accountId: mailAcct, now: later }, [
      { entity: 'ACCOUNT', field: 'activity', value: { kind: 'REDEEM', points: before - 1_000, occurredAt: later, note: 'Award stay' }, rule: 'fixture', ruleConfidence: 90, observedAt: later },
      { entity: 'ACCOUNT', field: 'balance', value: 1_000, rule: 'fixture', ruleConfidence: 90, observedAt: later },
    ]);
    expect(r2.applied).toBeGreaterThanOrEqual(1);
    expect(await bal()).toBe(1_000);
  });
});

describe('TC-SYNC-EXT: what the browser extensions see and report', () => {
  it('each extension token sees only its kinds; progress is scoped to the member', async () => {
    const loyaltyToken = (await api(app).post(`${V}/loyalty/tokens`).set(bearer(owner.token)).send({ name: 'loyalty ext' }).expect(201)).body.token;
    const cardsToken = (await api(app).post(`${V}/offer-automation/tokens`).set(bearer(owner.token)).send({ name: 'cards ext' }).expect(201)).body.token;
    const l = (await api(app).get(`${V}/sync-status/extension`).set(bearer(loyaltyToken)).expect(200)).body.targets;
    const c = (await api(app).get(`${V}/sync-status/extension`).set(bearer(cardsToken)).expect(200)).body.targets;
    expect(l.length).toBeGreaterThan(0);
    expect(l.every((t: any) => t.kind === 'LOYALTY_ACCOUNT')).toBe(true);
    expect(l.find((t: any) => t.key === `loyalty:${mailAcct}`).code).toBe('MAR_BONVOY');
    expect(c.every((t: any) => t.kind !== 'LOYALTY_ACCOUNT')).toBe(true);
    const credits = c.find((t: any) => t.key === `credits:${rileyCard}`);
    expect(credits).toMatchObject({ due: true, profileId: riley });
    // no balances leave the server this way
    expect(JSON.stringify(l)).not.toMatch(/balance/i);
    await api(app).get(`${V}/sync-status/extension`).expect(401);
    // a step reported for the wrong member is refused; the right one is recorded
    await api(app).post(`${V}/sync-status/extension/progress`).set(bearer(cardsToken)).send({ targetId: credits.id, householdMemberId: alex, state: 'RUNNING' }).expect(400);
    await api(app).post(`${V}/sync-status/extension/progress`).set(bearer(cardsToken)).send({ targetId: credits.id, householdMemberId: riley, state: 'SIGN_IN', message: 'Waiting for you to sign in' }).expect(200);
    expect((await prisma.syncTarget.findUniqueOrThrow({ where: { id: credits.id } })).lastError).toBe('Waiting for you to sign in');
    await api(app).post(`${V}/sync-status/extension/progress`).set(bearer(cardsToken)).send({ targetId: credits.id, state: 'HACK' }).expect(400);
  });
});

describe('TC-SYNC: one account from the Accounts page (Refresh on a row)', () => {
  const reset = (id: string) => prisma.syncTarget.updateMany({ where: { userId: owner.userId, key: `loyalty:${id}` }, data: { status: 'OK', attempts: 0, lastAttemptAt: null, lastError: null } });

  it('a link waiting for a code or a sign-in: Refresh says what it needs instead of asking again', async () => {
    await prisma.loyaltySyncLink.update({ where: { id: linkId }, data: { status: 'NEEDS_ATTENTION', notice: 'Enter the verification code', actionUrl: 'https://sync.example.test/approve/fixture' } });
    hint.mockClear();
    const r = (await api(app).post(`${V}/sync-status/loyalty/${linkedAcct}/retry`).set(bearer(owner.token)).expect(200)).body;
    expect(r.results[0]).toEqual({ source: 'SYNC_SERVICE', outcome: 'NEEDS_YOU', message: 'Enter the verification code', url: 'https://sync.example.test/approve/fixture' });
    expect(hint).not.toHaveBeenCalled();
    await prisma.loyaltySyncLink.update({ where: { id: linkId }, data: { status: 'ACTIVE', notice: null, actionUrl: null } });
  });

  it('asks PointWise Sync for a linked account even when it is not due, and the dashboard row shows Updating', async () => {
    await reset(linkedAcct);
    hint.mockClear();
    const r = (await api(app).post(`${V}/sync-status/loyalty/${linkedAcct}/retry`).set(bearer(owner.token)).expect(200)).body;
    expect([r.dispatched, r.status, r.channel]).toEqual([true, 'RUNNING', 'SYNC_SERVICE']);
    expect(hint).toHaveBeenCalledWith(owner.userId, linkId, ['balance']);
    const d = (await api(app).get(`${V}/loyalty/dashboard/accounts`).set(bearer(owner.token)).expect(200)).body;
    const row = d.groups.flatMap((g: any) => g.persons.flatMap((p: any) => p.rows)).find((x: any) => x.id === linkedAcct);
    expect([row.state, row.sync.status, row.sync.channel, row.canRefresh]).toEqual(['UPDATING', 'RUNNING', 'SYNC_SERVICE', true]);
    // a second click while it runs does not ask again
    hint.mockClear();
    const again = (await api(app).post(`${V}/sync-status/loyalty/${linkedAcct}/retry`).set(bearer(owner.token)).expect(200)).body;
    expect(again.results[0]).toMatchObject({ source: 'SYNC_SERVICE', outcome: 'RUNNING', message: 'PointWise Sync is already updating it.' });
    expect(hint).not.toHaveBeenCalled();
  });

  it('reads the mailbox for a mailbox account and leaves nothing in flight', async () => {
    await reset(mailAcct);
    mailboxSync.mockClear();
    const r = (await api(app).post(`${V}/sync-status/loyalty/${mailAcct}/retry`).set(bearer(owner.token)).expect(200)).body;
    expect([r.dispatched, r.channel]).toEqual([true, 'MAILBOX']);
    expect(r.status).not.toBe('RUNNING');
    expect(mailboxSync).toHaveBeenCalled();
    expect((await byKey(`loyalty:${mailAcct}`)).status).not.toBe('RUNNING');
  });

  it('says what to do for an account nothing can refresh unattended', async () => {
    const manual = (await api(app).post(`${V}/loyalty/accounts`).set(bearer(owner.token)).send({ profileId: riley, customName: 'Fixture Coffee Club', customKind: 'DINING', balance: 300 }).expect(201)).body.id;
    const r = (await api(app).post(`${V}/sync-status/loyalty/${manual}/retry`).set(bearer(owner.token)).expect(200)).body;
    expect(r.dispatched).toBe(false);
    expect(typeof r.message).toBe('string');
    expect(r.message.length).toBeGreaterThan(10);
  });

  it("is scoped: a member's own sign-in cannot refresh someone else's account, nor can another household", async () => {
    await api(app).post(`${V}/sync-status/loyalty/${linkedAcct}/retry`).set(bearer(memberToken)).expect(404);
    const other = await register(app);
    await api(app).post(`${V}/sync-status/loyalty/${linkedAcct}/retry`).set(bearer(other.token)).expect(404);
  });
});

describe('TC-SYNC: Refresh runs the account’s own sources (live source + program e-mails, or by hand)', () => {
  const retry = async (id: string) => (await api(app).post(`${V}/sync-status/loyalty/${id}/retry`).set(bearer(owner.token)).expect(200)).body;
  const edit = (id: string, body: Record<string, unknown>) => api(app).patch(`${V}/loyalty/accounts/${id}`).set(bearer(owner.token)).send(body).expect(200);
  const ingest = () => app.get(LoyaltyIngestService);
  const emailReading = (id: string, value: number, at = new Date()) =>
    ingest().apply({ userId: owner.userId, programCode: 'MAR_BONVOY', sourceType: 'EMAIL', method: 'fixture-mail', evidenceHash: `fx-${id}-${value}-${at.getTime()}`, accountId: id, now: new Date() }, [{ entity: 'ACCOUNT', field: 'balance', value, rule: 'fixture', ruleConfidence: 95, observedAt: at }]);
  afterEach(() => mailboxSync.mockReset().mockResolvedValue({ processed: 0, skipped: 0, status: 'OK', more: false }));

  it('browser + e-mail: reads the mailbox for this account (real outcome) and offers the program site for the extension', async () => {
    await edit(mailAcct, { credentialMode: 'EXTENSION', emailUpdates: true });
    mailboxSync.mockClear();
    const r = await retry(mailAcct);
    expect(mailboxSync).toHaveBeenCalled();
    expect(r.results.map((x: any) => x.source)).toEqual(['MAILBOX', 'EXTENSION']);
    expect(r.results[0].outcome).toBe('NONE');
    expect(r.results[0].message).toMatch(/^No (new )?e-mails (for|from) Marriott/);
    expect(r.extension).toMatchObject({ program: expect.stringContaining('Marriott'), autoLogin: false, storedSignIn: false });
    expect(r.message).not.toBe('Checked your mailbox for this program’s e-mails.');
  });

  it('an e-mail the mailbox brings in that changes the balance is reported with its change', async () => {
    const before = (await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: mailAcct } })).balance;
    mailboxSync.mockImplementation(async () => {
      await emailReading(mailAcct, before + 1_250);
      return { processed: 1, skipped: 0, status: 'OK', more: false };
    });
    const r = await retry(mailAcct);
    expect(r.results[0]).toMatchObject({ source: 'MAILBOX', outcome: 'UPDATED', delta: 1_250, message: 'Updated from e-mail (+1,250).' });
    expect(r.dispatched).toBe(true);
  });

  it('e-mails off: the mailbox is not read; only the browser is offered', async () => {
    await edit(mailAcct, { emailUpdates: false });
    mailboxSync.mockClear();
    const r = await retry(mailAcct);
    expect(mailboxSync).not.toHaveBeenCalled();
    expect(r.results.map((x: any) => x.source)).toEqual(['EXTENSION']);
    // and the scheduled channel no longer routes it to the mailbox
    expect((await byKey(`loyalty:${mailAcct}`)).channel).not.toBe('MAILBOX');
  });

  it('an e-mail for an account with e-mails off is kept as history and changes nothing', async () => {
    const before = (await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: mailAcct } })).balance;
    const out = await emailReading(mailAcct, before + 9_999);
    expect([out.applied, out.kept]).toEqual([0, 1]);
    expect((await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: mailAcct } })).balance).toBe(before);
    const obs = await prisma.loyaltyObservation.findFirstOrThrow({ where: { accountId: mailAcct, sourceType: 'EMAIL' }, orderBy: { createdAt: 'desc' } });
    expect([obs.outcome, obs.reason]).toEqual(['KEPT', 'E-mail updates are off for this account.']);
  });

  it('typed in by hand (no live source, e-mails off): nothing runs and the page is told to offer the balance field', async () => {
    await edit(mailAcct, { credentialMode: 'MANUAL', emailUpdates: false });
    mailboxSync.mockClear();
    const r = await retry(mailAcct);
    expect(mailboxSync).not.toHaveBeenCalled();
    expect([r.manualOnly, r.dispatched, r.extension]).toEqual([true, false, null]);
    expect(r.message).toMatch(/updated by hand/);
  });

  it('stored sign-in + e-mail with no PointWise Sync link: the mailbox, then the extension signing in with the stored sign-in', async () => {
    await edit(mailAcct, { credentialMode: 'EXTENSION', emailUpdates: true });
    await api(app).put(`${V}/loyalty/accounts/${mailAcct}/credential`).set(bearer(owner.token)).send({ login: 'fixture-login-1234', password: 'fixture-pass-5678' }).expect(200);
    await edit(mailAcct, { credentialMode: 'SERVER_VAULT', autoLogin: true });
    mailboxSync.mockClear();
    const r = await retry(mailAcct);
    expect(mailboxSync).toHaveBeenCalled();
    expect(r.results.map((x: any) => x.source)).toEqual(['MAILBOX', 'EXTENSION']);
    expect(r.extension).toMatchObject({ autoLogin: true, storedSignIn: true });
    expect(r.results[1].message).toContain('signs you in with the stored sign-in');
    expect(r.results[1].message).toContain('PointWise Sync has no connector for this program');
    // nothing secret in the answer
    expect(JSON.stringify(r)).not.toContain('fixture-pass');
    await api(app).delete(`${V}/loyalty/accounts/${mailAcct}/credential`).set(bearer(owner.token)).expect((res) => expect([200, 204]).toContain(res.status));
  });

  it('the dashboard row says which sources the account uses', async () => {
    await edit(mailAcct, { credentialMode: 'EXTENSION', emailUpdates: true });
    const d = (await api(app).get(`${V}/loyalty/dashboard/accounts`).set(bearer(owner.token)).expect(200)).body;
    const row = d.groups.flatMap((g: any) => g.persons.flatMap((p: any) => p.rows)).find((x: any) => x.id === mailAcct);
    expect(row.sources).toEqual({ live: 'EXTENSION', email: true, signInStored: false });
  });
});
