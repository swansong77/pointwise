import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { PrismaService } from '../common/prisma.service';
import { decryptSecret, encryptSecret } from '../common/crypto';
import { maskLogin } from '../domain/aw-catalog';

/** The extension token scope that may fetch a stored sign-in for auto-login (ADR-036). */
export const AUTOLOGIN_SCOPE = 'loyalty:autologin';

/** Programs PointWise never signs in to, whatever the member chooses (their terms). */
const NEVER_CODES = new Set(['CHASE_UR', 'C1_MILES']);
const NEVER_DOMAINS = /(^|\.)(chase\.com|capitalone\.com)$/i;

export type CredentialActor = 'member' | 'extension' | 'pointwise-sync';

export interface CredentialInput {
  login: string;
  login2?: string | null;
  login3?: string | null;
  password: string;
}

/**
 * Program sign-ins stored on the PointWise server (ADR-036), encrypted with AES-256-GCM under CREDENTIAL_ENC_KEY,
 * a key separate from TOKEN_ENC_KEY. A sign-in is returned only:
 *  - to its owner, after they re-enter their PointWise password (REVEAL);
 *  - to the extension, with a `loyalty:autologin` token, for an account with Auto-login on (AUTOLOGIN_USE);
 *  - to a PointWise Sync run for the account (SYNC_USE).
 * Every save, reveal, refusal, use and removal is written to CredentialAudit. The PointWise server itself never signs
 * in anywhere, and Chase and Capital One sign-ins are never handed out.
 */
@Injectable()
export class LoyaltyCredentialsService {
  constructor(private readonly prisma: PrismaService) {}

  private key(): string {
    const k = process.env.CREDENTIAL_ENC_KEY;
    if (!k || k.length < 32) throw new BadRequestException('Stored sign-ins are turned off on this server: set CREDENTIAL_ENC_KEY (32 characters or more).');
    return k;
  }

  private async account(userId: string, accountId: string) {
    const a = await this.prisma.loyaltyAccount.findFirst({
      where: { id: accountId, userId },
      include: { credential: true, program: { select: { code: true, domains: true } }, currency: { select: { code: true, domains: true } } },
    });
    if (!a) throw new NotFoundException('Account not found');
    return a;
  }

  private audit(userId: string, accountId: string, action: string, actor: CredentialActor) {
    return this.prisma.credentialAudit.create({ data: { userId, accountId, action, actor } });
  }

  /** What the edit form shows: whether a sign-in is stored and its masked login. Never the sign-in itself. */
  async status(userId: string, accountId: string) {
    const a = await this.account(userId, accountId);
    const c = a.credential;
    return {
      stored: !!c,
      loginMasked: c?.loginMasked ?? null,
      hasLogin2: !!c?.login2Enc,
      hasLogin3: !!c?.login3Enc,
      updatedAt: c?.updatedAt ?? null,
      lastUsedAt: c?.lastUsedAt ?? null,
      blocked: this.blocked(a),
    };
  }

  private blocked(a: { program: { code: string; domains: string[] } | null; currency: { code: string; domains: string[] } | null }): boolean {
    const src = a.program ?? a.currency;
    if (!src) return false;
    return NEVER_CODES.has(src.code) || src.domains.some((d) => NEVER_DOMAINS.test(d));
  }

  async save(userId: string, accountId: string, input: CredentialInput) {
    const key = this.key();
    const a = await this.account(userId, accountId);
    if (this.blocked(a)) throw new BadRequestException("PointWise does not store sign-ins for this program (its terms don't allow automated access).");
    const login = input.login.trim();
    if (!login || !input.password) throw new BadRequestException('Give the sign-in and the password');
    const data = {
      loginEnc: encryptSecret(login, key),
      login2Enc: input.login2 ? encryptSecret(input.login2, key) : null,
      login3Enc: input.login3 ? encryptSecret(input.login3, key) : null,
      passwordEnc: encryptSecret(input.password, key),
      loginMasked: maskLogin(login),
    };
    await this.prisma.programCredential.upsert({ where: { accountId }, update: data, create: { userId, accountId, ...data } });
    await this.prisma.loyaltyAccount.update({ where: { id: accountId }, data: { credentialMode: 'SERVER_VAULT' } });
    await this.audit(userId, accountId, 'SAVE', 'member');
    return this.status(userId, accountId);
  }

  async remove(userId: string, accountId: string) {
    const a = await this.account(userId, accountId);
    if (a.credential) await this.prisma.programCredential.delete({ where: { accountId } });
    await this.prisma.loyaltyAccount.update({ where: { id: accountId }, data: { autoLogin: false, credentialMode: a.credentialMode === 'SERVER_VAULT' ? 'EXTENSION' : a.credentialMode } });
    await this.audit(userId, accountId, 'DELETE', 'member');
  }

  private open(c: { loginEnc: string; login2Enc: string | null; login3Enc: string | null; passwordEnc: string }) {
    const key = this.key();
    return { login: decryptSecret(c.loginEnc, key), login2: c.login2Enc ? decryptSecret(c.login2Enc, key) : null, login3: c.login3Enc ? decryptSecret(c.login3Enc, key) : null, password: decryptSecret(c.passwordEnc, key) };
  }

  /** The stored sign-in, for its owner, after they re-enter their PointWise password. 5 wrong tries in 15 minutes lock it. */
  async reveal(userId: string, accountId: string, pointwisePassword: string) {
    const a = await this.account(userId, accountId);
    if (!a.credential) throw new NotFoundException('No sign-in is stored for this account');
    const since = new Date(Date.now() - 15 * 60_000);
    const denied = await this.prisma.credentialAudit.count({ where: { userId, action: 'REVEAL_DENIED', at: { gte: since } } });
    if (denied >= 5) throw new HttpException('Too many wrong passwords. Try again in 15 minutes.', HttpStatus.TOO_MANY_REQUESTS);
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
    const ok = !!user?.passwordHash && !!pointwisePassword && (await argon2.verify(user.passwordHash, pointwisePassword).catch(() => false));
    if (!ok) {
      await this.audit(userId, accountId, 'REVEAL_DENIED', 'member');
      throw new ForbiddenException(user?.passwordHash ? 'That is not your PointWise password' : 'Set a PointWise password first (Settings → Security) to see stored sign-ins');
    }
    await this.audit(userId, accountId, 'REVEAL', 'member');
    return this.open(a.credential);
  }

  /**
   * For the extension's auto-login or a PointWise Sync run. Only when the member turned it on: a stored sign-in,
   * Auto-login on (for the extension), the account neither archived nor set to Don't update, and not a blocked program.
   */
  async use(userId: string, accountId: string, actor: Exclude<CredentialActor, 'member'>) {
    const a = await this.account(userId, accountId);
    if (!a.credential || a.credentialMode !== 'SERVER_VAULT') throw new NotFoundException('No sign-in is stored for this account');
    if (this.blocked(a)) throw new ForbiddenException('PointWise does not sign in to this program');
    if (a.archived || a.dontUpdate) throw new ForbiddenException("This account is archived or set to Don't update");
    if (actor === 'extension' && !a.autoLogin) throw new ForbiddenException('Auto-login is off for this account');
    const out = this.open(a.credential);
    await this.prisma.programCredential.update({ where: { accountId }, data: { lastUsedAt: new Date() } });
    await this.audit(userId, accountId, actor === 'extension' ? 'AUTOLOGIN_USE' : 'SYNC_USE', actor);
    const domains = a.program?.domains ?? a.currency?.domains ?? [];
    return { ...out, site: domains[0] ?? null };
  }

  /** The account's sign-in history (no secrets). */
  async auditLog(userId: string, accountId: string) {
    await this.account(userId, accountId);
    return this.prisma.credentialAudit.findMany({ where: { userId, accountId }, orderBy: { at: 'desc' }, take: 50, select: { action: true, actor: true, at: true } });
  }
}
