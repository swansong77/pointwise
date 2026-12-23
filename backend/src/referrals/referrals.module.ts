import { Controller, Get, Injectable, Logger, Module } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'crypto';
import { AuthUser, CurrentUser } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { effectivePlan, periodEndFor } from '../domain/entitlements';

const DAY_MS = 86_400_000;

@Injectable()
export class ReferralsService {
  private readonly log = new Logger(ReferralsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async codeForUser(userId: string): Promise<string> {
    const existing = await this.prisma.referralCode.findUnique({ where: { userId } });
    if (existing) return existing.code;
    for (let i = 0; i < 5; i++) {
      const code = `pw_${randomBytes(5).toString('hex')}`;
      const hit = await this.prisma.referralCode.findUnique({ where: { code } });
      if (hit) continue;
      const created = await this.prisma.referralCode.create({ data: { userId, code } });
      return created.code;
    }
    const fallback = `pw_${userId.replace(/-/g, '').slice(0, 12)}`;
    const row = await this.prisma.referralCode.upsert({ where: { userId }, update: {}, create: { userId, code: fallback } });
    return row.code;
  }

  async summary(userId: string) {
    const [code, referrals] = await Promise.all([
      this.codeForUser(userId),
      this.prisma.referral.findMany({
        where: { referrerUserId: userId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true, rewardDays: true, createdAt: true, qualifiedAt: true, rewardedAt: true },
      }),
    ]);
    const rewarded = referrals.filter((r) => r.status === 'REWARDED');
    return {
      code,
      sharePath: `/signup?ref=${code}`,
      stats: {
        total: referrals.length,
        pending: referrals.filter((r) => r.status === 'PENDING').length,
        qualified: referrals.filter((r) => r.status === 'QUALIFIED').length,
        rewarded: rewarded.length,
        earnedDays: rewarded.reduce((s, r) => s + r.rewardDays, 0),
      },
      referrals,
    };
  }

  /** Attributes a newly registered user to a referrer code (blocks self-referrals and duplicate claims). */
  async attributeSignup(referredUserId: string, referralCode: string | undefined): Promise<boolean> {
    const code = referralCode?.trim();
    if (!code) return false;
    const owner = await this.prisma.referralCode.findUnique({ where: { code } });
    if (!owner || owner.userId === referredUserId) return false;
    const exists = await this.prisma.referral.findUnique({ where: { referredUserId } });
    if (exists) return false;
    await this.prisma.referral.create({
      data: {
        referrerUserId: owner.userId,
        referredUserId,
        code,
        status: 'PENDING',
        rewardDays: 30,
      },
    });
    return true;
  }

  /**
   * Transitions a pending referral to REWARDED and credits both referrer and referred user with bonus PRO days.
   * Never shortens an existing paid PRO period (extends from max(now, currentPeriodEnd)).
   */
  async qualifyAndReward(referredUserId: string, now = new Date()): Promise<boolean> {
    const ref = await this.prisma.referral.findUnique({ where: { referredUserId } });
    if (!ref || ref.status === 'REWARDED') return false;
    // claimed in one statement: two confirmations at the same moment must not both grant the bonus
    const claimed = await this.prisma.referral.updateMany({
      where: { id: ref.id, status: { not: 'REWARDED' } },
      data: { status: 'REWARDED', qualifiedAt: ref.qualifiedAt ?? now, rewardedAt: now },
    });
    if (claimed.count !== 1) return false;
    for (const uid of [ref.referrerUserId, ref.referredUserId]) {
      await this.grantBonusDays(uid, ref.rewardDays, now).catch((e) =>
        this.log.warn(`failed to grant referral bonus to ${uid}: ${(e as Error).message}`),
      );
    }
    return true;
  }

  private async grantBonusDays(userId: string, days: number, now: Date) {
    const sub = await this.prisma.subscription.findUnique({ where: { userId } });
    if (sub?.interval === 'lifetime') return;
    const running = effectivePlan(sub, now) === 'PRO';
    if (running && !sub!.currentPeriodEnd) return; // no end to extend
    const base = running && sub?.currentPeriodEnd ? sub.currentPeriodEnd : now;
    const nextEnd = new Date(base.getTime() + days * DAY_MS);
    await this.prisma.subscription.upsert({
      where: { userId },
      create: {
        userId,
        plan: 'PRO',
        status: 'TRIALING',
        interval: 'month',
        provider: 'mock',
        currentPeriodEnd: nextEnd ?? periodEndFor('month', now),
      },
      update: {
        plan: 'PRO',
        // a running plan only gets longer: a member who canceled stays canceled, with more days left
        status: running ? sub!.status : 'TRIALING',
        interval: sub?.interval ?? 'month',
        currentPeriodEnd: nextEnd,
        ...(running ? {} : { cancelAtPeriodEnd: false }),
      },
    });
  }
}

@ApiTags('referrals')
@ApiBearerAuth()
@Controller('referrals')
export class ReferralsController {
  constructor(private readonly svc: ReferralsService) {}

  @Get()
  summary(@CurrentUser() u: AuthUser) {
    return this.svc.summary(u.sub);
  }
}

@Module({ controllers: [ReferralsController], providers: [ReferralsService], exports: [ReferralsService] })
export class ReferralsModule {}
