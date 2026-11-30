// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
import { randomUUID } from 'crypto';
import { masterKey, open, seal, unwrapDataKey } from './envelope';
import { SecretRef, SecretVault } from './vault';

/** Where the sealed values are kept; Postgres in the service, a Map in tests. */
export interface SealedStore {
  get(id: string): Promise<{ tenantId: string; sealed: string } | null>;
  set(id: string, tenantId: string, sealed: string): Promise<void>;
  delete(id: string): Promise<void>;
}

export class MemorySealedStore implements SealedStore {
  readonly rows = new Map<string, { tenantId: string; sealed: string }>();
  async get(id: string) {
    return this.rows.get(id) ?? null;
  }
  async set(id: string, tenantId: string, sealed: string) {
    this.rows.set(id, { tenantId, sealed });
  }
  async delete(id: string) {
    this.rows.delete(id);
  }
}

/**
 * Default vault: AES-256-GCM with a per-tenant data key (wrapped by the master key). The data key is bound to the
 * tenant, and each value to its reference, so neither can be swapped.
 */
export class LocalEnvelopeVault implements SecretVault {
  readonly kind = 'local';
  private readonly master: Buffer;

  constructor(
    private readonly store: SealedStore,
    /** the tenant's wrapped data key (Tenant.dataKeyEnc) */
    private readonly wrappedKeyOf: (tenantId: string) => Promise<string>,
    master?: string,
  ) {
    this.master = masterKey(master);
  }

  private async key(tenantId: string) {
    return unwrapDataKey(this.master, await this.wrappedKeyOf(tenantId), tenantId);
  }

  private id(ref: SecretRef): string {
    if (!ref.ref.startsWith('local:')) throw new Error('Not a local vault reference');
    return ref.ref.slice(6);
  }

  async put(tenantId: string, purpose: string, value: string): Promise<SecretRef> {
    const id = `${purpose.replace(/[^a-z0-9-]/gi, '').slice(0, 20)}-${randomUUID()}`;
    await this.store.set(id, tenantId, seal(await this.key(tenantId), Buffer.from(value, 'utf8'), `${tenantId}:${id}`));
    return { ref: `local:${id}` };
  }

  async get(tenantId: string, ref: SecretRef): Promise<string> {
    const id = this.id(ref);
    const row = await this.store.get(id);
    if (!row || row.tenantId !== tenantId) throw new Error('Secret not found');
    return open(await this.key(tenantId), row.sealed, `${tenantId}:${id}`).toString('utf8');
  }

  async rotate(tenantId: string, ref: SecretRef, value: string): Promise<void> {
    const id = this.id(ref);
    const row = await this.store.get(id);
    if (!row || row.tenantId !== tenantId) throw new Error('Secret not found');
    await this.store.set(id, tenantId, seal(await this.key(tenantId), Buffer.from(value, 'utf8'), `${tenantId}:${id}`));
  }

  async delete(tenantId: string, ref: SecretRef): Promise<void> {
    const id = this.id(ref);
    const row = await this.store.get(id);
    if (row && row.tenantId === tenantId) await this.store.delete(id);
  }
}
