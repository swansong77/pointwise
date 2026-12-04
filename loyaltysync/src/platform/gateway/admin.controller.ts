// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/** Operator API (admin scope): tenants, provider policies, health and the audit trail. */
import { BadRequestException, Body, Controller, Get, Header, Inject, Param, Put, Post, Query, UseGuards } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { z } from 'zod';
import { PROVIDER_CATALOG, ProviderCatalog, Tier } from '../core/types';
import { CONNECTOR_REGISTRY, ConnectorRegistry } from '../connectors/sdk/registry';
import { PrismaService } from '../prisma.service';
import { CountersService } from '../sync/counters.service';
import { healthScore, rates, reliabilityScore, riskScore } from '../safety/health';
import { intervalHours } from '../safety/frequency';
import { riskClass } from '../safety/risk';
import { ApiKeyGuard, Scopes } from '../tenancy/auth.guard';
import { TenancyService } from '../tenancy/tenancy.service';
import { parse } from './util';

const TIERS = ['API', 'EMAIL', 'AGENT'] as const;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

@Controller('v1/admin')
@UseGuards(ApiKeyGuard)
@Scopes('admin')
export class AdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
    private readonly counters: CountersService,
    private readonly auditLog: AuditService,
    @Inject(CONNECTOR_REGISTRY) private readonly registry: ConnectorRegistry,
    @Inject(PROVIDER_CATALOG) private readonly catalog: ProviderCatalog,
  ) {}

  @Post('tenants')
  createTenant(@Body() body: unknown) {
    const b = parse(z.object({ name: z.string().min(1).max(120), webhookUrl: z.string().url().max(500).nullable().optional() }), body);
    return this.tenancy.createTenant(b.name, b.webhookUrl ?? null);
  }

  @Get('tenants')
  async tenants() {
    return this.prisma.tenant.findMany({ select: { id: true, name: true, webhookUrl: true, active: true, createdAt: true }, orderBy: { createdAt: 'asc' } });
  }

  /** Terms review, frequency, risk override and caps for one provider and tier. */
  @Put('providers/:provider/:tier')
  async setPolicy(@Param('provider') provider: string, @Param('tier') tier: string, @Body() body: unknown) {
    const t = parse(z.enum(TIERS), tier);
    const b = parse(
      z.object({
        termsReviewed: z.boolean().optional(),
        termsNote: z.string().max(500).nullable().optional(),
        frequency: z.enum(['HIGH', 'MEDIUM', 'LOW']).optional(),
        riskOverride: z.enum(['LOW', 'MEDIUM', 'HIGH']).nullable().optional(),
        caps: z.record(z.string(), z.number().int().min(0).max(100)).nullable().optional(),
        /** browser-agent recipes: LOCAL (the member's own browser) or HEADLESS; null = the recipe's default */
        engine: z.enum(['LOCAL', 'HEADLESS']).nullable().optional(),
        /** who accepted the terms risk when turning the provider on (recorded with the date) */
        acceptedBy: z.string().min(1).max(120).optional(),
      }),
      body,
    );
    const code = provider.toUpperCase().slice(0, 40);
    if (b.engine && t !== 'AGENT') throw new BadRequestException('engine applies to browser-agent providers only');
    const method = this.registry.get(code, t)?.meta.recipe?.method;
    if (b.termsReviewed && method && method !== 'agent')
      throw new BadRequestException(method === 'extension' ? `${code} refuses automated browsers: it is read with the PointWise browser extension only, so it cannot be turned on for automated runs` : `${code}'s terms forbid automated access: it cannot be turned on for automated runs`);
    const accepted = b.termsReviewed && b.acceptedBy ? { acceptedBy: b.acceptedBy, acceptedAt: new Date() } : b.termsReviewed === false ? { acceptedBy: null, acceptedAt: null } : {};
    const policy = await this.prisma.providerPolicy.upsert({
      where: { provider_tier: { provider: code, tier: t } },
      create: { provider: code, tier: t, frequency: b.frequency ?? this.catalog.info(code).frequency, termsReviewed: b.termsReviewed ?? false, termsNote: b.termsNote ?? null, riskOverride: b.riskOverride ?? null, caps: b.caps ?? undefined, engine: b.engine ?? null, ...accepted },
      update: { frequency: b.frequency, termsReviewed: b.termsReviewed, termsNote: b.termsNote, riskOverride: b.riskOverride, caps: b.caps === null ? undefined : b.caps, engine: b.engine, ...accepted },
    });
    await this.auditLog.log({ tenantId: null, actor: 'operator', action: 'POLICY', provider: code, outcome: policy.termsReviewed ? 'ENABLED' : 'DISABLED', detail: { tier: t, engine: policy.engine, acceptedBy: policy.acceptedBy, changed: Object.keys(b) } });
    return policy;
  }

  /** Health, reliability and risk per provider and tier, from the last 14 days. */
  @Get('providers/health')
  async health(@Query('days') daysQ?: string) {
    const now = new Date();
    const days = Math.min(90, Math.max(1, Number(daysQ ?? 14) || 14));
    const policies = await this.prisma.providerPolicy.findMany();
    const keys = new Map<string, { provider: string; tier: Tier }>();
    for (const c of this.registry.list()) keys.set(`${c.meta.provider}:${c.meta.tier}`, { provider: c.meta.provider, tier: c.meta.tier });
    for (const p of policies) keys.set(`${p.provider}:${p.tier}`, { provider: p.provider, tier: p.tier as Tier });
    const out = [];
    for (const { provider, tier } of keys.values()) {
      const rows = await this.counters.health(provider, tier, now, days);
      const r = rates(rows);
      const policy = policies.find((p) => p.provider === provider && p.tier === tier);
      const cls = riskClass(tier, r, policy?.riskOverride ?? null);
      const links = await this.prisma.providerLink.findMany({ where: { provider, tier }, select: { lastSuccessAt: true, status: true } });
      const interval = intervalHours({ frequency: policy?.frequency ?? this.catalog.info(provider).frequency, activity: 0, risk: cls === 'HIGH' ? 'MEDIUM' : cls });
      const reliability = links.length ? Math.round(links.reduce((s, l) => s + reliabilityScore(l.lastSuccessAt, interval, now), 0) / links.length) : null;
      out.push({
        provider,
        tier,
        registered: !!this.registry.get(provider, tier),
        termsReviewed: !!policy?.termsReviewed,
        riskClass: cls,
        healthScore: healthScore(rows, now),
        reliabilityScore: reliability,
        riskScore: riskScore(r, cls),
        rates: r,
        links: { total: links.length, active: links.filter((l) => l.status === 'ACTIVE').length, disabled: links.filter((l) => l.status === 'DISABLED' || l.status === 'PAUSED').length },
      });
    }
    return out.sort((a, b) => b.riskScore - a.riskScore);
  }

  /** The same, as a page for the operator (send the admin key in the Authorization header). */
  @Get('providers/health.html')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async healthPage() {
    const rows = await this.health();
    const tr = rows
      .map((r) => `<tr><td>${esc(r.provider)}</td><td>${esc(r.tier)}</td><td>${r.registered ? 'yes' : 'no'}</td><td>${r.termsReviewed ? 'yes' : 'no'}</td><td class="${esc(r.riskClass)}">${esc(r.riskClass)}</td><td>${r.healthScore}</td><td>${r.reliabilityScore ?? '—'}</td><td>${r.riskScore}</td><td>${(r.rates.captchaRate * 100).toFixed(0)}%</td><td>${(r.rates.mfaRate * 100).toFixed(0)}%</td><td>${(r.rates.throttleRate * 100).toFixed(0)}%</td><td>${(r.rates.loginSuccessRate * 100).toFixed(0)}%</td><td>${r.links.active}/${r.links.total}</td></tr>`)
      .join('');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Provider health</title>
<style>body{font:14px system-ui,sans-serif;margin:16px;color:#111;background:#fff}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ddd;padding:6px;text-align:left}th{background:#f4f4f5}.HIGH{color:#b91c1c;font-weight:600}.MEDIUM{color:#92400e}.LOW{color:#166534}@media(prefers-color-scheme:dark){body{background:#111;color:#eee}th{background:#222}td,th{border-color:#333}}</style></head>
<body><h1>Provider health</h1><p>Last 14 days. Account safety comes first: HIGH risk providers sync only when a member asks.</p>
<table><thead><tr><th>Provider</th><th>Tier</th><th>Connector</th><th>Terms reviewed</th><th>Risk class</th><th>Health</th><th>Reliability</th><th>Risk score</th><th>CAPTCHA</th><th>MFA</th><th>Throttled</th><th>Sign-in success</th><th>Active links</th></tr></thead><tbody>${tr || '<tr><td colspan="13">No providers yet.</td></tr>'}</tbody></table></body></html>`;
  }

  @Get('audit')
  audit(@Query('linkId') linkId?: string, @Query('action') action?: string, @Query('limit') limit?: string) {
    return this.prisma.auditLog.findMany({ where: { ...(linkId ? { linkId } : {}), ...(action ? { action } : {}) }, orderBy: { at: 'desc' }, take: Math.min(500, Number(limit ?? 100) || 100) });
  }

  @Get('catalog')
  catalogList() {
    return this.catalog.list();
  }
}
