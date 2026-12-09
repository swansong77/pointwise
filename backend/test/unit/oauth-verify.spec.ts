import { UnauthorizedException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { generateKeyPairSync, JsonWebKey, sign as cryptoSign } from 'crypto';
import { OAuthVerifierService } from '../../src/auth/oauth-verify';
import { configMock } from './prisma-mock';

const b64u = (v: Buffer | object) =>
  Buffer.from(Buffer.isBuffer(v) ? v : JSON.stringify(v)).toString('base64url');

function signJwt(payload: Record<string, unknown>, privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'], kid = 'k1', alg = 'RS256'): string {
  const head = b64u({ alg, typ: 'JWT', kid });
  const body = b64u(payload);
  const sig = cryptoSign('sha256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}

describe('OAuthVerifierService', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...(publicKey.export({ format: 'jwk' }) as JsonWebKey), kid: 'k1', alg: 'RS256', use: 'sig' };
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const now = Math.floor(Date.now() / 1000);

  const makeSvc = (env: Record<string, string> = { GOOGLE_CLIENT_ID: 'g-client', APPLE_ID: 'a-client' }, fetcher?: jest.Mock) => {
    const fn = fetcher ?? jest.fn().mockResolvedValue({ keys: [jwk], maxAgeSec: 300 });
    return { svc: new OAuthVerifierService(configMock(env) as never, fn), fn };
  };

  it('verifies valid Google and Apple RS256 id_tokens', async () => {
    const { svc } = makeSvc();
    const gToken = signJwt({ iss: 'https://accounts.google.com', aud: 'g-client', sub: 'g-123', email: 'User@Example.com', email_verified: true, exp: now + 300 }, privateKey);
    const gClaims = await svc.verify('google', gToken, { sub: 'g-123', email: 'user@example.com' }, now);
    expect(gClaims.sub).toBe('g-123');
    expect(gClaims.email).toBe('user@example.com');

    const aToken = signJwt({ iss: 'https://appleid.apple.com', aud: 'a-client', sub: 'a-456', email: 'apple@example.com', email_verified: 'true', exp: now + 300 }, privateKey);
    const aClaims = await svc.verify('apple', aToken, { sub: 'a-456', email: 'apple@example.com' }, now);
    expect(aClaims.sub).toBe('a-456');
  });

  it('rejects missing client ID configuration', async () => {
    const { svc } = makeSvc({});
    const token = signJwt({ iss: 'https://accounts.google.com', aud: 'g-client', sub: 'g-1', email: 'a@b.co', email_verified: true, exp: now + 60 }, privateKey);
    await expect(svc.verify('google', token, { sub: 'g-1', email: 'a@b.co' }, now)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects invalid signature, wrong audience, wrong issuer, expired token, unverified email, and sub/email mismatch', async () => {
    const { svc } = makeSvc();
    const base = { iss: 'https://accounts.google.com', aud: 'g-client', sub: 'g-1', email: 'a@b.co', email_verified: true, exp: now + 60 };
    const expectFail = (payload: Record<string, unknown>, key = privateKey) =>
      expect(svc.verify('google', signJwt(payload, key), { sub: 'g-1', email: 'a@b.co' }, now)).rejects.toBeInstanceOf(UnauthorizedException);

    await expectFail(base, other.privateKey);
    await expectFail({ ...base, aud: 'evil-client' });
    await expectFail({ ...base, iss: 'https://evil.example.com' });
    await expectFail({ ...base, exp: now - 60 });
    await expectFail({ ...base, email_verified: false });
    await expectFail({ ...base, sub: 'g-other' });
    await expectFail({ ...base, email: 'other@b.co' });
    await expect(svc.verify('google', 'not.a.jwt', { sub: 'g-1', email: 'a@b.co' }, now)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refreshes JWKS cache when an unknown kid is presented', async () => {
    const k2 = { ...(other.publicKey.export({ format: 'jwk' }) as JsonWebKey), kid: 'k2', alg: 'RS256', use: 'sig' };
    const fn = jest
      .fn()
      .mockResolvedValueOnce({ keys: [jwk], maxAgeSec: 300 })
      .mockResolvedValueOnce({ keys: [jwk, k2], maxAgeSec: 300 });
    const { svc } = makeSvc({ GOOGLE_CLIENT_ID: 'g-client' }, fn);
    const rotated = signJwt({ iss: 'https://accounts.google.com', aud: 'g-client', sub: 'g-1', email: 'a@b.co', email_verified: true, exp: now + 60 }, other.privateKey, 'k2');
    const claims = await svc.verify('google', rotated, { sub: 'g-1', email: 'a@b.co' }, now);
    expect(claims.sub).toBe('g-1');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('instantiates cleanly via NestJS DI with optional JWKS fetcher omitted', async () => {
    const mod = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true })],
      providers: [OAuthVerifierService],
    }).compile();
    const resolved = mod.get(OAuthVerifierService);
    expect(resolved).toBeInstanceOf(OAuthVerifierService);
  });
});
