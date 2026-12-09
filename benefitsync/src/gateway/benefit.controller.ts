/**
 * BenefitSync's routes on top of the platform API. Tenant-scoped like every platform route: an id from another
 * tenant behaves exactly like one that does not exist.
 */
import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Req as R, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { DEFINITIONS, normalizeProductCode } from '../core/catalog';
import { emailRecord } from '../platform/connectors/email/mailbox.connector';
import { CardView, optimize } from '../engine/optimize';
import { recommend } from '../engine/recommend';
import { EnrollmentService } from '../enroll/enrollment.service';
import { ISSUER_MAIL_PARSER } from '../connectors/email/issuer-mail';
import { parse, Req, tenantOf } from '../platform/gateway/util';
import { PrismaService } from '../platform/prisma.service';
import { ApiKeyGuard, Scopes } from '../platform/tenancy/auth.guard';
import { BenefitWarehouse, instanceDetail } from '../warehouse/benefit-warehouse.service';

const PRODUCT_NAME = (p: string) => p.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

@Controller('v1')
@UseGuards(ApiKeyGuard)
export class BenefitController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly warehouse: BenefitWarehouse,
    private readonly enrollment: EnrollmentService,
  ) {}

  private async member(tenantId: string, id: string) {
    const m = await this.prisma.member.findFirst({ where: { id, tenantId } });
    if (!m) throw new NotFoundException('Member not found');
    return m;
  }

  /** The household's cards with their current benefits and offers, ready for optimize/recommend. */
  private async cardViews(tenantId: string, householdId: string, now: Date): Promise<CardView[]> {
    const h = await this.prisma.household.findFirst({ where: { id: householdId, tenantId }, include: { members: { include: { cards: true } } } });
    if (!h) throw new NotFoundException('Household not found');
    const out: CardView[] = [];
    for (const m of h.members)
      for (const c of m.cards) {
        await this.prisma.$transaction((tx) => this.warehouse.ensureInstances(tx, c, now));
        const [instances, offers] = await Promise.all([
          this.prisma.benefitInstance.findMany({ where: { cardId: c.id, periodStart: { lte: now }, periodEnd: { gt: now } }, include: { definition: true } }),
          this.prisma.merchantOffer.findMany({ where: { cardId: c.id, state: { in: ['AVAILABLE', 'ADDED', 'USED'] } }, orderBy: { firstSeenAt: 'asc' } }),
        ]);
        out.push({
          id: c.id,
          memberId: m.id,
          memberName: m.displayName,
          product: c.product,
          label: `${PRODUCT_NAME(c.product)}${c.last4 ? ` ··${c.last4}` : ''}`,
          benefits: instances.map((i) => ({ instanceId: i.id, definition: i.definition, remainingCents: Math.max(0, i.valueCents - i.usedCents), enrolled: i.enrollment !== 'REQUIRED', enrollmentRequired: i.definition.enrollmentRequired, periodEnd: i.periodEnd })),
          offers: offers.map((o) => ({ id: o.id, merchant: o.merchant, title: o.title, state: o.state, expiresAt: o.expiresAt, spendCents: o.spendCents, rewardCents: o.rewardCents, percentBp: o.percentBp, capCents: o.capCents })),
        });
      }
    return out;
  }

  /** A card the tenant already knows about (PointWise wallet card), so benefits exist before any issuer link. */
  @Post('members/:id/cards')
  @Scopes('connect:write')
  async addCard(@R() req: Req, @Param('id') id: string, @Body() body: unknown) {
    const tenantId = tenantOf(req);
    await this.member(tenantId, id);
    const b = parse(z.object({ issuer: z.string().min(2).max(40), product: z.string().min(2).max(60), last4: z.string().regex(/^\d{4,5}$/).optional(), anniversary: z.coerce.date().optional(), externalKey: z.string().max(120).optional() }), body);
    const product = normalizeProductCode(b.issuer, b.product);
    const externalKey = b.externalKey ?? `manual:${product}:${b.last4 ?? 'x'}`;
    const card = await this.prisma.cardAccount.upsert({
      where: { memberId_externalKey: { memberId: id, externalKey } },
      create: { tenantId, memberId: id, issuer: b.issuer.toUpperCase(), product, externalKey, last4: b.last4 ?? null, anniversary: b.anniversary ?? null },
      update: { product, last4: b.last4 ?? undefined, anniversary: b.anniversary ?? undefined },
    });
    const { instances } = await this.prisma.$transaction((tx) => this.warehouse.ensureInstances(tx, card, new Date()));
    return { card, benefits: instances.map(instanceDetail) };
  }

  @Get('households/:id/benefits')
  @Scopes('accounts:read')
  async benefits(@R() req: Req, @Param('id') id: string) {
    const now = new Date();
    const cards = await this.cardViews(tenantOf(req), id, now);
    return cards.map((c) => ({ cardId: c.id, memberId: c.memberId, member: c.memberName, card: c.label, product: c.product, benefits: c.benefits.map((b) => ({ instanceId: b.instanceId, name: b.definition.name, category: b.definition.category, remainingCents: b.remainingCents, enrollmentRequired: b.enrollmentRequired, enrolled: b.enrolled, periodEnd: b.periodEnd })) }));
  }

  @Get('households/:id/offers')
  @Scopes('accounts:read')
  async offers(@R() req: Req, @Param('id') id: string) {
    const cards = await this.cardViews(tenantOf(req), id, new Date());
    return cards.flatMap((c) => c.offers.map((o) => ({ ...o, cardId: c.id, card: c.label, memberId: c.memberId, member: c.memberName })));
  }

  @Get('households/:id/recommendations')
  @Scopes('accounts:read')
  async recommendations(@R() req: Req, @Param('id') id: string) {
    const now = new Date();
    return recommend(await this.cardViews(tenantOf(req), id, now), now);
  }

  /** Best card, benefit and offer for a merchant, purchase, subscription, travel booking or household expense. */
  @Post('households/:id/optimize')
  @Scopes('accounts:read')
  @HttpCode(200)
  async optimize(@R() req: Req, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ merchant: z.string().min(1).max(120), category: z.string().max(40).nullable().optional(), amountCents: z.number().int().positive().max(100_000_00), kind: z.enum(['PURCHASE', 'SUBSCRIPTION', 'TRAVEL', 'EXPENSE', 'MERCHANT']).optional() }), body);
    const now = new Date();
    const options = optimize(b, await this.cardViews(tenantOf(req), id, now), now);
    return { best: options[0] ?? null, options };
  }

  /**
   * The member approved adding these offers (one approval per offer). Only these are ever added, after the next
   * read, under the caps. Needs the ADD_OFFERS permission the member granted on the connect page.
   */
  @Post('offers/enroll')
  @Scopes('sync:run')
  @HttpCode(200)
  async enroll(@R() req: Req, @Body() body: unknown) {
    const b = parse(z.object({ offerIds: z.array(z.string().uuid()).min(1).max(20), approvedBy: z.string().min(1).max(120), approvedAt: z.coerce.date(), approvalText: z.string().min(5).max(300).default('The member approved adding this offer.') }), body);
    if (Date.now() - b.approvedAt.getTime() > 72 * 3_600_000 || b.approvedAt.getTime() > Date.now() + 5 * 60_000) throw new BadRequestException('The approval must be from the last 72 hours');
    return this.enrollment.request(tenantOf(req), b.offerIds, b.approvedBy, b.approvedAt, b.approvalText);
  }

  /** Tier 4: the member confirms they used a benefit. */
  @Post('benefits/:id/usage')
  @Scopes('connect:write')
  @HttpCode(200)
  async usage(@R() req: Req, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ amountCents: z.number().int().positive().max(10_000_00), confirmedBy: z.string().min(1).max(120) }), body);
    const r = await this.warehouse.confirmUsage(tenantOf(req), id, b.amountCents, b.confirmedBy, new Date());
    if (!r) throw new NotFoundException('Benefit not found');
    return instanceDetail(r);
  }

  /** Forwarded issuer mail (statement credits, offers added or earned, enrollments). Only observations are kept. */
  @Post('members/:id/email')
  @Scopes('connect:write')
  @HttpCode(200)
  async forwarded(@R() req: Req, @Param('id') id: string, @Body() body: unknown) {
    const tenantId = tenantOf(req);
    await this.member(tenantId, id);
    const b = parse(z.object({ fromDomain: z.string().min(3).max(200), subject: z.string().max(500).default(''), text: z.string().min(1).max(200_000), receivedAt: z.coerce.date().optional() }), body);
    const obs = ISSUER_MAIL_PARSER.normalize([emailRecord(b.fromDomain.toLowerCase(), b.subject, b.text, b.receivedAt ?? new Date())]);
    if (!obs.length) return { recognized: false, observations: 0, changes: 0 };
    const r = await this.warehouse.apply({ tenantId, memberId: id, linkId: null, tier: 'EMAIL', reliability: 80, now: new Date() }, obs);
    return { recognized: true, observations: obs.length, changes: r.changes };
  }

  @Get('catalog/benefits')
  @Scopes('accounts:read')
  catalog() {
    return DEFINITIONS.map((d) => ({ ...d, verified: false }));
  }
}
