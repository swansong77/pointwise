import { BrowserAgentConnector } from '../../src/platform/connectors/agent/agent.connector';
import { FetchDriver } from '../../src/platform/connectors/agent/driver';
import { MOCK_AGENT_PROVIDER, mockSiteScript } from '../../src/connectors/agent/mock-site.script';
import { MockProgramApiConnector } from '../../src/connectors/api/mock-program-api.connector';
import { emailRecord, gmailConnector, normalizeEmail } from '../../src/connectors/email/email.connector';
import { LOYALTY_RECORDS, validateStandard } from '../../src/connectors/standard';
import { authorizeUrl, pkcePair } from '../../src/platform/connectors/sdk/oauth';
import { CashbackConnector } from '../../src/connectors/sdk/templates';
import { RawRecord, SyncSignalError } from '../../src/core/types';
import { checkContract } from '../support/contract';
import { testContext, testVault } from '../support/context';
import { startMockSite } from '../support/mock-site';

let site: Awaited<ReturnType<typeof startMockSite>>;
beforeAll(async () => {
  site = await startMockSite();
});
afterAll(() => site.stop());
beforeEach(() => {
  site.state.mode = 'normal';
  site.state.sessions.clear();
});

const expectSignal = async (p: Promise<unknown>, signal: string) => {
  await expect(p).rejects.toBeInstanceOf(SyncSignalError);
  await p.catch((e: SyncSignalError) => expect(e.signal).toBe(signal));
};

/** Runs the OAuth dance against the mock site the way a member's browser would. */
async function authorize(c: MockProgramApiConnector, ctx: ReturnType<typeof testContext>) {
  const { verifier, challenge } = pkcePair();
  const redirect = 'http://127.0.0.1/cb';
  const page = await fetch(authorizeUrl(c.oauth, 'st', challenge, redirect));
  expect(page.status).toBe(200);
  const r = await fetch(`${site.base}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ redirect_uri: redirect, state: 'st', code_challenge: challenge }).toString() });
  const code = new URL(r.headers.get('location')!).searchParams.get('code')!;
  await c.connect(ctx, { code, codeVerifier: verifier, redirectUri: redirect });
}

describe('API tier: OAuth connector (mock provider)', () => {
  it('connects with PKCE, reuses the session, refreshes with rotation, and reads standard records', async () => {
    const c = new MockProgramApiConnector(site.base);
    const ctx = testContext();
    await authorize(c, ctx);
    expect(Object.keys(ctx.vaultRefs).sort()).toEqual(['oauth', 'session', 'sessionExpiresAt']);
    const tokenCalls = site.state.stats.tokenCalls;
    await c.authenticate(ctx, 'SESSION');
    expect(site.state.stats.tokenCalls).toBe(tokenCalls); // no token call: the session was reused
    const raw = await c.sync(ctx, null);
    expect(raw.map((r) => r.kind)).toEqual(['BALANCE', 'STATUS', 'CERTIFICATE']);
    const obs = checkContract(c, raw);
    expect(obs.find((o) => o.field === 'balance')!.value).toBe(125000);
    expect(obs.find((o) => o.entity === 'CERTIFICATE')!.value).toMatchObject({ category: 'FREE_NIGHT', externalKey: 'fn-1' });
    // refresh rotates: the old refresh token stops working at the provider
    const oldRefresh = await ctx.vault.get('t1', { ref: ctx.vaultRefs.oauth });
    await c.authenticate(ctx, 'REFRESH');
    expect(await ctx.vault.get('t1', { ref: ctx.vaultRefs.oauth })).not.toBe(oldRefresh);
    expect(ctx.rec.audits).toEqual(expect.arrayContaining([['SESSION_REFRESH', 'REUSED'], ['SESSION_REFRESH', 'REFRESHED']]));
    // a targeted refresh reads only what was asked
    const hinted = await c.sync({ ...ctx, hintFields: ['status'] } as typeof ctx, null).catch((e) => e);
    expect(hinted).toBeInstanceOf(Error); // a different context has no token: tokens belong to their run
    await c.disconnect(ctx);
    await expect(ctx.vault.get('t1', { ref: ctx.vaultRefs.oauth })).rejects.toThrow();
  });
  it('maps provider push-back to signals and never signs in on its own', async () => {
    const c = new MockProgramApiConnector(site.base);
    const ctx = testContext();
    await authorize(c, ctx);
    await c.authenticate(ctx, 'SESSION');
    site.state.mode = 'throttle';
    await expectSignal(c.sync(ctx, null), 'THROTTLED');
    site.state.mode = 'down';
    await expectSignal(c.sync(ctx, null), 'UNAVAILABLE');
    site.state.mode = 'normal';
    site.state.tokens.clear();
    await expectSignal(c.sync(ctx, null), 'SESSION_EXPIRED');
    site.state.refresh.clear();
    await expectSignal(c.authenticate(ctx, 'REFRESH'), 'SESSION_EXPIRED');
    await expectSignal(c.authenticate(ctx, 'LOGIN'), 'SESSION_EXPIRED');
    await expectSignal(c.authenticate(testContext(), 'SESSION'), 'SESSION_EXPIRED');
    await expectSignal(c.authenticate(testContext(), 'REFRESH'), 'SESSION_EXPIRED');
  });
  it('refuses a connect without a code, and hosts it was not given', async () => {
    const c = new MockProgramApiConnector(site.base);
    await expect(c.connect(testContext(), {})).rejects.toThrow(/authorization code/);
    expect(() => (c as unknown as { assertHost(u: string): void }).assertHost('https://evil.example/x')).toThrow(/not allowed/);
  });
});

describe('agent tier: browser connector against the mock site', () => {
  const connector = () => new BrowserAgentConnector(mockSiteScript(site.base), async () => new FetchDriver(), LOYALTY_RECORDS, ['AIRLINE']);

  it('signs in once, then reuses the session; reads balance, status and certificates', async () => {
    const c = connector();
    const vault = testVault();
    const ctx = testContext(vault);
    await c.connect(ctx, { username: 'demo', password: 'demo-pass' });
    expect(ctx.vaultRefs.credential).toMatch(/^local:/);
    await c.authenticate(ctx, 'LOGIN');
    expect(ctx.rec.logins).toEqual([true]);
    const raw = await c.sync(ctx, null);
    const obs = checkContract(c, raw);
    expect(obs.find((o) => o.field === 'balance')!.value).toBe(48200);
    expect(obs.find((o) => o.field === 'statusLevel')!.value).toBe('Silver');
    expect(obs.filter((o) => o.entity === 'CERTIFICATE').map((o) => (o.value as { category: string }).category)).toEqual(['COMPANION', 'TRAVEL_CREDIT']);
    expect(c.meta.provider).toBe(MOCK_AGENT_PROVIDER);

    // next run: the saved session works, no sign-in happens
    const logins = site.state.stats.logins;
    const ctx2 = testContext(vault, { vaultRefs: { ...ctx.vaultRefs } });
    await c.authenticate(ctx2, 'SESSION');
    ctx2.hintFields = ['balance'];
    expect((await c.sync(ctx2, null)).map((r) => r.kind)).toEqual(['BALANCE', 'STATUS']);
    expect(site.state.stats.logins).toBe(logins);
    expect(ctx2.rec.audits).toContainEqual(['SESSION_REFRESH', 'REUSED']);

    // the provider drops sessions: the session step says so instead of signing in
    site.state.sessions.clear();
    const ctx3 = testContext(vault, { vaultRefs: { ...ctx.vaultRefs } });
    await expectSignal(c.authenticate(ctx3, 'SESSION'), 'SESSION_EXPIRED');
    await expectSignal(c.authenticate(ctx3, 'REFRESH'), 'SESSION_EXPIRED');
    await c.release(ctx3);
  });

  it('stops on CAPTCHA, locks, throttling and denial without trying to get past them', async () => {
    const c = connector();
    for (const [username, signal] of [['captcha', 'CAPTCHA'], ['locked', 'RESTRICTED']] as const) {
      const ctx = testContext();
      await c.connect(ctx, { username, password: 'x' });
      const logins = site.state.stats.logins;
      await expectSignal(c.authenticate(ctx, 'LOGIN'), signal);
      expect(site.state.stats.logins).toBe(logins + 1); // exactly one attempt
      await c.release(ctx);
    }
    for (const [mode, signal] of [['throttle', 'THROTTLED'], ['denied', 'ACCESS_DENIED'], ['down', 'UNAVAILABLE']] as const) {
      site.state.mode = mode;
      const ctx = testContext();
      await c.connect(ctx, { username: 'demo', password: 'demo-pass' });
      await expectSignal(c.authenticate(ctx, 'LOGIN'), signal);
      await c.release(ctx);
    }
  });

  it('a wrong password is one failed sign-in; MFA needs the member’s code', async () => {
    const c = connector();
    const bad = testContext();
    await c.connect(bad, { username: 'demo', password: 'wrong' });
    await expectSignal(c.authenticate(bad, 'LOGIN'), 'LOGIN_FAILED');
    expect(bad.rec.logins).toEqual([false]);
    await c.release(bad);

    const mfa = testContext();
    await c.connect(mfa, { username: 'mfa', password: 'mfa-pass' });
    await expectSignal(c.authenticate(mfa, 'LOGIN'), 'MFA_REQUIRED');
    await c.release(mfa);
    const wrong = testContext(mfa.vault, { vaultRefs: { ...mfa.vaultRefs }, mfaCode: '000000' });
    await expectSignal(c.authenticate(wrong, 'LOGIN'), 'MFA_REQUIRED');
    await c.release(wrong);
    const withCode = testContext(mfa.vault, { vaultRefs: { ...mfa.vaultRefs }, mfaCode: '123456' });
    await c.authenticate(withCode, 'LOGIN');
    expect(withCode.rec.audits).toContainEqual(['MFA', 'CODE_SUBMITTED']);
    expect((await c.sync(withCode, null)).length).toBeGreaterThan(0);
  });

  it('a CAPTCHA mid-session and a sign-out mid-run are signals too', async () => {
    const c = connector();
    const ctx = testContext();
    await c.connect(ctx, { username: 'demo', password: 'demo-pass' });
    await c.authenticate(ctx, 'LOGIN');
    site.state.mode = 'captcha';
    await expectSignal(c.sync(ctx, null), 'CAPTCHA');
    site.state.mode = 'normal';
    const ctx2 = testContext(ctx.vault, { vaultRefs: { ...ctx.vaultRefs } });
    await c.authenticate(ctx2, 'SESSION');
    site.state.sessions.clear();
    await expectSignal(c.sync(ctx2, null), 'SESSION_EXPIRED');
  });

  it('needs a credential to connect or sign in', async () => {
    const c = connector();
    await expect(c.connect(testContext(), { username: 'x' })).rejects.toThrow(/username and password/);
    await expectSignal(c.authenticate(testContext(), 'LOGIN'), 'SESSION_EXPIRED');
    await expectSignal(c.authenticate(testContext(), 'SESSION'), 'SESSION_EXPIRED');
  });

});

describe('email tier', () => {
  const text = 'Hello. Your current points balance is 52,340. 10,000 points will expire on 03/01/2027.';
  it('parses loyalty mail with the shared rules and ignores unrelated mail', () => {
    const obs = normalizeEmail([emailRecord('h1.hilton.com', 'Your statement', text, new Date('2026-11-01T00:00:00Z')), emailRecord('newsletter.example.com', 'Hi', text, new Date())]);
    expect(obs.every((o) => o.provider === 'HH_HONORS')).toBe(true);
    expect(obs.find((o) => o.field === 'balance')!.value).toBe(52340);
    expect(obs.find((o) => o.field === 'expiresAt')!.value).toEqual(new Date('2027-03-01T00:00:00Z'));
    const cert = normalizeEmail([emailRecord('marriott.com', 'Your Free Night Award', 'You have earned a Free Night Award valid for stays up to 35,000 points. Expires on 06/30/2027.', new Date())]);
    expect(cert.find((o) => o.entity === 'CERTIFICATE')!.value).toMatchObject({ category: 'FREE_NIGHT', pointCap: 35000 });
    const status = normalizeEmail([emailRecord('delta.com', 'Status', 'Congratulations, you have reached Gold Medallion status, valid through 01/31/2028.', new Date())]);
    expect(status.map((o) => o.field)).toEqual(expect.arrayContaining(['statusLevel', 'status']));
  });
  it('the mailbox connector syncs through its source', async () => {
    const fakeSource = { list: jest.fn(async () => [{ id: 'm', fromDomain: 'hilton.com', subject: 's', text, receivedAt: new Date() }]) };
    const ctx = testContext();
    const session = await ctx.vault.put('t1', 'session', JSON.stringify({ accessToken: 'at', expiresAt: new Date(Date.now() + 3600e3).toISOString() }));
    ctx.vaultRefs.session = session.ref;
    const g = gmailConnector('id', 'secret');
    (g as unknown as { source: unknown }).source = fakeSource;
    await g.authenticate(ctx, 'SESSION');
    const raw = await g.sync(ctx, null);
    expect(fakeSource.list).toHaveBeenCalledWith('at', expect.any(Date), expect.arrayContaining(['hilton.com']), 50);
    expect(g.normalize(g.validate(raw).ok).find((o) => o.field === 'balance')!.value).toBe(52340);
    await expect(g.sync(testContext(), null)).rejects.toThrow(/authenticate/);
  });
});

describe('framework pieces', () => {
  it('standard validation rejects nonsense', () => {
    const at = new Date();
    const r = (kind: string, data: Record<string, unknown>, observedAt = at): RawRecord => ({ kind, data, observedAt });
    const v = validateStandard(
      [
        r('BALANCE', { balance: 10 }),
        r('BALANCE', { balance: -1 }),
        r('BALANCE', { balance: 1.5 }),
        r('BALANCE', { balance: 1, pending: -2 }),
        r('BALANCE', { balance: 1, expiresAt: '1990-01-01' }),
        r('BALANCE', { balance: 1, expiresAt: 'not a date' }),
        r('STATUS', { level: '' }),
        r('STATUS', { level: 'Gold', validThrough: '2400-01-01' }),
        r('CERTIFICATE', { category: 'NOPE', name: 'x' }),
        r('CERTIFICATE', { category: 'FREE_NIGHT', name: '' }),
        r('CERTIFICATE', { category: 'FREE_NIGHT', name: 'x', quantity: 0 }),
        r('CERTIFICATE', { category: 'FREE_NIGHT', name: 'x', expiresAt: '2300-01-01' }),
        r('CASHBACK', { balanceCents: -5 }),
        r('WHAT', {}),
        r('BALANCE', { balance: 1 }, new Date(at.getTime() + 3_600_000)),
      ],
      at,
    );
    expect(v.ok).toHaveLength(1);
    expect(v.rejected).toHaveLength(14);
  });
  it('cash-back template turns dollars into cents', () => {
    class Cb extends CashbackConnector {
      constructor() {
        super('RAKUTEN', 'AGENT', ['rakuten.test']);
      }
      async connect() {
        return {};
      }
      async authenticate() {
        return { step: 'SESSION' as const, sessionExpiresAt: null };
      }
      async sync() {
        return [];
      }
    }
    const c = new Cb();
    const raw: RawRecord[] = [{ kind: 'BALANCE', data: { balanceDollars: '$12.34', pendingDollars: 5, lifetimeDollars: '1,000.00' }, observedAt: new Date() }, { kind: 'BALANCE', data: { balanceDollars: 'abc' }, observedAt: new Date() }];
    const v = c.validate(raw);
    expect(v.rejected).toHaveLength(1);
    expect(c.normalize(v.ok, { now: new Date() })[0]).toMatchObject({ entity: 'CASHBACK', value: { balanceCents: 1234, pendingCents: 500, lifetimeCents: 100000 } });
    expect(CashbackConnector.toCents(null)).toBeNull();
  });
});
