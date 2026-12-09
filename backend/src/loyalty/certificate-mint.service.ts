import { Injectable } from '@nestjs/common';
import { CertificateCategory, Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { periodContaining } from '../domain/benefits';

const PROGRAM_HINTS: Array<[RegExp, string]> = [
  [/hyatt/i, 'HYATT'],
  [/marriott|bonvoy/i, 'MARRIOTT'],
  [/hilton/i, 'HILTON'],
  [/ihg/i, 'IHG'],
  [/wyndham/i, 'WYNDHAM'],
  [/choice/i, 'CHOICE'],
  [/delta/i, 'DELTA'],
  [/united/i, 'UNITED'],
  [/alaska/i, 'ALASKA'],
  [/american\s+airlines|aadvantage/i, 'AA'],
  [/southwest/i, 'SOUTHWEST'],
  [/british\s+airways|avios/i, 'BRITISH_AIRWAYS'],
  [/jetblue/i, 'JETBLUE'],
  [/aeroplan/i, 'AEROPLAN'],
];

export function inferCertificateCategory(name: string): CertificateCategory {
  if (/free\s*night|\bfna\b/i.test(name)) return 'FREE_NIGHT';
  if (/companion/i.test(name)) return 'COMPANION';
  if (/upgrade|suite\s*night/i.test(name)) return 'UPGRADE';
  if (/travel\s*credit|flight\s*credit|airline\s*credit|travelbank/i.test(name)) return 'TRAVEL_CREDIT';
  return 'OTHER';
}

export function inferProgramCode(text: string): string | null {
  for (const [re, code] of PROGRAM_HINTS) {
    if (re.test(text)) return code;
  }
  return null;
}

const mintInclude = {
  walletCard: {
    include: {
      wallet: { select: { userId: true } },
      card: { select: { name: true, issuer: { select: { name: true } } } },
    },
  },
} satisfies Prisma.UserBenefitInclude;

type MintBenefitRow = Prisma.UserBenefitGetPayload<{ include: typeof mintInclude }>;

/**
 * Idempotently mints LoyaltyCertificate rows for active `CERTIFICATE` UserBenefits per period (`@@unique([userBenefitId, periodKey])`).
 * Never overwrites certificates that the member has already used or modified.
 */
@Injectable()
export class CertificateMintService {
  constructor(private readonly prisma: PrismaService) {}

  async mintForBenefit(benefitId: string, now = new Date()): Promise<number> {
    const b = await this.prisma.userBenefit.findFirst({
      where: {
        id: benefitId,
        kind: 'CERTIFICATE',
        enabled: true,
        activeUntil: null,
        walletCard: { closedAt: null, status: { not: 'CLOSED' } },
      },
      include: mintInclude,
    });
    if (!b) return 0;
    return this.mintRows([b], now);
  }

  async mintForWalletCard(walletCardId: string, now = new Date()): Promise<number> {
    const rows = await this.prisma.userBenefit.findMany({
      where: {
        walletCardId,
        kind: 'CERTIFICATE',
        enabled: true,
        activeUntil: null,
        walletCard: { closedAt: null, status: { not: 'CLOSED' } },
      },
      include: mintInclude,
    });
    return this.mintRows(rows, now);
  }

  async mintForUser(userId: string, now = new Date()): Promise<number> {
    const rows = await this.prisma.userBenefit.findMany({
      where: {
        kind: 'CERTIFICATE',
        enabled: true,
        activeUntil: null,
        walletCard: { wallet: { userId }, closedAt: null, status: { not: 'CLOSED' } },
      },
      include: mintInclude,
    });
    return this.mintRows(rows, now);
  }

  async mintAll(now = new Date()): Promise<number> {
    const rows = await this.prisma.userBenefit.findMany({
      where: {
        kind: 'CERTIFICATE',
        enabled: true,
        activeUntil: null,
        walletCard: { closedAt: null, status: 'APPROVED' },
      },
      include: mintInclude,
      take: 2000,
    });
    return this.mintRows(rows, now);
  }

  private async mintRows(rows: MintBenefitRow[], now: Date): Promise<number> {
    if (!rows.length) return 0;

    // Precompute period keys and batch-check existing LoyaltyCertificates to keep mintAll() O(1) queries
    const planned = rows.map((b) => {
      const window = periodContaining(b, b.walletCard.approvedAt, now);
      return { b, window, periodKey: window.start.toISOString().slice(0, 10) };
    });
    const existing = await this.prisma.loyaltyCertificate.findMany({
      where: {
        userBenefitId: { in: planned.map((p) => p.b.id) },
        periodKey: { in: [...new Set(planned.map((p) => p.periodKey))] },
      },
      select: { userBenefitId: true, periodKey: true },
    });
    const seen = new Set(existing.map((e) => `${e.userBenefitId}|${e.periodKey}`));
    const todo = planned.filter((p) => !seen.has(`${p.b.id}|${p.periodKey}`));
    if (!todo.length) return 0;

    let minted = 0;
    const userIds = [...new Set(todo.filter((p) => !p.b.walletCard.profileId).map((p) => p.b.walletCard.wallet.userId))];
    const primaryCache = new Map<string, string | null>();
    if (userIds.length) {
      const profiles = await this.prisma.profile.findMany({
        where: { userId: { in: userIds } },
        orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
        select: { id: true, userId: true },
      });
      for (const p of profiles) if (!primaryCache.has(p.userId)) primaryCache.set(p.userId, p.id);
    }

    const programCache = new Map<string, { id: string; name: string } | null>();
    const allPrograms = await this.prisma.loyaltyProgram.findMany({ select: { id: true, code: true, name: true } });
    for (const p of allPrograms) programCache.set(p.code, { id: p.id, name: p.name });

    for (const { b, window, periodKey } of todo) {
      const userId = b.walletCard.wallet.userId;
      const profileId = b.walletCard.profileId ?? primaryCache.get(userId) ?? null;
      if (!profileId) continue;

      const hint = inferProgramCode(`${b.name} ${b.walletCard.card.name}`);
      const prog = hint ? (programCache.get(hint) ?? null) : null;
      const account = prog
        ? await this.prisma.loyaltyAccount.findFirst({
            where: { userId, profileId, programId: prog.id, archived: false },
            orderBy: { createdAt: 'asc' },
            select: { id: true },
          })
        : null;

      await this.prisma.loyaltyCertificate.upsert({
        where: { userBenefitId_periodKey: { userBenefitId: b.id, periodKey } },
        create: {
          userId,
          profileId,
          programId: prog?.id ?? null,
          accountId: account?.id ?? null,
          category: inferCertificateCategory(b.name),
          name: b.name.slice(0, 160),
          programName: prog ? null : b.walletCard.card.issuer.name,
          issuedAt: window.start,
          expiresAt: window.end,
          quantity: 1,
          potentialValueCents: b.amountPerPeriodCents,
          status: 'AVAILABLE',
          source: 'MANUAL',
          reliability: 80,
          observedAt: now,
          userBenefitId: b.id,
          periodKey,
          walletCardId: b.walletCardId,
        },
        update: {},
      });
      minted++;
    }
    return minted;
  }
}
