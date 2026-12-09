/** LoyaltySync's side of the platform seam: activity, the warehouse, the daily expiry scan, fixture providers. */
import { Injectable } from '@nestjs/common';
import { Observation } from './core/types';
import { ExpiryService } from './events/expiry.service';
import { PrismaService } from './platform/prisma.service';
import { ActivityInput } from './platform/safety/activity';
import { LinkRef, SinkContext, SyncDomain } from './platform/sync/domain';
import { WarehouseService } from './warehouse/warehouse.service';
import { config } from './config';
import { join } from 'path';
import { mockSiteRecipe, onPublicAddress } from './connectors/agent/mock-site.recipe';
import { LOYALTY_RECORDS } from './connectors/standard';
import { providerInfo } from './core/providers';
import { RecipeHook } from './platform/sync/domain';
import { SyncSummary } from './platform/events/contract';

const cfg = config();

@Injectable()
export class LoyaltyDomain implements SyncDomain {
  /** recipes: the starters in loyaltysync/recipes, and the mock site's (headless needs the playwright driver) */
  readonly recipes: RecipeHook = {
    dir: join(__dirname, '..', 'recipes'),
    model: LOYALTY_RECORDS,
    kinds: (r) => [providerInfo(r.provider).kind],
    fixtures: () => (cfg.mockProviderUrl && cfg.agentDriver === 'playwright' ? [mockSiteRecipe(cfg.mockProviderUrl, cfg.mockProviderPublicUrl)] : []),
    forRunner: (r) => (cfg.mockProviderUrl ? onPublicAddress(r, cfg.mockProviderUrl, cfg.mockProviderPublicUrl) : r),
  };
  readonly fixturePolicies = config().mockProviderUrl ? [{ provider: 'MOCK_HOTEL_API', tier: 'API' as const }, { provider: 'MOCK_AIRLINE_WEB', tier: 'AGENT' as const }] : [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly warehouse: WarehouseService,
    private readonly expiry: ExpiryService,
  ) {}

  /**
   * The SyncResult summary: the account's balance, status and certificates as the warehouse now has them (cash-back
   * portals: the cash balance in cents). A mailbox covers many programs, so it has no single summary.
   */
  async summarize(link: LinkRef): Promise<(SyncSummary & { accountId: string | null }) | null> {
    if (link.tier === 'EMAIL') return null;
    const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
    const acct = await this.prisma.loyaltyAccount.findUnique({
      where: { memberId_provider: { memberId: link.memberId, provider: link.provider } },
      include: { certificates: { orderBy: { name: 'asc' } }, statuses: { orderBy: { observedAt: 'desc' }, take: 1 }, subAccounts: { orderBy: { label: 'asc' } } },
    });
    if (acct) {
      const st = acct.statuses[0];
      return {
        accountId: acct.id,
        balances: { primary: acct.balance, pending: acct.pendingBalance ?? null, unit: 'POINTS' },
        eliteStatus: acct.statusLevel ? { tier: acct.statusLevel, progress: st && st.progress !== null ? { progress: st.progress, ...(st.required !== null ? { required: st.required } : {}) } : {}, expiresAt: day(st?.validThrough) } : null,
        benefits: acct.certificates.map((c) => ({ kind: c.category, name: c.quantity > 1 ? `${c.name} ×${c.quantity}` : c.name, expiresAt: day(c.expiresAt), valueCents: c.valueCents ?? null })),
        ...(acct.subAccounts.length
          ? {
              subAccounts: acct.subAccounts.map((s) => ({
                externalKey: s.externalKey,
                subType: s.subType,
                label: s.label,
                last4: s.last4,
                balance: s.balance,
                pendingBalance: s.pendingBalance,
                status: s.status,
                observedAt: s.observedAt.toISOString(),
              })),
            }
          : {}),
      };
    }
    const cash = await this.prisma.cashbackAccount.findUnique({ where: { memberId_provider: { memberId: link.memberId, provider: link.provider } } });
    if (!cash) return null;
    return { accountId: cash.id, balances: { primary: cash.balanceCents, pending: cash.pendingCents, unit: 'CENTS' }, eliteStatus: null, benefits: [] };
  }

  /** The member's account(s) for this provider (all of them for a mailbox). */
  async activityFor(link: LinkRef, now: Date): Promise<ActivityInput> {
    const member = await this.prisma.member.findUniqueOrThrow({ where: { id: link.memberId }, select: { upcomingTravelAt: true, lastActiveAt: true } });
    const where = link.tier === 'EMAIL' ? { memberId: link.memberId } : { memberId: link.memberId, provider: link.provider };
    const accounts = await this.prisma.loyaltyAccount.findMany({ where, select: { id: true, expiresAt: true } });
    const ids = accounts.map((a) => a.id);
    const [lastBal, cert, status, recent] = await Promise.all([
      this.prisma.balanceSnapshot.findFirst({ where: { accountId: { in: ids } }, orderBy: { observedAt: 'desc' }, select: { observedAt: true } }),
      this.prisma.certificate.findFirst({ where: { accountId: { in: ids }, used: false, expiresAt: { gte: now } }, orderBy: { expiresAt: 'asc' }, select: { expiresAt: true } }),
      this.prisma.statusSnapshot.findFirst({ where: { accountId: { in: ids } }, orderBy: { observedAt: 'desc' }, select: { validThrough: true } }),
      this.prisma.balanceSnapshot.count({ where: { accountId: { in: ids }, observedAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } } }),
    ]);
    const pointsExpiry = accounts.map((a) => a.expiresAt).filter((d): d is Date => !!d && d >= now).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
    return { now, lastBalanceChangeAt: lastBal?.observedAt ?? null, recentTransactions: Math.max(0, recent - 1), upcomingTravelAt: member.upcomingTravelAt, nearestCertificateExpiry: cert?.expiresAt ?? null, statusExpiry: status?.validThrough ?? null, pointsExpiry, lastMemberActiveAt: member.lastActiveAt };
  }

  apply(ctx: SinkContext, obs: Observation[]) {
    return this.warehouse.apply(ctx, obs);
  }

  dailyScan(now: Date) {
    return this.expiry.scan(now);
  }
}
