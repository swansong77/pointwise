import type { INestApplication } from '@nestjs/common';
import { MailService } from '../../src/jobs/mail.service';
import { PrismaService } from '../../src/common/prisma.service';
import { sha256 } from '../../src/auth/auth.service';
import { api, bearer, createApp, login, makeTestGoogleIdToken, register, uniqueEmail } from './helpers';

/** Security phase 2 (M-2): email confirmation, the Google/Apple linking rule, closed sign-up, and the administrator's override. */
const V = '/api/v1';
const SECRET = process.env.INTERNAL_API_SECRET as string;
let app: INestApplication;
let prisma: PrismaService;
let sent: Array<{ to: string; text: string }>;
const env = { MAIL_DISABLED: process.env.MAIL_DISABLED, PUBLIC_SIGNUP: process.env.PUBLIC_SIGNUP };

beforeAll(async () => {
  app = await createApp();
  prisma = app.get(PrismaService);
  // capture outgoing mail instead of sending it
  jest.spyOn(app.get(MailService), 'send').mockImplementation(async (to: string, _s: string, text: string) => {
    sent.push({ to, text });
    return true;
  });
});
beforeEach(() => {
  sent = [];
  process.env.MAIL_DISABLED = 'false';
  delete process.env.PUBLIC_SIGNUP;
});
afterAll(async () => {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await app.close();
});

const tokenFrom = (text: string) => /verify-email\?token=([\w-]+)/.exec(text)![1];
const oauth = (email: string, id = `g-${Date.now()}-${Math.random()}`) =>
  api(app).post(`${V}/auth/oauth`).set('x-internal-secret', SECRET).send({ provider: 'google', providerAccountId: id, email, name: 'G', idToken: makeTestGoogleIdToken(id, email) });

describe('email confirmation', () => {
  it('sign-up sends a link; opening it confirms the address once; only a hash is stored', async () => {
    const { email, userId, token } = await register(app);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(email);
    const link = tokenFrom(sent[0].text);
    const row = await prisma.emailVerificationToken.findFirstOrThrow({ where: { userId } });
    expect(row.tokenHash).toBe(sha256(link));
    expect(JSON.stringify(row)).not.toContain(link);

    expect((await api(app).get(`${V}/me`).set(bearer(token)).expect(200)).body.emailVerified).toBeNull();
    await api(app).post(`${V}/auth/verify-email`).send({ token: link }).expect(200, { email });
    expect((await api(app).get(`${V}/me`).set(bearer(token)).expect(200)).body.emailVerified).toBeTruthy();
    await api(app).post(`${V}/auth/verify-email`).send({ token: link }).expect(400);
  });

  it('a new link retires the old one, and a second request within a minute is refused', async () => {
    const { userId, token } = await register(app);
    const first = tokenFrom(sent[0].text);
    // pretend the sign-up email went out two minutes ago
    await prisma.emailVerificationToken.updateMany({ where: { userId }, data: { createdAt: new Date(Date.now() - 120_000) } });
    await api(app).post(`${V}/me/email/confirm`).set(bearer(token)).expect(200, { status: 'SENT' });
    const second = tokenFrom(sent[1].text);
    const again = await api(app).post(`${V}/me/email/confirm`).set(bearer(token)).expect(429);
    expect(Number(again.headers['retry-after'])).toBeGreaterThan(0);
    await api(app).post(`${V}/auth/verify-email`).send({ token: first }).expect(400);
    await api(app).post(`${V}/auth/verify-email`).send({ token: second }).expect(200);
    await api(app).post(`${V}/me/email/confirm`).set(bearer(token)).expect(200, { status: 'ALREADY_CONFIRMED' });
  });

  it('an expired or made-up link does nothing', async () => {
    const { userId } = await register(app);
    const link = tokenFrom(sent[0].text);
    await prisma.emailVerificationToken.updateMany({ where: { userId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await api(app).post(`${V}/auth/verify-email`).send({ token: link }).expect(400);
    await api(app).post(`${V}/auth/verify-email`).send({ token: 'x'.repeat(43) }).expect(400);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).emailVerified).toBeNull();
  });

  it('without mail on the server, sign-up works, nothing is sent, and the page is told why', async () => {
    process.env.MAIL_DISABLED = 'true';
    const { token } = await register(app);
    expect(sent).toHaveLength(0);
    await api(app).post(`${V}/me/email/confirm`).set(bearer(token)).expect(200, { status: 'MAIL_OFF' });
    expect((await api(app).get(`${V}/auth/options`).expect(200)).body).toEqual({ signupOpen: true, mailEnabled: false });
  });
});

describe('Google/Apple sign-in and existing accounts (M-2)', () => {
  it('is refused for an unconfirmed account with the same email, and allowed once the address is confirmed', async () => {
    const { email, userId } = await register(app);
    const res = await oauth(email);
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('not confirmed');
    expect(await prisma.oAuthAccount.count({ where: { userId } })).toBe(0);

    await api(app).post(`${V}/auth/verify-email`).send({ token: tokenFrom(sent[0].text) }).expect(200);
    const ok = await oauth(email).expect(200);
    expect(ok.body.user.id).toBe(userId);
    expect(await prisma.oAuthAccount.count({ where: { userId } })).toBe(1);
  });

  it('creates a new confirmed account when sign-up is open', async () => {
    const email = uniqueEmail('google');
    const res = await oauth(email).expect(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: res.body.user.id } })).emailVerified).toBeTruthy();
  });
});

describe('closed sign-up (PUBLIC_SIGNUP=false)', () => {
  it('closes the sign-up endpoint and Google/Apple account creation, but keeps existing sign-ins and the server path', async () => {
    const before = await register(app); // made while open
    const linkedId = `g-linked-${Date.now()}`;
    const linkedEmail = uniqueEmail('linked');
    await oauth(linkedEmail, linkedId).expect(200);

    process.env.PUBLIC_SIGNUP = 'false';
    expect((await api(app).get(`${V}/auth/options`).expect(200)).body.signupOpen).toBe(false);
    const closed = await api(app).post(`${V}/auth/register`).send({ email: uniqueEmail(), password: 'integration-pass-1' }).expect(403);
    expect(closed.body.message).toContain('Sign-up is closed');
    await api(app).post(`${V}/auth/register`).set('x-internal-secret', 'not-the-secret').send({ email: uniqueEmail(), password: 'integration-pass-1' }).expect(403);
    await oauth(uniqueEmail('newcomer')).expect(403);

    // what still works: password sign-in, an already-linked Google sign-in, and the server's own path (deploy/make-admin.sh)
    await login(app, before.email, 'integration-pass-1');
    await oauth(linkedEmail, linkedId).expect(200);
    const email = uniqueEmail('made-by-admin');
    const made = await api(app).post(`${V}/auth/register`).set('x-internal-secret', SECRET).send({ email, password: 'integration-pass-1' }).expect(201);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: made.body.user.id } })).emailVerified).toBeTruthy();
    expect(sent.filter((m) => m.to === email)).toHaveLength(0);
  });
});

describe('administrator override for servers without mail', () => {
  it('an administrator can mark an address confirmed (audited); a member cannot', async () => {
    process.env.MAIL_DISABLED = 'true';
    const u = await register(app);
    await api(app).post(`${V}/admin/users/${u.userId}/confirm-email`).set(bearer(u.token)).expect(403);
    const admin = await login(app, 'admin@pointwise.local', 'Admin12345!');
    const res = await api(app).post(`${V}/admin/users/${u.userId}/confirm-email`).set(bearer(admin)).expect(200);
    expect(res.body.emailVerified).toBeTruthy();
    const list = await api(app).get(`${V}/admin/users?q=${encodeURIComponent(u.email)}`).set(bearer(admin)).expect(200);
    expect(list.body.items[0].emailVerified).toBeTruthy();
    expect(await prisma.auditLog.count({ where: { entityId: u.userId, action: 'confirm_email' } })).toBe(1);
    // doing it again changes nothing and is not audited twice
    await api(app).post(`${V}/admin/users/${u.userId}/confirm-email`).set(bearer(admin)).expect(200);
    expect(await prisma.auditLog.count({ where: { entityId: u.userId, action: 'confirm_email' } })).toBe(1);
  });
});
