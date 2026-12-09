import type { INestApplication } from '@nestjs/common';
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { encryptSecret } from '../../src/common/crypto';
import { PrismaService } from '../../src/common/prisma.service';
import { api, bearer, createApp, register } from './helpers';

/**
 * Security phase 5 (M-4): passkeys, end to end against the real Postgres, with a small software authenticator (P-256 / ES256,
 * "none" attestation) standing in for a phone or laptop. Origin and RP ID are the defaults from APP_URL (http://localhost:3000).
 */
const V = '/api/v1';
const ORIGIN = 'http://localhost:3000';
const RP_ID = 'localhost';
let app: INestApplication;
let prisma: PrismaService;

beforeAll(async () => {
  app = await createApp();
  prisma = app.get(PrismaService);
});
afterAll(async () => {
  await app.close();
});

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64url');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest();
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};

/** A software authenticator holding one passkey. */
class Authenticator {
  readonly credId = randomBytes(16);
  private readonly key: { privateKey: KeyObject; publicKey: KeyObject } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  private counter = 0;
  userHandle = '';

  private cose(): Uint8Array {
    const jwk = this.key.publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    return isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x, 'base64url')],
        [-3, Buffer.from(jwk.y, 'base64url')],
      ]),
    );
  }

  create(options: { challenge: string; user: { id: string } }, origin = ORIGIN, rpId = RP_ID) {
    this.userHandle = options.user.id;
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin, crossOrigin: false }));
    const credLen = Buffer.alloc(2);
    credLen.writeUInt16BE(this.credId.length);
    // flags: user present, user verified, attested credential data
    const authData = Buffer.concat([sha256(rpId), Buffer.from([0x45]), u32(0), Buffer.alloc(16), credLen, this.credId, Buffer.from(this.cose())]);
    const attestation = isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]]) as never);
    return {
      id: b64u(this.credId),
      rawId: b64u(this.credId),
      type: 'public-key',
      response: { clientDataJSON: b64u(clientData), attestationObject: b64u(attestation), transports: ['internal'] },
      clientExtensionResults: {},
    };
  }

  get(options: { challenge: string }, { origin = ORIGIN, uv = true, userHandle = this.userHandle } = {}) {
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin, crossOrigin: false }));
    this.counter += 1;
    const authData = Buffer.concat([sha256(RP_ID), Buffer.from([uv ? 0x05 : 0x01]), u32(this.counter)]);
    const signature = sign('sha256', Buffer.concat([authData, sha256(clientData)]), this.key.privateKey);
    return {
      id: b64u(this.credId),
      rawId: b64u(this.credId),
      type: 'public-key',
      response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(signature), userHandle },
      clientExtensionResults: {},
    };
  }
}

async function addPasskey(token: string, auth = new Authenticator(), name?: string) {
  const o = (await api(app).post(`${V}/me/passkeys/options`).set(bearer(token)).expect(200)).body;
  expect(o.options.rp.id).toBe(RP_ID);
  expect(o.options.authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' });
  const res = await api(app).post(`${V}/me/passkeys`).set(bearer(token)).send({ challengeId: o.challengeId, response: auth.create(o.options), name });
  return { res, auth };
}
const loginOptions = async () => (await api(app).post(`${V}/auth/passkey/options`).expect(200)).body as { challengeId: string; options: { challenge: string } };

describe('passkeys', () => {
  it('adds a passkey (only the public key is stored), then signs in with it, with no password and no app code', async () => {
    const u = await register(app);
    const { res, auth } = await addPasskey(u.token, undefined, 'Laptop');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'Laptop', deviceType: 'singleDevice' });
    const row = await prisma.passkey.findFirstOrThrow({ where: { userId: u.userId } });
    expect(row.credentialId).toBe(b64u(auth.credId));
    expect(row.publicKey.length).toBeGreaterThan(60);
    expect(await prisma.notification.count({ where: { userId: u.userId, title: 'A passkey was added' } })).toBe(1);

    const o = await loginOptions();
    const signed = await api(app).post(`${V}/auth/passkey`).send({ challengeId: o.challengeId, response: auth.get(o.options) }).expect(200);
    expect(signed.body.user.id).toBe(u.userId);
    await api(app).get(`${V}/me`).set(bearer(signed.body.accessToken)).expect(200);
    expect((await prisma.passkey.findFirstOrThrow({ where: { userId: u.userId } })).counter).toBe(1);
  });

  it('a challenge works once; a reply for another origin, without user verification, or for another account is refused', async () => {
    const u = await register(app);
    const { auth } = await addPasskey(u.token);
    const o = await loginOptions();
    const reply = auth.get(o.options);
    await api(app).post(`${V}/auth/passkey`).send({ challengeId: o.challengeId, response: reply }).expect(200);
    await api(app).post(`${V}/auth/passkey`).send({ challengeId: o.challengeId, response: reply }).expect(401);

    for (const bad of [{ origin: 'https://evil.example' }, { uv: false }, { userHandle: b64u(Buffer.from('someone-else')) }]) {
      const c = await loginOptions();
      const r = await api(app).post(`${V}/auth/passkey`).send({ challengeId: c.challengeId, response: auth.get(c.options, bad) });
      expect(r.status).toBe(401);
      expect(r.body.message).toBe('That passkey did not work. Try again, or sign in with your password.');
    }
  });

  it('an unknown passkey, an expired challenge, or a registration challenge used to sign in is refused', async () => {
    const u = await register(app);
    const stranger = new Authenticator();
    stranger.userHandle = b64u(Buffer.from(u.userId));
    const o = await loginOptions();
    await api(app).post(`${V}/auth/passkey`).send({ challengeId: o.challengeId, response: stranger.get(o.options) }).expect(401);

    const { auth } = await addPasskey(u.token);
    const late = await loginOptions();
    await prisma.authChallenge.update({ where: { id: late.challengeId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await api(app).post(`${V}/auth/passkey`).send({ challengeId: late.challengeId, response: auth.get(late.options) }).expect(401);

    const reg = (await api(app).post(`${V}/me/passkeys/options`).set(bearer(u.token)).expect(200)).body;
    await api(app).post(`${V}/auth/passkey`).send({ challengeId: reg.challengeId, response: auth.get(reg.options) }).expect(401);
  });

  it('a passkey for another site, or the same passkey twice, cannot be added; a registration challenge belongs to one account', async () => {
    const u = await register(app);
    const other = await register(app);
    const o = (await api(app).post(`${V}/me/passkeys/options`).set(bearer(u.token)).expect(200)).body;
    await api(app).post(`${V}/me/passkeys`).set(bearer(u.token)).send({ challengeId: o.challengeId, response: new Authenticator().create(o.options, 'https://evil.example') }).expect(400);

    const o2 = (await api(app).post(`${V}/me/passkeys/options`).set(bearer(u.token)).expect(200)).body;
    await api(app).post(`${V}/me/passkeys`).set(bearer(other.token)).send({ challengeId: o2.challengeId, response: new Authenticator().create(o2.options) }).expect(400);

    const { auth } = await addPasskey(u.token);
    const again = (await api(app).post(`${V}/me/passkeys/options`).set(bearer(u.token)).expect(200)).body;
    expect(again.options.excludeCredentials.map((c: { id: string }) => c.id)).toContain(b64u(auth.credId));
  });

  it('lists, renames and removes only the owner’s passkeys; a removed passkey no longer signs in', async () => {
    const u = await register(app);
    const other = await register(app);
    const { res, auth } = await addPasskey(u.token);
    const id = res.body.id as string;
    expect((await api(app).get(`${V}/me/passkeys`).set(bearer(u.token)).expect(200)).body.map((p: { id: string }) => p.id)).toEqual([id]);
    expect((await api(app).get(`${V}/me/passkeys`).set(bearer(other.token)).expect(200)).body).toEqual([]);
    await api(app).patch(`${V}/me/passkeys/${id}`).set(bearer(other.token)).send({ name: 'x' }).expect(404);
    await api(app).delete(`${V}/me/passkeys/${id}`).set(bearer(other.token)).expect(404);
    await api(app).patch(`${V}/me/passkeys/${id}`).set(bearer(u.token)).send({ name: 'Work laptop' }).expect(204);
    expect((await api(app).get(`${V}/me/passkeys`).set(bearer(u.token)).expect(200)).body[0].name).toBe('Work laptop');
    await api(app).delete(`${V}/me/passkeys/${id}`).set(bearer(u.token)).expect(204);
    expect(await prisma.auditLog.count({ where: { actorId: u.userId, action: { in: ['auth.passkey.added', 'auth.passkey.removed'] } } })).toBe(2);
    const o = await loginOptions();
    await api(app).post(`${V}/auth/passkey`).send({ challengeId: o.challengeId, response: auth.get(o.options) }).expect(401);
  });

  it('a passkey sign-in skips the authenticator-app step (the passkey already checked the person)', async () => {
    const u = await register(app);
    await prisma.twoFactor.create({ data: { userId: u.userId, secretEnc: encryptSecret('JBSWY3DPEHPK3PXP'), enabledAt: new Date() } });
    const { auth } = await addPasskey(u.token);
    const o = await loginOptions();
    const signed = await api(app).post(`${V}/auth/passkey`).send({ challengeId: o.challengeId, response: auth.get(o.options) }).expect(200);
    expect(signed.body.accessToken).toBeTruthy();
    expect(signed.body.mfaRequired).toBeUndefined();
  });
});
