import { masterKey, newWrappedDataKey, open, seal, unwrapDataKey } from '../../src/vault/envelope';
import { HashiCorpVault } from '../../src/vault/hashicorp.vault';
import { LocalEnvelopeVault, MemorySealedStore } from '../../src/vault/local-envelope.vault';

const MASTER = 'unit-test-master-key-0123456789abcdef0123';

describe('envelope encryption', () => {
  it('needs a 32+ character master key', () => {
    expect(() => masterKey('short')).toThrow(/at least 32/);
    expect(masterKey(MASTER)).toHaveLength(32);
  });
  it('seals and opens; tampering or another AAD fails', () => {
    const k = masterKey(MASTER);
    const t = seal(k, Buffer.from('hello'), 'aad');
    expect(open(k, t, 'aad').toString()).toBe('hello');
    expect(() => open(k, t, 'other')).toThrow();
    const parts = t.split('.');
    parts[3] = Buffer.from('xxxxx').toString('base64url');
    expect(() => open(k, parts.join('.'), 'aad')).toThrow();
    expect(() => open(k, 'v2.a.b.c', 'aad')).toThrow(/Unsupported/);
  });
  it('a data key is bound to its tenant', () => {
    const k = masterKey(MASTER);
    const w = newWrappedDataKey(k, 't1');
    expect(unwrapDataKey(k, w, 't1')).toHaveLength(32);
    expect(() => unwrapDataKey(k, w, 't2')).toThrow();
  });
});

describe('LocalEnvelopeVault', () => {
  const k = masterKey(MASTER);
  const keys: Record<string, string> = { t1: newWrappedDataKey(k, 't1'), t2: newWrappedDataKey(k, 't2') };
  const store = new MemorySealedStore();
  const vault = new LocalEnvelopeVault(store, async (t) => keys[t], MASTER);

  it('stores ciphertext only and round-trips', async () => {
    const ref = await vault.put('t1', 'credential', 'p@ssw0rd');
    expect(ref.ref).toMatch(/^local:credential-/);
    const row = [...store.rows.values()][0];
    expect(row.sealed).not.toContain('p@ssw0rd');
    expect(await vault.get('t1', ref)).toBe('p@ssw0rd');
  });
  it('rotates behind the same reference', async () => {
    const ref = await vault.put('t1', 'oauth', 'r1');
    await vault.rotate('t1', ref, 'r2');
    expect(await vault.get('t1', ref)).toBe('r2');
  });
  it('another tenant cannot read, rotate or delete it', async () => {
    const ref = await vault.put('t1', 'session', 's');
    await expect(vault.get('t2', ref)).rejects.toThrow(/not found/);
    await expect(vault.rotate('t2', ref, 'x')).rejects.toThrow(/not found/);
    await vault.delete('t2', ref);
    expect(await vault.get('t1', ref)).toBe('s');
  });
  it('a sealed value moved to another id does not open', async () => {
    const a = await vault.put('t1', 'a', 'one');
    const b = await vault.put('t1', 'b', 'two');
    const ida = a.ref.slice(6);
    const idb = b.ref.slice(6);
    store.rows.set(idb, store.rows.get(ida)!);
    await expect(vault.get('t1', b)).rejects.toThrow();
  });
  it('deletes, and refuses foreign references', async () => {
    const ref = await vault.put('t1', 'x', 'y');
    await vault.delete('t1', ref);
    await expect(vault.get('t1', ref)).rejects.toThrow(/not found/);
    await expect(vault.get('t1', { ref: 'hcv:t1/x' })).rejects.toThrow(/Not a local/);
    await expect(vault.rotate('t1', { ref: 'local:missing' }, 'z')).rejects.toThrow(/not found/);
  });
});

describe('HashiCorpVault (KV v2)', () => {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const kv = new Map<string, string>();
  const fake = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ url, method, body: init.body as string | undefined });
    expect((init.headers as Record<string, string>)['X-Vault-Token']).toBe('tok');
    const key = url.replace('/metadata/', '/data/');
    if (method === 'POST') {
      kv.set(key, JSON.parse(init.body as string).data.value);
      return new Response('{}', { status: 200 });
    }
    if (method === 'DELETE') {
      kv.delete(key);
      return new Response(null, { status: 204 });
    }
    if (url.includes('boom')) return new Response('x', { status: 500 });
    return kv.has(key) ? new Response(JSON.stringify({ data: { data: { value: kv.get(key) } } }), { status: 200 }) : new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  const v = new HashiCorpVault('http://vault:8200/', 'tok', 'secret', fake);

  it('writes under a tenant path and reads back', async () => {
    const ref = await v.put('t1', 'credential', 'pw');
    expect(ref.ref).toMatch(/^hcv:t1\/credential-/);
    expect(calls[0].url).toMatch(/^http:\/\/vault:8200\/v1\/secret\/data\/t1\//);
    expect(await v.get('t1', ref)).toBe('pw');
    await v.rotate('t1', ref, 'pw2');
    expect(await v.get('t1', ref)).toBe('pw2');
    await v.delete('t1', ref);
    expect(calls.at(-1)!.url).toContain('/metadata/');
    await expect(v.get('t1', ref)).rejects.toThrow(/not found/);
  });
  it('refuses other tenants and foreign refs; surfaces errors', async () => {
    const ref = await v.put('t1', 'x', 'y');
    await expect(v.get('t2', ref)).rejects.toThrow(/not found/);
    await expect(v.get('t1', { ref: 'local:x' })).rejects.toThrow(/Not a HashiCorp/);
    await expect(v.get('t1', { ref: 'hcv:t1/boom' })).rejects.toThrow(/500/);
    await expect(v.get('t1', { ref: 'hcv:t1' })).rejects.toThrow(/not found/);
  });
});
