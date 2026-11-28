import { createRequire } from 'module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearOfflineData, PRIVATE_CACHE } from '../src/lib/offline';
import { dropStaleShares, SHARE_CACHE, SHARE_MAX_AGE_MS, takeSharedFiles } from '../src/lib/share';

const require = createRequire(import.meta.url);
const sw = require('../public/sw.js') as { routeFor: (u: string, m: string, mode: string, o: string) => string; SHARE_CACHE: string };
const O = 'https://home-server.tail1234.ts.net';

/** a fake Cache Storage holding shared files like public/sw.js stores them */
function fakeShares(entries: Array<{ name: string; at: number; body?: string }>) {
  const store = new Map(entries.map((e, i) => [`${O}/__pw/shared/${i}`, e]));
  const cache = {
    keys: async () => [...store.keys()].map((u) => new Request(u)),
    match: async (r: Request) => {
      const e = store.get(r.url);
      return e ? new Response(e.body ?? 'x', { headers: { 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent(e.name), 'X-Shared-At': String(e.at) } }) : undefined;
    },
    delete: async (r: Request) => store.delete(r.url),
  };
  const deleted: string[] = [];
  vi.stubGlobal('caches', { open: async () => cache, has: async () => true, delete: async (n: string) => (deleted.push(n), true) });
  return { store, deleted };
}

afterEach(() => vi.unstubAllGlobals());

describe('sharing a statement to PointWise', () => {
  it('the service worker takes only a POST to /share-target from this site', () => {
    expect(sw.routeFor(`${O}/share-target`, 'POST', 'navigate', O)).toBe('share');
    expect(sw.routeFor(`${O}/share-target`, 'GET', 'navigate', O)).toBe('page');
    expect(sw.routeFor('https://elsewhere.example/share-target', 'POST', 'navigate', O)).toBe('pass');
    expect(sw.routeFor(`${O}/api/v1/spending/statements/bulk`, 'POST', 'cors', O)).toBe('pass');
    expect(sw.SHARE_CACHE).toBe(SHARE_CACHE);
  });
  it('Spending takes the fresh files off the device (each removed as read) and drops ones that waited too long', async () => {
    const now = Date.UTC(2026, 10, 28, 12);
    const { store } = fakeShares([
      { name: 'Statement 9876.pdf', at: now - 60_000, body: '%PDF-1.4' },
      { name: 'old.csv', at: now - SHARE_MAX_AGE_MS - 1 },
    ]);
    const got = await takeSharedFiles(now);
    expect(got.files.map((f) => f.name)).toEqual(['Statement 9876.pdf']);
    expect(got.files[0].size).toBe('%PDF-1.4'.length);
    expect(got.expired).toBe(1);
    expect(store.size).toBe(0);
  });
  it('the sign-in page drops only stale shares; sign-out removes shares and the card guide', async () => {
    const now = Date.UTC(2026, 10, 28, 12);
    const { store, deleted } = fakeShares([
      { name: 'fresh.pdf', at: now - 1000 },
      { name: 'stale.pdf', at: now - SHARE_MAX_AGE_MS - 1 },
    ]);
    await dropStaleShares(now);
    expect([...store.values()].map((e) => e.name)).toEqual(['fresh.pdf']);
    await clearOfflineData({ shares: false });
    expect(deleted).toEqual([PRIVATE_CACHE]);
    deleted.length = 0;
    await clearOfflineData();
    expect(deleted).toEqual([PRIVATE_CACHE, SHARE_CACHE]);
  });
  it('without storage there is nothing to take and nothing throws', async () => {
    vi.stubGlobal('caches', { open: async () => Promise.reject(new Error('denied')), has: async () => Promise.reject(new Error('denied')), delete: async () => Promise.reject(new Error('denied')) });
    await expect(takeSharedFiles()).resolves.toEqual({ files: [], expired: 0 });
    await expect(dropStaleShares()).resolves.toBeUndefined();
  });
});
