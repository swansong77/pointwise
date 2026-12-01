import { BrowserAgentConnector, SiteScript } from '../../src/connectors/agent/agent.connector';
import { DEFAULT_DETECTORS, detectSignal, FetchDriver, visibleText } from '../../src/connectors/agent/driver';
import { emailRecord, gmailConnector, outlookConnector, validateEmail } from '../../src/connectors/email/mailbox.connector';
import { GmailSource, GraphSource } from '../../src/connectors/email/sources';
import { requestJson, signalForStatus } from '../../src/connectors/sdk/http';
import { assertReadOnlyScopes, authorizeUrl, pkcePair } from '../../src/connectors/sdk/oauth';
import { ConnectorRegistry } from '../../src/connectors/sdk/registry';
import { RawRecord, SyncSignalError } from '../../src/core/types';
import { testContext } from '../support/context';
import { startSite } from '../support/site';

let site: Awaited<ReturnType<typeof startSite>>;
beforeAll(async () => {
  site = await startSite();
});
afterAll(() => site.stop());
beforeEach(() => {
  site.state.mode = 'normal';
  site.state.added.clear();
  site.state.failConfirm = false;
});

const signal = async (p: Promise<unknown>, s: string) => {
  const e = await p.catch((x) => x);
  expect(e).toBeInstanceOf(SyncSignalError);
  expect((e as SyncSignalError).signal).toBe(s);
};

function engine() {
  const base = site.base;
  const script: SiteScript = {
    provider: 'FIXTURE',
    hosts: ['127.0.0.1'],
    loginUrl: `${base}/login`,
    loginAction: `${base}/login`,
    mfaAction: `${base}/mfa`,
    usernameField: 'u',
    passwordField: 'p',
    mfaField: 'code',
    pages: { items: `${base}/data` },
    isLoginPage: (p) => p.html.includes('action="/login"'),
    extract: (_f, p, at) => [...p.html.matchAll(/data-key="(\w+)" data-added="(\w+)"/g)].map((m) => ({ kind: 'ITEM', data: { key: m[1], added: m[2] === 'true' }, observedAt: at })),
    actions: {
      ADD: { permission: 'ADD_ITEMS', formAction: () => `${base}/add`, fields: (k) => ({ key: k }), confirmPage: () => `${base}/data`, confirmed: (p, k) => p.html.includes(`data-key="${k}" data-added="true"`) },
    },
  };
  return new BrowserAgentConnector(
    script,
    async () => new FetchDriver(),
    { validate: (raw: RawRecord[]) => ({ ok: raw, rejected: [] }), normalize: (provider, raw) => raw.map((r) => ({ provider, entity: 'ITEM', field: 'added', value: r.data.added, rule: 'fixture', ruleConfidence: 90, observedAt: r.observedAt })) },
    ['TEST'],
  );
}

describe('agent engine', () => {
  it('declares its actions, signs in once, reads, and reuses the session', async () => {
    const c = engine();
    expect(c.meta).toMatchObject({ tier: 'AGENT', readOnly: true, actions: ['ADD'] });
    const ctx = testContext();
    await c.connect(ctx, { username: 'demo', password: 'pw' });
    await c.authenticate(ctx, 'LOGIN');
    expect(c.normalize(await c.sync(ctx, null))).toHaveLength(3);
    await c.release(ctx);
    const logins = site.state.logins;
    const again = testContext(ctx.vault, { vaultRefs: { ...ctx.vaultRefs } });
    await c.authenticate(again, 'SESSION');
    expect(site.state.logins).toBe(logins);
    await c.release(again);
  });

  it('acts only with the permission, and confirms by reading again', async () => {
    const c = engine();
    const ctx = testContext(undefined, { permissions: [] });
    await c.connect(ctx, { username: 'demo', password: 'pw' });
    await c.authenticate(ctx, 'LOGIN');
    await expect(c.act(ctx, { type: 'ADD', key: 'o2' })).rejects.toThrow(/not allowed ADD_ITEMS/);
    await expect(c.act(ctx, { type: 'DELETE', key: 'o2' })).rejects.toThrow(/no DELETE action/);
    expect(site.state.actions).toBe(0);
    ctx.permissions = ['ADD_ITEMS'];
    expect(await c.act(ctx, { type: 'ADD', key: 'o2' })).toEqual({ confirmed: true });
    expect(ctx.rec.audits).toContainEqual(['ACTION', 'CONFIRMED']);
    site.state.failConfirm = true;
    expect(await c.act(ctx, { type: 'ADD', key: 'o3' })).toEqual({ confirmed: false });
    site.state.mode = 'captcha';
    await signal(c.act(ctx, { type: 'ADD', key: 'o1' }), 'CAPTCHA');
    await c.release(ctx);
  });

  it('stops on push-back and needs the member for MFA', async () => {
    const c = engine();
    const bad = testContext();
    await c.connect(bad, { username: 'demo', password: 'wrong' });
    await signal(c.authenticate(bad, 'LOGIN'), 'LOGIN_FAILED');
    expect(bad.rec.logins).toEqual([false]);
    const mfa = testContext();
    await c.connect(mfa, { username: 'mfa', password: 'x' });
    await signal(c.authenticate(mfa, 'LOGIN'), 'MFA_REQUIRED');
    const code = testContext(mfa.vault, { vaultRefs: { ...mfa.vaultRefs }, mfaCode: '999999' });
    await c.authenticate(code, 'LOGIN');
    expect(code.rec.audits).toContainEqual(['MFA', 'CODE_SUBMITTED']);
    site.state.mode = 'throttle';
    await signal(c.sync(code, null), 'THROTTLED');
    for (const x of [bad, mfa, code]) await c.release(x);
    await signal(c.authenticate(testContext(), 'SESSION'), 'SESSION_EXPIRED');
    await signal(c.authenticate(testContext(), 'REFRESH'), 'SESSION_EXPIRED');
    await signal(c.authenticate(testContext(), 'LOGIN'), 'SESSION_EXPIRED');
    await expect(c.connect(testContext(), {})).rejects.toThrow(/username and password/);
  });

  it('detectors', () => {
    const pg = (html: string, status = 200) => ({ url: 'https://x.test/', status, html });
    const hit = (p: ReturnType<typeof pg>) => DEFAULT_DETECTORS.find((d) => d.test(p))?.signal ?? null;
    expect([hit(pg('<div class="h-captcha">')), hit(pg('', 429)), hit(pg('account has been suspended')), hit(pg('Request blocked')), hit(pg('Two-step verification')), hit(pg('', 502)), hit(pg('fine'))]).toEqual(['CAPTCHA', 'THROTTLED', 'RESTRICTED', 'ACCESS_DENIED', 'MFA_REQUIRED', 'UNAVAILABLE', null]);
  });

  it('detectors judge what the page shows, not the messages a site ships in its scripts', () => {
    // a sign-in page whose script bundle carries every error message it might ever show (the Hilton case)
    const bundle = '<script>window.i18n={locked:"Your account has been locked",blocked:"Access denied",code:"Enter the code we sent"}</script>';
    const login = { url: 'https://www.site.test/login/', status: 200, html: `<html><body>${bundle}<style>.x{}</style><h1>Sign in</h1><form><input type="password"></form></body></html>` };
    expect(detectSignal(login)).toBeNull();
    expect(DEFAULT_DETECTORS.find((d) => d.test(login))).toBeUndefined();
    expect(visibleText(login)).toBe(' Sign in ');
    // a real browser reports its innerText, which is used as is
    expect(detectSignal({ ...login, text: 'Sign in' })).toBeNull();
    // the same words on screen still stop the run, and the message quotes them for the member
    expect(detectSignal({ ...login, text: 'Sign in. Your account has been locked. Call us.' })).toEqual({ signal: 'RESTRICTED', evidence: 'the page says "Sign in. Your account has been locked. Call us."' });
    expect(detectSignal({ ...login, html: `${login.html}<p>Your account has been locked</p>` })?.signal).toBe('RESTRICTED');
    expect(detectSignal({ ...login, status: 403 })).toEqual({ signal: 'ACCESS_DENIED', evidence: 'HTTP 403' });
    // a CAPTCHA is a widget: its markup counts, but a script that merely names it does not
    expect(detectSignal({ ...login, html: '<div class="g-recaptcha" data-sitekey="k"></div>' })?.signal).toBe('CAPTCHA');
    expect(detectSignal({ ...login, html: '<script>loadIf("g-recaptcha")</script>' })).toBeNull();
    // a real browser says whether the CAPTCHA is on screen: an invisible one (Alaska's sign-in page) does not count
    expect(detectSignal({ ...login, html: '<div class="ulp-captcha-container"></div>', captcha: false })).toBeNull();
    expect(detectSignal({ ...login, html: '<div class="ulp-captcha-container"></div>', captcha: true })?.signal).toBe('CAPTCHA');
    expect(detectSignal({ ...login, html: '', captcha: true })?.signal).toBe('CAPTCHA');
  });

  it('identity checks count as MFA, however they are worded', () => {
    const p = (text: string) => detectSignal({ url: 'https://x.test/verify', status: 200, html: '', text })?.signal ?? null;
    for (const t of ['Verify your identity', "Confirm it's you", 'Confirm it’s really you', 'We need to verify your identity. Where should we send a code?', 'Enter the security code', 'Two-factor authentication'])
      expect(p(t)).toBe('MFA_REQUIRED');
    expect(p('Your identity is protected by encryption')).toBeNull();
    expect(p('Welcome back, you are signed in')).toBeNull();
  });
});

describe('framework pieces', () => {
  it('registry refuses duplicates and anything not read-only', () => {
    const reg = new ConnectorRegistry();
    const c = engine();
    reg.register(c);
    expect(reg.get('FIXTURE', 'AGENT')).toBe(c);
    expect(reg.get('FIXTURE', 'API')).toBeNull();
    expect(() => reg.register(c)).toThrow(/twice/);
    expect(() => reg.register({ meta: { ...c.meta, provider: 'X', readOnly: false } } as never)).toThrow(/read-only/);
    expect(reg.list()).toHaveLength(1);
  });
  it('HTTP statuses map to signals; no redirects; size cap', async () => {
    expect([signalForStatus(200), signalForStatus(429)?.signal, signalForStatus(401)?.signal, signalForStatus(403)?.signal, signalForStatus(423)?.signal, signalForStatus(503)?.signal, signalForStatus(404)?.signal]).toEqual([null, 'THROTTLED', 'SESSION_EXPIRED', 'ACCESS_DENIED', 'RESTRICTED', 'UNAVAILABLE', 'UNAVAILABLE']);
    await signal(requestJson((async () => { throw new Error('x'); }) as unknown as typeof fetch, 'http://x.test/'), 'UNAVAILABLE');
    await signal(requestJson((async () => new Response(null, { status: 302 })) as unknown as typeof fetch, 'http://x.test/'), 'UNAVAILABLE');
    await expect(requestJson((async () => new Response('x', { status: 200, headers: { 'content-length': String(9e6) } })) as unknown as typeof fetch, 'http://x.test/')).rejects.toThrow(/too large/);
    expect(await requestJson((async () => new Response('{"a":1}', { status: 200 })) as unknown as typeof fetch, 'http://x.test/')).toEqual({ a: 1 });
  });
  it('OAuth: PKCE, read-only scopes only', () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier).not.toBe(challenge);
    const u = new URL(authorizeUrl({ authorizeUrl: 'https://p.test/a', tokenUrl: 'https://p.test/t', clientId: 'c', scopes: ['read'] }, 's', challenge, 'https://me/cb'));
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    for (const bad of ['https://mail.google.com/', 'Mail.ReadWrite', 'gmail.modify', 'Mail.Send', 'offers.write']) expect(() => assertReadOnlyScopes([bad])).toThrow(/read-only/);
    expect(() => assertReadOnlyScopes(['https://www.googleapis.com/auth/gmail.readonly', 'Mail.Read', 'offline_access'])).not.toThrow();
  });
  it('mailbox connectors: read-only scopes, the service parser, validation', async () => {
    const parser = { senderDomains: () => ['bank.test'], normalize: jest.fn(() => []) };
    const g = gmailConnector('id', 's', parser, ['CARD']);
    const o = outlookConnector('id', 's', parser, ['CARD']);
    expect(authorizeUrl(g.oauth, 's', 'c', 'https://x/cb')).toContain('gmail.readonly');
    expect(authorizeUrl(o.oauth, 's', 'c', 'https://x/cb')).toContain('Mail.Read');
    const v = validateEmail([emailRecord('a.test', 's', 't', new Date()), { kind: 'X', data: {}, observedAt: new Date() }, emailRecord('a.test', 's', 'x'.repeat(200_001), new Date())]);
    expect(v.rejected.map((r) => r.reason)).toEqual(['not an email record', 'message too large']);
    const ctx = testContext();
    ctx.vaultRefs.session = (await ctx.vault.put('t1', 'session', JSON.stringify({ accessToken: 'at', expiresAt: new Date(Date.now() + 3600e3).toISOString() }))).ref;
    const source = { list: jest.fn(async () => [{ id: 'm', fromDomain: 'bank.test', subject: 's', text: 't', receivedAt: new Date() }]) };
    (g as unknown as { source: unknown }).source = source;
    await g.authenticate(ctx, 'SESSION');
    const raw = await g.sync(ctx, null);
    expect(source.list).toHaveBeenCalledWith('at', expect.any(Date), ['bank.test'], 50);
    g.normalize(g.validate(raw).ok);
    expect(parser.normalize).toHaveBeenCalled();
    await expect(g.sync(testContext(), null)).rejects.toThrow(/authenticate/);
  });
  it('Gmail prefers the plain-text part; Graph strips HTML; both keep to the sender domains', async () => {
    const b64 = (s: string) => Buffer.from(s).toString('base64url');
    const gm = (async (url: string) => {
      if (url.includes('/messages?')) return new Response(JSON.stringify({ messages: [{ id: 'a' }, { id: 'b' }] }), { status: 200 });
      if (url.endsWith('/a?format=full')) return new Response(JSON.stringify({ id: 'a', internalDate: '1764000000000', payload: { headers: [{ name: 'From', value: 'Bank <x@mail.bank.test>' }, { name: 'Subject', value: 'Hi' }], mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: { data: b64('<p>html</p>') } }, { mimeType: 'text/plain', body: { data: b64('plain text') } }] } }), { status: 200 });
      return new Response(JSON.stringify({ id: 'b', payload: { headers: [{ name: 'From', value: 'x@evil.test' }], mimeType: 'text/html', body: { data: b64('<b>hi</b>') } } }), { status: 200 });
    }) as unknown as typeof fetch;
    const g = await new GmailSource(gm).list('t', new Date('2026-01-01'), ['bank.test'], 10);
    expect(g).toHaveLength(1);
    expect(g[0].text).toBe('plain text');
    const html = (async (url: string) => (url.includes('/messages?') ? new Response(JSON.stringify({ messages: [{ id: 'c' }] }), { status: 200 }) : new Response(JSON.stringify({ id: 'c', payload: { headers: [{ name: 'From', value: 'x@bank.test' }], mimeType: 'text/html', body: { data: b64('<p>only html</p>') } } }), { status: 200 }))) as unknown as typeof fetch;
    expect((await new GmailSource(html).list('t', new Date(), ['bank.test'], 10))[0].text.trim()).toBe('only html');
    const gr = (async () => new Response(JSON.stringify({ value: [{ id: '1', subject: 'S', receivedDateTime: '2026-11-01T00:00:00Z', from: { emailAddress: { address: 'n@e.bank.test' } }, body: { contentType: 'html', content: '<p>Credit applied</p><style>x{}</style>' } }, { id: '2', from: { emailAddress: { address: 'x@other.test' } }, body: { contentType: 'text', content: 'no' } }] }), { status: 200 })) as unknown as typeof fetch;
    const r = await new GraphSource(gr).list('t', new Date('2026-01-01'), ['bank.test'], 10);
    expect(r).toHaveLength(1);
    expect(r[0].text.trim()).toBe('Credit applied');
  });
});
