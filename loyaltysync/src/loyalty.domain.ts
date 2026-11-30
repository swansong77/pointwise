/** LoyaltySync's side of the platform seam: activity, the warehouse, the daily expiry scan, fixture providers. */
import { Injectable } from '@nestjs/common';
import { Observation } from './core/types';
import { ExpiryService } from './events/expiry.service';
import { PrismaService } from './platform/prisma.service';
import { ActivityInput } from './platform/safety/activity';
import { LinkRef, SinkContext, SyncDomain } from './platform/sync/domain';
import { WarehouseService } from './warehouse/warehouse.service';
import { config } from './config';

@Injectable()
export class LoyaltyDomain implements SyncDomain {
  readonly fixturePolicies = config().mockProviderUrl ? [{ provider: 'MOCK_HOTEL_API', tier: 'API' as const }, { provider: 'MOCK_AIRLINE_WEB', tier: 'AGENT' as const }] : [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly warehouse: WarehouseService,
    private readonly expiry: ExpiryService,
  ) {}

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
