import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/common/prisma.service';
import { hotp, stepAt } from '../../src/domain/totp';
import { api, bearer, createApp, login, register } from './helpers';

/** Security phase 4 (M-4): two-step sign-in with an authenticator app, against the real Postgres and Redis. */
const V = '/api/v1';
let app: INestApplication;
let prisma: PrismaService;

beforeAll(async () => {
  app = await createApp();
  prisma = app.get(PrismaService);
});
afterAll(async () => {
  await app.close();
});

const codeAt = (secret: string, d = 0) => hotp(secret, stepAt(Date.now()) + d);
const pw = (email: string, password = 'integration-pass-1') => api(app).post(`${V}/auth/login`).send({ email, password });
const mfa = (mfaToken: string, code: string) => api(app).post(`${V}/auth/login/mfa`).send({ mfaToken, code });

/** A new account with two-step on; returns its secret and recovery codes. */
async function withTwoStep() {
  const u = await register(app);
  const setup = await api(app).post(`${V}/me/two-factor/setup`).set(bearer(u.token)).expect(200);
  const secret = setup.body.secret as string;
  expect(setup.body.uri).toContain(`secret=${secret}`);
  const on = await api(app).post(`${V}/me/two-factor/enable`).set(bearer(u.token)).send({ code: codeAt(secret) }).expect(200);
  return { ...u, secret, recovery: on.body.recoveryCodes as string[] };
}

describe('two-step sign-in', () => {
  it('setup stores the secret encrypted and nothing changes until a code confirms it', async () => {
    const u = await register(app);
    const setup = await api(app).post(`${V}/me/two-factor/setup`).set(bearer(u.token)).expect(200);
    const row = await prisma.twoFactor.findUniqueOrThrow({ where: { userId: u.userId } });
    expect(row.secretEnc.startsWith('v1.')).toBe(true);
    expect(row.secretEnc).not.toContain(setup.body.secret);
    expect(row.enabledAt).toBeNull();
    expect((await api(app).get(`${V}/me/two-factor`).set(bearer(u.token)).expect(200)).body).toEqual({ enabled: false, pending: true, recoveryCodesLeft: 0 });
    // still signs in with the password alone
    expect((await pw(u.email).expect(200)).body.accessToken).toBeTruthy();
    await api(app).post(`${V}/me/two-factor/enable`).set(bearer(u.token)).send({ code: '000000' }).expect(400);
    await api(app).post(`${V}/me/two-factor/cancel`).set(bearer(u.token)).expect(204);
    expect(await prisma.twoFactor.count({ where: { userId: u.userId } })).toBe(0);
  });

  it('once on, a password gives only a ticket; the ticket and a code give the session; a code works once', async () => {
    const u = await withTwoStep();
    const first = await pw(u.email).expect(200);
    expect(first.body).toEqual({ mfaRequired: true, mfaToken: expect.any(String) });
    expect(first.body.accessToken).toBeUndefined();
    // the ticket is not an access token
    await api(app).get(`${V}/me`).set(bearer(first.body.mfaToken)).expect(401);

    const code = codeAt(u.secret, 1); // the enable call used the current step
    const ok = await mfa(first.body.mfaToken, code).expect(200);
    await api(app).get(`${V}/me`).set(bearer(ok.body.accessToken)).expect(200);
    // the same code again is refused, even with a fresh ticket
    const again = await pw(u.email).expect(200);
    expect((await mfa(again.body.mfaToken, code)).status).toBe(401);
  });

  it('a recovery code signs in once; the count goes down', async () => {
    const u = await withTwoStep();
    expect(u.recovery).toHaveLength(10);
    const t1 = (await pw(u.email)).body.mfaToken;
    await mfa(t1, u.recovery[0].toUpperCase()).expect(200);
    const t2 = (await pw(u.email)).body.mfaToken;
    await mfa(t2, u.recovery[0]).expect(401);
    const token = await (async () => (await mfa((await pw(u.email)).body.mfaToken, u.recovery[1]).expect(200)).body.accessToken as string)();
    expect((await api(app).get(`${V}/me/two-factor`).set(bearer(token)).expect(200)).body).toEqual({ enabled: true, pending: false, recoveryCodesLeft: 8 });
    expect(await prisma.auditLog.count({ where: { actorId: u.userId, action: 'auth.2fa.recovery-code-used' } })).toBe(2);
  });

  it('wrong codes count towards the per-account wait', async () => {
    const u = await withTwoStep();
    const t = (await pw(u.email)).body.mfaToken;
    // the correct password above did not clear anything; five wrong codes start the wait
    for (let i = 0; i < 5; i++) expect((await mfa(t, '000000')).status).toBe(401);
    const blocked = await mfa(t, codeAt(u.secret, 1));
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBe('1');
  });

  it('turning off needs a code and tells the person; recovery codes can be renewed', async () => {
    const u = await withTwoStep();
    const token = (await mfa((await pw(u.email)).body.mfaToken, codeAt(u.secret, 1)).expect(200)).body.accessToken as string;
    const renewed = await api(app).post(`${V}/me/two-factor/recovery-codes`).set(bearer(token)).send({ code: u.recovery[0] }).expect(200);
    expect(renewed.body.recoveryCodes).toHaveLength(10);
    expect(renewed.body.recoveryCodes).not.toContain(u.recovery[1]);
    await api(app).post(`${V}/me/two-factor/disable`).set(bearer(token)).send({ code: '000000' }).expect(400);
    await api(app).post(`${V}/me/two-factor/disable`).set(bearer(token)).send({ code: renewed.body.recoveryCodes[0] }).expect(204);
    expect(await prisma.twoFactor.count({ where: { userId: u.userId } })).toBe(0);
    expect(await prisma.recoveryCode.count({ where: { userId: u.userId } })).toBe(0);
    expect(await prisma.notification.count({ where: { userId: u.userId, title: 'Two-step sign-in was turned off' } })).toBe(1);
    expect((await pw(u.email).expect(200)).body.accessToken).toBeTruthy();
  });

  it('a signed-in session cannot guess codes to turn two-step off: wrong codes start the per-account wait', async () => {
    const u = await withTwoStep();
    const token = (await mfa((await pw(u.email)).body.mfaToken, codeAt(u.secret, 1)).expect(200)).body.accessToken as string;
    for (let i = 0; i < 5; i++) await api(app).post(`${V}/me/two-factor/disable`).set(bearer(token)).send({ code: '000000' }).expect(400);
    const res = await api(app).post(`${V}/me/two-factor/disable`).set(bearer(token)).send({ code: u.recovery[0] });
    expect(res.status).toBe(429);
    expect(await prisma.twoFactor.count({ where: { userId: u.userId } })).toBe(1);
  });

  it('the administrator can reset it (audited, the person is told); others cannot', async () => {
    const u = await withTwoStep();
    const other = await register(app);
    await api(app).post(`${V}/admin/users/${u.userId}/two-factor/reset`).set(bearer(other.token)).expect(403);
    const admin = await login(app, 'admin@pointwise.local', 'Admin12345!');
    const list = await api(app).get(`${V}/admin/users?q=${encodeURIComponent(u.email)}`).set(bearer(admin)).expect(200);
    expect(list.body.items[0].twoFactor.enabledAt).toBeTruthy();
    await api(app).post(`${V}/admin/users/${u.userId}/two-factor/reset`).set(bearer(admin)).expect(204);
    expect((await pw(u.email).expect(200)).body.accessToken).toBeTruthy();
    expect(await prisma.auditLog.count({ where: { entityId: u.userId, action: 'auth.2fa.reset-by-admin' } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: u.userId, title: 'Two-step sign-in was reset' } })).toBe(1);
  });
});
