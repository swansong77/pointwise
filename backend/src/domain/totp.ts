import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';

/**
 * Authenticator-app codes (RFC 6238 TOTP: HMAC-SHA1, 30-second steps, 6 digits), as Google Authenticator, Microsoft Authenticator,
 * 1Password, Bitwarden and others use. Built on Node's crypto, no extra library.
 */
export const TOTP_STEP_SEC = 30;
export const TOTP_DIGITS = 6;
/** codes from one step before or after are accepted too (clock drift on the phone) */
export const TOTP_WINDOW = 1;

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('not base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new secret: 20 random bytes (160 bits, the RFC's recommended length), base32 for the app. */
export const newTotpSecret = (): string => base32Encode(randomBytes(20));

/** The code for one time step (RFC 4226 HOTP with the step as counter). */
export function hotp(secretB32: string, counter: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', base32Decode(secretB32)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

export const stepAt = (ms: number): number => Math.floor(ms / 1000 / TOTP_STEP_SEC);

/**
 * The time step a code belongs to, or null. Only steps after `lastStep` count, so a code that already signed someone in cannot be used
 * again (the caller stores the returned step).
 */
export function matchTotp(secretB32: string, code: string, nowMs: number, lastStep = -1): number | null {
  const c = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const now = stepAt(nowMs);
  for (let d = -TOTP_WINDOW; d <= TOTP_WINDOW; d++) {
    const step = now + d;
    if (step <= lastStep) continue;
    if (timingSafeEqual(Buffer.from(hotp(secretB32, step)), Buffer.from(c))) return step;
  }
  return null;
}

/** What the app scans (otpauth://totp/...). */
export function otpauthUri(secretB32: string, account: string, issuer = 'PointWise'): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const q = new URLSearchParams({ secret: secretB32, issuer, algorithm: 'SHA1', digits: String(TOTP_DIGITS), period: String(TOTP_STEP_SEC) });
  return `otpauth://totp/${label}?${q.toString()}`;
}

// ───────── recovery codes: for a lost phone. Ten, single use, shown once, stored only as a hash.

const RC_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i
export const RECOVERY_CODE_COUNT = 10;

/** Ten codes like "k7wd-3mqa-x9pt" (60 bits each). */
export function newRecoveryCodes(n = RECOVERY_CODE_COUNT): string[] {
  return Array.from({ length: n }, () => {
    const bytes = randomBytes(12);
    const chars = Array.from(bytes, (b) => RC_ALPHABET[b % RC_ALPHABET.length]).join('');
    return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  });
}

/** Spaces, dashes and case do not matter when a recovery code is typed. */
export const normalizeRecoveryCode = (code: string): string => code.toLowerCase().replace(/[\s-]/g, '');

/** Stored form: SHA-256 of the account id and the normalised code (the account id keeps equal codes on two accounts apart). */
export const hashRecoveryCode = (userId: string, code: string): string => createHash('sha256').update(`${userId}:${normalizeRecoveryCode(code)}`).digest('hex');

/** A typed value that looks like a recovery code rather than a 6-digit app code. */
export const looksLikeRecoveryCode = (code: string): boolean => /^[a-z0-9]{12}$/.test(normalizeRecoveryCode(code)) && !/^\d+$/.test(normalizeRecoveryCode(code));
