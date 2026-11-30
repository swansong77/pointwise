// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Envelope encryption with AES-256-GCM. A master key (LS_MASTER_KEY, ≥ 32 chars, SHA-256 → 256 bits) wraps one data
 * key per tenant; data keys encrypt the secrets. Format: v1.<iv>.<tag>.<ciphertext> (base64url). The tenant id is
 * bound as additional authenticated data, so a value moved to another tenant fails to decrypt.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

export function masterKey(secret = process.env.LS_MASTER_KEY): Buffer {
  if (!secret || secret.length < 32) throw new Error('LS_MASTER_KEY must be set (at least 32 characters)');
  return createHash('sha256').update(secret).digest();
}

export function seal(key: Buffer, plain: Buffer, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

export function open(key: Buffer, token: string, aad: string): Buffer {
  const [v, iv, tag, ct] = token.split('.');
  if (v !== 'v1' || !iv || !tag || ct === undefined) throw new Error('Unsupported ciphertext');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  d.setAAD(Buffer.from(aad, 'utf8'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]);
}

/** A new tenant data key, wrapped by the master key. */
export const newWrappedDataKey = (master: Buffer, tenantId: string): string => seal(master, randomBytes(32), `dk:${tenantId}`);
export const unwrapDataKey = (master: Buffer, wrapped: string, tenantId: string): Buffer => open(master, wrapped, `dk:${tenantId}`);
