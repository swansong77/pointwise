// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Platform tenant API (households, members, links, approvals, events, webhook). A service adds its own data routes. Every query is scoped by the API key's tenant (tenantOf); ids from the URL are always checked against
 * it, so another tenant's id behaves exactly like one that does not exist.
 */
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Query, Req as R, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { PlatformConfig as Config, CONFIG } from '../config';
import { PROVIDER_CATALOG, ProviderCatalog, Tier } from '../core/types';
import { CONNECTOR_REGISTRY, ConnectorRegistry } from '../connectors/sdk/registry';
import { PrismaService } from '../prisma.service';
import { SyncService } from '../sync/sync.service';
import { ApiKeyGuard, Scopes } from '../tenancy/auth.guard';
import { signToken } from '../tenancy/keys';
import { FILL_SIGN_IN } from '../runner/runner.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { SECRET_VAULT, SecretVault } from '../vault/vault';
import { AuditService } from '../audit/audit.service';
import { mask, parse, Req, tenantOf } from './util';

const REL = ['SELF', 'SPOUSE', 'CHILD', 'PARENT', 'BUSINESS_PARTNER', 'OTHER'] as const;
const CONNECT_TTL = 30 * 60;

@Controller('v1')
@UseGuards(ApiKeyGuard)
export class TenantController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: SyncService,
    private readonly tenancy: TenancyService,
    private readonly audit: AuditService,
    @Inject(CONNECTOR_REGISTRY) private readonly registry: ConnectorRegistry,
    @Inject(SECRET_VAULT) private readonly vault: SecretVault,
    @Inject(CONFIG) private readonly cfg: Config,
    @Inject(PROVIDER_CATALOG) private readonly catalog: ProviderCatalog,
  ) {}

  private async member(tenantId: string, id: string) {
    const m = await this.prisma.member.findFirst({ where: { id, tenantId } });
    if (!m) throw new NotFoundException('Member not found');
    return m;
  }

  private async link(tenantId: string, id: string) {
    const l = await this.prisma.providerLink.findFirst({ where: { id, tenantId }, include: { state: true } });
    if (!l) throw new NotFoundException('Link not found');
    return l;
  }

  // ───────── households and members ─────────

  @Put('households/:externalRef')
  @Scopes('connect:write')
  async upsertHousehold(@R() req: Req, @Param('externalRef') externalRef: string, @Body() body: unknown) {
    const tenantId = tenantOf(req);
    const b = parse(z.object({ name: z.string().min(1).max(120) }), body);
    return this.prisma.household.upsert({ where: { tenantId_externalRef: { tenantId, externalRef: externalRef.slice(0, 120) } }, create: { tenantId, externalRef: externalRef.slice(0, 120), name: b.name }, update: { name: b.name }, include: { members: true } });
  }

  @Post('households/:id/members')
  @Scopes('connect:write')
  async addMember(@R() req: Req, @Param('id') id: string, @Body() body: unknown) {
    const tenantId = tenantOf(req);
    const b = parse(z.object({ displayName: z.string().min(1).max(80), relationship: z.enum(REL).default('SELF'), externalRef: z.string().max(120).optional() }), body);
    const h = await this.prisma.household.findFirst({ where: { id, tenantId }, include: { _count: { select: { members: true } } } });
    if (!h) throw new NotFoundException('Household not found');
    if (b.externalRef) {
      const existing = await this.prisma.member.findFirst({ where: { householdId: id, externalRef: b.externalRef } });
      if (existing) return this.prisma.member.update({ where: { id: existing.id }, data: { displayName: b.displayName, relationship: b.relationship } });
    }
    if (h._count.members >= 100) throw new BadRequestException('A household can have at most 100 members');
    const m = await this.prisma.member.create({ data: { tenantId, householdId: id, displayName: b.displayName, relationship: b.relationship, externalRef: b.externalRef ?? null } });
    if (!h.ownerMemberId && b.relationship === 'SELF') await this.prisma.household.update({ where: { id }, data: { ownerMemberId: m.id } });
    return m;
  }

  /** The tenant tells the activity score about upcoming travel and app use. */
  @Put('members/:id/activity')
  @Scopes('connect:write')
  async activity(@R() req: Req, @Param('id') id: string, @Body() body: unknown) {
    const tenantId = tenantOf(req);
    await this.member(tenantId, id);
    const b = parse(z.object({ upcomingTravelAt: z.coerce.date().nullable().optional(), lastActiveAt: z.coerce.date().nullable().optional() }), body);
    return this.prisma.member.update({ where: { id }, data: b, select: { id: true, upcomingTravelAt: true, lastActiveAt: true } });
  }

  linkView(l: { id: string; provider: string; tier: string; status: string; username: string | null; permissions?: string[]; consentAt: Date | null; lastSyncAt: Date | null; lastSuccessAt: Date | null; state?: { nextRunAt: Date; backoffUntil: Date | null; failureCount: number; disabledReason: string | null; tierOverride: string | null; lastSnapshotHash?: string | null; lastCheckedAt?: Date | null } | null }) {
    return { id: l.id, provider: l.provider, tier: l.tier, status: l.status, permissions: l.permissions ?? [], username: mask(l.username), consentAt: l.consentAt, lastSyncAt: l.lastSyncAt, lastSuccessAt: l.lastSuccessAt, nextRunAt: l.state?.nextRunAt ?? null, backoffUntil: l.state?.backoffUntil ?? null, failureCount: l.state?.failureCount ?? 0, disabledReason: l.state?.disabledReason ?? null, demotedTo: l.state?.tierOverride ?? null, lastSnapshotHash: l.state?.lastSnapshotHash ?? null, lastCheckedAt: l.state?.lastCheckedAt ?? null };
  }

  // ───────── provider links ─────────

  @Get('providers')
  @Scopes('accounts:read')
  async providers() {
    const policies = await this.prisma.providerPolicy.findMany();
    const registered = this.registry.list().map((c) => {
      const p = policies.find((x) => x.provider === c.meta.provider && x.tier === c.meta.tier);
      return {
        provider: c.meta.provider,
        tier: c.meta.tier,
        kinds: c.meta.kinds,
        actions: c.meta.actions,
        name: c.meta.recipe?.name ?? this.catalog.info(c.meta.provider).name,
        // the governor runs a browser-agent or API connector only once its provider is turned on (terms reviewed)
        enabled: c.meta.tier === 'EMAIL' || !!p?.termsReviewed,
        engine: c.meta.engines ? (p?.engine ?? c.meta.defaultEngine ?? null) : null,
        recipe: c.meta.recipe ? { verified: c.meta.recipe.verified, source: c.meta.recipe.source, method: c.meta.recipe.method ?? 'agent' } : null,
      };
    });
    return { connectors: registered, catalog: this.catalog.list() };
  }

  /**
   * Starts a connection. Returns a link and a connectUrl: the member opens it to give consent and, for the agent tier,
   * to type their credentials into LoyaltySync directly — the tenant never sees them.
   */
  @Post('links')
  @Scopes('connect:write')
  async createLink(@R() req: Req, @Body() body: unknown) {
    const tenantId = tenantOf(req);
    const b = parse(z.object({ memberId: z.string().uuid(), provider: z.string().min(2).max(40), tier: z.enum(['API', 'EMAIL', 'AGENT']) }), body);
    await this.member(tenantId, b.memberId);
    const provider = b.provider.toUpperCase();
    if (!this.registry.get(provider, b.tier)) throw new BadRequestException(`No ${b.tier} connector for ${provider}`);
    let link = await this.prisma.providerLink.upsert({
      where: { memberId_provider_tier: { memberId: b.memberId, provider, tier: b.tier } },
      create: { tenantId, memberId: b.memberId, provider, tier: b.tier },
      update: {},
      include: { state: true },
    });
    // connecting again after a disconnect reuses the link: it waits for consent again, and the reply says so (the caller
    // stores this status; answering with the old REVOKED left PointWise showing "Disconnected" for an active link)
    if (link.status === 'REVOKED') link = await this.prisma.providerLink.update({ where: { id: link.id }, data: { status: 'PENDING_CONSENT', consentAt: null }, include: { state: true } });
    await this.audit.log({ tenantId, actor: 'tenant', action: 'API', provider, linkId: link.id, outcome: 'LINK_CREATED' });
    return { link: this.linkView(link), connectUrl: `${this.cfg.publicUrl}/connect/${signToken(this.cfg.masterKey, 'connect', { l: link.id }, CONNECT_TTL)}` };
  }

  @Get('links/:id')
  @Scopes('accounts:read')
  async getLink(@R() req: Req, @Param('id') id: string) {
    const l = await this.link(tenantOf(req), id);
    const select = { trigger: true, status: true, decision: true, observations: true, error: true, startedAt: true } as const;
    const runs = await this.prisma.syncRun.findMany({ where: { linkId: id }, orderBy: { startedAt: 'desc' }, take: 10, select });
    // the last run that did something: refused presses ("not now") are runs too, and could push it out of the ten
    const lastAttempt = await this.prisma.syncRun.findFirst({ where: { linkId: id, status: { notIn: ['SKIPPED', 'NEEDS_APPROVAL'] } }, orderBy: { startedAt: 'desc' }, select });
    return { ...this.linkView(l), runs, lastAttempt };
  }

  /**
   * ADR-036 pre-seeded credential handoff: stores an encrypted credential in this sync service's vault on behalf of a
   * newly created AGENT link, while keeping member consent on `/connect/:token` mandatory before syncing starts.
   */
  @Put('links/:id/credential')
  @Scopes('connect:write')
  @HttpCode(200)
  async setCredential(@R() req: Req, @Param('id') id: string, @Body() body: unknown) {
    const tenantId = tenantOf(req);
    const l = await this.link(tenantId, id);
    if (l.tier !== 'AGENT') throw new BadRequestException('Only AGENT links accept credentials');
    const b = parse(z.object({ username: z.string().min(1).max(200), password: z.string().min(1).max(400) }), body);
    const refs = { ...((l.vaultRefs ?? {}) as Record<string, string>) };
    if (refs.credential) await this.vault.delete(tenantId, { ref: refs.credential }).catch(() => undefined);
    const saved = await this.vault.put(tenantId, 'credential', JSON.stringify({ username: b.username, password: b.password }));
    refs.credential = saved.ref;
    const perms = [...l.permissions.filter((x) => x !== FILL_SIGN_IN), FILL_SIGN_IN];
    await this.prisma.providerLink.update({
      where: { id },
      data: { username: b.username, vaultRefs: refs, permissions: perms },
    });
    await this.audit.log({ tenantId, actor: 'tenant', action: 'SECRET_WRITE', provider: l.provider, linkId: id, outcome: 'CREDENTIAL_HANDOFF' });
    return { stored: true };
  }

  /**
   * A sync the member asked for. Still governed: it may be refused, and says why. `override: true` is the member
   * confirming a sync before the minimum gap (see OVERRIDE_MIN_GAP_MINUTES); every other limit still applies.
   */
  @Post('links/:id/sync')
  @Scopes('sync:run')
  @HttpCode(200)
  async syncNow(@R() req: Req, @Param('id') id: string, @Body() body: unknown) {
    const tenantId = tenantOf(req);
    const l = await this.link(tenantId, id);
    const override = parse(z.object({ override: z.boolean().optional() }).default({}), body ?? {}).override === true;
    if (override) await this.audit.log({ tenantId, actor: 'member', action: 'APPROVAL', provider: l.provider, linkId: id, outcome: 'GAP_OVERRIDE' });
    return this.sync.runOrQueue(id, override ? 'OVERRIDE' : 'MANUAL');
  }

  /** Turns automatic sync back on after it was disabled or paused (the member has fixed the cause). */
  @Post('links/:id/resume')
  @Scopes('sync:run')
  @HttpCode(200)
  async resume(@R() req: Req, @Param('id') id: string) {
    const tenantId = tenantOf(req);
    const l = await this.link(tenantId, id);
    if (l.status === 'REVOKED' || l.status === 'PENDING_CONSENT') throw new BadRequestException('Connect the account first');
    await this.prisma.linkSyncState.upsert({ where: { linkId: id }, create: { linkId: id, nextRunAt: new Date() }, update: { failureCount: 0, backoffUntil: null, disabledReason: null } });
    await this.prisma.humanApproval.updateMany({ where: { linkId: id, status: 'OPEN', kind: { in: ['CAPTCHA', 'RESUME', 'CONSENT'] } }, data: { status: 'COMPLETED', resolvedAt: new Date() } });
    await this.prisma.providerLink.update({ where: { id }, data: { status: 'ACTIVE' } });
    await this.audit.log({ tenantId, actor: 'tenant', action: 'APPROVAL', provider: l.provider, linkId: id, outcome: 'RESUMED' });
    return this.sync.runOrQueue(id, 'RESUME');
  }

  @Delete('links/:id')
  @Scopes('connect:write')
  @HttpCode(200)
  async disconnect(@R() req: Req, @Param('id') id: string) {
    const tenantId = tenantOf(req);
    const l = await this.link(tenantId, id);
    const c = this.registry.get(l.provider, l.tier as Tier);
    const refs = (l.vaultRefs ?? {}) as Record<string, string>;
    if (c) await c.disconnect({ tenantId, linkId: id, memberId: l.memberId, username: l.username, vault: this.vault, vaultRefs: refs, saveRef: async () => undefined, now: new Date(), hintFields: [], permissions: l.permissions, onLogin: async () => undefined, audit: async () => undefined });
    else for (const ref of Object.values(refs)) await this.vault.delete(tenantId, { ref }).catch(() => undefined);
    await this.prisma.providerLink.update({ where: { id }, data: { status: 'REVOKED', vaultRefs: {}, consentAt: null, username: null } });
    await this.audit.log({ tenantId, actor: 'tenant', action: 'SECRET_WRITE', provider: l.provider, linkId: id, outcome: 'DELETED' });
    return { revoked: true };
  }

  /** Event-based refresh: a targeted sync of some fields, when the governor allows it. */
  @Post('sync/hint')
  @Scopes('sync:run')
  @HttpCode(200)
  async hint(@R() req: Req, @Body() body: unknown) {
    const b = parse(z.object({ linkId: z.string().uuid(), fields: z.array(z.string().regex(/^[a-z][a-zA-Z]{1,30}$/)).min(1).max(10) }), body);
    await this.link(tenantOf(req), b.linkId);
    return { nextRunAt: await this.sync.hint(b.linkId, b.fields) };
  }

  // ───────── approvals ─────────

  @Get('approvals')
  @Scopes('accounts:read')
  async approvals(@R() req: Req, @Query('status') status?: string) {
    const tenantId = tenantOf(req);
    const rows = await this.prisma.humanApproval.findMany({ where: { tenantId, ...(status ? { status: status as 'OPEN' } : {}) }, orderBy: { createdAt: 'desc' }, take: 100, include: { link: { select: { provider: true, memberId: true } } } });
    return rows.map((a) => ({ id: a.id, linkId: a.linkId, kind: a.kind, status: a.status, prompt: a.prompt, provider: a.link.provider, memberId: a.link.memberId, createdAt: a.createdAt, expiresAt: a.expiresAt, live: a.live && !!a.liveUntil && a.liveUntil > new Date(), liveUntil: a.liveUntil, approveUrl: a.status === 'OPEN' ? `${this.cfg.publicUrl}/approve/${signToken(this.cfg.masterKey, 'approve', { a: a.id }, 24 * 3600)}` : null }));
  }

  /**
   * The member's verification code for a live MFA wait, passed through by the tenant's app. Accepted only while the
   * browser is still waiting; never stored beyond that wait, never returned, never logged.
   */
  @Post('approvals/:id/code')
  @Scopes('connect:write')
  @HttpCode(202)
  async liveCode(@R() req: Req, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ code: z.string().min(1).max(40) }), body);
    const r = await this.sync.submitLiveCode(id, tenantOf(req), b.code);
    if (r === 'NOT_FOUND') throw new NotFoundException('Approval not found');
    if (r === 'BAD_CODE') throw new BadRequestException('Enter the 4 to 12 letters or digits the program sent');
    if (r === 'NOT_LIVE') throw new ConflictException('This sign-in is no longer waiting for a code');
    return { accepted: true };
  }

  /** The link's latest SyncResult (balances, status, benefits and the snapshot hash). */
  @Get('links/:id/result')
  @Scopes('accounts:read')
  async result(@R() req: Req, @Param('id') id: string) {
    await this.link(tenantOf(req), id);
    const st = await this.prisma.linkSyncState.findUnique({ where: { linkId: id }, select: { lastResult: true, lastCheckedAt: true } });
    if (!st?.lastResult) throw new NotFoundException('No result yet');
    return { ...(st.lastResult as object), lastCheckedAt: st.lastCheckedAt };
  }

  @Post('approvals/:id/cancel')
  @Scopes('sync:run')
  @HttpCode(200)
  async cancelApproval(@R() req: Req, @Param('id') id: string) {
    const tenantId = tenantOf(req);
    const a = await this.prisma.humanApproval.findFirst({ where: { id, tenantId, status: 'OPEN' } });
    if (!a) throw new NotFoundException('Approval not found');
    await this.prisma.humanApproval.update({ where: { id }, data: { status: 'CANCELLED', resolvedAt: new Date() } });
    await this.prisma.providerLink.update({ where: { id: a.linkId }, data: { status: 'PAUSED' } });
    return { cancelled: true };
  }

  // ───────── events and webhook ─────────

  /** Pull alternative to the webhook: events after a cursor (an event's createdAt). */
  @Get('events')
  @Scopes('accounts:read')
  async events(@R() req: Req, @Query('after') after?: string, @Query('limit') limit?: string) {
    const tenantId = tenantOf(req);
    const rows = await this.prisma.outboxEvent.findMany({ where: { tenantId, ...(after ? { createdAt: { gt: new Date(after) } } : {}) }, orderBy: { createdAt: 'asc' }, take: Math.min(500, Number(limit ?? 100) || 100) });
    return rows.map((r) => ({ cursor: r.createdAt.toISOString(), delivered: !!r.deliveredAt, event: r.payload }));
  }

  @Put('webhook')
  @Scopes('webhooks:manage')
  async webhook(@R() req: Req, @Body() body: unknown) {
    const b = parse(z.object({ url: z.string().url().max(500).nullable(), rotateSecret: z.boolean().default(false) }), body);
    const secret = await this.tenancy.setWebhook(tenantOf(req), b.url, b.rotateSecret);
    return { url: b.url, secret: b.rotateSecret ? secret : undefined };
  }
}
