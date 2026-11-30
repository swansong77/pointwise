import { mockIssuerScript, ADD_OFFER, ADD_OFFERS_PERMISSION, ISSUER_SCRIPT_NOTES } from '../../src/connectors/agent/issuer-scripts';
import { MockIssuerApiConnector } from '../../src/connectors/api/mock-issuer-api.connector';
import { issuerForDomain, ISSUER_MAIL_PARSER, parseIssuerMail } from '../../src/connectors/email/issuer-mail';
import { BENEFIT_RECORDS, normalizeRecords, validateRecords } from '../../src/connectors/records';
import { BrowserAgentConnector } from '../../src/platform/connectors/agent/agent.connector';
import { FetchDriver } from '../../src/platform/connectors/agent/driver';
import { emailRecord } from '../../src/platform/connectors/email/mailbox.connector';
import { authorizeUrl, pkcePair } from '../../src/platform/connectors/sdk/oauth';
import { RawRecord, SyncSignalError } from '../../src/core/types';
import { testContext } from '../support/context';
import { startMockIssuer } from '../support/mock-issuer';

let site: Awaited<ReturnType<typeof startMockIssuer>>;
beforeAll(async () => {
  site = await startMockIssuer();
});
afterAll(() => site.stop());
beforeEach(() => site.reset());

const signal = async (p: Promise<unknown>, s: string) => {
  const e = await p.catch((x) => x);
  expect(e).toBeInstanceOf(SyncSignalError);
  expect((e as SyncSignalError).signal).toBe(s);
};
const agent = () => new BrowserAgentConnector(mockIssuerScript(site.base), async () => new FetchDriver(), BENEFIT_RECORDS, ['CARD_BENEFITS', 'MERCHANT_OFFERS']);

describe('API tier (mock issuer)', () => {
  it('OAuth with PKCE, then cards, trackers, enrollment and offers', async () => {
    const c = new MockIssuerApiConnector(site.base);
    const ctx = testContext();
    const { verifier, challenge } = pkcePair();
    const redirect = 'http://127.0.0.1/cb';
    expect((await fetch(authorizeUrl(c.oauth, 's', challenge, redirect))).status).toBe(200);
    const r = await fetch(`${site.base}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ redirect_uri: redirect, state: 's', code_challenge: challenge }).toString() });
    await c.connect(ctx, { code: new URL(r.headers.get('location')!).searchParams.get('code')!, codeVerifier: verifier, redirectUri: redirect });
    await c.authenticate(ctx, 'SESSION');
    const raw = await c.sync(ctx);
    expect(raw.map((x) => x.kind)).toEqual(['CARD', 'TRACKER', 'ENROLLMENT', 'TRACKER', 'OFFER', 'OFFER', 'OFFER']);
    const obs = c.normalize(c.validate(raw, new Date()).ok, ctx);
    expect(obs.find((o) => o.entity === 'CARD')!.value).toMatchObject({ key: 'card-gold-1', product: 'MOCK_GOLD', last4: '4321' });
    expect(obs.find((o) => o.entity === 'OFFER')!.value).toMatchObject({ program: 'OTHER', state: 'AVAILABLE', rewardCents: 500 });
    site.state.mode = 'throttle';
    await signal(c.sync(ctx), 'THROTTLED');
  });
});

describe('agent tier (mock issuer web)', () => {
  it('reads credits and offers, reuses the session', async () => {
    const c = agent();
    expect(c.meta.actions).toEqual([ADD_OFFER]);
    const ctx = testContext();
    await c.connect(ctx, { username: 'demo', password: 'demo-pass' });
    await c.authenticate(ctx, 'LOGIN');
    const obs = c.normalize(c.validate(await c.sync(ctx, null)).ok);
    expect(obs.filter((o) => o.entity === 'OFFER')).toHaveLength(3);
    expect(obs.find((o) => o.entity === 'TRACKER')!.value).toMatchObject({ name: 'Ride credit', usedCents: 500, totalCents: 1500 });
    await c.release(ctx);
    const logins = site.state.stats.logins;
    const again = testContext(ctx.vault, { vaultRefs: { ...ctx.vaultRefs } });
    await c.authenticate(again, 'SESSION');
    expect(site.state.stats.logins).toBe(logins);
    await c.release(again);
  });

  it('adds an approved offer only with the permission, confirmed by reading again', async () => {
    const c = agent();
    const ctx = testContext();
    await c.connect(ctx, { username: 'demo', password: 'demo-pass' });
    await c.authenticate(ctx, 'LOGIN');
    await expect(c.act(ctx, { type: ADD_OFFER, key: 'off-coffee' })).rejects.toThrow(/not allowed ADD_OFFERS/);
    expect(site.state.stats.adds).toBe(0);
    ctx.permissions = [ADD_OFFERS_PERMISSION];
    expect(await c.act(ctx, { type: ADD_OFFER, key: 'off-coffee' })).toEqual({ confirmed: true });
    expect(site.state.cards[0].offers[0].state).toBe('ADDED');
    site.state.mode = 'captcha-on-add';
    await signal(c.act(ctx, { type: ADD_OFFER, key: 'off-books' }), 'CAPTCHA');
    await c.release(ctx);
  });

  it('CAPTCHA and MFA stop the run', async () => {
    const c = agent();
    const cap = testContext();
    await c.connect(cap, { username: 'captcha', password: 'x' });
    await signal(c.authenticate(cap, 'LOGIN'), 'CAPTCHA');
    const mfa = testContext();
    await c.connect(mfa, { username: 'mfa', password: 'mfa-pass' });
    await signal(c.authenticate(mfa, 'LOGIN'), 'MFA_REQUIRED');
    for (const x of [cap, mfa]) await c.release(x);
  });

  it('real issuers are notes only', () => {
    expect(ISSUER_SCRIPT_NOTES.map((n) => n.provider)).toEqual(['AMEX', 'CHASE', 'CITI', 'BOA', 'CAPITAL_ONE', 'WELLS_FARGO']);
    expect(ISSUER_SCRIPT_NOTES.find((n) => n.provider === 'CHASE')!.termsNote).toMatch(/robots/);
  });
});

describe('issuer mail rules', () => {
  const at = new Date('2026-11-20T00:00:00Z');
  it('statement credits, offers added or earned, enrollment', () => {
    const credit = parseIssuerMail('welcome.americanexpress.com', 'Your statement credit', 'A statement credit of $15.00 has been applied for Uber on your Card ending in 1001.', at);
    expect(credit).toEqual([expect.objectContaining({ entity: 'CREDIT', provider: 'AMEX', value: expect.objectContaining({ merchant: 'Uber', amountCents: 1500, last4: '1001' }) })]);
    const alt = parseIssuerMail('chase.com', 'Credit', 'Your $10.00 Lyft credit has been applied.', at);
    expect(alt[0].value).toMatchObject({ merchant: 'Lyft', amountCents: 1000 });
    const added = parseIssuerMail('aexp.com', 'Offer saved', "You've added an offer for Best Buy to your card ending in 1001.", at);
    expect(added[0]).toMatchObject({ entity: 'OFFER', value: { merchant: 'Best Buy', state: 'ADDED', program: 'AMEX_OFFERS' } });
    const earned = parseIssuerMail('chase.com', 'Reward', 'You earned $5.00 back at Starbucks.', at);
    expect(earned[0]).toMatchObject({ entity: 'OFFER', value: { merchant: 'Starbucks', rewardCents: 500, state: 'USED' } });
    const enr = parseIssuerMail('citi.com', 'Enrolled', "You're now enrolled in the Splurge credit.", at);
    expect(enr[0]).toMatchObject({ entity: 'ENROLLMENT', value: { name: 'Splurge', enrolled: true } });
    expect(parseIssuerMail('newsletter.example.com', 'x', 'A statement credit of $15.00 for Uber.', at)).toEqual([]);
    expect(issuerForDomain('ealerts.bankofamerica.com')!.issuer).toBe('BOA');
    expect(ISSUER_MAIL_PARSER.senderDomains()).toContain('capitalone.com');
    expect(ISSUER_MAIL_PARSER.normalize([emailRecord('chase.com', 's', 'You earned $5.00 back at Starbucks.', at), { kind: 'X', data: {}, observedAt: at }])).toHaveLength(1);
  });
});

describe('records', () => {
  it('validation rejects nonsense', () => {
    const at = new Date();
    const r = (kind: string, data: Record<string, unknown>, observedAt = at): RawRecord => ({ kind, data, observedAt });
    const v = validateRecords([
      r('CARD', { key: 'k', product: 'P' }),
      r('CARD', { key: '', product: 'P' }),
      r('TRACKER', { cardKey: 'k', name: 'n', usedCents: -1 }),
      r('TRACKER', { cardKey: 'k', name: 'n', usedCents: 500, totalCents: 100 }),
      r('TRACKER', { cardKey: 'k', name: '', usedCents: 1 }),
      r('CREDIT', { merchant: 'm', amountCents: 0 }),
      r('CREDIT', { merchant: '', amountCents: 5 }),
      r('ENROLLMENT', { cardKey: 'k', name: 'n', enrolled: 'yes' }),
      r('OFFER', { cardKey: 'k', externalKey: 'e', merchant: 'm', state: 'WHAT' }),
      r('OFFER', { cardKey: 'k', externalKey: 'e', merchant: 'm', state: 'ADDED', rewardCents: -5 }),
      r('OFFER', { cardKey: 'k', externalKey: 'e', merchant: 'm', state: 'ADDED', expiresAt: 'soon' }),
      r('OFFER', { cardKey: '', externalKey: 'e', merchant: 'm', state: 'ADDED' }),
      r('NOPE', {}),
      r('CARD', { key: 'k', product: 'P' }, new Date(at.getTime() + 3_600_000)),
      r('EMAIL_TEXT', { text: 'x' }),
    ]);
    expect(v.ok).toHaveLength(2);
    expect(v.rejected).toHaveLength(13);
    const obs = normalizeRecords('AMEX', [r('CREDIT', { merchant: 'Uber', amountCents: 1500, last4: '1001' }), r('OFFER', { cardKey: 'k', externalKey: 'e', merchant: 'M', state: 'ADDED' })], 'x');
    expect(obs[0].value).toMatchObject({ cardKey: null, last4: '1001', postedAt: at });
    expect(obs[1].value).toMatchObject({ program: 'AMEX_OFFERS', title: 'M offer' });
  });
});
