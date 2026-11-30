/**
 * LoyaltySync's own routes on top of the platform API: the household's loyalty data (with data age), recommendations,
 * and forwarded email. Tenant-scoped like every platform route.
 */
import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Req as R, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { providerInfo } from '../core/providers';
import { emailRecord, normalizeEmail } from '../connectors/email/email.connector';
import { hoursSince, mask, parse, Req, tenantOf } from '../platform/gateway/util';
import { PrismaService } from '../platform/prisma.service';
import { inBackoff } from '../platform/safety/backoff';
import { INTERVAL_HOURS } from '../platform/safety/frequency';
import { SyncService } from '../platform/sync/sync.service';
import { ApiKeyGuard, Scopes } from '../platform/tenancy/auth.guard';
import { recommend } from '../recommend/recommend';
import { WarehouseService } from '../warehouse/warehouse.service';

@Controller('v1')
@UseGuards(ApiKeyGuard)
export class LoyaltyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: SyncService,
    private readonly warehouse: WarehouseService,
  ) {}

  private async member(tenantId: string, id: string) {
    const m = await this.prisma.member.findFirst({ where: { id, tenantId } });
    if (!m) throw new NotFoundException('Member not found');
    return m;
  }

  /** The household's loyalty data, with how old each value is. Unavailable providers show their last known values. */
  @Get('households/:id')
  @Scopes('accounts:read')
  async household(@R() req: Req, @Param('id') id: string) {
    const tenantId = tenantOf(req);
    const now = new Date();
    const h = await this.prisma.household.findFirst({
      where: { id, tenantId },
      include: { members: { include: { accounts: { include: { certificates: { where: { used: false } } } }, links: { include: { state: true } } } } },
    });
    if (!h) throw new NotFoundException('Household not found');
    const cash = await this.prisma.cashbackAccount.findMany({ where: { tenantId, memberId: { in: h.members.map((m) => m.id) } } });
    return {
      id: h.id,
      externalRef: h.externalRef,
      name: h.name,
      members: h.members.map((m) => ({
        id: m.id,
        displayName: m.displayName,
        relationship: m.relationship,
        externalRef: m.externalRef,
        accounts: m.accounts.map((a) => {
          const link = m.links.find((l) => l.provider === a.provider) ?? m.links.find((l) => l.tier === 'EMAIL');
          const age = hoursSince(a.lastSyncAt, now);
          const limit = INTERVAL_HOURS[providerInfo(a.provider).frequency].base * 2;
          const stale = !link || link.status !== 'ACTIVE' || inBackoff(link.state?.backoffUntil, now) || age === null || age > limit;
          return { id: a.id, provider: a.provider, programType: a.programType, last4: a.accountLast4, statusLevel: a.statusLevel, balance: a.balance, pendingBalance: a.pendingBalance, estimatedValueCents: a.estimatedValueCents, expiresAt: a.expiresAt, lastSyncAt: a.lastSyncAt, dataAgeHours: age, stale, certificates: a.certificates.map((c) => ({ id: c.id, category: c.category, name: c.name, quantity: c.quantity, valueCents: c.valueCents, expiresAt: c.expiresAt })) };
        }),
        cashback: cash.filter((c) => c.memberId === m.id).map((c) => ({ provider: c.provider, balanceCents: c.balanceCents, pendingCents: c.pendingCents, lifetimeCents: c.lifetimeCents, expiresAt: c.expiresAt, dataAgeHours: hoursSince(c.lastSyncAt, now) })),
        links: m.links.map((l) => this.linkView(l)),
      })),
    };
  }

  private linkView(l: { id: string; provider: string; tier: string; status: string; username: string | null; consentAt: Date | null; lastSyncAt: Date | null; lastSuccessAt: Date | null; state?: { nextRunAt: Date; backoffUntil: Date | null; failureCount: number; disabledReason: string | null; tierOverride: string | null } | null }) {
    return { id: l.id, provider: l.provider, tier: l.tier, status: l.status, username: mask(l.username), consentAt: l.consentAt, lastSyncAt: l.lastSyncAt, lastSuccessAt: l.lastSuccessAt, nextRunAt: l.state?.nextRunAt ?? null, backoffUntil: l.state?.backoffUntil ?? null, failureCount: l.state?.failureCount ?? 0, disabledReason: l.state?.disabledReason ?? null, demotedTo: l.state?.tierOverride ?? null };
  }

  @Get('households/:id/recommendations')
  @Scopes('accounts:read')
  async recommendations(@R() req: Req, @Param('id') id: string) {
    const tenantId = tenantOf(req);
    const h = await this.prisma.household.findFirst({ where: { id, tenantId }, include: { members: { include: { accounts: { include: { certificates: true, statuses: { orderBy: { observedAt: 'desc' }, take: 1 } } } } } } });
    if (!h) throw new NotFoundException('Household not found');
    const accounts = h.members.flatMap((m) => m.accounts.map((a) => ({ memberId: m.id, memberName: m.displayName, provider: a.provider, balance: a.balance, expiresAt: a.expiresAt, statusLevel: a.statusLevel, statusThrough: a.statuses[0]?.validThrough ?? null })));
    const certs = h.members.flatMap((m) => m.accounts.flatMap((a) => a.certificates.map((c) => ({ memberId: m.id, memberName: m.displayName, provider: a.provider, category: c.category, name: c.name, expiresAt: c.expiresAt, valueCents: c.valueCents, used: c.used }))));
    return recommend(accounts, certs, new Date());
  }

  /**
   * Forwarded email (the tenant's inbound address passes the message on). Parsed with the shared rules; nothing is
   * stored but the observations. A notice that needs more than it says (a certificate, a status change) asks the
   * member's other links for a targeted refresh.
   */
  @Post('members/:id/email')
  @Scopes('connect:write')
  @HttpCode(200)
  async forwarded(@R() req: Req, @Param('id') id: string, @Body() body: unknown) {
    const tenantId = tenantOf(req);
    await this.member(tenantId, id);
    const b = parse(z.object({ fromDomain: z.string().min(3).max(200), subject: z.string().max(500).default(''), text: z.string().min(1).max(200_000), receivedAt: z.coerce.date().optional() }), body);
    const obs = normalizeEmail([emailRecord(b.fromDomain.toLowerCase(), b.subject, b.text, b.receivedAt ?? new Date())]);
    if (!obs.length) return { recognized: false, observations: 0, changes: 0, hinted: [] };
    const applied = await this.warehouse.apply({ tenantId, memberId: id, linkId: null, tier: 'EMAIL', reliability: 80, now: new Date() }, obs);
    const hinted: string[] = [];
    for (const provider of new Set(obs.map((o) => o.provider))) {
      const mine = obs.filter((o) => o.provider === provider);
      if (mine.some((o) => o.field === 'balance')) continue;
      const fields = [...new Set(mine.map((o) => (o.entity === 'CERTIFICATE' ? 'certificates' : o.entity === 'STATUS' || o.field === 'statusLevel' ? 'status' : 'balance')))];
      for (const l of await this.prisma.providerLink.findMany({ where: { tenantId, memberId: id, provider, status: 'ACTIVE', tier: { in: ['API', 'AGENT'] } } })) {
        await this.sync.hint(l.id, fields);
        hinted.push(l.id);
      }
    }
    return { recognized: true, provider: obs[0].provider, observations: obs.length, changes: applied.changes, hinted };
  }
}
