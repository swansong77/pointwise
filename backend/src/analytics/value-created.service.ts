import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { feeSavedEvents, preservedEvents, ValueEvent, valueCreated } from '../domain/value-created';
import { LoyaltyCoreModule } from '../loyalty/loyalty.module';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { OffersModule } from '../offers/offers.module';
import { OfferInventoryService } from '../offers/offer-inventory.service';

/** Collects the household's value events from what PointWise has recorded, then scores them (domain/value-created). */
@Injectable()
export class ValueCreatedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly loyalty: LoyaltyService,
    private readonly inventory: OfferInventoryService,
  ) {}

  async events(userId: string, now = new Date()): Promise<ValueEvent[]> {
    const [offers, usages, certs, accounts, pointEvents, changes, cashback, primary] = await Promise.all([
      this.inventory.rows(userId, now),
      this.prisma.benefitUsage.findMany({
        where: { status: 'CONFIRMED', userBenefit: { walletCard: { wallet: { userId } } } },
        select: { amountCents: true, usedOn: true, userBenefit: { select: { name: true, walletCard: { select: { profile: { select: { nickname: true } } } } } } },
      }),
      this.prisma.loyaltyCertificate.findMany({ where: { userId, status: 'USED', usedAt: { not: null } }, select: { name: true, usedAt: true, quantity: true, potentialValueCents: true, valueCents: true, profile: { select: { nickname: true } } } }),
      this.loyalty.accounts(userId, now),
      this.prisma.loyaltyEvent.findMany({ where: { userId }, select: { accountId: true, kind: true, points: true, balanceAfter: true, occurredAt: true }, orderBy: { occurredAt: 'asc' } }),
      this.prisma.productChange.findMany({
        where: { recordedAs: 'CHANGE', walletCard: { wallet: { userId } } },
        select: { changedOn: true, fromCard: { select: { name: true, annualFeeCents: true } }, toCard: { select: { name: true, annualFeeCents: true } }, walletCard: { select: { profile: { select: { nickname: true } } } } },
      }),
      this.prisma.userCashbackAccount.findMany({ where: { userId, lifetimeCents: { gt: 0 } }, select: { lifetimeCents: true, balanceUpdatedAt: true, createdAt: true, site: { select: { name: true } }, profile: { select: { nickname: true } } } }),
      this.prisma.profile.findFirst({ where: { userId, isPrimary: true }, select: { nickname: true } }),
    ]);
    const me = primary?.nickname ?? null;
    const out: ValueEvent[] = [];
    for (const r of offers) {
      if (r.actualSavingsCents <= 0) continue;
      const when = r.redeemedAt ?? r.activatedAt ?? r.addedAt;
      if (when) out.push({ component: 'OFFERS', date: when, member: r.cardholder ?? null, cents: r.actualSavingsCents, label: r.merchant?.name ?? r.merchantText });
    }
    for (const u of usages) out.push({ component: 'CREDITS', date: u.usedOn, member: u.userBenefit.walletCard.profile?.nickname ?? me, cents: u.amountCents, label: u.userBenefit.name });
    for (const c of certs) out.push({ component: 'CERTIFICATES_REDEEMED', date: c.usedAt as Date, member: c.profile.nickname, cents: (c.valueCents ?? c.potentialValueCents) * Math.max(1, c.quantity), label: c.name });
    const byAccount = new Map(accounts.map((a) => [a.id, a]));
    const grouped = new Map<string, typeof pointEvents>();
    for (const e of pointEvents) grouped.set(e.accountId, [...(grouped.get(e.accountId) ?? []), e]);
    for (const [id, evs] of grouped) {
      const a = byAccount.get(id);
      if (!a) continue;
      for (const e of evs) {
        const pts = Math.abs(e.points);
        if (e.kind === 'REDEEM') out.push({ component: 'POINTS_REDEEMED', date: e.occurredAt, member: a.member, cents: Math.round(pts * a.centsPerPoint), label: `${a.programName}: ${pts.toLocaleString('en-US')} redeemed` });
        else if (e.kind === 'EARN' || e.kind === 'BONUS' || e.kind === 'PURCHASE') out.push({ component: 'POINTS_EARNED', date: e.occurredAt, member: a.member, cents: Math.round(pts * a.centsPerPoint), label: `${a.programName}: ${pts.toLocaleString('en-US')} earned` });
      }
      out.push(...preservedEvents({ member: a.member, program: a.programName, centsPerPoint: a.centsPerPoint, policyType: a.policy.type, policyMonths: a.policy.months }, evs));
    }
    for (const c of changes) out.push(...feeSavedEvents({ member: c.walletCard.profile?.nickname ?? me, from: c.fromCard.name, to: c.toCard.name, fromFeeCents: c.fromCard.annualFeeCents, toFeeCents: c.toCard.annualFeeCents, changedOn: c.changedOn }, now));
    for (const c of cashback) out.push({ component: 'CASHBACK', date: c.balanceUpdatedAt ?? c.createdAt, member: c.profile.nickname, cents: c.lifetimeCents, label: `${c.site.name} cash back` });
    return out;
  }

  async score(userId: string, now = new Date()) {
    return { asOf: now, ...valueCreated(await this.events(userId, now), now) };
  }
}

@ApiTags('analytics')
@ApiBearerAuth()
@Controller('analytics')
export class ValueCreatedController {
  constructor(private readonly svc: ValueCreatedService) {}

  /** Lifetime, this year, this month, household and per-member value created. */
  @Get('value-created') valueCreated(@CurrentUser() u: AuthUser) {
    return this.svc.score(u.sub);
  }
}

@Module({ imports: [LoyaltyCoreModule, OffersModule], controllers: [ValueCreatedController], providers: [ValueCreatedService], exports: [ValueCreatedService] })
export class ValueCreatedModule {}
