// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * The local runner's API and the operator's recipe and runner settings.
 *
 *   POST /v1/admin/runners/pair-code   admin   a one-time code (ten minutes) for `sync.sh setup` to pair a runner
 *   GET  /v1/admin/runners             admin   paired runners
 *   DELETE /v1/admin/runners/:id       admin   unpair (the runner's key is revoked)
 *   GET  /v1/admin/recipes             admin   recipes and their providers' settings
 *   GET  /v1/admin/recipes/:provider   admin   one recipe (teach mode starts from it)
 *   PUT  /v1/admin/recipes/:provider   admin   upload a recorded (taught) recipe
 *   POST /v1/runner/pair               public  code → the runner's own key (scope runner)
 *   GET  /v1/runner/jobs?wait=25       runner  claim the next job (long poll)
 *   POST /v1/runner/jobs/:id/result    runner  records or a signal
 *   GET  /v1/runner/recipes[/:p]       runner  recipes, as this computer sees them (sync.sh test / teach)
 *
 * A runner key belongs to one tenant and can do nothing but these runner routes.
 */
import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Inject, NotFoundException, Param, Post, Put, Query, Req as R, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { RunnerResultSchema } from '../connectors/agent/recipe.connector';
import { PrismaService } from '../prisma.service';
import { RecipeService } from '../recipes/recipe.service';
import { FILL_SIGN_IN, newPairCode, pairHash, PAIR_CODE_MINUTES, safeToRelease } from '../runner/runner.service';
import { AuditService } from '../audit/audit.service';
import { SECRET_VAULT, SecretVault } from '../vault/vault';
import { ApiKeyGuard, Principal, Public, Scopes } from '../tenancy/auth.guard';
import { hashKey, newApiKey } from '../tenancy/keys';
import { PlatformConfig as Config, CONFIG } from '../config';
import { parse } from './util';

type Req = { principal?: Principal; headers: Record<string, string | string[] | undefined> };
const MAX_WAIT_S = 25;

@Controller('v1')
@UseGuards(ApiKeyGuard)
export class RunnerController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly recipes: RecipeService,
    @Inject(CONFIG) private readonly cfg: Config,
    private readonly audit: AuditService,
    @Inject(SECRET_VAULT) private readonly vault: SecretVault,
  ) {}

  /**
   * The member's sign-in for this job, when they asked PointWise Sync to fill it in (FILL_SIGN_IN on the link) and a
   * credential is in the vault. Only inside the claimed job, only over HTTPS or to this computer; every release is audited.
   */
  private async signInFor(req: Req, runnerId: string, link: { id: string; tenantId: string; provider: string; permissions: string[]; vaultRefs: unknown }): Promise<{ username: string; password: string } | null> {
    const ref = ((link.vaultRefs ?? {}) as Record<string, string>).credential;
    if (!link.permissions.includes(FILL_SIGN_IN) || !ref) return null;
    if (!safeToRelease(req)) {
      await this.audit.log({ tenantId: link.tenantId, actor: 'runner', action: 'SECRET_READ', provider: link.provider, linkId: link.id, outcome: 'REFUSED_PLAIN_HTTP', detail: { runnerId } });
      return null;
    }
    try {
      const c = JSON.parse(await this.vault.get(link.tenantId, { ref })) as { username: string; password: string };
      await this.audit.log({ tenantId: link.tenantId, actor: 'runner', action: 'SECRET_READ', provider: link.provider, linkId: link.id, outcome: 'RELEASED_TO_RUNNER', detail: { runnerId } });
      return { username: c.username, password: c.password };
    } catch {
      return null;
    }
  }

  // ───────── operator ─────────

  @Post('admin/runners/pair-code')
  @Scopes('admin')
  async pairCode(@Body() body: unknown) {
    const b = parse(z.object({ tenantId: z.string().uuid().optional() }).default({}), body ?? {});
    let tenantId = b.tenantId;
    if (!tenantId) {
      // the tenant this install was set up for (PointWise, from the bootstrap key), else the only one
      const boot = this.cfg.bootstrapTenant.apiKey ? await this.prisma.apiKey.findUnique({ where: { hash: hashKey(this.cfg.bootstrapTenant.apiKey) }, select: { tenantId: true } }) : null;
      if (boot?.tenantId) tenantId = boot.tenantId;
      else {
        const tenants = await this.prisma.tenant.findMany({ where: { active: true }, select: { id: true } });
        if (tenants.length !== 1) throw new BadRequestException('Name the tenant (tenantId): there is more than one');
        tenantId = tenants[0].id;
      }
    }
    const code = newPairCode();
    const expiresAt = new Date(Date.now() + PAIR_CODE_MINUTES * 60_000);
    await this.prisma.runnerPairCode.create({ data: { tenantId, hash: pairHash(code), expiresAt } });
    return { code, expiresAt, tenantId };
  }

  @Get('admin/runners')
  @Scopes('admin')
  runners() {
    return this.prisma.runner.findMany({ select: { id: true, tenantId: true, name: true, version: true, createdAt: true, lastSeenAt: true, revokedAt: true }, orderBy: { createdAt: 'asc' } });
  }

  @Delete('admin/runners/:id')
  @Scopes('admin')
  async unpair(@Param('id') id: string) {
    const r = await this.prisma.runner.findUnique({ where: { id } });
    if (!r) throw new NotFoundException();
    await this.prisma.runner.update({ where: { id }, data: { revokedAt: new Date() } });
    await this.prisma.apiKey.update({ where: { id: r.apiKeyId }, data: { revokedAt: new Date() } });
    await this.prisma.runnerJob.updateMany({ where: { runnerId: id, status: 'CLAIMED' }, data: { status: 'EXPIRED', finishedAt: new Date() } });
    return { ok: true };
  }

  @Get('admin/recipes')
  @Scopes('admin')
  async recipeList() {
    const policies = await this.prisma.providerPolicy.findMany({ where: { tier: 'AGENT' } });
    return this.recipes.list().map((r) => {
      const p = policies.find((x) => x.provider === r.provider);
      return { provider: r.provider, name: r.name, service: r.service, hosts: r.hosts, verified: r.verified, source: r.source, prohibited: r.prohibited, method: r.method, termsNote: r.termsNote, defaultEngine: r.defaultEngine, engine: p?.engine ?? null, enabled: !!p?.termsReviewed, acceptedBy: p?.acceptedBy ?? null, acceptedAt: p?.acceptedAt ?? null, pages: r.pages.map((x) => x.name) };
    });
  }

  @Get('admin/recipes/:provider')
  @Scopes('admin')
  recipeJson(@Param('provider') provider: string) {
    const r = this.recipes.recipeOf(provider.toUpperCase());
    if (!r) throw new NotFoundException(`No recipe for ${provider}`);
    return r;
  }

  @Put('admin/recipes/:provider')
  @Scopes('admin')
  async upload(@Param('provider') provider: string, @Body() body: unknown) {
    const p = (body as { provider?: string } | null)?.provider;
    if (p !== provider.toUpperCase()) throw new BadRequestException('the recipe is for another provider');
    try {
      const r = await this.recipes.upload(body);
      return { provider: r.provider, source: r.source, pages: r.pages.map((x) => x.name) };
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
  }

  // ───────── the runner ─────────

  @Post('runner/pair')
  @Public()
  async pair(@Body() body: unknown) {
    const b = parse(z.object({ code: z.string().min(6).max(20), name: z.string().min(1).max(80), version: z.string().max(20).optional() }), body);
    const row = await this.prisma.runnerPairCode.findUnique({ where: { hash: pairHash(b.code) } });
    if (!row || row.usedAt || row.expiresAt < new Date()) throw new ForbiddenException('This pairing code is not valid (they last ten minutes and work once)');
    const used = await this.prisma.runnerPairCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (used.count !== 1) throw new ForbiddenException('This pairing code was already used');
    const k = newApiKey();
    const key = await this.prisma.apiKey.create({ data: { tenantId: row.tenantId, prefix: k.prefix, hash: k.hash, name: `runner: ${b.name}`.slice(0, 80), scopes: ['runner'] } });
    const runner = await this.prisma.runner.create({ data: { tenantId: row.tenantId, apiKeyId: key.id, name: b.name, version: b.version ?? null, lastSeenAt: new Date() } });
    return { runnerId: runner.id, token: k.key };
  }

  private async me(req: Req) {
    const r = await this.prisma.runner.findUnique({ where: { apiKeyId: req.principal!.keyId } });
    if (!r || r.revokedAt) throw new ForbiddenException('This runner was unpaired');
    return r;
  }

  @Get('runner/jobs')
  @Scopes('runner')
  async next(@R() req: Req, @Query('wait') waitQ?: string) {
    const runner = await this.me(req);
    const until = Date.now() + Math.min(MAX_WAIT_S, Math.max(0, Number(waitQ ?? 0) || 0)) * 1000;
    for (;;) {
      // unpaired while this poll was waiting: stop here, never hand it a job
      const still = await this.prisma.runner.update({ where: { id: runner.id }, data: { lastSeenAt: new Date() }, select: { revokedAt: true } });
      if (still.revokedAt) throw new ForbiddenException('This runner was unpaired');
      const job = await this.prisma.runnerJob.findFirst({ where: { tenantId: runner.tenantId, status: 'QUEUED', deadline: { gt: new Date() } }, orderBy: { createdAt: 'asc' } });
      if (job) {
        const claimed = await this.prisma.runnerJob.updateMany({ where: { id: job.id, status: 'QUEUED' }, data: { status: 'CLAIMED', runnerId: runner.id, claimedAt: new Date() } });
        if (claimed.count === 1) {
          const recipe = this.recipes.forRunner(job.provider);
          const link = await this.prisma.providerLink.findUnique({ where: { id: job.linkId }, include: { member: { select: { displayName: true } } } });
          const signIn = link ? await this.signInFor(req, runner.id, link) : null;
          if (!recipe || !link) {
            await this.prisma.runnerJob.update({ where: { id: job.id }, data: { status: 'FAILED', finishedAt: new Date(), result: { signal: 'UNAVAILABLE', message: 'no recipe for this provider' } } });
            continue;
          }
          const spec = job.spec as { hintFields: string[]; action: { type: string; key: string } | null };
          // the profile is per link, so two household members' accounts at one program never share a browser profile
          return { job: { id: job.id, kind: job.kind, linkId: job.linkId, provider: job.provider, member: link.member.displayName, deadline: job.deadline, hintFields: spec.hintFields, action: spec.action, recipe, ...(signIn ? { signIn } : {}) } };
        }
        continue;
      }
      if (Date.now() >= until) return { job: null };
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  @Post('runner/jobs/:id/result')
  @Scopes('runner')
  async result(@R() req: Req, @Param('id') id: string, @Body() body: unknown) {
    const runner = await this.me(req);
    const r = RunnerResultSchema.safeParse(body);
    if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const done = await this.prisma.runnerJob.updateMany({ where: { id, tenantId: runner.tenantId, runnerId: runner.id, status: 'CLAIMED' }, data: { status: r.data.signal ? 'FAILED' : 'DONE', finishedAt: new Date(), result: r.data as object } });
    if (done.count !== 1) throw new NotFoundException('No such claimed job (it may have expired)');
    return { ok: true };
  }

  @Get('runner/recipes')
  @Scopes('runner')
  async runnerRecipes(@R() req: Req) {
    await this.me(req);
    return this.recipes.list().map((r) => this.recipes.forRunner(r.provider));
  }

  @Get('runner/recipes/:provider')
  @Scopes('runner')
  async runnerRecipe(@R() req: Req, @Param('provider') provider: string) {
    await this.me(req);
    const r = this.recipes.forRunner(provider.toUpperCase());
    if (!r) throw new NotFoundException(`No recipe for ${provider}`);
    return r;
  }
}
