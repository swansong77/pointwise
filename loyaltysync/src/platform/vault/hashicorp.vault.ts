// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
import { randomUUID } from 'crypto';
import { SecretRef, SecretVault } from './vault';

type Fetch = typeof fetch;

/**
 * Optional adapter for HashiCorp Vault OSS (free, self-hosted), KV version 2. Enabled with LS_VAULT=hashicorp,
 * LS_HCV_ADDR and LS_HCV_TOKEN (compose profile "vault"). Paths are tenant-scoped: <mount>/data/<tenant>/<id>.
 */
export class HashiCorpVault implements SecretVault {
  readonly kind = 'hashicorp';

  constructor(
    private readonly addr: string,
    private readonly token: string,
    private readonly mount = 'secret',
    private readonly http: Fetch = fetch,
  ) {}

  private path(tenantId: string, ref: SecretRef): string {
    if (!ref.ref.startsWith('hcv:')) throw new Error('Not a HashiCorp Vault reference');
    const [t, id] = ref.ref.slice(4).split('/');
    if (t !== tenantId || !id) throw new Error('Secret not found');
    return `${this.addr.replace(/\/$/, '')}/v1/${this.mount}/data/${encodeURIComponent(t)}/${encodeURIComponent(id)}`;
  }

  private async call(url: string, init: RequestInit = {}): Promise<Response> {
    const r = await this.http(url, { ...init, headers: { 'X-Vault-Token': this.token, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(5000) });
    if (!r.ok && r.status !== 404) throw new Error(`Vault responded ${r.status}`);
    return r;
  }

  async put(tenantId: string, purpose: string, value: string): Promise<SecretRef> {
    const ref = { ref: `hcv:${tenantId}/${purpose.replace(/[^a-z0-9-]/gi, '').slice(0, 20)}-${randomUUID()}` };
    await this.call(this.path(tenantId, ref), { method: 'POST', body: JSON.stringify({ data: { value } }) });
    return ref;
  }

  async get(tenantId: string, ref: SecretRef): Promise<string> {
    const r = await this.call(this.path(tenantId, ref));
    if (r.status === 404) throw new Error('Secret not found');
    const body = (await r.json()) as { data?: { data?: { value?: string } } };
    const v = body.data?.data?.value;
    if (typeof v !== 'string') throw new Error('Secret not found');
    return v;
  }

  async rotate(tenantId: string, ref: SecretRef, value: string): Promise<void> {
    await this.call(this.path(tenantId, ref), { method: 'POST', body: JSON.stringify({ data: { value } }) });
  }

  async delete(tenantId: string, ref: SecretRef): Promise<void> {
    await this.call(this.path(tenantId, ref).replace('/data/', '/metadata/'), { method: 'DELETE' });
  }
}
