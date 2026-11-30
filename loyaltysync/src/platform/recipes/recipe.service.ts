// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Recipes at start-up and on upload. Starters (the service's recipes/*.json) are seeded into the Recipe table; a
 * recorded recipe (teach mode, uploaded by the operator) replaces its starter and is never overwritten by one. Every
 * stored recipe becomes a RecipeConnector in the registry. Registering a connector does not turn it on: the governor
 * runs it only after the provider is enabled (termsReviewed, with the owner's acceptance recorded).
 */
import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createHash } from 'crypto';
import { readdirSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { PlatformConfig as Config, CONFIG } from '../config';
import { headlessFactory } from '../connectors/agent/browser';
import { parseRecipe, Recipe } from '../connectors/agent/recipe';
import { RecipeConnector } from '../connectors/agent/recipe.connector';
import { CONNECTOR_REGISTRY, ConnectorRegistry } from '../connectors/sdk/registry';
import { PrismaService } from '../prisma.service';
import { RunnerService } from '../runner/runner.service';
import { SYNC_DOMAIN, SyncDomain } from '../sync/domain';

const versionOf = (r: unknown) => createHash('sha256').update(JSON.stringify(r)).digest('hex');

@Injectable()
export class RecipeService implements OnModuleInit {
  private readonly log = new Logger('Recipes');
  private fixtures = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: RunnerService,
    @Inject(CONNECTOR_REGISTRY) private readonly registry: ConnectorRegistry,
    @Inject(SYNC_DOMAIN) private readonly domain: SyncDomain,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  async onModuleInit() {
    const hook = this.domain.recipes;
    if (!hook) return;
    const starters: Recipe[] = [];
    if (existsSync(hook.dir))
      for (const f of readdirSync(hook.dir).filter((x) => x.endsWith('.json')).sort()) {
        try {
          starters.push(parseRecipe(JSON.parse(readFileSync(join(hook.dir, f), 'utf8'))));
        } catch (e) {
          this.log.warn(`${f}: ${(e as Error).message}`);
        }
      }
    for (const r of starters) {
      const version = versionOf(r);
      const have = await this.prisma.recipe.findUnique({ where: { provider: r.provider } });
      if (!have) await this.prisma.recipe.create({ data: { provider: r.provider, json: r as object, version, source: 'starter' } });
      else if (have.source === 'starter' && have.version !== version) await this.prisma.recipe.update({ where: { provider: r.provider }, data: { json: r as object, version } });
    }
    // fixture recipes (the mock site) are built from the configuration each start and are not stored
    for (const r of hook.fixtures?.() ?? []) {
      this.fixtures.add(r.provider);
      this.register(r);
    }
    for (const row of await this.prisma.recipe.findMany()) {
      if (this.fixtures.has(row.provider)) continue;
      try {
        this.register(parseRecipe(row.json));
      } catch (e) {
        this.log.warn(`stored recipe ${row.provider}: ${(e as Error).message}`);
      }
    }
    this.log.log(`${this.registry.list().filter((c) => c.meta.recipe).length} recipe connector(s) registered`);
  }

  private register(r: Recipe) {
    const hook = this.domain.recipes!;
    this.registry.replace(new RecipeConnector(r, hook.model, hook.kinds(r), { headless: this.cfg.agentDriver === 'playwright' ? headlessFactory() : null, runner: this.runner }, hook.permissions ?? {}));
  }

  recipeOf(provider: string): Recipe | null {
    const c = this.registry.get(provider, 'AGENT');
    return c instanceof RecipeConnector ? c.recipe : null;
  }

  /** the recipe as the member's own computer sees it */
  forRunner(provider: string): Recipe | null {
    const r = this.recipeOf(provider);
    return r && this.domain.recipes?.forRunner ? this.domain.recipes.forRunner(r) : r;
  }

  list(): Recipe[] {
    return this.registry
      .list()
      .filter((c): c is RecipeConnector => c instanceof RecipeConnector)
      .map((c) => c.recipe);
  }

  /** A recorded (taught) recipe: stored and registered at once, replacing the starter. */
  async upload(json: unknown): Promise<Recipe> {
    if (!this.domain.recipes) throw new Error('this service has no recipe connectors');
    const r = parseRecipe(json);
    if (r.service !== this.cfg.service) throw new Error(`this recipe is for ${r.service}, not ${this.cfg.service}`);
    if (this.fixtures.has(r.provider)) throw new Error(`${r.provider} is a fixture provider; its recipe comes from the configuration`);
    const rec: Recipe = { ...r, source: 'recorded' };
    await this.prisma.recipe.upsert({ where: { provider: r.provider }, create: { provider: r.provider, json: rec as object, version: versionOf(rec), source: 'recorded' }, update: { json: rec as object, version: versionOf(rec), source: 'recorded' } });
    this.register(rec);
    return rec;
  }
}
