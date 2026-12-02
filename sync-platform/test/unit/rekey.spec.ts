import { masterKey, newWrappedDataKey, open, seal, unwrapDataKey } from '../../src/vault/envelope';
import { rekey, RekeyDb, rewrapTenant, TenantSecrets } from '../../src/vault/rekey';
import { hashKey } from '../../src/tenancy/keys';

const OLD = 'dev-loyaltysync-master-key-change-me-0123456789';
const NEW = 'a0f1e2d3c4b5a6978877665544332211ffeeddccbbaa';
const OLD_TENANT = 'lsk_devpointwise_0123456789abcdef0123456789abcdef';
const NEW_TENANT = 'lsk_pwls1a2b3c4d_Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Jh1Gf0Ed';
const OLD_ADMIN = 'lsk_devadmin_0123456789abcdef0123456789abcdef';
const NEW_ADMIN = 'lsk_lsadm9f8e7d6c_Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv';

function tenant(id: string, master = OLD, webhook: string | null = 'old-webhook-secret'): TenantSecrets {
  const m = masterKey(master);
  return { id, dataKeyEnc: newWrappedDataKey(m, id), webhookSecretEnc: webhook ? seal(m, Buffer.from(webhook), `wh:${id}`) : null };
}

/** An in-memory stand-in for the two tables. */
function memoryDb(tenants: TenantSecrets[], keys: { id: string; tenantId: string | null; hash: string; prefix: string; scopes: string[]; revokedAt: Date | null; name: string }[]) {
  const db: RekeyDb = {
    tenant: {
      findMany: async () => tenants.map((t) => ({ ...t })),
      update: async ({ where, data }) => Object.assign(tenants.find((t) => t.id === where.id)!, data),
    },
    apiKey: {
      findUnique: async ({ where }) => keys.find((k) => k.hash === where.hash) ?? null,
      create: async ({ data }) => keys.push({ id: `k${keys.length + 1}`, revokedAt: null, ...(data as object) } as (typeof keys)[number]),
      update: async ({ where, data }) => Object.assign(keys.find((k) => k.id === where.id)!, data),
    },
  };
  return { db, tenants, keys };
}

describe('rewrapTenant', () => {
  it('re-wraps the data key without changing it, and the webhook secret', () => {
    const t = tenant('t1');
    const before = unwrapDataKey(masterKey(OLD), t.dataKeyEnc, 't1');
    const r = rewrapTenant(t, masterKey(OLD), masterKey(NEW));
    expect(r.state).toBe('rewrapped');
    expect(unwrapDataKey(masterKey(NEW), r.dataKeyEnc, 't1').equals(before)).toBe(true);
    expect(() => unwrapDataKey(masterKey(OLD), r.dataKeyEnc, 't1')).toThrow();
    expect(open(masterKey(NEW), r.webhookSecretEnc!, 'wh:t1').toString()).toBe('old-webhook-secret');
  });
  it('replaces the webhook secret when a new one is given', () => {
    const r = rewrapTenant(tenant('t1'), masterKey(OLD), masterKey(NEW), 'new-webhook-secret');
    expect(open(masterKey(NEW), r.webhookSecretEnc!, 'wh:t1').toString()).toBe('new-webhook-secret');
  });
  it('leaves a tenant already under the new key as it is (safe to run twice)', () => {
    const t = tenant('t1', NEW);
    const r = rewrapTenant(t, masterKey(OLD), masterKey(NEW));
    expect(r).toEqual({ state: 'current', dataKeyEnc: t.dataKeyEnc, webhookSecretEnc: t.webhookSecretEnc });
  });
  it('refuses a tenant that neither key opens', () => {
    expect(() => rewrapTenant(tenant('t1', 'some-other-master-key-0123456789abcdef'), masterKey(OLD), masterKey(NEW))).toThrow(/neither/);
  });
  it('keeps a tenant with no webhook secret without one', () => {
    expect(rewrapTenant(tenant('t1', OLD, null), masterKey(OLD), masterKey(NEW)).webhookSecretEnc).toBeNull();
  });
});

describe('rekey', () => {
  const setup = () =>
    memoryDb(
      [tenant('pw'), tenant('other', OLD, null)],
      [
        { id: 'k1', tenantId: 'pw', hash: hashKey(OLD_TENANT), prefix: 'devpointwise', scopes: ['accounts:read', 'sync:run'], revokedAt: null, name: 'bootstrap' },
        { id: 'k2', tenantId: null, hash: hashKey(OLD_ADMIN), prefix: 'devadmin', scopes: ['admin'], revokedAt: null, name: 'operator' },
      ],
    );
  const input = { oldMasterKey: OLD, newMasterKey: NEW, oldTenantKey: OLD_TENANT, newTenantKey: NEW_TENANT, newWebhookSecret: 'fresh-webhook', oldAdminKey: OLD_ADMIN, newAdminKey: NEW_ADMIN, bootstrapLabel: 'bootstrap (LS_BOOTSTRAP_TENANT_KEY)' };

  it('moves every tenant, adds the new bootstrap key to the same tenant and revokes the old keys', async () => {
    const { db, tenants, keys } = setup();
    const s = await rekey(db, input);
    expect(s).toEqual({ tenants: 2, rewrapped: 2, current: 0, tenantKey: 'moved', adminKey: 'revoked' });
    for (const t of tenants) expect(unwrapDataKey(masterKey(NEW), t.dataKeyEnc, t.id)).toHaveLength(32);
    expect(open(masterKey(NEW), tenants[0].webhookSecretEnc!, 'wh:pw').toString()).toBe('fresh-webhook');
    const added = keys.find((k) => k.hash === hashKey(NEW_TENANT))!;
    expect(added).toMatchObject({ tenantId: 'pw', prefix: 'pwls1a2b3c4d', scopes: ['accounts:read', 'sync:run'], name: 'bootstrap (LS_BOOTSTRAP_TENANT_KEY)' });
    expect(keys.find((k) => k.id === 'k1')!.revokedAt).toBeInstanceOf(Date);
    expect(keys.find((k) => k.id === 'k2')!.revokedAt).toBeInstanceOf(Date);
    // nothing in the stored values is a plain key
    expect(JSON.stringify(keys)).not.toContain(NEW_TENANT);
  });
  it('is safe to run again', async () => {
    const { db, tenants, keys } = setup();
    await rekey(db, input);
    const snapshot = JSON.stringify(tenants.map((t) => t.dataKeyEnc));
    const s = await rekey(db, input);
    expect(s).toMatchObject({ tenants: 2, rewrapped: 0, current: 2, tenantKey: 'current', adminKey: 'revoked' });
    expect(JSON.stringify(tenants.map((t) => t.dataKeyEnc))).toBe(snapshot);
    expect(keys.filter((k) => k.hash === hashKey(NEW_TENANT))).toHaveLength(1);
  });
  it('with the same keys changes nothing but the master key', async () => {
    const { db, keys } = setup();
    const s = await rekey(db, { oldMasterKey: OLD, newMasterKey: NEW });
    expect(s).toEqual({ tenants: 2, rewrapped: 2, current: 0, tenantKey: 'unchanged', adminKey: 'unchanged' });
    expect(keys.every((k) => k.revokedAt === null)).toBe(true);
  });
  it('rejects a malformed new tenant key before changing anything', async () => {
    const { db, tenants } = setup();
    const before = JSON.stringify(tenants);
    await expect(rekey(db, { ...input, newTenantKey: 'not-a-key' })).rejects.toThrow(/lsk_/);
    expect(JSON.stringify(tenants)).toBe(before);
  });
});
