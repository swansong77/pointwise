/**
 * Your PointWise addresses, for both extensions (pure; unit-tested in Node: backend/test/unit/loyalty/extension-panel.spec.ts).
 *
 * A home server is often reachable two ways: its Tailscale MagicDNS name over https (anywhere) and its LAN address
 * over plain http (at home only). The extension keeps both, in your order, and uses the first that answers. A plain
 * http address is accepted only on this computer or the home network (net.ts normalizeServer), and the panel says
 * that the token travels unencrypted there.
 */
import { normalizeServer } from './net.js';

/** How long one address gets to answer before the next is tried. */
export const PROBE_MS = 3_000;

/** The saved addresses, cleaned: valid ones only, no duplicates, in order (at most 4). */
export function cleanServers(list: unknown): string[] {
  const out: string[] = [];
  for (const v of Array.isArray(list) ? list : []) {
    const s = typeof v === 'string' ? normalizeServer(v) : null;
    if (s && !out.includes(s)) out.push(s);
  }
  return out.slice(0, 4);
}

/** The addresses from storage: the list, or the single `server` an older version saved. */
export const serversFrom = (saved: { servers?: unknown; server?: unknown }): string[] => cleanServers(Array.isArray(saved.servers) && saved.servers.length ? saved.servers : saved.server ? [saved.server] : []);

/**
 * The first address that answers (any HTTP reply counts: the server is there), else null. `fetchFn` and `timeoutMs`
 * are parameters so the order and the fallback are tested without a network.
 */
export async function pickServer(servers: string[], fetchFn: typeof fetch = fetch, timeoutMs = PROBE_MS): Promise<string | null> {
  for (const s of servers) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      await fetchFn(`${s}/api/v1/health`, { signal: ctl.signal, cache: 'no-store' });
      return s;
    } catch {
      // not reachable from here (off the home network, Tailscale down): try the next
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}
