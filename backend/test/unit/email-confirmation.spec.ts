import { BadRequestException, ConflictException, ForbiddenException, HttpException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService, sha256 } from '../../src/auth/auth.service';
import { mailEnabled, oauthLinkDecision, signupOpen } from '../../src/domain/account-access';
import { configMock, createPrismaMock, PrismaMock } from './prisma-mock';

describe('account access rules', () => {
  it('sign-up stays open unless PUBLIC_SIGNUP is "false"', () => {
    expect(signupOpen({})).toBe(true);
    expect(signupOpen({ PUBLIC_SIGNUP: 'true' })).toBe(true);
    expect(signupOpen({ PUBLIC_SIGNUP: 'false' })).toBe(false);
    expect(signupOpen({ PUBLIC_SIGNUP: ' FALSE ' })).toBe(false);
  });
  it('mail is on unless MAIL_DISABLED is "true"', () => {
    expect(mailEnabled({})).toBe(true);
    expect(mailEnabled({ MAIL_DISABLED: 'true' })).toBe(false);
  });
  it('a Google/Apple sign-in attaches to an account found by email only when that address is confirmed', () => {
    const confirmed = { emailVerified: new Date() };
    const unconfirmed = { emailVerified: null };
    expect(oauthLinkDecision({ linked: true, existing: unconfirmed, signupOpen: false })).toBe('USE_LINKED');
    expect(oauthLinkDecision({ linked: false, existing: confirmed, signupOpen: false })).toBe('LINK_EXISTING');
    expect(oauthLinkDecision({ linked: false, existing: unconfirmed, signupOpen: true })).toBe('REFUSE_UNCONFIRMED');
    expect(oauthLinkDecision({ linked: false, existing: null, signupOpen: true })).toBe('CREATE');
    expect(oauthLinkDecision({ linked: false, existing: null, signupOpen: false })).toBe('REFUSE_SIGNUP_CLOSED');
  });
});

describe('AuthService email confirmation and sign-up switch', () => {
  let prisma: PrismaMock;
  let mail: { send: jest.Mock };
  let svc: AuthService;
  const user = { id: 'u1', email: 'a@b.co', name: 'A', role: 'USER', passwordHash: 'x', deletedAt: null, emailVerified: null as Date | null };
  const SECRET = 'internal-secret-for-tests';
  const env = { ...process.env };

  beforeEach(() => {
    prisma = createPrismaMock();
    mail = { send: jest.fn().mockResolvedValue(true) };
    const throttle = { assertMayTry: jest.fn(), recordFailure: jest.fn(), clear: jest.fn(), notifyAt: 10 };
    svc = new AuthService(prisma as never, new JwtService({}), configMock() as never, mail as never, throttle as never, { notify: jest.fn() } as never, { isEnabled: jest.fn().mockResolvedValue(false) } as never, {} as never);
    prisma.refreshToken.create.mockResolvedValue({});
    prisma.analyticsEvent.create.mockResolvedValue({});
    prisma.auditLog.create.mockResolvedValue({});
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...user, ...data, id: 'u1' }));
    delete process.env.PUBLIC_SIGNUP;
    delete process.env.MAIL_DISABLED;
  });
  afterAll(() => {
    process.env = env;
  });

  describe('register', () => {
    it('sends a confirmation link and stores only its hash', async () => {
      await svc.register({ email: 'a@b.co', password: 'correct-horse-1' });
      expect(prisma.user.create.mock.calls[0][0].data.emailVerified).toBeNull();
      const stored = prisma.emailVerificationToken.create.mock.calls[0][0].data;
      const url = mail.send.mock.calls[0][2] as string;
      const token = /verify-email\?token=([\w-]+)/.exec(url)![1];
      expect(stored.tokenHash).toBe(sha256(token));
      expect(stored.email).toBe('a@b.co');
      expect(JSON.stringify(stored)).not.toContain(token);
    });
    it('without mail on the server nothing is sent, and sign-up still works', async () => {
      process.env.MAIL_DISABLED = 'true';
      await expect(svc.register({ email: 'a@b.co', password: 'correct-horse-1' })).resolves.toHaveProperty('accessToken');
      expect(mail.send).not.toHaveBeenCalled();
      expect(prisma.emailVerificationToken.create).not.toHaveBeenCalled();
    });
    it('a failing mail server does not fail the sign-up', async () => {
      prisma.$transaction.mockRejectedValueOnce(new Error('db hiccup'));
      await expect(svc.register({ email: 'a@b.co', password: 'correct-horse-1' })).resolves.toHaveProperty('accessToken');
    });
    it('with sign-up closed, only a trusted call from the server creates an account, and that account is confirmed', async () => {
      process.env.PUBLIC_SIGNUP = 'false';
      await expect(svc.register({ email: 'a@b.co', password: 'correct-horse-1' })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(svc.register({ email: 'a@b.co', password: 'correct-horse-1' }, 'not-the-secret')).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.user.create).not.toHaveBeenCalled();
      await svc.register({ email: 'a@b.co', password: 'correct-horse-1' }, SECRET);
      expect(prisma.user.create.mock.calls[0][0].data.emailVerified).toBeInstanceOf(Date);
      expect(mail.send).not.toHaveBeenCalled();
    });
    it('a duplicate is still a conflict', async () => {
      prisma.user.findUnique.mockResolvedValue(user);
      await expect(svc.register({ email: 'a@b.co', password: 'correct-horse-1' })).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('confirmEmail', () => {
    const rec = (over: Record<string, unknown> = {}) => ({ id: 't1', userId: 'u1', email: 'a@b.co', usedAt: null, expiresAt: new Date(Date.now() + 60_000), user, ...over });
    it('confirms the address once', async () => {
      prisma.emailVerificationToken.findUnique.mockResolvedValue(rec());
      prisma.emailVerificationToken.updateMany.mockResolvedValue({ count: 1 });
      await expect(svc.confirmEmail('a-token-that-is-long-enough')).resolves.toEqual({ email: 'a@b.co' });
      expect(prisma.emailVerificationToken.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { tokenHash: sha256('a-token-that-is-long-enough') } }));
      expect(prisma.user.update.mock.calls[0][0].data.emailVerified).toBeInstanceOf(Date);
    });
    it.each([
      ['unknown', null],
      ['used', { usedAt: new Date() }],
      ['expired', { expiresAt: new Date(Date.now() - 1) }],
      ['for an address the account no longer has', { email: 'old@b.co' }],
      ['for a deleted account', { user: { ...user, deletedAt: new Date() } }],
    ])('refuses a link that is %s', async (_, over) => {
      prisma.emailVerificationToken.findUnique.mockResolvedValue(over === null ? null : rec(over));
      await expect(svc.confirmEmail('a-token-that-is-long-enough')).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
    it('two clicks racing on one link confirm only once', async () => {
      prisma.emailVerificationToken.findUnique.mockResolvedValue(rec());
      prisma.emailVerificationToken.updateMany.mockResolvedValue({ count: 0 });
      await expect(svc.confirmEmail('a-token-that-is-long-enough')).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('requestConfirmation', () => {
    it('reports an address that is already confirmed, or a server without mail, without sending', async () => {
      prisma.user.findUnique.mockResolvedValueOnce({ ...user, emailVerified: new Date() });
      await expect(svc.requestConfirmation('u1')).resolves.toEqual({ status: 'ALREADY_CONFIRMED' });
      process.env.MAIL_DISABLED = 'true';
      prisma.user.findUnique.mockResolvedValueOnce(user);
      await expect(svc.requestConfirmation('u1')).resolves.toEqual({ status: 'MAIL_OFF' });
      expect(mail.send).not.toHaveBeenCalled();
    });
    it('sends a new link, retiring earlier ones, but not twice within a minute', async () => {
      prisma.user.findUnique.mockResolvedValue(user);
      prisma.emailVerificationToken.findFirst.mockResolvedValueOnce({ createdAt: new Date(Date.now() - 120_000) });
      await expect(svc.requestConfirmation('u1')).resolves.toEqual({ status: 'SENT' });
      expect(prisma.emailVerificationToken.updateMany).toHaveBeenCalledWith({ where: { userId: 'u1', usedAt: null }, data: { usedAt: expect.any(Date) } });
      prisma.emailVerificationToken.findFirst.mockResolvedValueOnce({ createdAt: new Date() });
      const err = await svc.requestConfirmation('u1').catch((e) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(429);
      expect(mail.send).toHaveBeenCalledTimes(1);
    });
  });

  it('a completed password reset also confirms the address (the link reached it)', async () => {
    prisma.passwordResetToken.findUnique.mockResolvedValue({ id: 'p', userId: 'u1', usedAt: null, expiresAt: new Date(Date.now() + 1000) });
    prisma.user.findUnique.mockResolvedValue({ emailVerified: null });
    await svc.resetPassword('token-abcdefghijklmnopqrstuvwxyz', 'new-password-1');
    expect(prisma.user.update.mock.calls[0][0].data.emailVerified).toBeInstanceOf(Date);
  });
});
