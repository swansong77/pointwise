/**
 * Historical card identity remediation script for OPP-CHASE-UR-002.
 * Usage:
 *   npx ts-node -r dotenv/config scripts/repair-card-identities.ts           # dry run
 *   npx ts-node -r dotenv/config scripts/repair-card-identities.ts --apply   # apply repairs
 */
import { PrismaClient } from '@prisma/client';
import { matchWalletCard, normalizeLast4, validateCardIdentityCandidate, WalletCardCandidate } from '../src/domain/balance-reconciliation';

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();
  try {
    const subs = await prisma.subAccountBalance.findMany({
      where: { subType: 'CARD', active: true },
      include: {
        loyaltyAccount: { select: { profileId: true, program: { select: { code: true } }, currency: { select: { code: true } } } },
        walletCard: { include: { card: { select: { name: true } }, profile: { select: { nickname: true, firstName: true, lastName: true } } } },
      },
    });
    const byUser = new Map<string, WalletCardCandidate[]>();
    const holdersByUser = new Map<string, string[]>();

    let repaired = 0;
    let flagged = 0;
    for (const s of subs) {
      if (!byUser.has(s.userId)) {
        const [wcs, profiles] = await Promise.all([
          prisma.walletCard.findMany({
            where: { wallet: { userId: s.userId }, status: { not: 'CLOSED' } },
            select: { id: true, profileId: true, lastFour: true, nickname: true, sourceRef: true, cardholder: true, profile: { select: { nickname: true, firstName: true, lastName: true } }, card: { select: { name: true } } },
          }),
          prisma.profile.findMany({ where: { userId: s.userId }, select: { nickname: true, firstName: true, lastName: true } }),
        ]);
        byUser.set(
          s.userId,
          wcs.map((w) => ({
            id: w.id,
            profileId: w.profileId,
            lastFour: w.lastFour,
            nickname: w.nickname,
            cardholder: w.cardholder,
            cardName: w.card.name,
            sourceRef: w.sourceRef,
            holderName: w.profile?.nickname ?? ([w.profile?.firstName, w.profile?.lastName].filter(Boolean).join(' ') || null),
          })),
        );
        holdersByUser.set(
          s.userId,
          profiles.flatMap((p) => [p.nickname, p.firstName, p.lastName, [p.firstName, p.lastName].filter(Boolean).join(' ')].filter((x): x is string => Boolean(x))),
        );
      }

      const pool = byUser.get(s.userId) ?? [];
      const holders = holdersByUser.get(s.userId) ?? [];
      const linked = s.walletCard
        ? {
            id: s.walletCard.id,
            profileId: s.walletCard.profileId,
            lastFour: s.walletCard.lastFour,
            nickname: s.walletCard.nickname,
            cardholder: s.walletCard.cardholder,
            cardName: s.walletCard.card.name,
            sourceRef: s.walletCard.sourceRef,
            holderName: s.walletCard.profile?.nickname ?? ([s.walletCard.profile?.firstName, s.walletCard.profile?.lastName].filter(Boolean).join(' ') || null),
          }
        : matchWalletCard(pool, s.cardName, s.last4, s.loyaltyAccount.profileId, s.providerAccountId);

      if (linked) {
        const nextProduct = linked.cardName.slice(0, 120);
        const nextNick = linked.nickname?.trim()?.slice(0, 80) || null;
        const nextDisplay = (nextNick ?? nextProduct).slice(0, 120);
        const nextHolder = linked.holderName?.trim()?.slice(0, 80) || s.accountHolderName;
        const changed =
          s.walletCardId !== linked.id ||
          s.cardProductName !== nextProduct ||
          s.cardName !== nextDisplay ||
          s.cardNickname !== nextNick;
        if (changed) {
          repaired++;
          if (apply) {
            await prisma.subAccountBalance.update({
              where: { id: s.id },
              data: {
                walletCardId: linked.id,
                cardProductName: nextProduct,
                cardNickname: nextNick,
                accountHolderName: nextHolder,
                cardName: nextDisplay,
                last4: normalizeLast4(linked.lastFour) ?? s.last4,
                lastError: null,
              },
            });
          }
        }
      } else {
        const chk = validateCardIdentityCandidate(s.cardName, { holderNames: holders });
        if (!chk.ok) {
          flagged++;
          if (apply) {
            await prisma.subAccountBalance.update({
              where: { id: s.id },
              data: { status: 'STALE', lastError: 'Suspect card identity: link card in Wallet or recapture.' },
            });
          }
        }
      }
    }

    console.log(JSON.stringify({ mode: apply ? 'APPLY' : 'DRY_RUN', total: subs.length, repaired, flagged }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
