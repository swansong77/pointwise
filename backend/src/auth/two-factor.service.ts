import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { decryptSecret, encryptSecret } from '../common/crypto';
import { PrismaService } from '../common/prisma.service';
import { MEMBER_HOME } from '../domain/member-access';
import { hashRecoveryCode, looksLikeRecoveryCode, matchTotp, newRecoveryCodes, newTotpSecret, otpauthUri } from '../domain/totp';
import { NotificationsService } from '../notifications/notifications.service';
import { LoginThrottleService } from './login-throttle.service';

/** A household member's own settings page (their notices point there). */
const MEMBER_SETTINGS = `${MEMBER_HOME}/settings`;

export interface TwoFactorStatus {
  enabled: boolean;
  /** set up but not yet confirmed with a code */
  pending: boolean;
  recoveryCodesLeft: number;
}

/**
 * Two-step sign-in with an authenticator app (security M-4). Each change is audited and the person is told about turning it off.
 * Nothing here signs anyone in: AuthService asks `verify` during sign-in.
 */
@Injectable()
export class TwoFactorService {
  private readonly log = new Logger(TwoFactorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly throttle: LoginThrottleService,
  ) {}

  async status(userId: string): Promise<TwoFactorStatus> {
    const [tf, left] = await Promise.all([
      this.prisma.twoFactor.findUnique({ where: { userId }, select: { enabledAt: true } }),
      this.prisma.recoveryCode.count({ where: { userId, usedAt: null } }),
    ]);
    return { enabled: !!tf?.enabledAt, pending: !!tf && !tf.enabledAt, recoveryCodesLeft: tf?.enabledAt ? left : 0 };
  }

  async isEnabled(userId: string): Promise<boolean> {
    return !!(await this.prisma.twoFactor.findUnique({ where: { userId }, select: { enabledAt: true } }))?.enabledAt;
  }

  /** Starts (or restarts) setup: a new secret the app scans. Two-step is not on until `enable` gets a correct code. */
  async setup(userId: string): Promise<{ secret: string; uri: string }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true, twoFactor: { select: { enabledAt: true } } } });
    if (!user) throw new NotFoundException('User not found');
    if (user.twoFactor?.enabledAt) throw new ConflictException('Two-step sign-in is already on. Turn it off first to use a new app.');
    const secret = newTotpSecret();
    const secretEnc = encryptSecret(secret);
    await this.prisma.twoFactor.upsert({ where: { userId }, create: { userId, secretEnc }, update: { secretEnc, enabledAt: null, lastStep: 0 } });
    return { secret, uri: otpauthUri(secret, user.email) };
  }

  /** Confirms setup with a code from the app, turns two-step on and returns ten recovery codes (shown once). */
  async enable(userId: string, code: string, now = new Date()): Promise<{ recoveryCodes: string[] }> {
    const tf = await this.prisma.twoFactor.findUnique({ where: { userId } });
    if (!tf) throw new BadRequestException('Start the setup first.');
    if (tf.enabledAt) throw new ConflictException('Two-step sign-in is already on.');
    const step = matchTotp(decryptSecret(tf.secretEnc), code, now.getTime());
    if (step === null) throw new BadRequestException('That code is not right. Check the time on your phone and try the newest code.');
    const recoveryCodes = newRecoveryCodes();
    await this.prisma.$transaction([
      this.prisma.twoFactor.update({ where: { userId }, data: { enabledAt: now, lastStep: step } }),
      this.prisma.recoveryCode.deleteMany({ where: { userId } }),
      this.prisma.recoveryCode.createMany({ data: recoveryCodes.map((c) => ({ userId, codeHash: hashRecoveryCode(userId, c) })) }),
      this.prisma.auditLog.create({ data: { actorId: userId, action: 'auth.2fa.enabled', entity: 'User', entityId: userId } }),
    ]);
    return { recoveryCodes };
  }

  /**
   * Checks an app code or a recovery code. An app code is accepted once (its time step is stored atomically, so two requests racing
   * with the same code cannot both pass); a recovery code is used up.
   */
  async verify(userId: string, code: string, now = new Date()): Promise<'APP' | 'RECOVERY' | null> {
    const tf = await this.prisma.twoFactor.findUnique({ where: { userId } });
    if (!tf?.enabledAt) return null;
    if (looksLikeRecoveryCode(code)) {
      const used = await this.prisma.recoveryCode.updateMany({ where: { userId, codeHash: hashRecoveryCode(userId, code), usedAt: null }, data: { usedAt: now } });
      if (used.count !== 1) return null;
      await this.prisma.auditLog.create({ data: { actorId: userId, action: 'auth.2fa.recovery-code-used', entity: 'User', entityId: userId } });
      return 'RECOVERY';
    }
    const step = matchTotp(decryptSecret(tf.secretEnc), code, now.getTime(), tf.lastStep);
    if (step === null) return null;
    const claimed = await this.prisma.twoFactor.updateMany({ where: { userId, lastStep: { lt: step } }, data: { lastStep: step } });
    return claimed.count === 1 ? 'APP' : null;
  }

  /**
   * A code asked for while signed in (turning off, new recovery codes). Wrong codes count in the same per-account wait as sign-in, so a
   * stolen session cannot guess its way through six digits.
   */
  private async verifyChange(userId: string, code: string): Promise<void> {
    const email = (await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } }))?.email;
    if (!email) throw new NotFoundException('User not found');
    await this.throttle.assertMayTry(email);
    if (!(await this.verify(userId, code))) {
      await this.throttle.recordFailure(email);
      throw new BadRequestException('That code is not right.');
    }
    await this.throttle.clear(email);
  }

  /** Ten new recovery codes (the old ones stop working). Needs a current code. */
  async regenerate(userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
    await this.verifyChange(userId, code);
    const recoveryCodes = newRecoveryCodes();
    await this.prisma.$transaction([
      this.prisma.recoveryCode.deleteMany({ where: { userId } }),
      this.prisma.recoveryCode.createMany({ data: recoveryCodes.map((c) => ({ userId, codeHash: hashRecoveryCode(userId, c) })) }),
      this.prisma.auditLog.create({ data: { actorId: userId, action: 'auth.2fa.recovery-codes-renewed', entity: 'User', entityId: userId } }),
    ]);
    return { recoveryCodes };
  }

  /** Turns two-step off. Needs a current app code or a recovery code, so a stolen session alone cannot do it. */
  async disable(userId: string, code: string): Promise<void> {
    await this.verifyChange(userId, code);
    await this.remove(userId, userId, 'auth.2fa.disabled');
    await this.tell(userId, 'Two-step sign-in was turned off', 'Two-step sign-in was turned off for your account. If this was not you, change your password and turn it on again.');
  }

  /** Cancels a setup that was never confirmed. */
  async cancelSetup(userId: string): Promise<void> {
    await this.prisma.twoFactor.deleteMany({ where: { userId, enabledAt: null } });
  }

  /** The administrator turns two-step off for someone who lost their phone and their recovery codes. */
  async adminReset(actorId: string, userId: string): Promise<void> {
    if (!(await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } }))) throw new NotFoundException('User not found');
    await this.remove(actorId, userId, 'auth.2fa.reset-by-admin');
    await this.tell(userId, 'Two-step sign-in was reset', 'The administrator turned off two-step sign-in for your account. Turn it on again in Settings with your phone.');
  }

  private async remove(actorId: string, userId: string, action: string): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.twoFactor.deleteMany({ where: { userId } }),
      this.prisma.recoveryCode.deleteMany({ where: { userId } }),
      this.prisma.auditLog.create({ data: { actorId, action, entity: 'User', entityId: userId } }),
    ]);
  }

  private async tell(userId: string, title: string, body: string): Promise<void> {
    try {
      const isMember = !!(await this.prisma.profile.findUnique({ where: { loginUserId: userId }, select: { id: true } }));
      await this.notifications.notify(userId, 'SYSTEM', title, body, isMember ? MEMBER_SETTINGS : '/settings');
    } catch (e) {
      this.log.warn(`two-step notice not stored: ${(e as Error).message}`);
    }
  }
}
