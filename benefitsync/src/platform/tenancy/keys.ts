// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/** API keys: lsk_<12-char prefix>_<32 random chars>. Only the SHA-256 is stored; the key is shown once. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';

export const SCOPES = ['accounts:read', 'sync:run', 'connect:write', 'webhooks:manage', 'admin', 'runner'] as const;
export type Scope = (typeof SCOPES)[number];
export const TENANT_SCOPES: Scope[] = ['accounts:read', 'sync:run', 'connect:write', 'webhooks:manage'];

export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export function newApiKey(): { key: string; prefix: string; hash: string } {
  // hex: the prefix must never contain the "_" that separates it from the secret (base64url could, about one key in six)
  const prefix = randomBytes(6).toString('hex');
  const key = `lsk_${prefix}_${randomBytes(24).toString('base64url')}`;
  return { key, prefix, hash: hashKey(key) };
}

export const prefixOf = (key: string): string | null => /^lsk_([A-Za-z0-9_-]{4,16}?)_[A-Za-z0-9_-]{16,}$/.exec(key)?.[1] ?? null;

/**
 * Short-lived signed tokens for the hosted connect page and the OAuth state parameter.
 * Format: base64url(json).hex(hmac). Purpose-bound, expiring, and never carrying a secret.
 */
export function signToken(secret: string, purpose: string, payload: Record<string, unknown>, ttlSec: number, now = new Date()): string {
  const body = Buffer.from(JSON.stringify({ ...payload, p: purpose, exp: Math.floor(now.getTime() / 1000) + ttlSec })).toString('base64url');
  return `${body}.${createHmac('sha256', secret).update(body).digest('hex')}`;
}

export function readToken<T extends Record<string, unknown>>(secret: string, purpose: string, token: string | undefined, now = new Date()): T | null {
  if (!token) return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const want = Buffer.from(createHmac('sha256', secret).update(body).digest('hex'));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const j = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & { p: string; exp: number };
  if (j.p !== purpose || j.exp < now.getTime() / 1000) return null;
  return j;
}
