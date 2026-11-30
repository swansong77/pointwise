// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { PlatformConfig as Config, CONFIG } from '../config';
import { PROVIDER_CATALOG, ProviderCatalog } from '../core/types';
import { PrismaService } from '../prisma.service';
import { SYNC_DOMAIN, SyncDomain } from '../sync/domain';
import { masterKey, newWrappedDataKey, open, seal } from '../vault/envelope';
import { hashKey, newApiKey, prefixOf, Scope, TENANT_SCOPES } from './keys';

@Injectable()
export class TenancyService implements OnModuleInit {
  private readonly log = new Logger('Tenancy');

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly cfg: Config,
    @Inject(SYNC_DOMAIN) private readonly domain: SyncDomain,
    @Inject(PROVIDER_CATALOG) private readonly catalog: ProviderCatalog,
  ) {}

  /** The operator key from LS_ADMIN_KEY is registered (hashed) at start-up. */
  async onModuleInit() {
    await this.registerAdmin();
    await this.bootstrapTenant();
    await this.fixturePolicies();
  }

  /** Fictional fixture providers (the service's mock site): their terms need no review. */
  private async fixturePolicies() {
    for (const { provider, tier } of this.domain.fixturePolicies ?? [])
      await this.prisma.providerPolicy.upsert({ where: { provider_tier: { provider, tier } }, create: { provider, tier, frequency: this.catalog.info(provider).frequency, termsReviewed: true, termsNote: 'fictional fixture provider (mock-site)' }, update: {} });
  }

  /** LS_BOOTSTRAP_TENANT_KEY + LS_BOOTSTRAP_WEBHOOK_SECRET: one tenant with exactly these values (the key is stored hashed). */
  private async bootstrapTenant() {
    const b = this.cfg.bootstrapTenant;
    const prefix = b.apiKey ? prefixOf(b.apiKey) : null;
    if (!b.apiKey || !b.webhookSecret) return;
    if (!prefix) {
      this.log.warn('LS_BOOTSTRAP_TENANT_KEY is not in the lsk_<prefix>_<secret> format; no tenant created');
      return;
    }
    const master = masterKey(this.cfg.masterKey);
    const existing = await this.prisma.apiKey.findUnique({ where: { hash: hashKey(b.apiKey) } });
    if (existing?.tenantId) {
      await this.prisma.tenant.update({ where: { id: existing.tenantId }, data: { webhookUrl: b.webhookUrl || null, webhookSecretEnc: seal(master, Buffer.from(b.webhookSecret), `wh:${existing.tenantId}`) } });
      return;
    }
    const tenant = await this.prisma.tenant.create({ data: { name: b.name, webhookUrl: b.webhookUrl || null, dataKeyEnc: 'pending' } });
    await this.prisma.tenant.update({ where: { id: tenant.id }, data: { dataKeyEnc: newWrappedDataKey(master, tenant.id), webhookSecretEnc: seal(master, Buffer.from(b.webhookSecret), `wh:${tenant.id}`) } });
    await this.prisma.apiKey.create({ data: { tenantId: tenant.id, prefix, hash: hashKey(b.apiKey), name: 'bootstrap (LS_BOOTSTRAP_TENANT_KEY)', scopes: TENANT_SCOPES } });
    this.log.log(`bootstrap tenant "${b.name}" created`);
  }

  private async registerAdmin() {
    const key = this.cfg.adminKey;
    const prefix = key ? prefixOf(key) : null;
    if (!key || !prefix) {
      if (key) this.log.warn('LS_ADMIN_KEY is not in the lsk_<prefix>_<secret> format; no admin key registered');
      return;
    }
    await this.prisma.apiKey.upsert({ where: { hash: hashKey(key) }, create: { prefix, hash: hashKey(key), name: 'operator (LS_ADMIN_KEY)', scopes: ['admin'] }, update: { revokedAt: null } });
  }

  async createTenant(name: string, webhookUrl: string | null) {
    const tenant = await this.prisma.tenant.create({ data: { name, webhookUrl, dataKeyEnc: 'pending' } });
    const master = masterKey(this.cfg.masterKey);
    const secret = randomBytes(32).toString('base64url');
    await this.prisma.tenant.update({ where: { id: tenant.id }, data: { dataKeyEnc: newWrappedDataKey(master, tenant.id), webhookSecretEnc: seal(master, Buffer.from(secret), `wh:${tenant.id}`) } });
    const key = await this.createKey(tenant.id, 'default', TENANT_SCOPES);
    return { tenant: { id: tenant.id, name, webhookUrl }, apiKey: key, webhookSecret: secret };
  }

  async createKey(tenantId: string, name: string, scopes: Scope[]): Promise<string> {
    const k = newApiKey();
    await this.prisma.apiKey.create({ data: { tenantId, prefix: k.prefix, hash: k.hash, name, scopes } });
    return k.key;
  }

  async setWebhook(tenantId: string, url: string | null, rotate: boolean): Promise<string | null> {
    const master = masterKey(this.cfg.masterKey);
    if (!rotate) {
      await this.prisma.tenant.update({ where: { id: tenantId }, data: { webhookUrl: url } });
      const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
      return t.webhookSecretEnc ? open(master, t.webhookSecretEnc, `wh:${tenantId}`).toString('utf8') : null;
    }
    const secret = randomBytes(32).toString('base64url');
    await this.prisma.tenant.update({ where: { id: tenantId }, data: { webhookUrl: url, webhookSecretEnc: seal(master, Buffer.from(secret), `wh:${tenantId}`) } });
    return secret;
  }
}
