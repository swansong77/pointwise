/** BenefitSync's side of the platform seam: activity, the warehouse, approved adds, the daily scan, fixtures. */
import { Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { config } from './config';
import { DEFINITION_SOURCE, DEFINITIONS } from './core/catalog';
import { Observation } from './core/types';
import { ADD_OFFER, ADD_OFFERS_PERMISSION } from './connectors/agent/issuer-scripts';
import { EnrollmentService } from './enroll/enrollment.service';
import { ScanService } from './events/scan.service';
import { ConnectorContext, IConnector } from './platform/connectors/sdk/connector';
import { PrismaService } from './platform/prisma.service';
import { ActivityInput } from './platform/safety/activity';
import { LinkRef, SinkContext, SyncDomain } from './platform/sync/domain';
import { BenefitWarehouse } from './warehouse/benefit-warehouse.service';
import { join } from 'path';
import { mockIssuerRecipe, onPublicAddress } from './connectors/agent/mock-issuer.recipe';
import { BENEFIT_RECORDS } from './connectors/records';
import { RecipeHook } from './platform/sync/domain';
import { SyncSummary } from './platform/events/contract';

const cfg = config();

@Injectable()
export class BenefitDomain implements SyncDomain, OnModuleInit {
  /** recipes: the starters in benefitsync/recipes, and the mock issuer's (headless needs the playwright driver) */
  readonly recipes: RecipeHook = {
    dir: join(__dirname, '..', 'recipes'),
    model: BENEFIT_RECORDS,
    kinds: (r) => (r.pages.some((p) => p.record === 'OFFER') ? ['CARD_BENEFITS', 'MERCHANT_OFFERS'] : ['CARD_BENEFITS']),
    permissions: { [ADD_OFFER]: ADD_OFFERS_PERMISSION },
    fixtures: () => (cfg.mockIssuerUrl && cfg.agentDriver === 'playwright' ? [mockIssuerRecipe(cfg.mockIssuerUrl, cfg.mockIssuerPublicUrl)] : []),
    forRunner: (r) => (cfg.mockIssuerUrl ? onPublicAddress(r, cfg.mockIssuerUrl, cfg.mockIssuerPublicUrl) : r),
  };
  readonly fixturePolicies = config().mockIssuerUrl ? [{ provider: 'MOCK_ISSUER_API', tier: 'API' as const }, { provider: 'MOCK_ISSUER_WEB', tier: 'AGENT' as const }] : [];
  readonly consentExtras = [{ permission: ADD_OFFERS_PERMISSION, action: ADD_OFFER, text: 'Also add offers to my card, but only the ones I approve one by one (at most 10 a day). I can withdraw this by disconnecting.' }];

  constructor(
    private readonly prisma: PrismaService,
    private readonly warehouse: BenefitWarehouse,
    private readonly enrollment: EnrollmentService,
    private readonly scanner: ScanService,
  ) {}

  /** The catalog is data in the repository; it is written to the database at start-up. */
  async onModuleInit() {
    for (const d of DEFINITIONS) {
      const data = { issuer: d.issuer, product: d.product, name: d.name, category: d.category, valueCents: d.valueCents, schedule: d.schedule, overrides: (d.overrides ?? Prisma.JsonNull) as Prisma.InputJsonValue, enrollmentRequired: !!d.enrollmentRequired, terms: d.terms ?? null, merchants: d.merchants, source: DEFINITION_SOURCE };
      await this.prisma.benefitDefinition.upsert({ where: { code: d.code }, create: { code: d.code, ...data }, update: data });
    }
  }

  /** Near a period end with credit left, or an added offer about to end: sync sooner. */
  async activityFor(link: LinkRef, now: Date): Promise<ActivityInput> {
    const member = await this.prisma.member.findUniqueOrThrow({ where: { id: link.memberId }, select: { upcomingTravelAt: true, lastActiveAt: true } });
    const cards = await this.prisma.cardAccount.findMany({ where: { memberId: link.memberId, ...(link.tier === 'EMAIL' ? {} : { linkId: link.id }) }, select: { id: true } });
    const ids = cards.map((c) => c.id);
    const [soonest, lastUse, uses, offer] = await Promise.all([
      this.prisma.benefitInstance.findFirst({ where: { cardId: { in: ids }, periodEnd: { gt: now }, status: { in: ['AVAILABLE', 'PARTIAL'] } }, orderBy: { periodEnd: 'asc' }, select: { periodEnd: true } }),
      this.prisma.benefitUsageEvent.findFirst({ where: { instance: { cardId: { in: ids } } }, orderBy: { observedAt: 'desc' }, select: { observedAt: true } }),
      this.prisma.benefitUsageEvent.count({ where: { instance: { cardId: { in: ids } }, observedAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } } }),
      this.prisma.merchantOffer.findFirst({ where: { cardId: { in: ids }, state: 'ADDED', expiresAt: { gt: now } }, orderBy: { expiresAt: 'asc' }, select: { expiresAt: true } }),
    ]);
    return { now, lastBalanceChangeAt: lastUse?.observedAt ?? null, recentTransactions: uses, upcomingTravelAt: member.upcomingTravelAt, nearestCertificateExpiry: offer?.expiresAt ?? null, statusExpiry: soonest?.periodEnd ?? null, lastMemberActiveAt: member.lastActiveAt };
  }

  apply(ctx: SinkContext, obs: Observation[]) {
    return this.warehouse.apply(ctx, obs);
  }

  /**
   * The SyncResult summary for an issuer link: its cards' current benefit periods (credits) and its offers. There is
   * no points balance or elite status here; accountId is the first card read through this link.
   */
  async summarize(link: LinkRef): Promise<(SyncSummary & { accountId: string | null }) | null> {
    if (link.tier === 'EMAIL') return null;
    const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
    const now = new Date();
    const cards = await this.prisma.cardAccount.findMany({
      where: { linkId: link.id },
      orderBy: { externalKey: 'asc' },
      include: { benefits: { where: { periodEnd: { gte: now } }, include: { definition: { select: { name: true } } } }, offers: true },
    });
    if (!cards.length) return null;
    const benefits = cards.flatMap((c) => [
      ...c.benefits.map((b) => ({ kind: 'STATEMENT_CREDIT', name: `${c.product}: ${b.definition.name}`, expiresAt: day(b.periodEnd), valueCents: b.valueCents, usedCents: b.usedCents, totalCents: b.valueCents, state: b.status })),
      ...c.offers.map((o) => ({ kind: 'OFFER', name: `${o.merchant}: ${o.title}`, expiresAt: day(o.expiresAt), valueCents: o.rewardCents ?? null, state: o.state })),
    ]);
    return { accountId: cards[0].id, balances: null, eliteStatus: null, benefits };
  }

  afterRead(link: LinkRef, connector: IConnector, ctx: ConnectorContext, now: Date) {
    return this.enrollment.afterRead(link, connector, ctx, now);
  }

  dailyScan(now: Date) {
    return this.scanner.scan(now);
  }
}
