// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Moving a service to new keys (a server migration, or replacing a leaked or default key) without losing what members
 * connected. The master key wraps only two values per tenant: the data key (Tenant.dataKeyEnc) and the webhook secret
 * (Tenant.webhookSecretEnc). Everything else in the vault is sealed with the data key, which stays the same, so
 * re-wrapping those two values is the whole job.
 *
 * API keys are stored as hashes, so a new bootstrap or operator key is added next to the old one and the old one revoked.
 * Run it with the service stopped: on start the service looks up its bootstrap key and would create a second tenant if it
 * could not find the new one.
 */
import { masterKey, open, seal } from './envelope';
import { hashKey, prefixOf, TENANT_SCOPES } from '../tenancy/keys';

export interface TenantSecrets {
  id: string;
  dataKeyEnc: string;
  webhookSecretEnc: string | null;
}

export type RewrapResult = { state: 'rewrapped' | 'current'; dataKeyEnc: string; webhookSecretEnc: string | null };

/** Re-wraps one tenant's values from the old master key to the new one. Values already under the new key are left as they are. */
export function rewrapTenant(t: TenantSecrets, oldMaster: Buffer, newMaster: Buffer, newWebhookSecret?: string): RewrapResult {
  const opens = (k: Buffer) => {
    try {
      open(k, t.dataKeyEnc, `dk:${t.id}`);
      return true;
    } catch {
      return false;
    }
  };
  if (opens(newMaster)) {
    const webhookSecretEnc = newWebhookSecret ? seal(newMaster, Buffer.from(newWebhookSecret), `wh:${t.id}`) : t.webhookSecretEnc;
    return { state: 'current', dataKeyEnc: t.dataKeyEnc, webhookSecretEnc };
  }
  if (!opens(oldMaster)) throw new Error(`tenant ${t.id}: its data key opens with neither the old nor the new master key`);
  const dataKey = open(oldMaster, t.dataKeyEnc, `dk:${t.id}`);
  let webhook: Buffer | null = newWebhookSecret ? Buffer.from(newWebhookSecret) : null;
  if (!webhook && t.webhookSecretEnc) webhook = open(oldMaster, t.webhookSecretEnc, `wh:${t.id}`);
  return { state: 'rewrapped', dataKeyEnc: seal(newMaster, dataKey, `dk:${t.id}`), webhookSecretEnc: webhook ? seal(newMaster, webhook, `wh:${t.id}`) : null };
}

/** The few Prisma calls this needs (a transaction client of the service's own schema). */
export interface RekeyDb {
  tenant: {
    findMany(a: { select: { id: true; dataKeyEnc: true; webhookSecretEnc: true } }): Promise<TenantSecrets[]>;
    update(a: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
  };
  apiKey: {
    findUnique(a: { where: { hash: string } }): Promise<{ id: string; tenantId: string | null; scopes: string[]; revokedAt: Date | null } | null>;
    create(a: { data: Record<string, unknown> }): Promise<unknown>;
    update(a: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
  };
}

export interface RekeyInput {
  oldMasterKey: string;
  newMasterKey: string;
  /** the bootstrap (PointWise) tenant key: old and new. The new one is added to the old one's tenant. */
  oldTenantKey?: string;
  newTenantKey?: string;
  /** the bootstrap tenant's new webhook secret (re-sealed under the new master key) */
  newWebhookSecret?: string;
  /** the operator key to revoke (the new one is registered by the service on start) */
  oldAdminKey?: string;
  newAdminKey?: string;
  /** the label the service gives its bootstrap key, e.g. "bootstrap (LS_BOOTSTRAP_TENANT_KEY)" */
  bootstrapLabel?: string;
}

export interface RekeySummary {
  tenants: number;
  rewrapped: number;
  current: number;
  tenantKey: 'moved' | 'current' | 'unchanged' | 'not found';
  adminKey: 'revoked' | 'unchanged' | 'not found';
}

export async function rekey(db: RekeyDb, i: RekeyInput): Promise<RekeySummary> {
  const oldM = masterKey(i.oldMasterKey);
  const newM = masterKey(i.newMasterKey);
  const out: RekeySummary = { tenants: 0, rewrapped: 0, current: 0, tenantKey: 'unchanged', adminKey: 'unchanged' };

  // the bootstrap tenant (its webhook secret is replaced, not just re-wrapped)
  let bootTenant: string | null = null;
  if (i.oldTenantKey && i.newTenantKey && i.oldTenantKey !== i.newTenantKey) {
    const prefix = prefixOf(i.newTenantKey);
    if (!prefix) throw new Error('the new tenant key is not in the lsk_<prefix>_<secret> format');
    const have = await db.apiKey.findUnique({ where: { hash: hashKey(i.newTenantKey) } });
    const old = await db.apiKey.findUnique({ where: { hash: hashKey(i.oldTenantKey) } });
    if (have?.tenantId) {
      bootTenant = have.tenantId;
      out.tenantKey = 'current';
    } else if (old?.tenantId) {
      bootTenant = old.tenantId;
      await db.apiKey.create({ data: { tenantId: old.tenantId, prefix, hash: hashKey(i.newTenantKey), name: i.bootstrapLabel ?? 'bootstrap', scopes: old.scopes.length ? old.scopes : TENANT_SCOPES } });
      out.tenantKey = 'moved';
    } else out.tenantKey = 'not found';
    if (old && !old.revokedAt) await db.apiKey.update({ where: { id: old.id }, data: { revokedAt: new Date() } });
  }

  for (const t of await db.tenant.findMany({ select: { id: true, dataKeyEnc: true, webhookSecretEnc: true } })) {
    out.tenants++;
    const r = rewrapTenant(t, oldM, newM, t.id === bootTenant ? i.newWebhookSecret : undefined);
    if (r.state === 'rewrapped') out.rewrapped++;
    else out.current++;
    if (r.dataKeyEnc !== t.dataKeyEnc || r.webhookSecretEnc !== t.webhookSecretEnc) await db.tenant.update({ where: { id: t.id }, data: { dataKeyEnc: r.dataKeyEnc, webhookSecretEnc: r.webhookSecretEnc } });
  }

  if (i.oldAdminKey && i.oldAdminKey !== i.newAdminKey) {
    const a = await db.apiKey.findUnique({ where: { hash: hashKey(i.oldAdminKey) } });
    if (!a) out.adminKey = 'not found';
    else {
      if (!a.revokedAt) await db.apiKey.update({ where: { id: a.id }, data: { revokedAt: new Date() } });
      out.adminKey = 'revoked';
    }
  }
  return out;
}
