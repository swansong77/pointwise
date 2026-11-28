import { createRequire } from 'module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildOfflineSheet, clearOfflineData, PRIVATE_CACHE, saveOfflineSheet, SHEET_URL } from '../src/lib/offline';
import type { RankedCard, WalletCard } from '../src/lib/types';

const require = createRequire(import.meta.url);
// the service worker is a plain script; its routing rules are exported for tests
const sw = require('../public/sw.js') as { routeFor: (url: string, method: string, mode: string, origin: string) => string; PRIVATE_CACHE: string };

const O = 'https://home-server.tail1234.ts.net';

describe('service worker: what it may keep', () => {
  it('never answers API calls or page HTML from a cache; only versioned assets and icons', () => {
    expect(sw.routeFor(`${O}/api/v1/wallet`, 'GET', 'cors', O)).toBe('pass');
    expect(sw.routeFor(`${O}/api/auth/session`, 'GET', 'cors', O)).toBe('pass');
    expect(sw.routeFor(`${O}/__pw/offline-sheet.json`, 'GET', 'cors', O)).toBe('pass');
    expect(sw.routeFor(`${O}/_next/static/chunks/app.js`, 'GET', 'no-cors', O)).toBe('static');
    expect(sw.routeFor(`${O}/icons/icon-192.png`, 'GET', 'no-cors', O)).toBe('static');
    expect(sw.routeFor(`${O}/offline.js`, 'GET', 'no-cors', O)).toBe('static');
    // pages come from the server; the offline page only when the network fails
    expect(sw.routeFor(`${O}/wallet`, 'GET', 'navigate', O)).toBe('page');
    // a page's data request (React Server Components) is not a navigation: left alone
    expect(sw.routeFor(`${O}/wallet?_rsc=1`, 'GET', 'cors', O)).toBe('pass');
  });
  it('leaves other sites and every write alone', () => {
    expect(sw.routeFor('https://cdn.plaid.com/link.js', 'GET', 'no-cors', O)).toBe('pass');
    expect(sw.routeFor(`${O}/_next/static/x.js`, 'POST', 'cors', O)).toBe('pass');
    expect(sw.routeFor(`${O}/wallet`, 'POST', 'navigate', O)).toBe('pass');
    expect(sw.routeFor('not a url', 'GET', 'navigate', O)).toBe('pass');
  });
  it('uses the same private cache name as the app', () => {
    expect(sw.PRIVATE_CACHE).toBe(PRIVATE_CACHE);
  });
});

const ranked = (walletCardId: string, name: string, cpd: number) =>
  ({ walletCardId, cardId: 'c', name, color: '#000', multiplier: 3, centsPerPoint: 1, centsPerDollar: cpd, matchLevel: 'CATEGORY', reason: '', pinned: false }) as RankedCard;
const wc = (id: string, name: string, owner: string | null, lastFour: string | null) =>
  ({
    id,
    nickname: null,
    lastFour,
    card: { name },
    profile: owner ? { id: `p-${owner}`, nickname: owner, relationship: 'OTHER', isPrimary: false } : null,
  }) as unknown as WalletCard;

describe('the "Which card to use" sheet', () => {
  it('names the card, its holder and last digits, and the value per dollar; nothing else', () => {
    const sheet = buildOfflineSheet(
      [
        { category: { name: 'Dining', parentSlug: null }, best: ranked('w1', 'Gold Card', 4) },
        { category: { name: 'Groceries', parentSlug: 'food' }, best: ranked('w2', 'Blue Cash', 6) },
        { category: { name: 'Gas', parentSlug: null }, best: null },
      ],
      [wc('w1', 'Gold Card', 'Riley', '1234'), wc('w2', 'Blue Cash', null, null)],
      new Date('2026-11-28T12:00:00Z'),
    );
    expect(sheet).toEqual({
      savedAt: '2026-11-28T12:00:00.000Z',
      rows: [
        { category: 'Dining', sub: false, card: 'Gold Card · Riley ··1234', rate: '4¢/$' },
        { category: 'Groceries', sub: true, card: 'Blue Cash', rate: '6¢/$' },
        { category: 'Gas', sub: false, card: null, rate: null },
      ],
    });
  });
});

describe('saving and clearing on the device', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('saves the sheet in the private cache and deletes that whole cache on clear', async () => {
    const put = vi.fn();
    const del = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue({ put }), delete: del });
    await saveOfflineSheet({ savedAt: 'x', rows: [] });
    expect(put).toHaveBeenCalledWith(SHEET_URL, expect.any(Response));
    expect(await (put.mock.calls[0][1] as Response).json()).toEqual({ savedAt: 'x', rows: [] });
    await clearOfflineData();
    expect(del).toHaveBeenCalledWith(PRIVATE_CACHE);
  });
  it('never throws when storage is unavailable', async () => {
    vi.stubGlobal('caches', { open: vi.fn().mockRejectedValue(new Error('denied')), delete: vi.fn().mockRejectedValue(new Error('denied')) });
    await expect(saveOfflineSheet({ savedAt: 'x', rows: [] })).resolves.toBeUndefined();
    await expect(clearOfflineData()).resolves.toBeUndefined();
  });
});
