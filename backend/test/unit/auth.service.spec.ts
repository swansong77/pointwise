import { ConflictException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { generateKeyPairSync, JsonWebKey, sign as cryptoSign } from 'crypto';
import { AuthService, sha256 } from '../../src/auth/auth.service';
import { OAuthVerifierService } from '../../src/auth/oauth-verify';
import { TooManySignInAttempts } from '../../src/auth/login-throttle.service';
import { configMock, createPrismaMock, PrismaMock } from './prisma-mock';

const oauthKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const oauthJwk = { ...(oauthKeys.publicKey.export({ format: 'jwk' }) as JsonWebKey), kid: 'test-k1', alg: 'RS256', use: 'sig' };
function makeGoogleIdToken(sub: string, email: string): string {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-k1' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', aud: 'g-test-client', sub, email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 300 })).toString('base64url');
  const sig = cryptoSign('sha256', Buffer.from(`${head}.${body}`), oauthKeys.privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}

describe('AuthService', () => {
  let prisma: PrismaMock;
  let mail: { send: jest.Mock };
  let throttle: { assertMayTry: jest.Mock; recordFailure: jest.Mock; clear: jest.Mock; notifyAt: number };
  let notifications: { notify: jest.Mock };
  let twoFactor: { isEnabled: jest.Mock; verify: jest.Mock };
  let svc: AuthService;
  const user = { id: 'u1', email: 'a@b.co', name: 'A', role: 'USER', passwordHash: '', deletedAt: null, emailVerified: null };

  beforeEach(async () => {
    prisma = createPrismaMock();
    mail = { send: jest.fn().mockResolvedValue(true) };
    throttle = { assertMayTry: jest.fn().mockResolvedValue(undefined), recordFailure: jest.fn().mockResolvedValue({ failures: 1, waitSec: 0 }), clear: jest.fn(), notifyAt: 10 };
    notifications = { notify: jest.fn().mockResolvedValue({}) };
    twoFactor = { isEnabled: jest.fn().mockResolvedValue(false), verify: jest.fn() };
    const cfg = configMock({ GOOGLE_CLIENT_ID: 'g-test-client' });
    const verifier = new OAuthVerifierService(cfg as never, jest.fn().mockResolvedValue({ keys: [oauthJwk], maxAgeSec: 300 }));
    svc = new AuthService(prisma as never, new JwtService({}), cfg as never, mail as never, throttle as never, notifications as never, twoFactor as never, {} as never, verifier);
    prisma.refreshToken.create.mockResolvedValue({});
    prisma.analyticsEvent.create.mockResolvedValue({});
    user.passwordHash = await argon2.hash('correct-horse-1', { type: argon2.argon2id });
  });

  describe('register', () => {
    it('creates user and returns tokens', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue(user);
      const res = await svc.register({ email: 'a@b.co', password: 'correct-horse-1', name: 'A' });
      expect(res.accessToken).toBeTruthy();
      expect(res.refreshToken.length).toBeGreaterThan(40);
      expect(res.user).toEqual({ id: 'u1', email: 'a@b.co', name: 'A', role: 'USER' });
      const data = prisma.user.create.mock.calls[0][0].data;
      expect(data.passwordHash).toMatch(/^\$argon2id\$/);
      expect(data.wallet).toEqual({ create: {} });
      expect(data.subscription.create.plan).toBe('FREE');
      // refresh token stored hashed, never plaintext
      expect(prisma.refreshToken.create.mock.calls[0][0].data.tokenHash).toBe(sha256(res.refreshToken));
    });
    it('rejects duplicate email', async () => {
      prisma.user.findUnique.mockResolvedValue(user);
      await expect(svc.register({ email: 'a@b.co', password: 'x' })).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('login', () => {
    it('accepts correct password', async () => {
      prisma.user.findUnique.mockResolvedValue(user);
      await expect(svc.login('a@b.co', 'correct-horse-1')).resolves.toHaveProperty('accessToken');
    });
    it('rejects wrong password, unknown user, deleted user and oauth-only user with the same error', async () => {
      prisma.user.findUnique.mockResolvedValueOnce(user);
      await expect(svc.login('a@b.co', 'nope')).rejects.toThrow('Invalid email or password');
      prisma.user.findUnique.mockResolvedValueOnce(null);
      await expect(svc.login('x@b.co', 'nope')).rejects.toThrow('Invalid email or password');
      prisma.user.findUnique.mockResolvedValueOnce({ ...user, deletedAt: new Date() });
      await expect(svc.login('a@b.co', 'correct-horse-1')).rejects.toThrow('Invalid email or password');
      prisma.user.findUnique.mockResolvedValueOnce({ ...user, passwordHash: null });
      await expect(svc.login('a@b.co', 'correct-horse-1')).rejects.toThrow('Invalid email or password');
      // every failure counts, known address or not
      expect(throttle.recordFailure).toHaveBeenCalledTimes(4);
    });
    it('a correct password ends the run of failures', async () => {
      prisma.user.findUnique.mockResolvedValue(user);
      await svc.login('a@b.co', 'correct-horse-1');
      expect(throttle.clear).toHaveBeenCalledWith('a@b.co');
      expect(throttle.recordFailure).not.toHaveBeenCalled();
    });
    it('while the account must wait, even the right password is refused without checking it', async () => {
      throttle.assertMayTry.mockRejectedValue(new TooManySignInAttempts(30));
      prisma.user.findUnique.mockResolvedValue(user);
      await expect(svc.login('a@b.co', 'correct-horse-1')).rejects.toBeInstanceOf(TooManySignInAttempts);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(throttle.clear).not.toHaveBeenCalled();
    });
    it('tells the owner once, when the run reaches the notice threshold, and not for unknown addresses', async () => {
      prisma.profile.findUnique.mockResolvedValue(null);
      prisma.auditLog.create.mockResolvedValue({});
      prisma.user.findUnique.mockResolvedValue(user);
      throttle.recordFailure.mockResolvedValueOnce({ failures: 9, waitSec: 16 });
      await expect(svc.login('a@b.co', 'nope')).rejects.toThrow('Invalid email or password');
      expect(notifications.notify).not.toHaveBeenCalled();
      throttle.recordFailure.mockResolvedValueOnce({ failures: 10, waitSec: 32 });
      await expect(svc.login('a@b.co', 'nope')).rejects.toThrow('Invalid email or password');
      expect(notifications.notify).toHaveBeenCalledWith('u1', 'SYSTEM', 'Repeated failed sign-ins', expect.stringContaining('10 times'), '/settings');
      throttle.recordFailure.mockResolvedValueOnce({ failures: 11, waitSec: 64 });
      await expect(svc.login('a@b.co', 'nope')).rejects.toThrow('Invalid email or password');
      expect(notifications.notify).toHaveBeenCalledTimes(1);
      prisma.user.findUnique.mockResolvedValueOnce(null);
      throttle.recordFailure.mockResolvedValueOnce({ failures: 10, waitSec: 32 });
      await expect(svc.login('nobody@b.co', 'nope')).rejects.toThrow('Invalid email or password');
      expect(notifications.notify).toHaveBeenCalledTimes(1);
    });
    it("a household member's notice points at their own view", async () => {
      prisma.profile.findUnique.mockResolvedValue({ id: 'p1' });
      prisma.auditLog.create.mockResolvedValue({});
      prisma.user.findUnique.mockResolvedValue(user);
      throttle.recordFailure.mockResolvedValueOnce({ failures: 10, waitSec: 32 });
      await expect(svc.login('a@b.co', 'nope')).rejects.toThrow('Invalid email or password');
      expect(notifications.notify.mock.calls[0][4]).toBe('/my');
    });
  });

  describe('refresh', () => {
    const stored = (over: Record<string, unknown> = {}) => ({
      id: 'rt1', userId: 'u1', familyId: 'fam', revokedAt: null, expiresAt: new Date(Date.now() + 60_000), user, ...over,
    });
    it('rotates the token', async () => {
      prisma.refreshToken.findUnique.mockResolvedValue(stored());
      prisma.refreshToken.update.mockResolvedValue({});
      const res = await svc.refresh('old-token-xxxxxxxxxxxxxxxxxxxx');
      expect(res.accessToken).toBeTruthy();
      expect(prisma.refreshToken.create.mock.calls[0][0].data.familyId).toBe('fam');
      expect(prisma.refreshToken.update.mock.calls[0][0].data.revokedAt).toBeInstanceOf(Date);
    });
    it('detects reuse, revokes the family, audits, and notifies the owner', async () => {
      prisma.refreshToken.findUnique.mockResolvedValue(stored({ revokedAt: new Date() }));
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 2 });
      prisma.auditLog.create.mockResolvedValue({});
      await expect(svc.refresh('reused')).rejects.toThrow('reuse');
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { familyId: 'fam', revokedAt: null } }));
      expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ actorId: 'u1', action: 'auth.refresh.reuse-detected' }) }));
      expect(notifications.notify).toHaveBeenCalledWith('u1', 'SYSTEM', expect.stringContaining('Suspicious'), expect.any(String), '/settings');
    });
    it('rejects unknown and expired tokens', async () => {
      prisma.refreshToken.findUnique.mockResolvedValueOnce(null);
      await expect(svc.refresh('unknown')).rejects.toBeInstanceOf(UnauthorizedException);
      prisma.refreshToken.findUnique.mockResolvedValueOnce(stored({ expiresAt: new Date(Date.now() - 1) }));
      await expect(svc.refresh('expired')).rejects.toThrow('expired');
    });
  });

  it('logout revokes family; unknown token is a no-op', async () => {
    prisma.refreshToken.findUnique.mockResolvedValueOnce({ familyId: 'fam' });
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    await svc.logout('t');
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledTimes(1);
    prisma.refreshToken.findUnique.mockResolvedValueOnce(null);
    await svc.logout('t2');
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledTimes(1);
  });

  describe('oauthExchange', () => {
    const dto = { provider: 'google' as const, providerAccountId: 'g-1', email: 'a@b.co', name: 'A', idToken: makeGoogleIdToken('g-1', 'a@b.co') };
    it('rejects a bad internal secret', async () => {
      await expect(svc.oauthExchange(dto, 'wrong')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(svc.oauthExchange(dto, undefined)).rejects.toBeInstanceOf(ForbiddenException);
    });
    it('rejects an invalid or mismatched idToken even with a valid internal secret', async () => {
      await expect(svc.oauthExchange({ ...dto, idToken: makeGoogleIdToken('other-sub', 'a@b.co') }, 'internal-secret-for-tests')).rejects.toBeInstanceOf(UnauthorizedException);
    });
    it('logs in an existing linked account', async () => {
      prisma.oAuthAccount.findUnique.mockResolvedValue({ user });
      await expect(svc.oauthExchange(dto, 'internal-secret-for-tests')).resolves.toHaveProperty('accessToken');
      expect(prisma.oAuthAccount.create).not.toHaveBeenCalled();
    });
    it('links to an existing account found by email only when that address is confirmed', async () => {
      prisma.oAuthAccount.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue({ ...user, emailVerified: new Date() });
      prisma.oAuthAccount.create.mockResolvedValue({});
      await svc.oauthExchange(dto, 'internal-secret-for-tests');
      expect(prisma.oAuthAccount.create).toHaveBeenCalledWith({ data: { userId: 'u1', provider: 'google', providerAccountId: 'g-1' } });
    });
    it('refuses to attach a Google sign-in to an unconfirmed account with the same email (M-2)', async () => {
      prisma.oAuthAccount.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue(user);
      await expect(svc.oauthExchange(dto, 'internal-secret-for-tests')).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.oAuthAccount.create).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
    it('creates a new, confirmed account when none exists and sign-up is open', async () => {
      prisma.oAuthAccount.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ ...user, emailVerified: new Date() });
      prisma.oAuthAccount.create.mockResolvedValue({});
      await svc.oauthExchange(dto, 'internal-secret-for-tests');
      expect(prisma.user.create.mock.calls[0][0].data.emailVerified).toBeInstanceOf(Date);
    });
    it('does not create accounts when sign-up is closed', async () => {
      process.env.PUBLIC_SIGNUP = 'false';
      try {
        prisma.oAuthAccount.findUnique.mockResolvedValue(null);
        prisma.user.findUnique.mockResolvedValue(null);
        await expect(svc.oauthExchange(dto, 'internal-secret-for-tests')).rejects.toBeInstanceOf(ForbiddenException);
        expect(prisma.user.create).not.toHaveBeenCalled();
        // an already-linked account still signs in
        prisma.oAuthAccount.findUnique.mockResolvedValue({ user });
        await expect(svc.oauthExchange(dto, 'internal-secret-for-tests')).resolves.toHaveProperty('accessToken');
      } finally {
        delete process.env.PUBLIC_SIGNUP;
      }
    });
    it('rejects deleted accounts', async () => {
      prisma.oAuthAccount.findUnique.mockResolvedValue({ user: { ...user, deletedAt: new Date() } });
      await expect(svc.oauthExchange(dto, 'internal-secret-for-tests')).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  describe('password reset', () => {
    it('forgotPassword emails a link for known users only', async () => {
      prisma.user.findUnique.mockResolvedValueOnce(user);
      prisma.passwordResetToken.create.mockResolvedValue({});
      await svc.forgotPassword('a@b.co');
      expect(mail.send).toHaveBeenCalledWith('a@b.co', expect.any(String), expect.stringContaining('/reset-password?token='));
      prisma.user.findUnique.mockResolvedValueOnce(null);
      await svc.forgotPassword('nobody@b.co');
      expect(mail.send).toHaveBeenCalledTimes(1);
    });
    it('resetPassword updates hash and revokes sessions', async () => {
      prisma.passwordResetToken.findUnique.mockResolvedValue({ id: 'p', userId: 'u1', usedAt: null, expiresAt: new Date(Date.now() + 1000) });
      prisma.user.update.mockResolvedValue({});
      prisma.passwordResetToken.update.mockResolvedValue({});
      prisma.refreshToken.updateMany.mockResolvedValue({});
      await svc.resetPassword('token-abcdefghijklmnopqrstuvwxyz', 'new-password-1');
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
    });
    it('resetPassword rejects used/expired/unknown tokens', async () => {
      prisma.passwordResetToken.findUnique.mockResolvedValueOnce(null);
      await expect(svc.resetPassword('t', 'p')).rejects.toBeInstanceOf(UnauthorizedException);
      prisma.passwordResetToken.findUnique.mockResolvedValueOnce({ usedAt: new Date(), expiresAt: new Date(Date.now() + 1000) });
      await expect(svc.resetPassword('t', 'p')).rejects.toBeInstanceOf(UnauthorizedException);
      prisma.passwordResetToken.findUnique.mockResolvedValueOnce({ usedAt: null, expiresAt: new Date(Date.now() - 1000) });
      await expect(svc.resetPassword('t', 'p')).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });
});
