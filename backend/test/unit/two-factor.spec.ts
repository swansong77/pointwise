import { BadRequestException, ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { AuthService } from '../../src/auth/auth.service';
import { TooManySignInAttempts } from '../../src/auth/login-throttle.service';
import { TwoFactorService } from '../../src/auth/two-factor.service';
import { encryptSecret } from '../../src/common/crypto';
import { hashRecoveryCode, hotp, newTotpSecret, stepAt } from '../../src/domain/totp';
import { configMock, createPrismaMock, PrismaMock } from './prisma-mock';

process.env.TOKEN_ENC_KEY ??= 'unit-test-token-encryption-key-0123456789';

describe('TwoFactorService', () => {
  let prisma: PrismaMock;
  let notify: jest.Mock;
  let svc: TwoFactorService;
  let throttle: { assertMayTry: jest.Mock; recordFailure: jest.Mock; clear: jest.Mock };
  const secret = newTotpSecret();
  const now = new Date(1_800_000_000_000);
  const code = (d = 0) => hotp(secret, stepAt(now.getTime()) + d);

  beforeEach(() => {
    prisma = createPrismaMock();
    notify = jest.fn();
    throttle = { assertMayTry: jest.fn(), recordFailure: jest.fn(), clear: jest.fn() };
    svc = new TwoFactorService(prisma as never, { notify } as never, throttle as never);
    prisma.auditLog.create.mockResolvedValue({});
    prisma.profile.findUnique.mockResolvedValue(null);
  });

  it('setup stores the secret encrypted and returns the scan address, but does not turn anything on', async () => {
    prisma.user.findUnique.mockResolvedValue({ email: 'a@b.co', twoFactor: null });
    const r = await svc.setup('u1');
    const args = prisma.twoFactor.upsert.mock.calls[0][0];
    expect(args.create.secretEnc).toMatch(/^v1\./);
    expect(args.create.secretEnc).not.toContain(r.secret);
    expect(args.create.enabledAt).toBeUndefined();
    expect(r.uri).toContain(`secret=${r.secret}`);
  });

  it('setup refuses while two-step is on', async () => {
    prisma.user.findUnique.mockResolvedValue({ email: 'a@b.co', twoFactor: { enabledAt: now } });
    await expect(svc.setup('u1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('enable needs a correct code and returns ten recovery codes stored only as hashes', async () => {
    prisma.twoFactor.findUnique.mockResolvedValue({ userId: 'u1', secretEnc: encryptSecret(secret), enabledAt: null, lastStep: 0 });
    await expect(svc.enable('u1', '000000', now)).rejects.toBeInstanceOf(BadRequestException);
    const { recoveryCodes } = await svc.enable('u1', code(), now);
    expect(recoveryCodes).toHaveLength(10);
    const stored = prisma.recoveryCode.createMany.mock.calls[0][0].data as Array<{ codeHash: string }>;
    expect(stored.map((r) => r.codeHash)).toEqual(recoveryCodes.map((c) => hashRecoveryCode('u1', c)));
    expect(JSON.stringify(stored)).not.toContain(recoveryCodes[0]);
    expect(prisma.twoFactor.update.mock.calls[0][0].data).toEqual({ enabledAt: now, lastStep: stepAt(now.getTime()) });
  });

  it('verify accepts an app code once (the step is claimed atomically)', async () => {
    prisma.twoFactor.findUnique.mockResolvedValue({ userId: 'u1', secretEnc: encryptSecret(secret), enabledAt: now, lastStep: 0 });
    prisma.twoFactor.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    expect(await svc.verify('u1', code(), now)).toBe('APP');
    expect(prisma.twoFactor.updateMany.mock.calls[0][0]).toEqual({ where: { userId: 'u1', lastStep: { lt: stepAt(now.getTime()) } }, data: { lastStep: stepAt(now.getTime()) } });
    // a second request racing with the same code loses
    expect(await svc.verify('u1', code(), now)).toBeNull();
  });

  it('verify uses up a recovery code, and nothing works while two-step is off', async () => {
    prisma.twoFactor.findUnique.mockResolvedValueOnce({ userId: 'u1', secretEnc: encryptSecret(secret), enabledAt: now, lastStep: 0 });
    prisma.recoveryCode.updateMany.mockResolvedValueOnce({ count: 1 });
    expect(await svc.verify('u1', 'K7WD-3MQA-X9PT', now)).toBe('RECOVERY');
    expect(prisma.recoveryCode.updateMany.mock.calls[0][0].where).toEqual({ userId: 'u1', codeHash: hashRecoveryCode('u1', 'k7wd3mqax9pt'), usedAt: null });
    prisma.twoFactor.findUnique.mockResolvedValueOnce({ userId: 'u1', secretEnc: encryptSecret(secret), enabledAt: now, lastStep: 0 });
    prisma.recoveryCode.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await svc.verify('u1', 'k7wd-3mqa-x9pt', now)).toBeNull();
    prisma.twoFactor.findUnique.mockResolvedValueOnce({ userId: 'u1', secretEnc: encryptSecret(secret), enabledAt: null, lastStep: 0 });
    expect(await svc.verify('u1', code(), now)).toBeNull();
  });

  it('turning it off needs a code, and wrong codes count in the per-account wait; the person is told; the administrator can reset it', async () => {
    prisma.twoFactor.findUnique.mockResolvedValue({ userId: 'u1', secretEnc: encryptSecret(secret), enabledAt: now, lastStep: 0 });
    prisma.twoFactor.updateMany.mockResolvedValue({ count: 0 });
    prisma.user.findUnique.mockResolvedValue({ id: 'u1', email: 'a@b.co' });
    await expect(svc.disable('u1', '000000')).rejects.toBeInstanceOf(BadRequestException);
    expect(throttle.assertMayTry).toHaveBeenCalledWith('a@b.co');
    expect(throttle.recordFailure).toHaveBeenCalledWith('a@b.co');
    expect(prisma.twoFactor.deleteMany).not.toHaveBeenCalled();
    throttle.assertMayTry.mockRejectedValueOnce(new Error('wait'));
    await expect(svc.regenerate('u1', '000000')).rejects.toThrow('wait');
    expect(prisma.recoveryCode.deleteMany).not.toHaveBeenCalled();
    prisma.user.findUnique.mockResolvedValue({ id: 'u2' });
    await svc.adminReset('admin', 'u2');
    expect(prisma.twoFactor.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u2' } });
    expect(prisma.recoveryCode.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u2' } });
    expect(prisma.auditLog.create.mock.calls.at(-1)[0].data).toMatchObject({ actorId: 'admin', action: 'auth.2fa.reset-by-admin', entityId: 'u2' });
    expect(notify).toHaveBeenCalledWith('u2', 'SYSTEM', 'Two-step sign-in was reset', expect.any(String), '/settings');
  });
});

describe('sign-in with two-step on', () => {
  let prisma: PrismaMock;
  let throttle: { assertMayTry: jest.Mock; recordFailure: jest.Mock; clear: jest.Mock; notifyAt: number };
  let twoFactor: { isEnabled: jest.Mock; verify: jest.Mock };
  let svc: AuthService;
  const jwt = new JwtService({});
  const user = { id: 'u1', email: 'a@b.co', name: 'A', role: 'USER', passwordHash: '', deletedAt: null };

  beforeEach(async () => {
    prisma = createPrismaMock();
    throttle = { assertMayTry: jest.fn(), recordFailure: jest.fn().mockResolvedValue({ failures: 1, waitSec: 0 }), clear: jest.fn(), notifyAt: 10 };
    twoFactor = { isEnabled: jest.fn().mockResolvedValue(true), verify: jest.fn() };
    svc = new AuthService(prisma as never, jwt, configMock() as never, { send: jest.fn() } as never, throttle as never, { notify: jest.fn() } as never, twoFactor as never, {} as never);
    prisma.refreshToken.create.mockResolvedValue({});
    prisma.analyticsEvent.create.mockResolvedValue({});
    user.passwordHash = await argon2.hash('correct-horse-1', { type: argon2.argon2id });
    prisma.user.findUnique.mockResolvedValue(user);
  });

  it('a correct password returns a short-lived ticket, not a session, and keeps the failure count', async () => {
    const r = await svc.login('a@b.co', 'correct-horse-1');
    expect(r).toEqual({ mfaRequired: true, mfaToken: expect.any(String) });
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    expect(throttle.clear).not.toHaveBeenCalled();
    const p = jwt.decode((r as { mfaToken: string }).mfaToken) as { typ: string; exp: number; iat: number };
    expect(p.typ).toBe('mfa');
    expect(p.exp - p.iat).toBe(300);
  });

  it('the ticket plus a right code signs in and ends the run of failures', async () => {
    const { mfaToken } = (await svc.login('a@b.co', 'correct-horse-1')) as { mfaToken: string };
    twoFactor.verify.mockResolvedValue('APP');
    await expect(svc.loginMfa(mfaToken, '123456')).resolves.toHaveProperty('accessToken');
    expect(throttle.clear).toHaveBeenCalledWith('a@b.co');
  });

  it('a wrong code counts towards the same per-account wait', async () => {
    const { mfaToken } = (await svc.login('a@b.co', 'correct-horse-1')) as { mfaToken: string };
    twoFactor.verify.mockResolvedValue(null);
    await expect(svc.loginMfa(mfaToken, '000000')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(throttle.recordFailure).toHaveBeenCalledWith('a@b.co');
    throttle.assertMayTry.mockRejectedValue(new TooManySignInAttempts(4));
    await expect(svc.loginMfa(mfaToken, '123456')).rejects.toBeInstanceOf(TooManySignInAttempts);
    expect(twoFactor.verify).toHaveBeenCalledTimes(1);
  });

  it('refuses an access token, a forged or an expired ticket', async () => {
    const secret = configMock().get('JWT_ACCESS_SECRET') as string;
    const access = await jwt.signAsync({ sub: 'u1', typ: 'access' }, { secret, expiresIn: 60 });
    const forged = await jwt.signAsync({ sub: 'u1', typ: 'mfa' }, { secret: 'another-secret-0123456789abcdef', expiresIn: 60 });
    const old = await jwt.signAsync({ sub: 'u1', typ: 'mfa', iat: Math.floor(Date.now() / 1000) - 400 }, { secret, expiresIn: 300 });
    for (const t of [access, forged, old, 'garbage-token-garbage-token']) await expect(svc.loginMfa(t, '123456')).rejects.toThrow('took too long');
    expect(twoFactor.verify).not.toHaveBeenCalled();
  });
});
