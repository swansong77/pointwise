/**
 * Shared by both PointWise browser extensions (loyalty capture in extension/, Cards in extension-offers/): your
 * PointWise address, the token's shape and site matching. Pure; unit-tested in Node (backend/test/unit/loyalty and
 * backend/test/unit/card-extension). Each extension reaches this folder through its src/common link.
 */

/** True when `host` is one of the domains or a subdomain of one. */
export function hostMatches(host: string, domains: string[]): boolean {
  const h = host.toLowerCase().replace(/^www\./, '');
  return domains.some((d) => {
    const dd = d.toLowerCase().replace(/^www\./, '');
    return h === dd || h.endsWith(`.${dd}`);
  });
}

/**
 * A host on this computer or the home network: localhost, a private IPv4 address (10/8, 172.16/12, 192.168/16) or a
 * .local name. Only these may be reached over plain http (the LAN address of a home server).
 */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([m[1], m[2], m[3], m[4]].some((x) => Number(x) > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 127;
}

/**
 * The server base URL, no path, no trailing slash: https anywhere (a Tailscale MagicDNS name, your own domain), or
 * plain http on this computer or the home network only. Returns null when it is not acceptable.
 */
export function normalizeServer(input: string): string | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isPrivateHost(u.hostname))) return null;
  return `${u.protocol}//${u.host}`;
}

/** True for a plain-http address (the token then travels unencrypted on the home network). */
export const isPlainHttp = (server: string) => server.startsWith('http:') && !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(server);

/** A personal access token looks like pw_pat_… */
export const tokenLooksValid = (t: string): boolean => /^pw_pat_[A-Za-z0-9_-]{20,160}$/.test(t.trim());

export async function sha256Hex(text: string): Promise<string> {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** HTML-escapes text for the pages' string templates. */
export const esc = (t: unknown) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
