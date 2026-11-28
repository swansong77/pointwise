import { BadRequestException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { PrismaService } from '../common/prisma.service';
import { MEMBER_HOME } from '../domain/member-access';
import { NotificationsService } from '../notifications/notifications.service';

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MAX_PASSKEYS = 20;

/**
 * Where passkeys belong: the server's own address. WEBAUTHN_RP_ID / WEBAUTHN_ORIGINS override it (for example a second address);
 * otherwise both come from APP_URL. Passkeys need HTTPS, except on localhost.
 */
export function relyingParty(env: Record<string, string | undefined> = process.env): { rpID: string; origins: string[] } {
  const app = new URL(env.APP_URL || 'http://localhost:3000');
  const origins = (env.WEBAUTHN_ORIGINS || app.origin)
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);
  return { rpID: env.WEBAUTHN_RP_ID?.trim() || app.hostname, origins };
}

/** A name for a new passkey when the person gives none: what kind of device it probably is. */
export function defaultPasskeyName(transports: string[] | undefined, multiDevice: boolean): string {
  if (transports?.includes('hybrid')) return 'Phone passkey';
  if (transports?.includes('usb') || transports?.includes('nfc')) return 'Security key';
  return multiDevice ? 'Synced passkey' : 'This device';
}

/**
 * Passkeys (WebAuthn) for signing in without a password (security M-4), using SimpleWebAuthn (MIT). Only public keys are stored; each
 * challenge works once and for 5 minutes. A passkey sign-in needs user verification (fingerprint, face or device PIN), so it counts as
 * two factors and skips the authenticator-app step.
 */
@Injectable()
export class PasskeyService {
  private readonly log = new Logger(PasskeyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  list(userId: string) {
    return this.prisma.passkey.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, deviceType: true, backedUp: true, createdAt: true, lastUsedAt: true },
    });
  }

  /** Options for adding a passkey to the signed-in account. */
  async registrationOptions(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true, name: true, passkeys: { select: { credentialId: true, transports: true } } } });
    if (!user) throw new NotFoundException('User not found');
    if (user.passkeys.length >= MAX_PASSKEYS) throw new BadRequestException(`You can keep up to ${MAX_PASSKEYS} passkeys. Remove one first.`);
    const { rpID } = relyingParty();
    const options = await generateRegistrationOptions({
      rpName: 'PointWise',
      rpID,
      userName: user.email,
      userDisplayName: user.name ?? user.email,
      userID: new TextEncoder().encode(userId),
      attestationType: 'none',
      excludeCredentials: user.passkeys.map((p) => ({ id: p.credentialId, transports: p.transports as AuthenticatorTransportFuture[] })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const ch = await this.prisma.authChallenge.create({ data: { challenge: options.challenge, purpose: 'register', userId, expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) } });
    return { challengeId: ch.id, options };
  }

  /** Verifies the new passkey and keeps its public key. */
  async register(userId: string, challengeId: string, response: RegistrationResponseJSON, name?: string) {
    const challenge = await this.claim(challengeId, 'register', userId);
    const { rpID, origins } = relyingParty();
    let v;
    try {
      v = await verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: origins, expectedRPID: rpID, requireUserVerification: true });
    } catch (e) {
      throw new BadRequestException(`The passkey could not be added: ${(e as Error).message}`);
    }
    if (!v.verified || !v.registrationInfo) throw new BadRequestException('The passkey could not be added.');
    const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo;
    const transports = credential.transports ?? response.response.transports ?? [];
    const row = await this.prisma.passkey.create({
      data: {
        userId,
        credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey),
        counter: credential.counter,
        transports,
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
        name: name?.trim().slice(0, 60) || defaultPasskeyName(transports, credentialDeviceType === 'multiDevice'),
      },
      select: { id: true, name: true, deviceType: true, backedUp: true, createdAt: true, lastUsedAt: true },
    });
    await this.prisma.auditLog.create({ data: { actorId: userId, action: 'auth.passkey.added', entity: 'Passkey', entityId: row.id } });
    await this.tell(userId, 'A passkey was added', `The passkey "${row.name}" can now sign in to your account. If this was not you, remove it in Settings and change your password.`);
    return row;
  }

  async rename(userId: string, id: string, name: string) {
    const res = await this.prisma.passkey.updateMany({ where: { id, userId }, data: { name: name.trim().slice(0, 60) } });
    if (!res.count) throw new NotFoundException('Passkey not found');
  }

  async remove(userId: string, id: string) {
    const res = await this.prisma.passkey.deleteMany({ where: { id, userId } });
    if (!res.count) throw new NotFoundException('Passkey not found');
    await this.prisma.auditLog.create({ data: { actorId: userId, action: 'auth.passkey.removed', entity: 'Passkey', entityId: id } });
  }

  /** Options for signing in with a passkey. No account is named: the browser offers the passkeys it has for this server. */
  async authenticationOptions() {
    const { rpID } = relyingParty();
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
    const ch = await this.prisma.authChallenge.create({ data: { challenge: options.challenge, purpose: 'login', expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) } });
    // old challenges are cleared as new ones are made
    await this.prisma.authChallenge.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - CHALLENGE_TTL_MS) } } }).catch(() => undefined);
    return { challengeId: ch.id, options };
  }

  /** Checks a passkey sign-in; returns the account it belongs to. The same answer for every failure, so nothing is revealed. */
  async authenticate(challengeId: string, response: AuthenticationResponseJSON): Promise<string> {
    const refused = () => new UnauthorizedException('That passkey did not work. Try again, or sign in with your password.');
    const challenge = await this.claim(challengeId, 'login').catch(() => {
      throw refused();
    });
    const pk = await this.prisma.passkey.findUnique({ where: { credentialId: response.id }, include: { user: { select: { deletedAt: true } } } });
    if (!pk || pk.user.deletedAt) throw refused();
    const { rpID, origins } = relyingParty();
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: origins,
        expectedRPID: rpID,
        requireUserVerification: true,
        credential: { id: pk.credentialId, publicKey: new Uint8Array(pk.publicKey), counter: pk.counter, transports: pk.transports as AuthenticatorTransportFuture[] },
      });
    } catch (e) {
      this.log.warn(`passkey sign-in refused: ${(e as Error).message}`);
      throw refused();
    }
    if (!v.verified) throw refused();
    // the userHandle the browser returns must be this passkey's account
    if (response.response.userHandle && Buffer.from(response.response.userHandle, 'base64url').toString() !== pk.userId) throw refused();
    await this.prisma.passkey.update({ where: { id: pk.id }, data: { counter: v.authenticationInfo.newCounter, lastUsedAt: new Date() } });
    return pk.userId;
  }

  /** Takes a challenge once: unexpired, unused, for this purpose (and this account, when adding a passkey). */
  private async claim(id: string, purpose: 'register' | 'login', userId?: string): Promise<string> {
    const now = new Date();
    const ch = await this.prisma.authChallenge.findUnique({ where: { id } });
    if (!ch || ch.purpose !== purpose || (userId && ch.userId !== userId) || ch.usedAt || ch.expiresAt < now) throw new BadRequestException('This request expired. Try again.');
    const taken = await this.prisma.authChallenge.updateMany({ where: { id, usedAt: null }, data: { usedAt: now } });
    if (taken.count !== 1) throw new BadRequestException('This request expired. Try again.');
    return ch.challenge;
  }

  private async tell(userId: string, title: string, body: string): Promise<void> {
    try {
      const isMember = !!(await this.prisma.profile.findUnique({ where: { loginUserId: userId }, select: { id: true } }));
      await this.notifications.notify(userId, 'SYSTEM', title, body, isMember ? `${MEMBER_HOME}/settings` : '/settings');
    } catch (e) {
      this.log.warn(`passkey notice not stored: ${(e as Error).message}`);
    }
  }
}
