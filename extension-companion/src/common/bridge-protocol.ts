/**
 * How a PointWise page talks to the extensions (pure; unit-tested in Node: backend/test/unit/sync/extension-visit.spec.ts).
 *
 * Chrome's externally_connectable needs the web origins fixed in the manifest, and a home server is a LAN address or a
 * Tailscale *.ts.net name that no manifest can list. So each extension registers a tiny relay content script
 * (bridge.js) on your own PointWise addresses only — the ones in its Settings, which you already gave it access to.
 * The page posts a message to its own window; the relay passes it to the extension; the extension checks that the
 * sender's origin is one of your PointWise addresses, then answers. The page never names targets the extension trusts:
 * the extension fetches the due list from the server itself with its own token.
 */
import { normalizeServer } from './net.js';

export const PAGE_SOURCE = 'pointwise-app';
export const EXT_SOURCE = 'pointwise-extension';
export type ExtensionName = 'loyalty' | 'cards' | 'companion';

export type PageRequest =
  | { type: 'hello'; requestId: string }
  | { type: 'refresh-stale'; requestId: string; to: ExtensionName; memberId: string; targetIds: string[] };

const ID = /^[0-9a-f-]{36}$/i;

/** A message from the page, validated: anything else is ignored. */
export function parsePageRequest(data: unknown): PageRequest | null {
  const m = data as Record<string, unknown> | null;
  if (!m || m.source !== PAGE_SOURCE || typeof m.requestId !== 'string' || m.requestId.length > 64) return null;
  if (m.type === 'hello') return { type: 'hello', requestId: m.requestId };
  if (m.type === 'refresh-stale' && (m.to === 'loyalty' || m.to === 'cards' || m.to === 'companion') && typeof m.memberId === 'string' && ID.test(m.memberId) && Array.isArray(m.targetIds)) {
    const ids = m.targetIds.filter((x): x is string => typeof x === 'string' && ID.test(x)).slice(0, 50);
    return { type: 'refresh-stale', requestId: m.requestId, to: m.to, memberId: m.memberId, targetIds: ids };
  }
  return null;
}

/** The sender is one of your PointWise addresses (same scheme, host and port). */
export function senderAllowed(senderOrigin: string | undefined, servers: string[]): boolean {
  if (!senderOrigin) return false;
  let o: string;
  try {
    o = new URL(senderOrigin).origin;
  } catch {
    return false;
  }
  return servers.some((s) => {
    const n = normalizeServer(s);
    try {
      return !!n && new URL(n).origin === o;
    } catch {
      return false;
    }
  });
}

/** Match patterns for the relay: your PointWise addresses only. */
export const bridgeMatches = (servers: string[]) =>
  servers
    .map((s) => normalizeServer(s))
    .filter((s): s is string => !!s)
    .map((s) => {
      const u = new URL(s);
      return `${u.protocol}//${u.hostname}/*`;
    });

/**
 * The targets a page asked for that the extension will actually refresh: the server's own due list, for that member,
 * of the kinds this extension handles. Ids the server does not list are dropped.
 */
export function targetsToRefresh<T extends { id: string; profileId: string | null; due: boolean; kind: string }>(serverTargets: T[], asked: string[], memberId: string, kinds: string[]): T[] {
  const want = new Set(asked);
  return serverTargets.filter((t) => want.has(t.id) && t.due && kinds.includes(t.kind) && (!t.profileId || t.profileId === memberId));
}
