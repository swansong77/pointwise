import { cardLabel } from './card-label';
import { centsPerDollar } from './format';
import { SHARE_CACHE } from './share';
import type { RankedCard, WalletCard } from './types';

/** Kept in step with public/sw.js and public/offline.html. */
export const PRIVATE_CACHE = 'pw-private-v1';
export const SHEET_URL = '/__pw/offline-sheet.json';

export interface OfflineRow {
  category: string;
  sub: boolean;
  /** "Venture X · Riley ··1234": card, owner, last digits. Never a full card number. */
  card: string | null;
  rate: string | null;
}
export interface OfflineSheet {
  savedAt: string;
  rows: OfflineRow[];
}

type BestByCategory = Array<{ category: { name: string; parentSlug?: string | null }; best: RankedCard | null }>;

/**
 * The "Which card to use" sheet kept on the device for times without a connection: the best card per category, who holds it and
 * its last digits, and the value per dollar. Nothing else from the account goes into it.
 */
export function buildOfflineSheet(best: BestByCategory, wallet: WalletCard[], now = new Date()): OfflineSheet {
  const byId = new Map(wallet.map((w) => [w.id, w]));
  return {
    savedAt: now.toISOString(),
    rows: best.map(({ category, best: b }) => {
      const w = b ? byId.get(b.walletCardId) : undefined;
      return {
        category: category.name,
        sub: !!category.parentSlug,
        card: b ? (w ? cardLabel(w) : b.name) : null,
        rate: b ? centsPerDollar(b.centsPerDollar) : null,
      };
    }),
  };
}

const cachesAvailable = () => typeof window !== 'undefined' && 'caches' in window;

/** Saves the sheet on this device (best effort: storage may be unavailable or full). */
export async function saveOfflineSheet(sheet: OfflineSheet): Promise<void> {
  if (!cachesAvailable()) return;
  try {
    const c = await caches.open(PRIVATE_CACHE);
    await c.put(SHEET_URL, new Response(JSON.stringify(sheet), { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    /* storage unavailable: the offline page says nothing is saved */
  }
}

/**
 * Removes what this account kept on the device: the card guide, and with `shares` also statements shared to PointWise and not
 * imported yet. Sign-out removes both; the sign-in page keeps a share made moments ago (sharing while signed out leads there).
 */
export async function clearOfflineData({ shares = true }: { shares?: boolean } = {}): Promise<void> {
  if (!cachesAvailable()) return;
  try {
    await caches.delete(PRIVATE_CACHE);
    if (shares) await caches.delete(SHARE_CACHE);
  } catch {
    /* nothing to remove */
  }
}

/** Registers the service worker (offline page, cached app shell, push). Safe to call more than once. */
export function registerServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch(() => undefined);
}
